use super::*;
use super::directory_import::observe_directory_placement;
use crate::library_organization::{effective_folder_id, empty_organization, is_favorite, OrganizationCommand};
use crate::portable_state::{AdoptSelection, WriteIntent};

mod file_import_tests {
    use super::*;

    const HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const A: &str = "00000000-0000-4000-8000-000000000001";

    #[test]
    fn high_organization_version_is_rejected_before_local_write() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let folder = "00000000-0000-4000-8000-0000000000f9";
        let high = serde_json::json!({
            "schemaVersion": 5,
            "folders": {
                folder: {"name": {"value": "未来", "stamp": {"deviceId": A, "counter": 1}}}
            },
            "books": {}
        });
        let high_text = serde_json::to_string(&high).unwrap();
        store.connection.execute(
            "INSERT INTO organization(key, json) VALUES('state', ?1)",
            [&high_text],
        ).unwrap();
        let error = store.apply_organization_command(&OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: "00000000-0000-4000-8000-0000000000f8".into(),
            name: "不应写入".into(),
            parent_id: None,
        }).unwrap_err();
        assert_eq!(error.code, "invalid-data");
        assert!(error.message.contains("版本"));
        assert_eq!(
            store.connection.query_row("SELECT json FROM organization WHERE key='state'", [], |row| row.get::<_, String>(0)).unwrap(),
            high_text
        );
        assert_eq!(store.counter().unwrap(), 0);
    }

    #[test]
    fn legacy_organization_is_upgraded_on_the_next_local_write() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let legacy = serde_json::json!({
            "schemaVersion": 1,
            "folders": {},
            "books": {}
        });
        store.connection.execute(
            "INSERT INTO organization(key, json) VALUES('state', ?1)",
            [serde_json::to_string(&legacy).unwrap()],
        ).unwrap();
        let folder = "00000000-0000-4000-8000-0000000000f7";
        let updated = store.apply_organization_command(&OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: folder.into(),
            name: "根".into(),
            parent_id: None,
        }).unwrap();
        assert_eq!(updated.schema_version, 4);
        assert_eq!(updated.folders[folder].parent_id.as_ref().unwrap().value, None);
        let stored: LibraryOrganization = serde_json::from_str(
            &store.connection.query_row("SELECT json FROM organization WHERE key='state'", [], |row| row.get::<_, String>(0)).unwrap()
        ).unwrap();
        assert_eq!(stored.schema_version, 4);
        assert_eq!(stored.folders[folder].parent_id.as_ref().unwrap().value, None);
    }

    #[test]
    fn c5_delete_purges_all_data_and_reimport_is_fresh() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(include_str!("../testdata/local-schema-v1.sql")).unwrap();
        let mut store = PortableStore::from_connection(connection).unwrap();
        let hash = "c".repeat(64);
        let mut fresh = store.snapshot().unwrap();
        let book = fresh.books.get_mut(&hash).unwrap();
        book.progress.versions.clear();
        book.bookmarks.clear();
        book.notes.clear();
        fresh.organization = empty_organization();
        let (read, _) = store.read(&hash).unwrap();
        store.hide_linked_record(&hash).unwrap();
        for table in ["book_meta", "progress", "annotations", "device_bindings"] {
            assert_eq!(store.connection.query_row(&format!("SELECT count(*) FROM {table} WHERE hash=?1"), [&hash], |r| r.get::<_, i64>(0)).unwrap(), 0);
        }
        assert!(store.local_visible_hashes().unwrap().is_empty());
        assert!(store.local_is_new_hashes().unwrap().is_empty());
        let state = store.snapshot().unwrap();
        assert!(state.organization.books.is_empty());
        assert_eq!(state.organization.folders.len(), 1);
        assert!(store.adopt(&read, EntityRef::Progress { book_hash:hash.clone() }, AdoptSelection::Empty).is_err());
        store.merge_validated_import(fresh, vec![(hash.clone(), "{}".into())], false).unwrap();
        let state = store.snapshot().unwrap();
        assert!(state.books[&hash].progress.versions.is_empty());
        assert!(state.books[&hash].notes.is_empty());
        assert!(state.books[&hash].bookmarks.is_empty());
        assert!(!is_favorite(&state.organization, &hash));
        assert!(effective_folder_id(&state.organization, &hash).is_none());
        assert_eq!(store.local_is_new_hashes().unwrap(), vec![hash]);
    }

    fn state_at(counter: u64) -> PortableStateV3 {
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 3,
            "books": {
                HASH: {
                    "metadata": {
                        "value": {
                            "title": "书",
                            "creator": "作者",
                            "fileName": "book.epub",
                            "addedAtMs": 1000
                        },
                        "stamp": { "deviceId": A, "counter": 1 }
                    },
                    "progress": {
                        "versions": [{
                            "stamp": { "deviceId": A, "counter": counter },
                            "clock": { A: counter },
                            "value": {
                                "locator": {
                                    "locatorVersion": 1,
                                    "chapterPath": "Text/chapter.xhtml",
                                    "spineIndexHint": 0,
                                    "target": { "kind": "chapter-start" }
                                },
                                "progressPctHint": 10
                            },
                            "updatedAtMs": 1000 + counter
                        }]
                    },
                    "bookmarks": {},
                    "notes": {}
                }
            },
            "organization": { "schemaVersion": 1, "folders": {}, "books": {} }
        }))
        .unwrap()
    }

    #[test]
    fn shelf_placements_survive_sqlite_and_strict_portable_wire_until_book_removal() {
        use crate::library_organization::CustomShelfKind;
        use crate::portable_state::parse_portable_state_value;

        let mut store = PortableStore::open_in_memory().unwrap();
        store.merge_validated_state(state_at(2), false, None).unwrap();
        let shelf_id = "00000000-0000-4000-8000-000000000020";
        let folder_id = "00000000-0000-4000-8000-000000000021";
        store.apply_organization_command(&OrganizationCommand::UpsertCustomShelf {
            shelf_id: shelf_id.into(),
            name: "Shelf".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: Some(vec![HASH.into()]),
            created_at_ms: None,
        }).unwrap();
        store.apply_organization_command(&OrganizationCommand::CreateFolder {
            shelf_id: Some(shelf_id.into()),
            folder_id: folder_id.into(),
            parent_id: None,
            name: "Folder".into(),
        }).unwrap();
        let saved = store.apply_organization_command(&OrganizationCommand::MoveBooks {
            shelf_id: Some(shelf_id.into()),
            folder_id: Some(folder_id.into()),
            content_hashes: vec![HASH.into()],
        }).unwrap();
        let snapshot = store.snapshot().unwrap();
        assert_eq!(snapshot.organization, saved);
        assert!(saved.books.is_empty());
        let shelf = &saved.shelves[shelf_id];
        assert!(shelf.books[HASH].value);
        assert_eq!(shelf.book_folders[HASH].value.as_deref(), Some(folder_id));
        let wire = serde_json::to_value(&snapshot).unwrap();
        let decoded = parse_portable_state_value(wire.clone()).unwrap();
        assert_eq!(decoded, snapshot);
        // LAN commits the borrowed payload with the newly published binding.
        let mut receiver = PortableStore::open_in_memory().unwrap();
        receiver.merge_validated_import_ref(&decoded, vec![(HASH.into(), "{}".into())], false).unwrap();
        assert_eq!(receiver.snapshot().unwrap().organization, saved);
        for path in [
            format!("folders/{folder_id}"),
            format!("folders/{folder_id}/parentId/stamp"),
            format!("bookFolders/{HASH}"),
            format!("bookFolders/{HASH}/stamp"),
        ] {
            let mut invalid = wire.clone();
            let path = format!("/organization/shelves/{shelf_id}/{path}");
            invalid.pointer_mut(&path).unwrap()["unknown"] = serde_json::json!(true);
            assert!(parse_portable_state_value(invalid).is_err(), "accepted {path}");
        }
        store.hide_linked_record(HASH).unwrap();
        let after = store.snapshot().unwrap();
        let remaining = &after.organization.shelves[shelf_id];
        assert!(remaining.books.is_empty());
        assert!(remaining.book_folders.is_empty());
        assert_eq!(remaining.folders, shelf.folders);
    }

    #[test]
    fn c6_whole_book_filter_and_bound_missing_source() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let incoming = state_at(2);
        let skipped = store.merge_local_import_ref(&incoming, vec![], &BTreeSet::new(), false).unwrap();
        assert!(skipped.state.books.is_empty());
        assert!(store.reserve_stamps(1).unwrap().counter > 2);
        assert_eq!(skipped.skipped_books[0].reason, "not-local");
        assert!(store.local_visible_hashes().unwrap().is_empty());
        // A successful EPUB publication gives its binding in this same commit.
        let accepted = store.merge_local_import_ref(&incoming, vec![(HASH.into(), "{\"sourcePath\":\"/missing.epub\"}".into())], &BTreeSet::new(), false).unwrap();
        assert_eq!(accepted.imported_books, vec![HASH]);
        assert!(accepted.skipped_books.is_empty());
        // Missing historical flags do not turn a bound book into a new book.
        store.set_local_visible(HASH, false).unwrap();
        store.set_local_is_new(HASH, false).unwrap();
        // Eligibility does not stat that path, and new progress is accepted.
        let accepted = store.merge_local_import_ref(&state_at(3), vec![], &BTreeSet::new(), false).unwrap();
        assert_eq!(accepted.state.books[HASH].progress.versions[0].stamp.counter, 3);
        assert!(store.local_is_new_hashes().unwrap().is_empty());
        let before = store.snapshot().unwrap();
        let failed = store.merge_local_import_ref(&state_at(4), vec![], &BTreeSet::from([HASH.into()]), false).unwrap();
        assert_eq!(failed.skipped_books[0].reason, "attachment-import-failed");
        assert_eq!(failed.state, before);
    }

    #[test]
    fn offline_page_turns_do_not_outweigh_newer_organization_changes() {
        let folder = "00000000-0000-4000-8000-000000000020";
        let mut reader = PortableStore::open_in_memory().unwrap();
        reader.merge_validated_state(state_at(2), false, None).unwrap();
        reader.apply_organization_command(&OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: folder.into(), name: "Original".into(), parent_id: None,
        }).unwrap();
        let mut other = PortableStore::open_in_memory().unwrap();
        other.merge_validated_state(reader.snapshot().unwrap(), false, None).unwrap();
        let (read, book) = reader.read(HASH).unwrap();
        let original = &book.unwrap().progress.versions[0];
        let mut basis = reader.adopt(&read, EntityRef::Progress { book_hash: HASH.into() },
            AdoptSelection::Chosen { stamp: original.stamp.clone() }).unwrap();
        for page in 1..=100 {
            let mut progress = original.value.clone().unwrap();
            progress.progress_pct_hint = page;
            basis = reader.write_progress(&basis, WriteIntent::Auto, Some(progress), page).unwrap().next_basis_id;
        }
        let rename = |store: &mut PortableStore, name: &str| store.apply_organization_command(
            &OrganizationCommand::RenameFolder { shelf_id: None, folder_id: folder.into(), name: name.into() },
        ).unwrap();
        rename(&mut reader, "Offline edit");
        rename(&mut other, "Earlier edit");
        let newer = rename(&mut other, "Newer edit");
        assert_eq!(newer.folders[folder].name.stamp.counter, 3);
        assert!(reader.counter().unwrap() > 100);
        let merged = crate::portable_state::merge_portable_states(&reader.snapshot().unwrap(), &other.snapshot().unwrap()).unwrap();
        assert_eq!(merged.organization.folders[folder].name.value, "Newer edit");
    }

    #[test]
    fn merge_options_apply_only_explicit_preferences_and_record_migration() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let mut incoming = state_at(2);
        incoming.preferences = Some(serde_json::from_value(serde_json::json!({"theme":"sepia", "fontSizePx":20})).unwrap());
        assert!(store.merge_validated_state(incoming.clone(), false, None).unwrap().preferences.is_none());
        assert!(!store.migration_completed().unwrap());
        store.merge_validated_state(incoming.clone(), true, Some("shelf-store-v1")).unwrap();
        assert!(store.migration_completed().unwrap());
        assert_eq!(migration_marker(&store.connection).unwrap().unwrap().mark.as_deref(), Some("shelf-store-v1"));
        incoming.preferences = Some(serde_json::from_value(serde_json::json!({"theme":"dark"})).unwrap());
        let applied = store.merge_validated_state(incoming, true, None).unwrap().preferences.unwrap();
        assert_eq!(applied.theme, Some(dto::Theme::Dark));
        assert_eq!(applied.font_size_px, Some(20.0));
    }

    #[test]
    fn c6_folders_only_follow_winning_retained_placements() {
        let folder = "00000000-0000-4000-8000-000000000010";
        let unused = "00000000-0000-4000-8000-000000000011";
        let mut incoming = state_at(2);
        incoming.organization = serde_json::from_value(serde_json::json!({
            "schemaVersion":1,
            "folders": {
                folder:{"name":{"value":"used","stamp":{"deviceId":A,"counter":2}}},
                unused:{"name":{"value":"unused","stamp":{"deviceId":A,"counter":2}}}
            },
            "books":{HASH:{"favorite":{"value":true,"stamp":{"deviceId":A,"counter":2}},"folderId":{"value":folder,"stamp":{"deviceId":A,"counter":2}}}}
        })).unwrap();
        let mut store = PortableStore::open_in_memory().unwrap();
        let skipped = store.merge_local_import_ref(&incoming, vec![], &BTreeSet::new(), false).unwrap();
        assert!(!skipped.state.organization.folders.contains_key(folder));
        assert!(skipped.state.organization.folders.contains_key(unused));
        assert!(skipped.state.organization.books.is_empty());
        let accepted = store.merge_local_import_ref(&incoming, vec![(HASH.into(), "{}".into())], &BTreeSet::new(), false).unwrap();
        assert_eq!(accepted.state.organization.folders.len(), 2);
        assert!(is_favorite(&accepted.state.organization, HASH));
        // Local newer removal wins; an incoming stale placement cannot create a folder.
        let mut local = accepted.state;
        // Use a fresh receiver for the losing placement case below: an already
        // imported empty folder should never be removed by a stale placement.
        local.organization.folders.remove(unused);
        let mut store = PortableStore::open_in_memory().unwrap();
        store.save_binding_raw(HASH, "{}").unwrap();
        local.organization.books.get_mut(HASH).unwrap().folder_id.as_mut().unwrap().value = None;
        local.organization.books.get_mut(HASH).unwrap().folder_id.as_mut().unwrap().stamp.counter = 9;
        store.merge_validated_state(local, false, None).unwrap();
        incoming.organization.books.get_mut(HASH).unwrap().folder_id.as_mut().unwrap().value = Some(unused.into());
        incoming.organization.folders.get_mut(folder).unwrap().name.value = "renamed".into();
        incoming.organization.folders.get_mut(folder).unwrap().name.stamp.counter = 10;
        incoming.organization.folders.get_mut(folder).unwrap().deleted = Some(OrganizationStamp { device_id:A.into(), counter:11 });
        let merged = store.merge_local_import_ref(&incoming, vec![], &BTreeSet::new(), false).unwrap();
        assert!(!merged.state.organization.folders.contains_key(unused));
        assert_eq!(merged.state.organization.folders[folder].name.value, "renamed");
        assert!(merged.state.organization.folders[folder].deleted.is_some());
    }

    #[test]
    fn c6_import_keeps_accepted_and_empty_folder_hierarchies() {
        let parent = "00000000-0000-4000-8000-000000000020";
        let child = "00000000-0000-4000-8000-000000000021";
        let unrelated = "00000000-0000-4000-8000-000000000022";
        let empty_child = "00000000-0000-4000-8000-000000000023";
        let mut incoming = state_at(2);
        incoming.organization = serde_json::from_value(serde_json::json!({
            "schemaVersion":2,
            "folders":{
                parent:{"name":{"value":"父","stamp":{"deviceId":A,"counter":2}},"parentId":{"value":null,"stamp":{"deviceId":A,"counter":2}}},
                child:{"name":{"value":"子","stamp":{"deviceId":A,"counter":2}},"parentId":{"value":parent,"stamp":{"deviceId":A,"counter":2}}},
                unrelated:{"name":{"value":"旁支","stamp":{"deviceId":A,"counter":2}}},
                empty_child:{"name":{"value":"空子文件夹","stamp":{"deviceId":A,"counter":3}},"parentId":{"value":unrelated,"stamp":{"deviceId":A,"counter":3}}}
            },
            "books":{HASH:{"folderId":{"value":child,"stamp":{"deviceId":A,"counter":2}}}}
        })).unwrap();
        let mut store = PortableStore::open_in_memory().unwrap();
        let skipped = store.merge_local_import_ref(&incoming, vec![], &BTreeSet::new(), false).unwrap();
        assert_eq!(skipped.state.organization.folders.keys().map(String::as_str).collect::<Vec<_>>(), [unrelated, empty_child]);
        assert_eq!(skipped.state.organization.folders[empty_child].parent_id.as_ref().unwrap().value.as_deref(), Some(unrelated));
        let accepted = store.merge_local_import_ref(&incoming, vec![(HASH.into(), "{}".into())], &BTreeSet::new(), false).unwrap();
        assert_eq!(accepted.state.organization.folders.len(), 4);
        assert!(accepted.state.organization.folders.contains_key(parent));
        assert!(accepted.state.organization.folders.contains_key(child));
        assert!(accepted.state.organization.folders.contains_key(unrelated));
        assert_eq!(
            accepted.state.organization.folders[child].parent_id.as_ref().unwrap().value.as_deref(),
            Some(parent)
        );
    }

    #[test]
    fn file_import_uses_current_state_and_binding_failure_rolls_back_all_markers() {
        let mut store = PortableStore::open_in_memory().unwrap();
        store
            .merge_validated_import(state_at(1), vec![(HASH.into(), "{}".into())], false)
            .unwrap();
        store
            .merge_validated_import(state_at(2), Vec::new(), false)
            .unwrap();
        let before = store.snapshot().unwrap();
        let visible_before = store.local_visible_hashes().unwrap();
        let is_new_before = store.local_is_new_hashes().unwrap();
        let counter_before = store.counter().unwrap();

        // Re-importing the older package must not move progress backwards.
        store
            .merge_validated_import(state_at(1), Vec::new(), false)
            .unwrap();
        let preserved = store.snapshot().unwrap();
        let versions = &preserved.books[HASH].progress.versions;
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].stamp.device_id, A);
        assert_eq!(versions[0].stamp.counter, 2);

        store
            .connection
            .execute_batch(
                "CREATE TRIGGER fail_binding
                 BEFORE INSERT ON device_bindings
                 BEGIN
                     SELECT RAISE(ABORT, 'forced binding failure');
                 END;",
            )
            .unwrap();
        let incoming = state_at(3);
        let binding = serde_json::json!({
            "contentHash": HASH,
            "storageKind": "managed",
            "fileSize": 10,
            "sourceMtimeNs": 1,
            "coverMime": "image/jpeg",
            "lastVerifiedAtMs": 1
        })
        .to_string();
        let error = store
            .merge_validated_import(incoming, vec![(HASH.to_string(), binding)], false)
            .unwrap_err();
        assert_eq!(error.code, "storage-error");

        let after = store.snapshot().unwrap();
        assert_eq!(after, before);
        assert_eq!(store.local_visible_hashes().unwrap(), visible_before);
        assert_eq!(store.local_is_new_hashes().unwrap(), is_new_before);
        assert_eq!(store.counter().unwrap(), counter_before);
        assert_eq!(store.binding_raw(HASH).unwrap().as_deref(), Some("{}"));
    }
}

