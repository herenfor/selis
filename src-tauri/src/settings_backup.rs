//! Standalone settings JSON and optional content-addressed user fonts.
use crate::save_file::{self, SaveFileLocation};
use crate::{FontEntry, FontWriteState, fonts_root, load_fonts, save_fonts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::Path;
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;
use zip::{CompressionMethod, ZipArchive, ZipWriter, read::ZipFile, write::SimpleFileOptions};

const FORMAT: &str = "selis-settings-backup";
const VERSION: u64 = 1;
const JSON_LIMIT: u64 = 2 * 1024 * 1024;
const FONT_LIMIT: u64 = 64 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 256 * 1024 * 1024;
const TOO_LARGE: &str = "backup-too-large: 设置备份超过 256 MiB 上限";

type BackupResult<T> = Result<T, Box<dyn std::error::Error>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsBackupExportResult {
    written_fonts: usize,
    skipped_fonts: usize,
    archive_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsBackupInspectResult {
    version: u64,
    created_at_ms: u64,
    settings_json: String,
    font_count: usize,
    font_bytes: u64,
    font_families: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsBackupFontsImportResult {
    imported_count: usize,
    existing_count: usize,
    fonts: Vec<FontEntry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u64,
    created_at_ms: u64,
    includes_fonts: bool,
    fonts: Vec<BackupFont>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupFont {
    id: String,
    file_name: String,
    family: String,
    size: u64,
    sha256: String,
}

impl BackupFont {
    fn valid(&self) -> bool {
        crate::valid_content_hash(&self.id)
            && self.sha256 == self.id
            && (1..=FONT_LIMIT).contains(&self.size)
            && !matches!(self.file_name.as_str(), "" | "." | "..")
            && !self.file_name.contains(['/', '\\', ':', '\0'])
    }

    // The original filename is display metadata, never an extraction path.
    fn archive_path(&self) -> String {
        let ext = crate::document_formats::extension(&self.file_name).to_ascii_lowercase();
        let ext = match ext.as_str() {
            "ttf" | "otf" | "woff" | "woff2" => &ext,
            _ => "ttf",
        };
        format!("fonts/{}.{ext}", self.id)
    }

    fn copy_verified(&self, input: impl Read, mut output: impl Write) -> io::Result<bool> {
        let mut input = input.take(self.size + 1);
        let mut hash = Sha256::new();
        let mut remaining = self.size;
        let mut buffer = [0; save_file::COPY_BUFFER_BYTES];
        loop {
            let n = input.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            if n as u64 > remaining {
                return Ok(false);
            }
            remaining -= n as u64;
            hash.update(&buffer[..n]);
            output.write_all(&buffer[..n])?;
        }
        Ok(remaining == 0 && crate::digest_hex::encode(&hash.finalize()) == self.sha256)
    }
}

fn validate_settings(json: &str) -> BackupResult<()> {
    if json.len() as u64 > JSON_LIMIT {
        return Err("backup-invalid-entry: settings.json 超过 2 MiB 上限".into());
    }
    if !serde_json::from_str::<serde_json::Value>(json)?.is_object() {
        return Err("backup-invalid-entry: settings.json 必须是 JSON 对象".into());
    }
    Ok(())
}

fn write_backup(
    mut output: &File,
    settings_json: &str,
    library: Option<(&Path, Vec<FontEntry>)>,
) -> BackupResult<SettingsBackupExportResult> {
    validate_settings(settings_json)?;
    let mut zip = ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    zip.start_file("settings.json", options)?;
    zip.write_all(settings_json.as_bytes())?;
    let mut manifest = Manifest {
        format: FORMAT.into(),
        version: VERSION,
        created_at_ms: save_file::now_ms(),
        includes_fonts: library.is_some(),
        fonts: Vec::new(),
    };
    let mut total_fonts = 0;
    if let Some((root, entries)) = library {
        total_fonts = entries.len();
        let mut seen = HashSet::new();
        for entry in entries {
            let font = BackupFont {
                sha256: entry.id.clone(),
                id: entry.id,
                file_name: entry.file_name,
                family: entry.family,
                size: entry.size,
            };
            if !font.valid() || !seen.insert(font.id.clone()) {
                continue;
            }
            let path = root.join(&font.id);
            if !path
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() == font.size)
            {
                continue;
            }
            let Ok(file) = File::open(path) else {
                continue;
            };
            zip.start_file(font.archive_path(), options)?;
            if !font.copy_verified(file, &mut zip)? {
                // abort_file rewinds but does not truncate the rejected bytes.
                zip.abort_file()?;
                output.set_len(output.stream_position()?)?;
                continue;
            }
            if output.stream_position()? > ARCHIVE_LIMIT {
                return Err(TOO_LARGE.into());
            }
            manifest.fonts.push(font);
        }
    }
    let bytes = serde_json::to_vec(&manifest)?;
    if bytes.len() as u64 > JSON_LIMIT {
        return Err("backup-invalid-manifest: manifest.json 超过 2 MiB 上限".into());
    }
    zip.start_file("manifest.json", options)?;
    zip.write_all(&bytes)?;
    let archive_bytes = zip.finish()?.metadata()?.len();
    if archive_bytes > ARCHIVE_LIMIT {
        return Err(TOO_LARGE.into());
    }
    Ok(SettingsBackupExportResult {
        written_fonts: manifest.fonts.len(),
        skipped_fonts: total_fonts - manifest.fonts.len(),
        archive_bytes,
    })
}

fn entry<'a>(zip: &'a mut ZipArchive<File>, name: &str) -> BackupResult<ZipFile<'a, File>> {
    let index = zip
        .index_for_name_raw(name.as_bytes())
        .ok_or_else(|| format!("backup-invalid-entry: 备份缺少 {name}"))?;
    let file = zip.by_index(index)?;
    if !file.is_file() {
        return Err("backup-invalid-entry: 设置备份不允许目录或符号链接".into());
    }
    Ok(file)
}

fn read_json(zip: &mut ZipArchive<File>, name: &str) -> BackupResult<String> {
    let file = entry(zip, name)?;
    let size = file.size();
    if size > JSON_LIMIT {
        return Err(format!("backup-invalid-entry: {name} 超过 2 MiB 上限").into());
    }
    let mut text = String::new();
    file.take(size + 1).read_to_string(&mut text)?;
    if text.len() as u64 != size {
        return Err(format!("backup-invalid-entry: {name} 长度与声明不符").into());
    }
    Ok(text)
}

struct Backup {
    zip: ZipArchive<File>,
    manifest: Manifest,
    settings_json: String,
}

impl Backup {
    fn read(file: File) -> BackupResult<Self> {
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err("backup-invalid-entry: 设置备份不是普通文件".into());
        }
        if metadata.len() > ARCHIVE_LIMIT {
            return Err(TOO_LARGE.into());
        }
        let mut zip = ZipArchive::new(file).map_err(|error| format!("backup-not-selis: {error}"))?;
        let raw: serde_json::Value = serde_json::from_str(&read_json(&mut zip, "manifest.json")?)
            .map_err(|error| format!("backup-invalid-manifest: {error}"))?;
        if raw["format"] != FORMAT {
            return Err("backup-not-selis: 不是 SeLis 设置备份".into());
        }
        if raw["version"].as_u64().is_some_and(|v| v > VERSION) {
            return Err("backup-version-too-new: 设置备份版本过新，请升级 SeLis 后再导入".into());
        }
        let manifest: Manifest = serde_json::from_value(raw)
            .map_err(|error| format!("backup-invalid-manifest: {error}"))?;
        if manifest.version != VERSION || (!manifest.includes_fonts && !manifest.fonts.is_empty()) {
            return Err("backup-invalid-manifest: 无效的设置备份清单".into());
        }
        // Exact raw-name lookups for every entry rule out traversal and extra paths.
        if zip.len() != manifest.fonts.len() + 2 {
            return Err("backup-invalid-manifest: 设置备份条目与清单不符".into());
        }
        zip.validate_header_consistency()?;
        let settings_json = read_json(&mut zip, "settings.json")?;
        validate_settings(&settings_json)?;
        let mut ids = HashSet::new();
        let mut total = 0;
        for font in &manifest.fonts {
            if !font.valid() || !ids.insert(&font.id) {
                return Err("backup-invalid-manifest: 字体清单条目无效或重复".into());
            }
            if entry(&mut zip, &font.archive_path())?.size() != font.size {
                return Err("backup-invalid-entry: 字体大小与清单不符".into());
            }
            total += font.size;
            if total > ARCHIVE_LIMIT {
                return Err(TOO_LARGE.into());
            }
        }
        Ok(Self {
            zip,
            manifest,
            settings_json,
        })
    }

    fn inspect(self) -> SettingsBackupInspectResult {
        let fonts = self.manifest.fonts;
        SettingsBackupInspectResult {
            version: self.manifest.version,
            created_at_ms: self.manifest.created_at_ms,
            settings_json: self.settings_json,
            font_count: fonts.len(),
            font_bytes: fonts.iter().map(|font| font.size).sum(),
            font_families: fonts.into_iter().map(|font| font.family).collect(),
        }
    }

    fn import_fonts(
        mut self,
        root: &Path,
        mut fonts: Vec<FontEntry>,
    ) -> BackupResult<SettingsBackupFontsImportResult> {
        let count = self.manifest.fonts.len();
        if count > 0 {
            fs::create_dir_all(root)?;
        }
        let mut staged = Vec::new();
        let mut existing_count = 0;
        for font in self.manifest.fonts {
            let input = entry(&mut self.zip, &font.archive_path())?;
            let target = root.join(&font.id);
            let indexed = fonts.iter().any(|f| f.id == font.id);
            if target.try_exists()? {
                if !font.copy_verified(input, io::sink())? {
                    return Err("backup-font-checksum: 字体 SHA-256 校验失败".into());
                }
                if !target.symlink_metadata()?.is_file()
                    || !font.copy_verified(File::open(target)?, io::sink())?
                {
                    return Err("backup-font-conflict: 本地存在同名但内容不同的字体".into());
                }
                if indexed {
                    existing_count += 1;
                    continue;
                }
            } else {
                let mut temp = NamedTempFile::new_in(root)?;
                if !font.copy_verified(input, &mut temp)? {
                    return Err("backup-font-checksum: 字体 SHA-256 校验失败".into());
                }
                staged.push((temp.into_temp_path(), target));
            }
            if !indexed {
                fonts.push(FontEntry {
                    id: font.id,
                    file_name: font.file_name,
                    family: font.family,
                    size: font.size,
                    added_at_ms: save_file::now_ms(),
                });
            }
        }
        // Publish nothing until the entire package has passed checksum verification.
        // Use rename (`persist`) rather than hard-link (`persist_noclobber`), because
        // Android SELinux denies link(2) in app-private storage; FontWriteState guards writes.
        for (temp, target) in staged {
            temp.persist(target)?;
        }
        Ok(SettingsBackupFontsImportResult {
            imported_count: count - existing_count,
            existing_count,
            fonts,
        })
    }
}

