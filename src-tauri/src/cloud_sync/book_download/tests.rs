use super::*;
use crate::cloud_sync::{commands, model};
use crate::portable_state::{
    BookMetadata, LegacyLocator, Locator, PortableBook, PortableStateV3, Progress, ProgressState,
    Register, Stamp, Version,
};

fn gate_connection<R: Runtime>(handle: &AppHandle<R>, connection_id: &str) {
    commands::test_set_connection(
        handle,
        model::ConnectionInfo {
            connection_id: connection_id.into(),
            settings: model::Settings {
                base_url: "https://nas.invalid/dav/".into(),
                remote_root: "test dir".into(),
                username: "test".into(),
            },
            space_id: "00000000-0000-4000-8000-000000000403".into(),
            device_label: "Test".into(),
        },
    );
}

#[test]
fn shard_candidates_requires_marker_and_supported_format() {
    let hash = "a".repeat(64);
    let mut entries = BTreeMap::new();
    assert_eq!(shard_candidates(&hash, &entries), (false, vec![]));

    entries.insert(format!("{hash}.epub"), Some(512));
    assert_eq!(
        shard_candidates(&hash, &entries),
        (false, vec![(format!("{hash}.epub"), "epub".into(), Some(512))])
    );

    entries.insert(format!("{hash}.ok"), Some(128));
    entries.insert(format!("{hash}.exe"), Some(99));
    let (has_marker, candidates) = shard_candidates(&hash, &entries);
    assert!(has_marker);
    assert_eq!(
        candidates,
        vec![(format!("{hash}.epub"), "epub".into(), Some(512))]
    );
}

#[test]
fn marker_validation_checks_format_version_hash_space_and_extension() {
    let hash = "b".repeat(64);
    let space = "00000000-0000-4000-8000-000000000404";
    let valid = serde_json::json!({
        "format": MARKER_FORMAT,
        "version": MARKER_VERSION,
        "sha256": hash,
        "bytes": 1024,
        "extension": "pdf",
        "fileName": "Guide.pdf",
        "uploadedAtMs": 123,
        "spaceId": space,
    });
    let parsed = validate_marker(&serde_json::to_vec(&valid).unwrap(), &hash, space).unwrap();
    assert_eq!(parsed.bytes, 1024);
    assert_eq!(parsed.file_name, "Guide.pdf");

    // Wrong space or wrong hash or zero bytes or unsupported extension are rejected.
    assert!(validate_marker(&serde_json::to_vec(&valid).unwrap(), &hash, "other-space").is_none());
    assert!(validate_marker(&serde_json::to_vec(&valid).unwrap(), &"c".repeat(64), space).is_none());

    let mut zero = valid.clone();
    zero["bytes"] = serde_json::json!(0);
    assert!(validate_marker(&serde_json::to_vec(&zero).unwrap(), &hash, space).is_none());

    let mut bad_ext = valid;
    bad_ext["extension"] = serde_json::json!("exe");
    assert!(validate_marker(&serde_json::to_vec(&bad_ext).unwrap(), &hash, space).is_none());
}

