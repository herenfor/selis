//! Registered Tauri directory-import commands with the shared import activity
//! gate. Job metadata/progress cross IPC; source bytes stay native.

use super::job::{cancel_reply, scan_job, DirectoryImportState};
use super::runner;
use super::types::{
    DirectoryCancelReply, DirectoryImportResult, DirectoryPickResult, DirectoryProgress,
    DirectorySource, FolderTarget, ImportAnchor, ImportOptions, InputPage, IssuePage, ScanResult,
};
use std::{collections::HashMap, sync::Arc};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

#[cfg(not(target_os = "android"))]
fn directory_path(path: &std::path::Path) -> Result<String, String> {
    if !path.is_absolute() {
        return Err("目录导入来源必须是一个绝对目录路径".into());
    }
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.is_dir() {
        return Err("目录导入来源必须是目录".into());
    }
    path.into_os_string().into_string().map_err(|_| "目录路径不是有效的 UTF-8".into())
}

fn authorize_source(
    selected: &HashMap<DirectorySource, DirectorySource>,
    source: &DirectorySource,
) -> Result<DirectorySource, String> {
    selected.get(source).cloned().ok_or_else(|| "请先选择或拖入要扫描的目录".into())
}

pub(crate) fn picked_source<R: tauri::Runtime>(
    app: &AppHandle<R>, source: &DirectorySource,
) -> Result<DirectorySource, String> {
    let state = app.state::<DirectoryImportState>();
    let selected = state.selected_sources.lock().map_err(|_| "目录授权表已损坏")?;
    authorize_source(&selected, source)
}

pub(crate) fn remember_source<R: tauri::Runtime>(app: &AppHandle<R>, selected: DirectorySource, resolved: DirectorySource) -> Result<(), String> {
    let state = app.state::<DirectoryImportState>();
    state.selected_sources.lock().map_err(|_| "目录授权表已损坏")?.insert(selected, resolved);
    Ok(())
}

#[cfg(desktop)]
pub(crate) fn remember_dropped_directories(app: &AppHandle, paths: &[std::path::PathBuf]) {
    for path in paths {
        if let (Some(dropped), Ok(resolved)) = (path.to_str(), directory_path(path)) {
            let _ = remember_source(app, DirectorySource::Path { path: dropped.into() }, DirectorySource::Path { path: resolved });
        }
    }
}

#[tauri::command]
pub fn directory_import_page_generation(page: State<'_, crate::MainPage>) -> u64 {
    page.generation()
}

#[tauri::command]
pub async fn directory_import_pick(app: AppHandle) -> Result<Option<DirectoryPickResult>, String> {
    #[cfg(not(target_os = "android"))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            use tauri_plugin_dialog::DialogExt;
            let picked = app.dialog().file().blocking_pick_folder();
            match picked {
                None => Ok(None),
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|error| format!("无法转换所选文件夹路径：{error}"))?;
                    let path = directory_path(&path)?;
                    let source = DirectorySource::Path { path: path.clone() };
                    remember_source(&app, source.clone(), source)?;
                    Ok(Some(DirectoryPickResult::Path { path }))
                }
            }
        })
        .await
        .map_err(|error| format!("目录选择工作线程失败：{error}"))?
    }

    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            match crate::android_uri_bridge::pick_directory_tree(&app)? {
                Some(uri) => {
                    let source = DirectorySource::TreeUri { uri: uri.clone() };
                    remember_source(&app, source.clone(), source)?;
                    Ok(Some(DirectoryPickResult::TreeUri { uri }))
                }
                None => Ok(None),
            }
        })
        .await
        .map_err(|error| format!("目录选择工作线程失败：{error}"))?
    }
}

#[tauri::command]
pub async fn directory_import_scan(
    app: AppHandle,
    state: State<'_, DirectoryImportState>,
    page_generation: u64,
    job_id: String,
    source: DirectorySource,
    anchor: Option<ImportAnchor>,
    on_progress: Channel<DirectoryProgress>,
) -> Result<ScanResult, String> {
    let worker_id = job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DirectoryImportState>();
        let source = picked_source(&app, &source)?;
        let job = state.register(&app.state::<crate::MainPage>(), page_generation, &worker_id, source)?;
        let _worker = job.begin_scan().ok_or("该目录导入作业当前不可扫描")?;
        let result = scan_job(&app, &job, anchor, &on_progress);
        if result.is_err() {
            let _ = state.remove(&worker_id);
        }
        result
    })
    .await;
    match result {
        Ok(result) => result,
        Err(error) => {
            let _ = state.remove(&job_id);
            Err(format!("目录扫描工作线程失败：{error}"))
        }
    }
}