mod grouping_tests {
    use super::*;

    #[test]
    fn store_merged_books_preserves_revisions_including_colon_annotation_ids() {
        let imported_hash = "a".repeat(64);
        let other_hash = "b".repeat(64);
        let store = PortableStore::open_in_memory().unwrap();
        let stamp = Stamp {
            device_id: "00000000-0000-4000-8000-000000000001".to_string(),
            counter: 1,
        };
        let clock = BTreeMap::from([(stamp.device_id.clone(), 1)]);
        let locator = dto::Locator::Modern(dto::ModernLocator {
            locator_version: 1,
            chapter_path: "Text/ch1.xhtml".to_string(),
            spine_index_hint: 0,
            target: dto::LocatorTarget::ChapterStart,
        });
        let bookmark = Annotation {
            versions: vec![Version {
                stamp: stamp.clone(),
                clock,
                value: BookmarkValue {
                    locator,
                    text: "bm".to_string(),
                    created_at_ms: 1,
                },
                updated_at_ms: 1,
            }],
            deleted: None,
        };
        let book = PortableBook {
            metadata: Register {
                value: BookMetadata {
                    title: "T".to_string(),
                    creator: String::new(),
                    language: None,
                    file_name: "book.epub".to_string(),
                    added_at_ms: 1,
                },
                stamp,
            },
            progress: ProgressState::default(),
            bookmarks: BTreeMap::from([("id:with:colons".to_string(), bookmark)]),
            notes: BTreeMap::new(),
            review: None,
        };
        let initial_revisions = BTreeMap::from([
            ("progress".to_string(), 7_u64),
            ("bookmark:id:with:colons".to_string(), 8_u64),
        ]);
        store_book_shape(&store.connection, &imported_hash, &book, &initial_revisions).unwrap();
        store_book_shape(&store.connection, &other_hash, &book, &initial_revisions).unwrap();

        let books = BTreeMap::from([(imported_hash.clone(), book)]);
        let imported: BTreeSet<String> = std::iter::once(imported_hash.clone()).collect();
        store_merged_books(&store.connection, &books, &imported).unwrap();

        let snapshot = load_read_snapshot(&store.connection, &imported_hash).unwrap();
        assert_eq!(snapshot.revisions.get("progress"), Some(&7));
        assert_eq!(snapshot.revisions.get("bookmark:id:with:colons"), Some(&8));
    }
}

