//! Keep source files until both databases agree on the move.
use super::{read_private_index, sources_directory};
use crate::linked_library::{self as library, DeviceBinding, FileSnapshot};
use crate::portable_state::{PortableStore, SHELF_MOVE_RECEIPT};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub(super) struct ManagedMove {
    public: PathBuf,
    id: String,
    hash: String,
}

fn journal(root: &Path) -> Result<PathBuf, String> {
    Ok(sources_directory(root)?.with_file_name("managed-move.json"))
}

fn sync_directory(_path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    rustix::fs::fsync(File::open(_path)?)?;
    Ok(())
}

pub(super) fn remove_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(super) fn remove_public_copy(
    root: &Path,
    path: &Path,
    hash: &str,
    public: &[DeviceBinding],
) -> Result<(), String> {
    let parent = path.parent().ok_or("无效的托管副本路径")?;
    if parent != root.join("books") && !parent.is_dir() {
        return Err("托管副本所在目录不可用".into());
    }
    let canonical = match path.canonicalize() {
        Ok(path) => path,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for binding in public.iter().filter(|binding| binding.document_uri().is_none()) {
        let other = binding.local_file(root)?;
        if other == path || other == canonical || other.canonicalize().is_ok_and(|p| p == canonical) {
            return Ok(());
        }
    }
    library::remove_book_file(path, root, hash).map_err(|e| e.to_string())?;
    sync_directory(parent).map_err(|e| e.to_string())
}

impl ManagedMove {
    pub(super) fn begin(root: &Path, public: PathBuf, hash: String) -> Result<Self, String> {
        let pending = Self {
            public,
            id: crate::portable_state::random_uuid_v4().map_err(|e| e.to_string())?,
            hash,
        };
        let path = journal(root)?;
        if path.try_exists().map_err(|e| e.to_string())? {
            return Err("请先完成上次书籍移动的清理".into());
        }
        let bytes = serde_json::to_vec(&pending).map_err(|e| e.to_string())?;
        library::atomic_write_bytes(&path, &bytes)?;
        sync_directory(path.parent().unwrap()).map_err(|e| e.to_string())?;
        Ok(pending)
    }

    fn path(&self, sources: &Path) -> PathBuf {
        sources.join(format!("{}.book", self.id))
    }

    pub(super) fn copy(&self, root: &Path) -> Result<(PathBuf, FileSnapshot), String> {
        let sources = sources_directory(root)?;
        let target = self.path(&sources);
        fs::create_dir_all(&sources).map_err(|e| e.to_string())?;
        {
            let mut input = File::open(&self.public).map_err(|e| e.to_string())?;
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| e.to_string())?;
            io::copy(&mut input, &mut output)
                .and_then(|_| output.sync_all())
                .map_err(|e| e.to_string())?;
        }
        let (hash, snapshot) = library::hash_file(&target)?;
        if hash != self.hash {
            return Err("原书内容已变化，未移动".into());
        }
        sync_directory(&sources).map_err(|e| e.to_string())?;
        sync_directory(sources.parent().unwrap()).map_err(|e| e.to_string())?;
        Ok((target, snapshot))
    }

    pub(super) fn finish(
        &self,
        root: &Path,
        committed: bool,
        public_bindings: impl FnOnce() -> Result<Vec<DeviceBinding>, String>,
    ) -> Result<(), String> {
        let sources = sources_directory(root)?;
        let target = self.path(&sources);
        if committed {
            if library::hash_file(&target)?.0 != self.hash {
                return Err("私密副本校验失败，保留原书".into());
            }
            remove_public_copy(root, &self.public, &self.hash, &public_bindings()?)?;
        } else {
            remove_file(&target).map_err(|e| e.to_string())?;
            if sources.is_dir() {
                sync_directory(&sources).map_err(|e| e.to_string())?;
            }
        }
        let path = journal(root)?;
        remove_file(&path)
            .and_then(|_| sync_directory(path.parent().unwrap()))
            .map_err(|e| e.to_string())
    }
}