#[tauri::command]
pub async fn directory_import_page(
    app: AppHandle,
    state: State<'_, DirectoryImportState>,
    job_id: String,
    cursor: Option<String>,
) -> Result<InputPage, String> {
    let job = state
        .get(&job_id)?
        .ok_or_else(|| "目录导入作业不存在或已释放".to_string())?;
    tauri::async_runtime::spawn_blocking(move || job.page(cursor.as_deref(), &app))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn directory_import_issues(
    state: State<'_, DirectoryImportState>,
    job_id: String,
    cursor: Option<String>,
) -> Result<IssuePage, String> {
    let job = state
        .get(&job_id)?
        .ok_or_else(|| "目录导入作业不存在或已释放".to_string())?;
    job.issues_page(cursor.as_deref())
}

#[tauri::command]
pub fn directory_import_cancel(
    state: State<'_, DirectoryImportState>,
    job_id: String,
) -> Result<DirectoryCancelReply, String> {
    let job = state
        .get(&job_id)?
        .ok_or_else(|| "目录导入作业不存在或已释放".to_string())?;
    Ok(cancel_reply(&job.gate()))
}

#[tauri::command]
pub async fn directory_import_start(
    app: AppHandle,
    state: State<'_, DirectoryImportState>,
    job_id: String,
    options: ImportOptions,
    targets: Vec<FolderTarget>,
    anchor: Option<ImportAnchor>,
    on_progress: Channel<DirectoryProgress>,
    copy_to_library: Option<bool>,
) -> Result<DirectoryImportResult, String> {
    let job = state
        .get(&job_id)?
        .ok_or_else(|| "目录导入作业不存在或已释放".to_string())?;
    if job.scan_result().is_none() {
        return Err("目录扫描尚未完成，无法开始导入".to_string());
    }
    let scanned_anchor = job.anchor();
    if let (Some(scanned), Some(provided)) = (&scanned_anchor, &anchor) {
        if scanned != provided {
            return Err("当前书架位置在预览后发生变化，请重新扫描".to_string());
        }
    }
    let anchor = anchor.or(scanned_anchor);
    let worker = job
        .begin_import()
        .ok_or_else(|| "该目录导入作业当前不可启动或只能启动一次".to_string())?;
    let worker_job = Arc::clone(&job);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _worker = worker;
        let copy = cfg!(target_os = "android") || copy_to_library.unwrap_or(false);
        runner::run_import(&app, worker_job, options, targets, anchor, on_progress, copy)
    })
    .await;
    match result {
        Ok(Ok(result)) => {
            job.set_result(result.clone());
            job.gate().finish();
            Ok(result)
        }
        Ok(Err(message)) => {
            job.gate().finish();
            Err(message)
        }
        Err(error) => {
            job.gate().finish();
            Err(format!("目录导入工作线程失败：{error}"))
        }
    }
}

#[tauri::command]
pub async fn directory_import_dispose(
    app: AppHandle,
    state: State<'_, DirectoryImportState>,
    job_id: String,
) -> Result<(), String> {
    let Some(job) = state.get(&job_id)? else {
        return Ok(());
    };
    job.request_dispose();
    tauri::async_runtime::spawn_blocking(move || {
        job.wait_for_workers();
        job.gate().finish();
        let state = app.state::<DirectoryImportState>();
        let _ = state.remove(&job_id)?;
        Ok(())
    })
    .await
    .map_err(|error| format!("目录清理工作线程失败：{error}"))?
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn directory_scan_requires_a_selected_root() {
        let root = tempfile::tempdir().unwrap();
        let child = root.path().join("not-selected");
        std::fs::create_dir(&child).unwrap();
        let source = |path: &std::path::Path| DirectorySource::Path { path: path.to_str().unwrap().into() };
        let allowed = source(root.path());
        let resolved = DirectorySource::Path { path: directory_path(root.path()).unwrap() };
        assert!(authorize_source(&HashMap::new(), &allowed).is_err());
        let selected = HashMap::from([(allowed.clone(), resolved.clone())]);
        assert!(authorize_source(&selected, &source(&child)).is_err());
        assert_eq!(authorize_source(&selected, &allowed).unwrap(), resolved);
    }
}