mod runtime_handle_tests {
    use super::*;

    const HASH: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

    #[test]
    fn opaque_handles_are_generation_scoped() {
        let mut first = PortableStore::open_in_memory().unwrap();
        let mut replacement = PortableStore::open_in_memory().unwrap();
        let (first_read, _) = first.read(HASH).unwrap();
        let (replacement_read, _) = replacement.read(HASH).unwrap();

        assert_ne!(first_read, replacement_read);
        assert!(first_read.starts_with(first.runtime_generation()));
        assert!(replacement_read.starts_with(replacement.runtime_generation()));

        // A late handle from the replaced store cannot address the new store.
        let error = replacement
            .adopt(
                &first_read,
                EntityRef::Progress { book_hash: HASH.to_string() },
                AdoptSelection::Empty,
            )
            .unwrap_err();
        assert_eq!(error.code, "stale-basis");
    }
}

mod directory_import_batch_tests {
    use super::*;

    const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const HASH_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const FOLDER_F: &str = "00000000-0000-4000-8000-0000000000f0";
    const FOLDER_G: &str = "00000000-0000-4000-8000-0000000000f1";
    const FOLDER_X: &str = "00000000-0000-4000-8000-0000000000f2";
    const DEVICE: &str = "0a0a0a0a-0000-4000-8000-00000000000a";

