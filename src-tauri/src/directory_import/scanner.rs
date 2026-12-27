//! Real filesystem / SAF scanning for FI-N.
//!
//! Windows and Unix path scanning iterate the selected system directory and do
//! not follow symlinks or junctions.  Android uses DocumentsContract through
//! the app-local bridge and never splits a content URI into a fake path.

use super::types::{EntrySource, ImportRoot, ScannedEntry, ScannedEpub};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const MAX_DEPTH: usize = 64;

#[derive(Debug, Clone)]
pub struct ScanOutput {
    pub root: ImportRoot,
    pub entries: Vec<ScannedEntry>,
    pub modified: std::collections::HashMap<String, u64>,
    pub skipped_directory_count: usize,
    pub unreadable_directory_count: usize,
    pub cancelled: bool,
}

impl ScanOutput {
    pub fn new(root: ImportRoot) -> Self {
        Self {
            root,
            entries: Vec::new(),
            modified: Default::default(),
            skipped_directory_count: 0,
            unreadable_directory_count: 0,
            cancelled: false,
        }
    }
}

/// Stable opaque local source-root key.  It is based on the canonical selected
/// root path, not on the directory display name and not on the job id.
pub fn path_source_root_key(canonical_root: &Path) -> String {
    format!("path:{}", canonical_root.to_string_lossy())
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

fn scan_directory(
    directory: &Path,
    relative_segments: &[String],
    visited: &mut HashSet<PathBuf>,
    output: &mut ScanOutput,
    cancelled: &dyn Fn() -> bool,
) -> bool {
    if cancelled() {
        output.cancelled = true;
        return true;
    }
    let entries = match std::fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(_) => {
            output.unreadable_directory_count += 1;
            return false;
        }
    };

    for entry in entries {
        if cancelled() {
            output.cancelled = true;
            return true;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                output.unreadable_directory_count += 1;
                continue;
            }
        };
        let file_name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let metadata = match std::fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => {
                output.unreadable_directory_count += 1;
                continue;
            }
        };

        if is_reparse_point(&metadata) {
            output.skipped_directory_count += 1;
            continue;
        }

        if metadata.is_dir() {
            if relative_segments.len() >= MAX_DEPTH {
                output.skipped_directory_count += 1;
                continue;
            }
            let Ok(path) = path.canonicalize() else {
                output.unreadable_directory_count += 1;
                continue;
            };
            if !visited.insert(path.clone()) {
                output.skipped_directory_count += 1;
                continue;
            }
            let mut next_segments = relative_segments.to_vec();
            next_segments.push(file_name);
            if scan_directory(&path, &next_segments, visited, output, cancelled) {
                return true;
            }
            continue;
        }
        if !metadata.is_file() || !crate::document_formats::supported(&file_name) {
            continue;
        }

        let canonical = match std::fs::canonicalize(&path) {
            Ok(path) => path,
            Err(_) => {
                output.unreadable_directory_count += 1;
                continue;
            }
        };
        let input_id = canonical.to_string_lossy().into_owned();
        if let Some(modified) = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        {
            output.modified.insert(
                input_id.clone(),
                modified.as_nanos().min(u64::MAX as u128) as u64,
            );
        }
        output.entries.push(ScannedEntry {
            epub: ScannedEpub {
                input_id,
                relative_parent_segments: relative_segments.to_vec(),
                file_name,
                size_hint: Some(metadata.len()),
            },
            source: EntrySource::Path(canonical),
        });
    }
    false
}

/// Scans a canonical Windows/Unix directory.  The caller has already resolved
/// the user-selected root and produced `root_name`.
pub fn scan_path_root(canonical_root: &Path, root_name: String) -> Result<ScanOutput, String> {
    scan_path_root_cancellable(canonical_root, root_name, None, &|| false)
}

