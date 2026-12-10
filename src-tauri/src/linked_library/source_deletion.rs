//! Delete only the bound regular file, without following a redirected directory.
use super::*;
use std::io;

fn unsafe_path() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "not a regular file at the bound path")
}

enum Action<'a> {
    Check,
    DeleteBook(&'a str),
    DeleteCache,
}

#[cfg(unix)]
fn open_parent(path: &Path) -> io::Result<std::os::fd::OwnedFd> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::path::Component;
    let flags = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    // Traversal must also work for search-only directories such as Android's /data.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let flags = flags | OFlags::PATH;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let flags = flags | OFlags::RDONLY;
    let mut parts = path.parent().ok_or_else(unsafe_path)?.components();
    if parts.next() != Some(Component::RootDir) {
        return Err(unsafe_path());
    }
    let mut dir = open("/", flags, Mode::empty())?;
    for part in parts {
        let Component::Normal(name) = part else { return Err(unsafe_path()) };
        dir = openat(&dir, name, flags, Mode::empty())?;
    }
    Ok(dir)
}

#[cfg(unix)]
fn with_file(path: &Path, action: Action<'_>) -> io::Result<()> {
    use rustix::fs::{Access, AtFlags, FileType, Mode, OFlags, accessat, fstat, openat, statat, unlinkat};
    let dir = open_parent(path)?;
    let name = path.file_name().ok_or_else(unsafe_path)?;
    let stat = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
        return Err(unsafe_path());
    }
    if !matches!(action, Action::DeleteCache) {
        if stat.st_mode & 0o222 == 0 {
            return Err(unsafe_path());
        }
        #[cfg(not(target_os = "android"))]
        {
            accessat(&dir, ".", Access::WRITE_OK | Access::EXEC_OK, AtFlags::EACCESS)?;
            accessat(&dir, name, Access::WRITE_OK, AtFlags::EACCESS | AtFlags::SYMLINK_NOFOLLOW)?;
        }
        #[cfg(target_os = "android")]
        {
            accessat(&dir, ".", Access::WRITE_OK | Access::EXEC_OK, AtFlags::empty())?;
            accessat(&dir, name, Access::WRITE_OK, AtFlags::empty())?;
        }
    }
    if let Action::DeleteBook(hash) = action {
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let fd = openat(&dir, name, flags, Mode::empty())?;
        let file = File::from(fd);
        let opened = fstat(&file)?;
        if FileType::from_raw_mode(opened.st_mode) != FileType::RegularFile {
            return Err(unsafe_path());
        }
        verify_hash(&file, hash)?;
        let current = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
        if (opened.st_dev, opened.st_ino) != (current.st_dev, current.st_ino) {
            return Err(unsafe_path());
        }
    }
    if !matches!(action, Action::Check) {
        // The directory descriptor pins the parent even if its path changes.
        unlinkat(&dir, name, AtFlags::empty())?;
    }
    Ok(())
}

#[cfg(windows)]
fn with_file(path: &Path, action: Action<'_>) -> io::Result<()> {
    use std::os::windows::{fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle};
    use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*};
    let access = match action {
        Action::DeleteBook(_) => FILE_GENERIC_READ,
        _ => FILE_READ_ATTRIBUTES,
    };
    let file = OpenOptions::new()
        .access_mode(DELETE.0 | access.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.permissions().readonly()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    {
        return Err(unsafe_path());
    }
    let handle = HANDLE(file.as_raw_handle());
    let mut resolved = vec![0; 32768];
    // The handle stays live and the output slice is writable.
    let len = unsafe { GetFinalPathNameByHandleW(handle, &mut resolved, VOLUME_NAME_DOS) } as usize;
    let expected = path.to_string_lossy();
    let expected = if expected.starts_with(r"\\?\") {
        expected.into_owned()
    } else if let Some(unc) = expected.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{unc}")
    } else {
        format!(r"\\?\{expected}")
    };
    if len == 0 || len >= resolved.len()
        || !String::from_utf16_lossy(&resolved[..len]).eq_ignore_ascii_case(&expected)
    {
        return Err(unsafe_path());
    }
    if let Action::DeleteBook(hash) = action {
        verify_hash(&file, hash)?;
    }
    if !matches!(action, Action::Check) {
        let info = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        // Delete the verified handle, not a second lookup of the path.
        unsafe {
            SetFileInformationByHandle(handle, FileDispositionInfo, (&raw const info).cast(), size_of::<FILE_DISPOSITION_INFO>() as u32)
        }.map_err(io::Error::other)?;
    }
    Ok(())
}

fn verify_hash(file: &File, expected: &str) -> io::Result<()> {
    let (hash, _) = hash_opened_file(file).map_err(|error| io::Error::other(error.message))?;
    if hash != expected {
        return Err(unsafe_path());
    }
    Ok(())
}

pub(super) fn can_delete(binding: &DeviceBinding, root: &Path) -> bool {
    bound_path(binding, root).is_ok_and(|path| with_file(&path, Action::Check).is_ok())
}

pub(super) fn delete(binding: &DeviceBinding, root: &Path) -> bool {
    bound_path(binding, root).is_ok_and(|path| remove(&path, Action::DeleteBook(&binding.content_hash)).is_ok())
}

pub(crate) fn remove_book_file(path: &Path, root: &Path, hash: &str) -> io::Result<()> {
    remove(&normalize_path(path.to_path_buf(), root)?, Action::DeleteBook(hash))
}

pub(super) fn remove_cache_file(path: &Path, root: &Path) -> io::Result<()> {
    remove(&normalize_path(path.to_path_buf(), root)?, Action::DeleteCache)
}

fn remove(path: &Path, action: Action<'_>) -> io::Result<()> {
    match with_file(path, action) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn bound_path(binding: &DeviceBinding, root: &Path) -> Result<PathBuf, String> {
    let path = binding.local_file(root)?;
    if binding.is_managed_library_copy() {
        return normalize_path(path, root).map_err(|e| e.to_string());
    }
    Ok(path)
}

fn normalize_path(path: PathBuf, _root: &Path) -> io::Result<PathBuf> {
    #[cfg(any(target_os = "android", target_os = "macos"))]
    if let Some(data) = _root.parent()
        && let Ok(relative) = path.strip_prefix(_root)
        && let Some(name) = _root.file_name()
    {
        // Normalize the OS-provided app-data alias, not linked-library or books.
        return fs::canonicalize(data).map(|data| data.join(name).join(relative));
    }
    Ok(path)
}