    fn create_folder(store: &mut PortableStore, folder_id: &str, parent_id: Option<&str>) {
        store
            .apply_organization_command(&OrganizationCommand::CreateFolder {
                shelf_id: None,
                folder_id: folder_id.into(),
                name: format!("夹{folder_id}"),
                parent_id: parent_id.map(str::to_string),
            })
            .unwrap();
    }

    fn known_book(store: &PortableStore, hash: &str) {
        store
            .connection
            .execute(
                "INSERT INTO book_meta(hash, json) VALUES(?1, '{}')",
                params![hash],
            )
            .unwrap();
    }

    fn observe(store: &PortableStore, hash: &str) -> DirectoryPlacementSnapshot {
        let state = load_organization(&store.connection).unwrap();
        let is_existing_book = book_meta_exists(&store.connection, hash).unwrap();
        observe_directory_placement(&state, hash, is_existing_book)
    }

    fn request(
        hash: &str,
        target: Option<&str>,
        observed: DirectoryPlacementSnapshot,
        existing: bool,
    ) -> DirectoryPlacementRequest {
        DirectoryPlacementRequest {
            content_hash: hash.to_string(),
            target_folder_id: target.map(str::to_string),
            is_existing_book: existing,
            observed,
        }
    }

    #[test]
    fn creates_folder_only_for_first_real_move_then_reuses_binding() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        store
            .connection
            .execute(
                "INSERT INTO local_meta(key, json) VALUES('installationId', ?1)",
                params![format!("\"{DEVICE}\"")],
            )
            .unwrap();