pub fn scan_path_root_cancellable(
    approved_root: &Path,
    root_name: String,
    library_root: Option<&Path>,
    cancelled: &dyn Fn() -> bool,
) -> Result<ScanOutput, String> {
    let canonical_root = std::fs::canonicalize(approved_root)
        .map_err(|error| format!("folder-invalid-source: 无法解析所选目录：{error}"))?;
    if canonical_root != approved_root {
        return Err("folder-redirected: 所选目录已重定向，请重新选择".into());
    }
    if let Some(root) = library_root {
        crate::linked_library::check_import_directory(&canonical_root, root)
            .map_err(|error| error.to_string())?;
    }
    let metadata = std::fs::metadata(&canonical_root)
        .map_err(|error| format!("folder-invalid-source: 无法读取所选目录属性：{error}"))?;
    if !metadata.is_dir() {
        return Err("folder-invalid-source: 所选来源不是文件夹".to_string());
    }
    let mut output = ScanOutput::new(ImportRoot {
        source_root_key: path_source_root_key(&canonical_root),
        name: root_name,
    });
    let mut visited = HashSet::from([canonical_root.clone()]);
    output.cancelled = scan_directory(&canonical_root, &[], &mut visited, &mut output, cancelled);
    Ok(output)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AndroidEntry {
    pub document_id: String,
    pub uri: String,
    pub display_name: String,
    pub mime_type: String,
    pub size: Option<u64>,
    pub modified: Option<u64>,
    pub is_directory: bool,
}

pub trait AndroidTreeBridge {
    /// Returns this directory's document ID, display name and direct children. Cursors
    /// must be closed by the implementation before returning.
    fn query_directory(
        &self,
        tree_uri: &str,
        parent_document_id: Option<&str>,
    ) -> Result<(String, String, Vec<AndroidEntry>), String>;
}

pub fn scan_android_tree(
    bridge: &dyn AndroidTreeBridge,
    tree_uri: &str,
) -> Result<ScanOutput, String> {
    scan_android_tree_cancellable(bridge, tree_uri, &|| false)
}

pub fn scan_android_tree_cancellable(
    bridge: &dyn AndroidTreeBridge,
    tree_uri: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<ScanOutput, String> {
    if !tree_uri.starts_with("content://") {
        return Err("Android 目录来源必须是 content:// 树 URI".to_string());
    }
    let mut output = ScanOutput::new(ImportRoot {
        source_root_key: format!("tree:{tree_uri}"),
        name: String::new(),
    });
    if cancelled() {
        output.cancelled = true;
        return Ok(output);
    }
    let (root_id, root_name, root_children) = bridge.query_directory(tree_uri, None)?;
    if cancelled() {
        output.cancelled = true;
        return Ok(output);
    }
    output.root.name = root_name;
    output.cancelled = scan_android_children(
        bridge,
        tree_uri,
        &root_children,
        &[],
        &mut HashSet::from([root_id]),
        &mut output,
        cancelled,
    )?;
    Ok(output)
}

fn scan_android_children(
    bridge: &dyn AndroidTreeBridge,
    tree_uri: &str,
    children: &[AndroidEntry],
    relative_segments: &[String],
    visited: &mut HashSet<String>,
    output: &mut ScanOutput,
    cancelled: &dyn Fn() -> bool,
) -> Result<bool, String> {
    for child in children {
        if cancelled() {
            output.cancelled = true;
            return Ok(true);
        }
        if child.is_directory {
            if relative_segments.len() >= MAX_DEPTH || !visited.insert(child.document_id.clone()) {
                output.skipped_directory_count += 1;
                continue;
            }
            let mut next_segments = relative_segments.to_vec();
            next_segments.push(child.display_name.clone());
            let result = bridge.query_directory(tree_uri, Some(&child.document_id));
            if cancelled() {
                output.cancelled = true;
                return Ok(true);
            }
            match result {
                Ok((_, _, grandchildren)) => {
                    if scan_android_children(
                        bridge,
                        tree_uri,
                        &grandchildren,
                        &next_segments,
                        visited,
                        output,
                        cancelled,
                    )? {
                        return Ok(true);
                    }
                }
                Err(_) => {
                    output.unreadable_directory_count += 1;
                }
            }
            continue;
        }

        if !child.mime_type.eq_ignore_ascii_case("application/epub+zip")
            && !crate::document_formats::supported(&child.display_name)
        {
            continue;
        }
        if let Some(modified) = child.modified {
            output.modified.insert(child.uri.clone(), modified);
        }
        output.entries.push(ScannedEntry {
            epub: ScannedEpub {
                input_id: child.uri.clone(),
                relative_parent_segments: relative_segments.to_vec(),
                file_name: child.display_name.clone(),
                size_hint: child.size,
            },
            source: EntrySource::TreeUri(child.uri.clone()),
        });
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_scan_skips_deeper_directories() {
        let root = tempfile::tempdir().unwrap();
        let limit = (0..MAX_DEPTH).fold(root.path().to_owned(), |path, _| path.join("d"));
        std::fs::create_dir_all(limit.join("deeper")).unwrap();
        std::fs::write(limit.join("keep.epub"), []).unwrap();
        std::fs::write(limit.join("deeper/skip.epub"), []).unwrap();
        let output = scan_path_root(&root.path().canonicalize().unwrap(), "root".into()).unwrap();
        assert_eq!(output.skipped_directory_count, 1);
        assert_eq!(output.entries.len(), 1);
        assert_eq!(output.entries[0].epub.file_name, "keep.epub");
    }

    #[test]
    fn saf_skips_root_cycles_and_stops_at_depth_limit() {
        struct Tree;
        impl AndroidTreeBridge for Tree {
            fn query_directory(&self, _: &str, parent: Option<&str>) -> Result<(String, String, Vec<AndroidEntry>), String> {
                let depth = parent.map_or(0, |id| id.parse::<usize>().unwrap());
                assert!(depth <= MAX_DEPTH);
                let dir = |document_id: String| AndroidEntry {
                    document_id, display_name: "dir".into(), uri: String::new(),
                    is_directory: true, mime_type: String::new(), size: None, modified: None,
                };
                // A back edge to the root and an unbounded chain of fresh IDs.
                Ok((depth.to_string(), "dir".into(), vec![dir("0".into()), dir((depth + 1).to_string())]))
            }
        }
        let output = scan_android_tree(&Tree, "content://tree").unwrap();
        assert_eq!(output.skipped_directory_count, MAX_DEPTH + 2);
        assert_eq!(output.unreadable_directory_count, 0);
    }

    #[test]
    fn path_scan_keeps_supported_books_and_preserves_parent_segments() {
        let root = std::env::temp_dir().join(format!(
            "fi-native-scan-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("小说").join("系列")).unwrap();
        std::fs::write(root.join("a.epub"), b"a").unwrap();
        std::fs::write(root.join("b.txt"), b"b").unwrap();
        std::fs::write(root.join("小说").join("c.EPUB"), b"c").unwrap();
        std::fs::write(root.join("小说").join("系列").join("d.epub"), b"d").unwrap();

        let output = scan_path_root(&root.canonicalize().unwrap(), "全部书籍".to_string()).unwrap();
        assert_eq!(output.root.name, "全部书籍");
        assert_eq!(output.entries.len(), 4);
        let names: Vec<&str> = output
            .entries
            .iter()
            .map(|entry| entry.epub.file_name.as_str())
            .collect();
        assert!(names.contains(&"a.epub"));
        assert!(names.contains(&"b.txt"));
        assert!(names.contains(&"c.EPUB"));
        assert!(names.contains(&"d.epub"));
        let deep = output
            .entries
            .iter()
            .find(|entry| entry.epub.file_name == "d.epub")
            .unwrap();
        assert_eq!(deep.epub.relative_parent_segments, vec!["小说", "系列"]);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn root_and_direct_child_have_distinct_input_ids() {
        let root = std::env::temp_dir().join(format!(
            "fi-native-scan-ids-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::write(root.join("same.epub"), b"r").unwrap();
        std::fs::write(root.join("a").join("same.epub"), b"c").unwrap();

        let output = scan_path_root(&root.canonicalize().unwrap(), "root".to_string()).unwrap();
        assert_eq!(output.entries.len(), 2);
        assert_ne!(output.entries[0].epub.input_id, output.entries[1].epub.input_id);
        assert_ne!(output.entries[0].epub.relative_parent_segments, output.entries[1].epub.relative_parent_segments);

        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn cancelled_path_scan_stops_before_enumerating_candidates() {
        let root = std::env::temp_dir().join(format!(
            "fi-native-scan-cancel-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("deep")).unwrap();
        std::fs::write(root.join("a.epub"), b"a").unwrap();
        std::fs::write(root.join("deep").join("b.epub"), b"b").unwrap();

        let output = scan_path_root_cancellable(
            &root.canonicalize().unwrap(), "root".into(), None, &|| true,
        ).unwrap();
        assert!(output.cancelled);
        assert!(output.entries.is_empty());

        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn path_scan_rejects_a_symlink_replacing_the_approved_root() {
        let temp = tempfile::tempdir().unwrap();
        let selected = temp.path().join("selected");
        let unapproved = temp.path().join("unapproved");
        std::fs::create_dir(&selected).unwrap();
        std::fs::create_dir(&unapproved).unwrap();
        std::fs::write(selected.join("selected.epub"), []).unwrap();
        std::fs::write(unapproved.join("unapproved.epub"), []).unwrap();
        let approved = selected.canonicalize().unwrap();

        let scan = || scan_path_root(&approved, "selected".into());
        assert_eq!(scan().unwrap().entries[0].epub.file_name, "selected.epub");

        std::fs::rename(&selected, temp.path().join("original")).unwrap();
        std::os::unix::fs::symlink(&unapproved, &selected).unwrap();
        assert_eq!(scan().unwrap_err(), "folder-redirected: 所选目录已重定向，请重新选择");
    }

    #[test]
    fn path_scan_gates_mobi_by_build_switch_while_keeping_azw3() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("a.epub"), b"a").unwrap();
        std::fs::write(temp.path().join("b.mobi"), b"b").unwrap();
        std::fs::write(temp.path().join("c.AZW3"), b"c").unwrap();
        let output = scan_path_root(&temp.path().canonicalize().unwrap(), "root".into()).unwrap();
        let names: Vec<&str> = output
            .entries
            .iter()
            .map(|entry| entry.epub.file_name.as_str())
            .collect();
        assert!(names.contains(&"a.epub"));
        assert!(names.contains(&"c.AZW3"));
        assert_eq!(
            names.contains(&"b.mobi"),
            crate::document_formats::MOBI_FORMAT_ENABLED
        );
    }
}