#[cfg(target_os = "android")]
fn staging_dir(app: &AppHandle) -> BackupResult<std::path::PathBuf> {
    let dir = app.path().app_cache_dir()?.join("save-file-staging");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

#[cfg(target_os = "android")]
fn stage_uri(app: &AppHandle, uri: &str) -> BackupResult<File> {
    // SAF providers can return a pipe without a declared length.
    struct LimitedFile(File, u64);
    impl Write for LimitedFile {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if bytes.len() as u64 > self.1 {
                return Err(io::Error::other(TOO_LARGE));
            }
            let written = self.0.write(bytes)?;
            self.1 -= written as u64;
            Ok(written)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }
    let mut reader = crate::android_uri_bridge::open_content_uri(app, uri)?;
    if reader.declared_length().is_some_and(|n| n > ARCHIVE_LIMIT) {
        return Err(TOO_LARGE.into());
    }
    let mut output = LimitedFile(tempfile::tempfile_in(staging_dir(app)?)?, ARCHIVE_LIMIT);
    reader.copy_limited_to(&mut output, &|| false)?;
    output.0.rewind()?;
    Ok(output.0)
}

fn open_backup(_app: &AppHandle, source: SaveFileLocation) -> BackupResult<Backup> {
    let file = match source {
        SaveFileLocation::Path { path } => File::open(path)?,
        #[cfg(target_os = "android")]
        SaveFileLocation::Uri { uri } => stage_uri(_app, &uri)?,
        #[cfg(not(target_os = "android"))]
        SaveFileLocation::Uri { .. } => return Err("unsupported-platform: content URI 仅在 Android 可用".into()),
    };
    Backup::read(file)
}

async fn backup_task<T: Send + 'static>(
    work: impl FnOnce() -> BackupResult<T> + Send + 'static,
) -> Result<T, String> {
    crate::blocking_cmd::run_blocking_with_context("设置备份任务失败", move || {
        work().map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn settings_backup_export(
    app: AppHandle,
    destination: SaveFileLocation,
    settings_json: String,
    include_fonts: bool,
) -> Result<SettingsBackupExportResult, String> {
    backup_task(move || {
        save_file::commands::authorize_export_destination(&app, &destination)?;
        let dir = match &destination {
            SaveFileLocation::Path { path } => {
                Path::new(path).parent().ok_or("缺少导出目录")?.to_owned()
            }
            #[cfg(target_os = "android")]
            SaveFileLocation::Uri { .. } => staging_dir(&app)?,
            #[cfg(not(target_os = "android"))]
            SaveFileLocation::Uri { .. } => return Err("content URI 仅在 Android 可用".into()),
        };
        let temp = tempfile::Builder::new().suffix(".part").tempfile_in(dir)?;
        let result = if include_fonts {
            let state = app.state::<FontWriteState>();
            let _guard = state.0.lock().map_err(|_| "字体写入锁已损坏")?;
            write_backup(
                temp.as_file(),
                &settings_json,
                Some((&fonts_root(&app)?, load_fonts(&app)?)),
            )?
        } else {
            write_backup(temp.as_file(), &settings_json, None)?
        };
        temp.as_file().sync_all()?;
        let path = temp.into_temp_path();
        match destination {
            SaveFileLocation::Path { path: target } => {
                save_file::atomic_replace(&path, Path::new(&target))?
            }
            #[cfg(target_os = "android")]
            SaveFileLocation::Uri { uri } => crate::android_uri_bridge::write_staged_file_blocking(
                &app,
                &uri,
                &path,
                &save_file::new_uuid()?,
            )?,
            #[cfg(not(target_os = "android"))]
            SaveFileLocation::Uri { .. } => return Err("content URI 仅在 Android 可用".into()),
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
pub(crate) async fn settings_backup_inspect(
    app: AppHandle,
    source: SaveFileLocation,
) -> Result<SettingsBackupInspectResult, String> {
    backup_task(move || Ok(open_backup(&app, source)?.inspect())).await
}

#[tauri::command]
pub(crate) async fn settings_backup_import_fonts(
    app: AppHandle,
    source: SaveFileLocation,
) -> Result<SettingsBackupFontsImportResult, String> {
    backup_task(move || {
        let backup = open_backup(&app, source)?;
        let state = app.state::<FontWriteState>();
        let _guard = state.0.lock().map_err(|_| "字体写入锁已损坏")?;
        let result = backup.import_fonts(&fonts_root(&app)?, load_fonts(&app)?)?;
        if result.imported_count > 0 {
            save_fonts(&app, &result.fonts)?;
        }
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use tempfile::{tempdir, tempfile};

    const SETTINGS: &str = r#"{"version":1, "readerSettings":{"fontSizePx":19}}"#;

    fn font(name: &str, data: &[u8]) -> FontEntry {
        FontEntry {
            id: save_file::hex_digest(data),
            file_name: name.into(),
            family: "字體".into(),
            size: data.len() as u64,
            added_at_ms: 1,
        }
    }

    #[test]
    fn round_trip_settings_only() -> BackupResult<()> {
        let output = NamedTempFile::new()?;
        let result = write_backup(output.as_file(), SETTINGS, None)?;
        assert_eq!((result.written_fonts, result.skipped_fonts), (0, 0));
        assert_eq!(result.archive_bytes, output.as_file().metadata()?.len());
        let preview = Backup::read(output.reopen()?)?.inspect();
        assert_eq!(preview.settings_json, SETTINGS);
        assert_eq!((preview.version, preview.font_count), (1, 0));
        let root = tempdir()?;
        let fonts = root.path().join("fonts");
        let imported = Backup::read(output.reopen()?)?.import_fonts(&fonts, vec![])?;
        assert_eq!(imported.imported_count, 0);
        assert!(!fonts.exists());
        Ok(())
    }

    #[test]
    fn round_trip_fonts_skips_bad_files_and_deduplicates() -> BackupResult<()> {
        let root = tempdir()?;
        let mut fonts = Vec::new();
        for name in ["one.TTF", "two.otf", "three.woff", "four.woff2", "fallback"] {
            let entry = font(name, name.as_bytes());
            fs::write(root.path().join(&entry.id), name)?;
            fonts.push(entry);
        }
        let total: u64 = fonts.iter().map(|f| f.size).sum();
        fonts.push(font("missing.ttf", b"missing"));
        let bad = font("corrupt.otf", b"good");
        fs::write(root.path().join(&bad.id), b"oops")?;
        fonts.push(bad);
        let output = NamedTempFile::new()?;
        let result = write_backup(output.as_file(), SETTINGS, Some((root.path(), fonts)))?;
        assert_eq!((result.written_fonts, result.skipped_fonts), (5, 2));
        let dest = root.path().join("restored");
        let mut backup = Backup::read(output.reopen()?)?;
        let path = format!("fonts/{}.ttf", save_file::hex_digest(b"fallback"));
        assert_eq!(
            backup.zip.by_name(&path)?.compression(),
            CompressionMethod::Stored
        );
        let preview = backup.inspect();
        assert_eq!((preview.font_count, preview.font_bytes), (5, total));
        assert_eq!(preview.font_families, vec!["字體"; 5]);
        assert_eq!(preview.settings_json, SETTINGS);
        assert!(!dest.exists());

        let first = Backup::read(output.reopen()?)?.import_fonts(&dest, vec![])?;
        assert_eq!((first.imported_count, first.existing_count), (5, 0));
        for font in &first.fonts {
            assert_eq!(fs::read(dest.join(&font.id))?, font.file_name.as_bytes());
        }
        let second = Backup::read(output.reopen()?)?.import_fonts(&dest, first.fonts)?;
        assert_eq!((second.imported_count, second.existing_count), (0, 5));
        assert_eq!(second.fonts.len(), 5);
        Ok(())
    }

    fn fixture(manifest: Value, add: impl FnOnce(&mut ZipWriter<File>)) -> File {
        let mut zip = ZipWriter::new(tempfile().unwrap());
        zip.start_file("manifest.json", SimpleFileOptions::default())
            .unwrap();
        serde_json::to_writer(&mut zip, &manifest).unwrap();
        zip.start_file("settings.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(SETTINGS.as_bytes()).unwrap();
        add(&mut zip);
        zip.finish().unwrap()
    }

    fn manifest() -> Value {
        json!({
            "format": FORMAT, "version": 1, "createdAtMs": 123, "includesFonts": true,
            "fonts": [{
                "id": save_file::hex_digest(b"good"), "sha256": save_file::hex_digest(b"good"),
                "fileName": "body.otf", "family": "Body", "size": 4
            }]
        })
    }

    #[test]
    fn rejects_wrong_format_and_requests_upgrade_for_future_versions() {
        let mut wrong = manifest();
        wrong["format"] = json!("other");
        let err = Backup::read(fixture(wrong, |_| {})).err().unwrap();
        assert!(err.to_string().contains("不是 SeLis 设置备份"));
        let future = json!({"format": FORMAT, "version": 2});
        let err = Backup::read(fixture(future, |_| {})).err().unwrap();
        assert!(err.to_string().contains("升级"));
    }

    #[test]
    fn rejects_invalid_font_claims_during_inspection() {
        for (key, value) in [
            ("id", json!("../outside")),
            ("fileName", json!("../body.otf")),
            ("sha256", json!(save_file::hex_digest(b"other"))),
            ("size", json!(FONT_LIMIT + 1)),
            ("size", json!(3)),
        ] {
            let mut invalid = manifest();
            invalid["fonts"][0][key] = value;
            let file = fixture(invalid, |zip| {
                let name = format!("fonts/{}.otf", save_file::hex_digest(b"good"));
                zip.start_file(name, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"good").unwrap();
            });
            assert!(Backup::read(file).is_err(), "{key}");
        }
    }

    #[test]
    fn rejects_mismatched_sha256_even_for_existing_ids() -> BackupResult<()> {
        let root = tempdir()?;
        let body = font("body.otf", b"good");
        let path = format!("fonts/{}.otf", body.id);
        let bad_archive = || {
            fixture(manifest(), |zip| {
                zip.start_file(&path, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"oops").unwrap();
            })
        };
        let imported = Backup::read(bad_archive())?.import_fonts(root.path(), vec![]);
        assert!(imported.err().unwrap().to_string().contains("SHA-256"));
        assert_eq!(fs::read_dir(root.path())?.count(), 0);
        let target = root.path().join(&body.id);
        fs::write(&target, b"good")?;
        let imported = Backup::read(bad_archive())?.import_fonts(root.path(), vec![body]);
        assert!(imported.is_err());
        assert_eq!(fs::read(target)?, b"good");
        Ok(())
    }

    #[test]
    fn rejects_traversal_and_symlink_entries() {
        for name in ["../outside.otf", "fonts/../evil.otf", "fonts\\..\\evil.otf"] {
            let file = fixture(manifest(), |zip| {
                zip.start_file(name, SimpleFileOptions::default()).unwrap();
                zip.write_all(b"good").unwrap();
            });
            assert!(Backup::read(file).is_err());
        }
        let file = fixture(manifest(), |zip| {
            let name = format!("fonts/{}.otf", save_file::hex_digest(b"good"));
            zip.add_symlink(name, "good", SimpleFileOptions::default())
                .unwrap();
        });
        assert!(Backup::read(file).is_err());
    }

    #[test]
    fn rejects_invalid_settings_and_excessive_sizes() -> BackupResult<()> {
        assert!(validate_settings("[]").is_err());
        assert!(validate_settings("{").is_err());
        let max = format!("{{}}{}", " ".repeat(JSON_LIMIT as usize - 2));
        validate_settings(&max)?;
        assert!(validate_settings(&(max + " ")).is_err());
        let file = tempfile()?;
        file.set_len(ARCHIVE_LIMIT + 1)?;
        assert!(Backup::read(file).is_err());
        Ok(())
    }
}