        let observed = observe(&store, HASH_A);
        let outcome = store
            .apply_directory_import_batch(
                &[DirectoryFolderCreate {
                    folder_id: FOLDER_F.to_string(),
                    name: "科幻".to_string(),
                    parent_id: None,
                }],
                &[request(HASH_A, Some(FOLDER_F), observed, false)],
                &[DirectoryBindingWrite {
                    directory_key: "[\"root\",[\"科幻\"]]".to_string(),
                    folder_id: FOLDER_F.to_string(),
                }],
                &[],
                |_request, current, target_alive| {
                    if !target_alive {
                        DirectoryPlacementDecision::TargetDeleted
                    } else if current.effective_folder_id.as_deref() == Some(FOLDER_F) {
                        DirectoryPlacementDecision::Keep
                    } else {
                        DirectoryPlacementDecision::Move
                    }
                },
            )
            .unwrap();
        assert_eq!(outcome.created_folders, 1);
        assert_eq!(outcome.bindings_written, 1);
        assert_eq!(
            outcome.placements[0].decision,
            DirectoryPlacementDecision::Move
        );
        assert_eq!(
            store.directory_bindings().unwrap().get("[\"root\",[\"科幻\"]]"),
            Some(&FOLDER_F.to_string())
        );
        let state = load_organization(&store.connection).unwrap();
        assert_eq!(effective_folder_id(&state, HASH_A), Some(FOLDER_F));