pub(crate) fn recover_shelf_move(
    root: &Path,
    public: &mut PortableStore,
    private: Option<&mut PortableStore>,
) -> Result<(), String> {
    let pending = match fs::read(journal(root)?) {
        Ok(bytes) => Some(serde_json::from_slice::<ManagedMove>(&bytes).map_err(|e| e.to_string())?),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    if pending.as_ref().is_some_and(|pending| !crate::portable_state::valid_canonical_uuid(&pending.id)
        || !library::valid_content_hash(&pending.hash)
        || !pending.public.is_absolute())
    {
        return Err("书籍移动日志损坏".into());
    }
    let sources = sources_directory(root)?;
    let to_public = public.pending_shelf_move().map_err(|e| e.to_string())?;
    let mut opened;
    let private = if let Some(private) = private {
        private
    } else {
        let local = root.parent().ok_or("书库根目录无效")?;
        let Some(index) = read_private_index(local)? else {
            return if to_public.is_none() && pending.is_none() { Ok(()) } else { Err("隐私书架移动记录缺失".into()) };
        };
        if to_public.is_none() && pending.is_none() && index.query_row(
            "SELECT 1 FROM local_meta WHERE key=?1", [SHELF_MOVE_RECEIPT], |_| Ok(()),
        ).optional().map_err(|e| e.to_string())?.is_none() {
            return Ok(());
        }
        drop(index);
        opened = super::open_store(sources.parent().unwrap()).map_err(|e| e.message)?;
        &mut opened
    };
    let to_private = private.pending_shelf_move().map_err(|e| e.to_string())?;
    if to_public.is_some() && to_private.is_some() {
        return Err("存在两个未完成的书架移动".into());
    }
    if let Some(receipt) = &to_public {
        // For a returned managed book, verify the public copy before purging
        // the private source and deleting its isolated file.
        let isolated = receipt.source_binding.as_deref().map(decode_binding).transpose()?
            .filter(|binding| binding.document_uri().is_none())
            .map(|binding| binding.local_file(root)).transpose()?
            .filter(|path| path.parent() == Some(sources.as_path()));
        let target = public.binding_raw(&receipt.hash).map_err(|e| e.to_string())?
            .ok_or("目标书籍绑定缺失")?;
        if isolated.is_some() {
            if library::hash_file(&decode_binding(&target)?.local_file(root)?)?.0 != receipt.hash {
                return Err("普通书架副本校验失败，保留原书".into());
            }
        }
        private.finish_shelf_move_source(receipt).map_err(|e| e.to_string())?;
        if let Some(path) = isolated {
            remove_file(&path).and_then(|_| sync_directory(&sources)).map_err(|e| e.to_string())?;
        }
        public.clear_shelf_move().map_err(|e| e.to_string())?;
    }
    let committed = if let Some(pending) = &pending {
        match private.binding_raw(&pending.hash).map_err(|e| e.to_string())? {
            Some(raw) => {
                let binding = decode_binding(&raw)?;
                binding.document_uri().is_none() && binding.local_file(root)? == pending.path(&sources)
            }
            None => false,
        }
    } else {
        false
    };
    if let Some(receipt) = &to_private {
        if private.binding_raw(&receipt.hash).map_err(|e| e.to_string())?.is_none() {
            return Err("目标书籍绑定缺失".into());
        }
        if let Some(pending) = &pending
            && (pending.hash != receipt.hash || !committed || library::hash_file(&pending.path(&sources))?.0 != receipt.hash)
        {
            return Err("私密副本校验失败，保留原书".into());
        }
        public.finish_shelf_move_source(receipt).map_err(|e| e.to_string())?;
    }
    if let Some(pending) = pending {
        pending.finish(root, committed, || library::load_portable_bindings_from_store(public, root).map_err(|e| e.to_string()))?;
    }
    if to_private.is_some() {
        private.clear_shelf_move().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn decode_binding(raw: &str) -> Result<DeviceBinding, String> {
    serde_json::from_str(raw).map_err(|e| e.to_string())
}

pub(super) fn recover_with_app(app: &tauri::AppHandle, root: &Path, private: Option<&mut PortableStore>) -> Result<(), String> {
    use crate::portable_state_commands::with_existing_store;
    with_existing_store(app, |public| {
        recover_shelf_move(root, public, private).map_err(crate::portable_state::PortableError::storage_error)
    }).map(|_| ()).map_err(|e| e.to_string())
}

pub(super) fn public_bindings(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<Vec<DeviceBinding>, String> {
    use crate::portable_state_commands::{with_store, PortableStateManager};
    use tauri::Manager;
    // The last public view may be in SQLite even before frontend activation.
    with_store(app, &app.state::<PortableStateManager>(), |store| {
        library::load_portable_bindings_from_store(store, root)
    })
    .map_err(|error| error.to_string())
}