#[test]
fn single_book_incoming_preserves_cloud_progress_and_excludes_other_books() {
    let hash_a = "1".repeat(64);
    let hash_b = "2".repeat(64);
    let dev = "00000000-0000-4000-8000-000000000405";
    let make_book = |title: &str, pct: u64| PortableBook {
        metadata: Register {
            value: BookMetadata {
                title: title.into(),
                creator: "Author".into(),
                language: None,
                file_name: format!("{title}.epub"),
                added_at_ms: 100,
            },
            stamp: Stamp {
                device_id: dev.into(),
                counter: 1,
            },
        },
        progress: ProgressState {
            versions: vec![Version {
                value: Some(Progress {
                    locator: Locator::Legacy(LegacyLocator {
                        locator_version: 0,
                        spine_index: 3,
                        page_hint: 5,
                        anchor_index: None,
                        anchor_ratio: None,
                        anchor_text_offset: None,
                        anchor_text_snippet: None,
                        media_anchor: None,
                    }),
                    progress_pct_hint: pct,
                }),
                updated_at_ms: 500,
                stamp: Stamp {
                    device_id: dev.into(),
                    counter: 2,
                },
                clock: BTreeMap::from([(dev.into(), 2)]),
            }],
        },
        bookmarks: BTreeMap::new(),
        notes: BTreeMap::new(),
        review: None,
    };

    let remote_view = PortableStateV3 {
        schema_version: 10,
        books: BTreeMap::from([
            (hash_a.clone(), make_book("Book A", 42)),
            (hash_b.clone(), make_book("Book B", 88)),
        ]),
        organization: crate::library_organization::empty_organization(),
        preferences: None,
        reading_activity: BTreeMap::new(),
    };
    let local_empty = PortableStateV3 {
        schema_version: 10,
        books: BTreeMap::new(),
        organization: crate::library_organization::empty_organization(),
        preferences: None,
        reading_activity: BTreeMap::new(),
    };
    let inspected = crate::linked_library::ImportedMetadata {
        rich_meta: None,
        title: "Book A".into(),
        creator: "Author".into(),
        language: String::new(),
        spine: vec!["ch1.xhtml".into()],
        cover_zip_path: None,
        cover_mime: String::new(),
    };

    let slice = commit::build_single_book_incoming(
        &hash_a,
        Some(&remote_view),
        &local_empty,
        &BTreeSet::new(),
        "Book A.epub",
        &inspected,
        dev,
    )
    .unwrap();
    assert_eq!(slice.books.len(), 1);
    assert!(slice.books.contains_key(&hash_a));
    assert!(!slice.books.contains_key(&hash_b));
    assert_eq!(
        slice.books[&hash_a].progress.versions[0]
            .value
            .as_ref()
            .unwrap()
            .progress_pct_hint,
        42
    );
}

#[test]
fn download_job_registers_before_preparation_and_background_cancels_it() {
    let app = tauri::test::mock_builder()
        .manage(commands::CloudSyncManager::default())
        .manage(CloudBookDownloadManager::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let handle = app.handle().clone();
    let connection_id = "00000000-0000-4000-8000-000000000402";
    gate_connection(&handle, connection_id);
    let epoch = commands::upload_start_epoch(&handle).unwrap();
    let job_id = "00000000-0000-4000-8000-000000000401";
    let start =
        start_download_job(&handle, job_id.into(), connection_id.into(), 2, epoch).unwrap();
    assert_eq!(
        handle
            .state::<CloudBookDownloadManager>()
            .current()
            .unwrap()
            .job_id,
        job_id
    );

    // Backgrounding invalidates the lifecycle epoch and cancels active downloads.
    commands::test_apply_context(
        &handle,
        model::Activity {
            foreground: false,
            interaction_busy: false,
        },
    )
    .unwrap();
    assert!(start.job.cancel.check().is_err());

    let rejected = start_download_job(
        &handle,
        "00000000-0000-4000-8000-000000000406".into(),
        connection_id.into(),
        1,
        epoch,
    );
    assert!(matches!(rejected, Err(error) if error.code == FailureCode::Cancelled));
    drop(start);
    assert!(handle.state::<CloudBookDownloadManager>().current().is_none());
}

#[test]
fn preview_cancel_cancels_previous_and_active_preview_tokens() {
    let manager = CloudBookDownloadManager::default();
    let first = manager.begin_preview();
    assert!(first.check().is_ok());

    let second = manager.begin_preview();
    assert!(first.check().is_err());
    assert!(second.check().is_ok());

    manager.cancel_preview();
    assert!(second.check().is_err());
}

#[test]
fn binding_stat_present_detects_missing_and_present_managed_files() {
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("linked-library");
    let books_dir = root.join("books");
    std::fs::create_dir_all(&books_dir).unwrap();
    let hash = "d".repeat(64);
    let file_path = books_dir.join("Book.epub");
    std::fs::write(&file_path, b"hello epub").unwrap();

    let mut binding = crate::save_file::LocalBinding::new_managed(&hash, 10, 1);
    binding.managed_file_name = Some("Book.epub".into());
    assert!(commit::binding_stat_present(app.handle(), &binding, &root));

    std::fs::remove_file(&file_path).unwrap();
    assert!(!commit::binding_stat_present(app.handle(), &binding, &root));
}

#[test]
fn library_file_name_caps_long_cjk_titles_within_utf8_byte_budget() {
    let long_cjk = "测试超长中文书名".repeat(25);
    let file_name = crate::linked_library::library_file_name(&format!("{long_cjk}.epub"), &long_cjk);
    assert!(file_name.ends_with(".epub"));
    assert!(file_name.len() <= 190, "byte len was {}", file_name.len());
}