        // A second observation sees the newly written placement; re-applying the
        // same mapping is a no-op and does not create a duplicate folder.
        let observed = observe(&store, HASH_A);
        let outcome = store
            .apply_directory_import_batch(
                &[],
                &[request(HASH_A, Some(FOLDER_F), observed, true)],
                &[],
                &[],
                |_request, current, target_alive| {
                    if !target_alive {
                        DirectoryPlacementDecision::TargetDeleted
                    } else if current.effective_folder_id.as_deref() == Some(FOLDER_F) {
                        DirectoryPlacementDecision::Keep
                    } else {
                        DirectoryPlacementDecision::Move
                    }
                },
            )
            .unwrap();
        assert_eq!(outcome.created_folders, 0);
        assert_eq!(
            outcome.placements[0].decision,
            DirectoryPlacementDecision::Keep
        );
    }

    #[test]
    fn stale_observed_stamp_is_rejected_without_overwriting_user_change() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        known_book(&store, HASH_B);
        store
            .connection
            .execute(
                "INSERT INTO local_meta(key, json) VALUES('installationId', ?1)",
                params![format!("\"{DEVICE}\"")],
            )
            .unwrap();

        let old = request(HASH_A, Some(FOLDER_F), observe(&store, HASH_A), false);
        store
            .apply_directory_import_batch(
                &[DirectoryFolderCreate {
                    folder_id: FOLDER_F.to_string(),
                    name: "科幻".to_string(),
                    parent_id: None,
                }],
                &[old],
                &[],
                &[],
                |_request, _current, _alive| DirectoryPlacementDecision::Move,
            )
            .unwrap();

        // User moves the book elsewhere between observation and the second batch.
        let observed = observe(&store, HASH_A);
        store
            .apply_directory_import_batch(
                &[DirectoryFolderCreate {
                    folder_id: FOLDER_G.to_string(),
                    name: "历史".to_string(),
                    parent_id: None,
                }],
                &[request(HASH_A, Some(FOLDER_G), observed.clone(), true)],
                &[],
                &[],
                |_request, _current, _alive| DirectoryPlacementDecision::Move,
            )
            .unwrap();

        // The second batch still carries the pre-move snapshot.  The transaction
        // must not replay the old move.
        let stale = request(HASH_A, Some(FOLDER_F), observed, true);
        let outcome = store
            .apply_directory_import_batch(
                &[],
                &[stale],
                &[],
                &[],
                |request, current, _alive| {
                    if request.observed == *current {
                        DirectoryPlacementDecision::Move
                    } else {
                        DirectoryPlacementDecision::PlacementChanged
                    }
                },
            )
            .unwrap();
        assert_eq!(
            outcome.placements[0].decision,
            DirectoryPlacementDecision::PlacementChanged
        );
        let state = load_organization(&store.connection).unwrap();
        assert_eq!(effective_folder_id(&state, HASH_A), Some(FOLDER_G));
    }

    #[test]
    fn ancestor_creates_are_topological_even_when_child_is_listed_first() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        let observed = observe(&store, HASH_A);
        let child = DirectoryFolderCreate {
            folder_id: FOLDER_G.to_string(),
            name: "子".to_string(),
            parent_id: Some(FOLDER_F.to_string()),
        };
        let root = DirectoryFolderCreate {
            folder_id: FOLDER_F.to_string(),
            name: "父".to_string(),
            parent_id: None,
        };
        let outcome = store.apply_directory_import_batch(
            &[child, root],
            &[request(HASH_A, Some(FOLDER_G), observed, false)],
            &[
                DirectoryBindingWrite {
                    directory_key: "root-group".into(),
                    folder_id: FOLDER_F.into(),
                },
                DirectoryBindingWrite {
                    directory_key: "child-group".into(),
                    folder_id: FOLDER_G.into(),
                },
            ],
            &[],
            |_request, _current, _alive| DirectoryPlacementDecision::Move,
        ).unwrap();
        assert_eq!(outcome.created_folders, 2);
        let state = load_organization(&store.connection).unwrap();
        assert_eq!(state.folders[FOLDER_G].parent_id.as_ref().unwrap().value.as_deref(), Some(FOLDER_F));
        assert_eq!(effective_folder_id(&state, HASH_A), Some(FOLDER_G));
        let bindings = store.directory_bindings().unwrap();
        assert_eq!(bindings["root-group"], FOLDER_F);
        assert_eq!(bindings["child-group"], FOLDER_G);
    }

    #[test]
    fn missing_parent_rejects_before_creating_any_folder() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        let observed = observe(&store, HASH_A);
        let error = store.apply_directory_import_batch(
            &[DirectoryFolderCreate {
                folder_id: FOLDER_G.to_string(),
                name: "子".to_string(),
                parent_id: Some(FOLDER_F.to_string()),
            }],
            &[request(HASH_A, Some(FOLDER_G), observed, false)],
            &[],
            &[],
            |_request, _current, _alive| DirectoryPlacementDecision::Move,
        ).unwrap_err();
        assert_eq!(error.code, "invalid-entity");
        let state = load_organization(&store.connection).unwrap();
        assert!(state.folders.is_empty());
    }

    #[test]
    fn moved_target_rejects_batch_before_moves_or_bindings() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        create_folder(&mut store, FOLDER_F, None);
        create_folder(&mut store, FOLDER_G, None);
        create_folder(&mut store, FOLDER_X, Some(FOLDER_F));
        let expected = store
            .directory_target_snapshots_for(&[FOLDER_X.to_string()])
            .unwrap()[FOLDER_X]
            .clone();
        // Same depth, different parent: only the parent observation can catch it.
        store
            .apply_organization_command(&OrganizationCommand::MoveFolder {
                shelf_id: None,
                folder_id: FOLDER_X.into(),
                parent_id: Some(FOLDER_G.into()),
            })
            .unwrap();
        let observed = observe(&store, HASH_A);
        let error = store
            .apply_directory_import_batch(
                &[],
                &[request(HASH_A, Some(FOLDER_X), observed, false)],
                &[DirectoryBindingWrite {
                    directory_key: "old-source".into(),
                    folder_id: FOLDER_X.into(),
                }],
                &[expected],
                |_request, _current, _alive| DirectoryPlacementDecision::Move,
            )
            .unwrap_err();
        assert_eq!(error.code, "invalid-data");
        let state = load_organization(&store.connection).unwrap();
        assert_eq!(effective_folder_id(&state, HASH_A), None);
        assert!(store.directory_bindings().unwrap().is_empty());
    }

    #[test]
    fn moved_anchor_rejects_batch_before_moving_books() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        create_folder(&mut store, FOLDER_X, None);
        create_folder(&mut store, FOLDER_G, None);
        create_folder(&mut store, FOLDER_F, Some(FOLDER_X));
        let expected = store
            .directory_target_snapshots_for(&[FOLDER_F.to_string()])
            .unwrap()[FOLDER_F]
            .clone();
        assert_eq!(expected.depth, 2);
        // Same depth, different parent.
        store
            .apply_organization_command(&OrganizationCommand::MoveFolder {
                shelf_id: None,
                folder_id: FOLDER_F.into(),
                parent_id: Some(FOLDER_G.into()),
            })
            .unwrap();
        let error = store
            .apply_directory_import_batch(
                &[],
                &[request(HASH_A, Some(FOLDER_F), observe(&store, HASH_A), false)],
                &[],
                &[expected],
                |_request, _current, _alive| DirectoryPlacementDecision::Move,
            )
            .unwrap_err();
        assert_eq!(error.code, "invalid-data");
        let state = load_organization(&store.connection).unwrap();
        assert_eq!(effective_folder_id(&state, HASH_A), None);
    }

    #[test]
    fn dissolved_parent_rejects_batch_without_creating_child_or_binding() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        create_folder(&mut store, FOLDER_F, None);
        let expected = store
            .directory_target_snapshots_for(&[FOLDER_F.to_string()])
            .unwrap()[FOLDER_F]
            .clone();
        store
            .apply_organization_command(&OrganizationCommand::DeleteFolder {
                shelf_id: None,
                folder_id: FOLDER_F.into(),
            })
            .unwrap();
        let error = store
            .apply_directory_import_batch(
                &[DirectoryFolderCreate {
                    folder_id: FOLDER_G.into(),
                    name: "子".into(),
                    parent_id: Some(FOLDER_F.into()),
                }],
                &[request(HASH_A, Some(FOLDER_G), observe(&store, HASH_A), false)],
                &[DirectoryBindingWrite {
                    directory_key: "old-parent".into(),
                    folder_id: FOLDER_G.into(),
                }],
                &[expected],
                |_request, _current, _alive| DirectoryPlacementDecision::Move,
            )
            .unwrap_err();
        assert_eq!(error.code, "invalid-data");
        let state = load_organization(&store.connection).unwrap();
        assert!(!state.folders.contains_key(FOLDER_G));
        assert!(store.directory_bindings().unwrap().is_empty());
    }

    #[test]
    fn directory_target_guard_keeps_created_chain_across_batches() {
        for change in ["unchanged", "moved", "dissolved"] {
            let mut store = PortableStore::open_in_memory().unwrap();
            known_book(&store, HASH_A);
            known_book(&store, HASH_B);
            create_folder(&mut store, FOLDER_X, None);
            // Neither target existed during the directory scan.
            let creates = [
                DirectoryFolderCreate {
                    folder_id: FOLDER_F.into(),
                    name: "父".into(),
                    parent_id: None,
                },
                DirectoryFolderCreate {
                    folder_id: FOLDER_G.into(),
                    name: "子".into(),
                    parent_id: Some(FOLDER_F.into()),
                },
            ];
            let first = store
                .apply_directory_import_batch(
                    &creates,
                    &[request(
                        HASH_A,
                        Some(FOLDER_G),
                        observe(&store, HASH_A),
                        false,
                    )],
                    &[DirectoryBindingWrite {
                        directory_key: "first-batch".into(),
                        folder_id: FOLDER_G.into(),
                    }],
                    &[],
                    |_, _, _| DirectoryPlacementDecision::Move,
                )
                .unwrap();
            assert_eq!(first.created_target_snapshots.len(), 2);
            assert_eq!(
                first
                    .created_target_snapshots
                    .iter()
                    .find(|s| s.folder_id == FOLDER_G)
                    .unwrap()
                    .ancestor_ids,
                vec![FOLDER_F]
            );
            match change {
                "moved" => {
                    store
                        .apply_organization_command(&OrganizationCommand::MoveFolder {
                            shelf_id: None,
                            folder_id: FOLDER_F.into(),
                            parent_id: Some(FOLDER_X.into()),
                        })
                        .unwrap();
                }
                "dissolved" => {
                    store
                        .apply_organization_command(&OrganizationCommand::DeleteFolder {
                            shelf_id: None,
                            folder_id: FOLDER_F.into(),
                        })
                        .unwrap();
                }
                _ => {}
            }
            let before = load_organization(&store.connection).unwrap();
            let bindings_before = store.directory_bindings().unwrap();
            let counter_before = store.counter().unwrap();
            let second = store.apply_directory_import_batch(
                &creates,
                &[request(
                    HASH_B,
                    Some(FOLDER_G),
                    observe(&store, HASH_B),
                    false,
                )],
                &[DirectoryBindingWrite {
                    directory_key: "second-batch".into(),
                    folder_id: FOLDER_G.into(),
                }],
                &first.created_target_snapshots,
                |_, _, _| DirectoryPlacementDecision::Move,
            );
            if change == "unchanged" {
                let second = second.unwrap();
                assert_eq!(second.created_folders, 0);
                assert!(second.created_target_snapshots.is_empty());
                assert_eq!(
                    effective_folder_id(&load_organization(&store.connection).unwrap(), HASH_B),
                    Some(FOLDER_G)
                );
            } else {
                assert_eq!(second.unwrap_err().code, "invalid-data", "{change}");
                // Reject only this batch; retain the first batch and the user's change.
                assert_eq!(load_organization(&store.connection).unwrap(), before);
                assert_eq!(store.directory_bindings().unwrap(), bindings_before);
                assert_eq!(store.counter().unwrap(), counter_before);
            }
            assert!(book_meta_exists(&store.connection, HASH_A).unwrap());
            assert!(book_meta_exists(&store.connection, HASH_B).unwrap());
        }
    }

    #[test]
    fn directory_target_guard_detects_same_depth_ancestor_move() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        create_folder(&mut store, FOLDER_F, None);
        create_folder(&mut store, FOLDER_G, None);
        create_folder(&mut store, FOLDER_X, Some(FOLDER_F));
        let target = "00000000-0000-4000-8000-0000000000f3";
        create_folder(&mut store, target, Some(FOLDER_X));
        let expected = store
            .directory_target_snapshots_for(&[target.into()])
            .unwrap()[target]
            .clone();
        store
            .apply_organization_command(&OrganizationCommand::MoveFolder {
                shelf_id: None,
                folder_id: FOLDER_X.into(),
                parent_id: Some(FOLDER_G.into()),
            })
            .unwrap();
        let current = store
            .directory_target_snapshots_for(&[target.into()])
            .unwrap()[target]
            .clone();
        assert_eq!(current.depth, expected.depth);
        assert_eq!(current.effective_parent_id, expected.effective_parent_id);
        assert_ne!(current.ancestor_ids, expected.ancestor_ids);
        let before = load_organization(&store.connection).unwrap();
        let error = store
            .apply_directory_import_batch(
                &[],
                &[request(
                    HASH_A,
                    Some(target),
                    observe(&store, HASH_A),
                    false,
                )],
                &[DirectoryBindingWrite {
                    directory_key: "stale-path".into(),
                    folder_id: target.into(),
                }],
                &[expected],
                |_, _, _| DirectoryPlacementDecision::Move,
            )
            .unwrap_err();
        assert_eq!(error.code, "invalid-data");
        assert_eq!(load_organization(&store.connection).unwrap(), before);
        assert!(store.directory_bindings().unwrap().is_empty());
    }

    #[test]
    fn empty_moves_do_not_create_requested_folder() {
        let mut store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        let observed = observe(&store, HASH_A);
        let outcome = store
            .apply_directory_import_batch(
                &[DirectoryFolderCreate {
                    folder_id: FOLDER_F.to_string(),
                    name: "空目录".to_string(),
                    parent_id: None,
                }],
                &[request(HASH_A, None, observed, false)],
                &[],
                &[],
                |_request, _current, _alive| DirectoryPlacementDecision::Keep,
            )
            .unwrap();
        assert_eq!(outcome.created_folders, 0);
        let state = load_organization(&store.connection).unwrap();
        assert!(state.folders.is_empty());
    }
    #[test]
    fn f1_snapshot_uses_book_meta_not_sparse_organization() {
        let store = PortableStore::open_in_memory().unwrap();
        known_book(&store, HASH_A);
        // No favorite/folder register exists for HASH_A, so organization.books
        // would be empty.  Existence must still come from book_meta.
        let snapshots = store
            .directory_placement_snapshots(&[HASH_A.to_string(), HASH_B.to_string()])
            .unwrap();
        assert!(snapshots.get(HASH_A).unwrap().is_existing_book);
        assert!(!snapshots.get(HASH_B).unwrap().is_existing_book);
        assert_eq!(snapshots.get(HASH_A).unwrap().effective_folder_id, None);
    }

    #[test]
    fn f3_bounded_publish_does_not_rewrite_existing_book_meta() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let existing_meta = "{\"marker\":\"keep-me\"}".to_string();
        store
            .connection
            .execute(
                "INSERT INTO book_meta(hash, json) VALUES(?1, ?2)",
                params![HASH_A, existing_meta],
            )
            .unwrap();
        let record = serde_json::json!({
            "contentHash": HASH_A,
            "title": "A",
            "creator": "",
            "fileName": "a.epub",
            "addedAtMs": 1,
            "lastReadAtMs": 0,
            "spineIndex": 0,
            "page": 0,
            "progressPct": 0,
            "isNew": false,
            "bookmarks": [],
            "notes": []
        });
        store
            .publish_directory_import_batch(
                vec![record],
                Vec::new(),
                vec![HASH_A.to_string()],
                Vec::new(),
                &[],
            )
            .unwrap();
        let raw: String = store
            .connection
            .query_row(
                "SELECT json FROM book_meta WHERE hash = ?1",
                params![HASH_A],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(raw, existing_meta);
        let visible = store.local_visible_hashes().unwrap();
        assert!(visible.contains(&HASH_A.to_string()));
    }

    #[test]
    fn f3_bounded_publish_creates_missing_batch_book() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let record = serde_json::json!({
            "contentHash": HASH_A,
            "title": "A",
            "creator": "",
            "fileName": "a.epub",
            "addedAtMs": 1,
            "lastReadAtMs": 0,
            "spineIndex": 0,
            "page": 0,
            "progressPct": 0,
            "isNew": true,
            "bookmarks": [],
            "notes": []
        });
        store
            .publish_directory_import_batch(
                vec![record],
                Vec::new(),
                vec![HASH_A.to_string()],
                vec![HASH_A.to_string()],
                &[],
            )
            .unwrap();
        let exists: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM book_meta WHERE hash = ?1",
                params![HASH_A],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 1);
        assert!(store.local_visible_hashes().unwrap().contains(&HASH_A.to_string()));
        assert!(store.local_is_new_hashes().unwrap().contains(&HASH_A.to_string()));
    }

    #[test]
    fn merge_organization_and_validated_state_reject_5001_shelf_union_without_corrupting_store() {
        use crate::library_organization::{
            CustomShelfKind, CustomShelfState, LibraryOrganization, Register, Stamp,
            MAX_CUSTOM_SHELF_BOOKS,
        };
        let shelf_id = "00000000-0000-4000-8000-000000000501";
        let device_b = "00000000-0000-4000-8000-00000000000b";
        let hash_at = |n: usize| format!("{n:064x}");
        let build_org = |extra_n: usize, device_id: &str, extra_counter: u64, name: &str| {
            let mut books = BTreeMap::new();
            for n in 1..MAX_CUSTOM_SHELF_BOOKS {
                books.insert(
                    hash_at(n),
                    Register {
                        value: true,
                        stamp: Stamp {
                            counter: 1,
                            device_id: DEVICE.into(),
                        },
                    },
                );
            }
            books.insert(
                hash_at(extra_n),
                Register {
                    value: true,
                    stamp: Stamp {
                        counter: extra_counter,
                        device_id: device_id.into(),
                    },
                },
            );
            let mut shelves = BTreeMap::new();
            shelves.insert(
                shelf_id.to_string(),
                CustomShelfState {
                    name: Register {
                        value: name.into(),
                        stamp: Stamp {
                            counter: extra_counter,
                            device_id: device_id.into(),
                        },
                    },
                    kind: Register {
                        value: CustomShelfKind::Manual,
                        stamp: Stamp {
                            counter: 1,
                            device_id: DEVICE.into(),
                        },
                    },
                    rule: None,
                    books,
                    folders: BTreeMap::new(),
                    book_folders: BTreeMap::new(),
                    created_at_ms: 1_000,
                    deleted: None,
                },
            );
            LibraryOrganization {
                schema_version: 4,
                folders: BTreeMap::new(),
                books: BTreeMap::new(),
                shelves,
            }
        };

        let local_org = build_org(MAX_CUSTOM_SHELF_BOOKS, DEVICE, 2, "本地满载");
        let remote_org = build_org(MAX_CUSTOM_SHELF_BOOKS + 1, device_b, 99, "远端溢出");

        let mut store = PortableStore::open_in_memory().unwrap();
        store.merge_organization_state(&local_org).unwrap();
        let before_org = load_organization(&store.connection).unwrap();
        let before_org_counter: Option<u64> =
            load_meta_json(&store.connection, KEY_ORGANIZATION_COUNTER).unwrap();
        let before_counter = store.counter().unwrap();
        assert_eq!(before_org, local_org);

        // Direct organization merge rejects and leaves stored org & counter untouched.
        let err = store.merge_organization_state(&remote_org).unwrap_err();
        assert_eq!(err.code, "invalid-data");
        assert!(err.message.contains("5000"), "unexpected error: {}", err.message);
        assert_eq!(load_organization(&store.connection).unwrap(), before_org);
        assert_eq!(
            load_meta_json::<u64>(&store.connection, KEY_ORGANIZATION_COUNTER).unwrap(),
            before_org_counter
        );

        // Whole-state sync merge also rejects atomically without corrupting stored org or counters.
        let remote_state = PortableStateV3 {
            schema_version: 12,
            books: BTreeMap::new(),
            organization: remote_org,
            preferences: None,
            reading_activity: BTreeMap::new(),
        };
        let err = store.merge_validated_state(remote_state, false, None).unwrap_err();
        assert_eq!(err.code, "invalid-data");
        assert!(err.message.contains("5000"), "unexpected error: {}", err.message);
        assert_eq!(store.snapshot().unwrap().organization, before_org);
        assert_eq!(
            load_meta_json::<u64>(&store.connection, KEY_ORGANIZATION_COUNTER).unwrap(),
            before_org_counter
        );
        assert_eq!(store.counter().unwrap(), before_counter);
    }

}
