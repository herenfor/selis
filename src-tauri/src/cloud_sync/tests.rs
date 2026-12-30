use super::*;
use crate::portable_state::parse_portable_state_value;
use serde_json::json;

const SPACE: &str = "00000000-0000-4000-8000-000000000010";
const A: &str = "00000000-0000-4000-8000-000000000001";
const B: &str = "00000000-0000-4000-8000-000000000002";
const C: &str = "00000000-0000-4000-8000-000000000003";
const NONCE: &str = "00000000-0000-4000-8000-000000000020";

fn empty() -> PortableStateV3 {
    parse_portable_state_value(json!({
        "schemaVersion": 3, "books": {},
        "organization": { "schemaVersion": 1, "folders": {}, "books": {} }
    }))
    .unwrap()
}

fn book(owner: &str, hash: &str, pct: u64) -> PortableStateV3 {
    parse_portable_state_value(json!({
        "schemaVersion": 3,
        "books": { hash: {
            "metadata": { "value": { "title": "Synthetic book", "creator": "Test",
                "fileName": "test.epub", "addedAtMs": 1000 },
                "stamp": { "deviceId": owner, "counter": 1 } },
            "progress": { "versions": [{
                "stamp": { "deviceId": owner, "counter": 2 }, "clock": { owner: 2 },
                "value": { "locator": { "locatorVersion": 1, "chapterPath": "Text/chapter.xhtml",
                    "spineIndexHint": 0, "target": { "kind": "chapter-start" } }, "progressPctHint": pct },
                "updatedAtMs": 1000
            }] }, "bookmarks": {}, "notes": {}
        } },
        "organization": { "schemaVersion": 1, "folders": {}, "books": {} }
    })).unwrap()
}

fn writer(id: &str) -> Writer<'_> {
    Writer {
        space_id: SPACE,
        installation_id: id,
        nonce: NONCE,
        label: "Synthetic device",
        app_version: "0.3.5",
        now_ms: 1000,
    }
}

fn file(id: &str, state: PortableStateV3) -> Vec<u8> {
    plan_round(
        &writer(id),
        None,
        &state,
        &state.books.keys().cloned().collect(),
        OwnRemote::Absent,
        &[],
    )
    .unwrap()
    .publication
    .unwrap()
}

#[test]
fn three_devices_converge_without_republishing_unchanged_state() {
    let hash = "a".repeat(64);
    let a = book(A, &hash, 20);
    let b = book(B, &hash, 70);
    let fa = file(A, a.clone());
    let fb = file(B, b.clone());
    let bounds = BTreeSet::from([hash.clone()]);
    let remotes = [
        RemoteFile {
            installation_id: B,
            json: &fb,
        },
        RemoteFile {
            installation_id: A,
            json: &fa,
        },
    ];
    let c = plan_round(
        &writer(C),
        None,
        &empty(),
        &BTreeSet::new(),
        OwnRemote::Absent,
        &remotes,
    )
    .unwrap();
    assert_eq!(c.full.books[&hash].progress.versions.len(), 2);
    assert!(!c.apply_to_local);
    let fc = c.publication.unwrap();
    let next_a = plan_round(
        &writer(A),
        None,
        &a,
        &bounds,
        OwnRemote::Present(&fa),
        &[
            RemoteFile {
                installation_id: C,
                json: &fc,
            },
            RemoteFile {
                installation_id: B,
                json: &fb,
            },
        ],
    )
    .unwrap();
    let next_b = plan_round(
        &writer(B),
        None,
        &b,
        &bounds,
        OwnRemote::Present(&fb),
        &[
            RemoteFile {
                installation_id: A,
                json: &fa,
            },
            RemoteFile {
                installation_id: C,
                json: &fc,
            },
        ],
    )
    .unwrap();
    assert_eq!(next_a.state_digest, next_b.state_digest);
    assert_eq!(next_a.full, c.full);
    assert!(next_a.apply_to_local);
    let published = next_a.publication.unwrap();
    let quiet = plan_round(
        &writer(A),
        Some(&next_a.full),
        &next_a.full,
        &bounds,
        OwnRemote::Present(&published),
        &[],
    )
    .unwrap();
    assert!(quiet.publication.is_none());
    assert!(!quiet.apply_to_local);
    let normalized = parse_device(&published, SPACE, A).unwrap();
    assert!(normalized.state.preferences.is_none());
    assert!(
        serde_json::from_slice::<serde_json::Value>(&published).unwrap()["state"]
            .get("preferences")
            .is_none()
    );
}

#[test]
fn own_cloud_history_survives_cache_loss_local_delete_and_reimport() {
    let hash = "a".repeat(64);
    let mut value = serde_json::to_value(book(A, &hash, 70)).unwrap();
    let folder = "00000000-0000-4000-8000-000000000030";
    value["organization"] = json!({ "schemaVersion": 1,
        "folders": { folder: { "name": { "value": "Synthetic folder", "stamp": { "deviceId": A, "counter": 1 } } } },
        "books": { &hash: {
            "favorite": { "value": true, "stamp": { "deviceId": A, "counter": 1 } },
            "folderId": { "value": folder, "stamp": { "deviceId": A, "counter": 1 } }
        } }
    });
    let mut state = parse_portable_state_value(value.clone()).unwrap();
    state.schema_version = STATE_VERSION;
    value["preferences"] = json!({ "theme": "dark", "fontSizePx": 22.0 });
    let with_preferences = parse_portable_state_value(value).unwrap();
    let own = file(A, with_preferences.clone());
    assert!(with_preferences.preferences.is_some());
    let recovered = plan_round(
        &writer(A),
        None,
        &empty(),
        &BTreeSet::new(),
        OwnRemote::Present(&own),
        &[],
    )
    .unwrap();
    assert_eq!(recovered.full, state);
    assert!(recovered.publication.is_none());
    assert!(!recovered.apply_to_local);
    // An older locally restored progress is superseded by the cloud event.
    let mut older = state.clone();
    let version = &mut older.books.get_mut(&hash).unwrap().progress.versions[0];
    version.stamp.counter = 1;
    version.clock.insert(A.into(), 1);
    let reimport = plan_round(
        &writer(A),
        None,
        &older,
        &BTreeSet::from([hash]),
        OwnRemote::Present(&own),
        &[],
    )
    .unwrap();
    assert_eq!(reimport.full, state);
    assert!(reimport.apply_to_local);
    assert!(reimport.publication.is_none());
    // A remembered digest must not hide a remote file that has disappeared.
    let absent = plan_round(
        &writer(A),
        Some(&state),
        &empty(),
        &BTreeSet::new(),
        OwnRemote::Absent,
        &[],
    )
    .unwrap();
    assert!(absent.publication.is_some());
}

#[test]
fn corrupt_files_are_isolated_but_future_versions_and_own_identity_block_writes() {
    let hash = "a".repeat(64);
    let good = file(B, book(B, &hash, 10));
    let input = [
        RemoteFile {
            installation_id: A,
            json: b"{broken",
        },
        RemoteFile {
            installation_id: B,
            json: &good,
        },
    ];
    let plan = plan_round(
        &writer(C),
        None,
        &empty(),
        &BTreeSet::new(),
        OwnRemote::Absent,
        &input,
    )
    .unwrap();
    assert_eq!(
        plan.issues,
        [FileIssue {
            installation_id: A.into(),
            code: SyncError::InvalidData
        }]
    );
    assert_eq!(plan.accepted_devices, [B]);
    assert!(plan.full.books.contains_key(&hash));
    for path in ["formatVersion", "stateSchemaVersion", "nestedStateVersion"] {
        let mut value: serde_json::Value = serde_json::from_slice(&good).unwrap();
        if path == "nestedStateVersion" {
            value["state"]["schemaVersion"] = json!(STATE_VERSION + 1);
        } else {
            value[path] = json!(99);
        }
        value["unknownFutureField"] = json!(true);
        let future = serde_json::to_vec(&value).unwrap();
        assert!(matches!(
            plan_round(
                &writer(C),
                None,
                &empty(),
                &BTreeSet::new(),
                OwnRemote::Absent,
                &[RemoteFile {
                    installation_id: B,
                    json: &future
                }]
            ),
            Err(SyncError::UnsupportedSyncVersion)
        ));
    }
    let mut conflict = writer(B);
    conflict.nonce = A;
    assert!(matches!(
        plan_round(
            &conflict,
            None,
            &empty(),
            &BTreeSet::new(),
            OwnRemote::Present(&good),
            &[]
        ),
        Err(SyncError::WriterIdentityConflict)
    ));
    assert!(matches!(
        plan_round(
            &writer(B),
            None,
            &empty(),
            &BTreeSet::new(),
            OwnRemote::Unread,
            &[]
        ),
        Err(SyncError::OwnFileUnread)
    ));
    assert!(matches!(
        plan_round(
            &writer(B),
            None,
            &empty(),
            &BTreeSet::new(),
            OwnRemote::Present(b"{broken"),
            &[]
        ),
        Err(SyncError::InvalidData)
    ));
    let mut space = json!({ "format": SPACE_FORMAT, "formatVersion": FORMAT_VERSION, "spaceId": SPACE, "createdAtMs": 1000 });
    assert!(parse_space(&serde_json::to_vec(&space).unwrap()).is_ok());
    space["formatVersion"] = json!(FORMAT_VERSION + 1);
    space["newField"] = json!(true);
    assert_eq!(
        parse_space(&serde_json::to_vec(&space).unwrap()),
        Err(SyncError::UnsupportedSyncVersion)
    );
}

#[test]
fn reused_remote_event_is_reconciled_without_discarding_devices() {
    let hash = "a".repeat(64);
    let first = book(A, &hash, 10);
    let mut conflicting = first.clone();
    conflicting
        .books
        .get_mut(&hash)
        .unwrap()
        .metadata
        .value
        .title = "Updated title".into();
    let a = file(A, first.clone());
    let b = file(B, conflicting.clone());
    let c = file(C, book(C, &"b".repeat(64), 50));
    let me = "00000000-0000-4000-8000-000000000004";
    let plan = plan_round(
        &writer(me),
        None,
        &empty(),
        &BTreeSet::new(),
        OwnRemote::Absent,
        &[
            RemoteFile {
                installation_id: C,
                json: &c,
            },
            RemoteFile {
                installation_id: B,
                json: &b,
            },
            RemoteFile {
                installation_id: A,
                json: &a,
            },
        ],
    )
    .unwrap();
    assert!(plan.issues.is_empty());
    assert_eq!(plan.full.books.len(), 2);
    assert_eq!(plan.full.books[&hash], conflicting.books[&hash]);
    assert_eq!(plan.accepted_devices, [A, B, C]);
    let against_local = plan_round(
        &writer(me),
        None,
        &first,
        &BTreeSet::from([hash]),
        OwnRemote::Absent,
        &[
            RemoteFile {
                installation_id: B,
                json: &b,
            },
            RemoteFile {
                installation_id: C,
                json: &c,
            },
        ],
    )
    .unwrap();
    assert_eq!(against_local.issues, plan.issues);
    assert_eq!(against_local.full, plan.full);
    assert_eq!(against_local.accepted_devices, [B, C]);
}

#[test]
fn source_formats_cloud_preserves_state_four_and_reads_old_three() {
    let hash = "a".repeat(64);
    let old = file(A, book(A, &hash, 20));
    assert_eq!(parse_device(&old, SPACE, A).unwrap().state_schema_version, STATE_VERSION);
    let mut state = book(A, &hash, 40);
    state.schema_version = 4;
    state.books.get_mut(&hash).unwrap().metadata.value.file_name = "原始编码.txt".into();
    let bytes = file(A, state.clone());
    let parsed = parse_device(&bytes, SPACE, A).unwrap();
    assert_eq!(parsed.state_schema_version, STATE_VERSION);
    state.schema_version = STATE_VERSION;
    assert_eq!(parsed.state, state);
    let mut future: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    future["state"]["schemaVersion"] = json!(STATE_VERSION + 1);
    assert_eq!(parse_device(&serde_json::to_vec(&future).unwrap(), SPACE, A).unwrap_err(), SyncError::UnsupportedSyncVersion);
}

#[test]
fn fb2_cloud_uses_state_five_without_changing_the_outer_format() {
    let hash = "a".repeat(64);
    let mut state = book(A, &hash, 40);
    state.schema_version = 5;
    state.books.get_mut(&hash).unwrap().metadata.value.file_name = "original.fb2".into();
    let bytes = file(A, state.clone());
    let parsed = parse_device(&bytes, SPACE, A).unwrap();
    assert_eq!(parsed.format_version, 2);
    assert_eq!(parsed.state_schema_version, STATE_VERSION);
    state.schema_version = STATE_VERSION;
    assert_eq!(parsed.state, state);
    let mut wrong: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    wrong["stateSchemaVersion"] = json!(4);
    wrong["state"]["schemaVersion"] = json!(4);
    assert_eq!(parse_device(&serde_json::to_vec(&wrong).unwrap(), SPACE, A).unwrap_err(), SyncError::InvalidData);
}

#[test]
fn kindle_cloud_uses_state_seven_without_changing_the_outer_format() {
    let hash = "a".repeat(64);
    let mut state = book(A, &hash, 40);
    state.schema_version = 7;
    state.books.get_mut(&hash).unwrap().metadata.value.file_name = "original.azw3".into();
    let bytes = file(A, state.clone());
    let parsed = parse_device(&bytes, SPACE, A).unwrap();
    assert_eq!(parsed.format_version, 2);
    assert_eq!(parsed.state_schema_version, STATE_VERSION);
    state.schema_version = STATE_VERSION;
    assert_eq!(parsed.state, state);
    let mut wrong: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    wrong["stateSchemaVersion"] = json!(6);
    wrong["state"]["schemaVersion"] = json!(6);
    assert_eq!(parse_device(&serde_json::to_vec(&wrong).unwrap(), SPACE, A).unwrap_err(), SyncError::InvalidData);
}

#[test]
fn highlight_cloud_uses_state_six_without_changing_the_outer_format() {
    let hash = "a".repeat(64);
    let mut state = book(A, &hash, 40);
    state.schema_version = 6;
    state.books.get_mut(&hash).unwrap().notes.insert(B.into(), serde_json::from_value(json!({
        "versions":[{"stamp":{"deviceId":A,"counter":4},"clock":{A:4},"updatedAtMs":1000,"value":{
            "chapterPath":"Text/chapter.xhtml","spineIndexHint":0,"textProfile":"visible-codepoints-no-whitespace-v1",
            "startTextOffset":0,"endTextOffset":2,"startTextSnippet":"正文","endTextSnippet":"正文",
            "selectedText":"正文","content":"","style":"underline","color":"blue","createdAtMs":1000
        }}]
    })).unwrap());
    let bytes = file(A, state.clone());
    let parsed = parse_device(&bytes, SPACE, A).unwrap();
    assert_eq!(parsed.format_version, 2);
    assert_eq!(parsed.state_schema_version, STATE_VERSION);
    state.schema_version = STATE_VERSION;
    assert_eq!(parsed.state, state);
    let mut wrong: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    wrong["stateSchemaVersion"] = json!(3);
    wrong["state"]["schemaVersion"] = json!(3);
    assert_eq!(parse_device(&serde_json::to_vec(&wrong).unwrap(), SPACE, A).unwrap_err(), SyncError::InvalidData);
}

#[test]
fn v10_cloud_syncs_custom_shelves_and_per_device_reading_activity_with_c6_filter() {
    use crate::library_organization::{CustomShelfKind, CustomShelfState, FolderState, Register, Stamp};
    use crate::portable_state::{select_local_import, ReadingActivityBucket};
    use std::collections::BTreeMap;

    let hash_a = "a".repeat(64);
    let hash_b = "b".repeat(64);
    let shelf_id = "00000000-0000-4000-8000-000000000050";
    let folder_id = "00000000-0000-4000-8000-000000000051";
    let stamp = |counter| Stamp { device_id: A.into(), counter };

    let mut state_a = book(A, &hash_a, 30);
    state_a.organization.shelves.insert(
        shelf_id.into(),
        CustomShelfState {
            name: Register {
                value: "轻小说".into(),
                stamp: Stamp { device_id: A.into(), counter: 1 },
            },
            kind: Register {
                value: CustomShelfKind::Manual,
                stamp: Stamp { device_id: A.into(), counter: 1 },
            },
            rule: None,
            created_at_ms: 1_700_000_000_000,
            books: BTreeMap::from([
                (hash_a.clone(), Register { value: true, stamp: Stamp { device_id: A.into(), counter: 2 } }),
                (hash_b.clone(), Register { value: true, stamp: Stamp { device_id: A.into(), counter: 2 } }),
            ]),
            folders: BTreeMap::from([(
                folder_id.into(),
                FolderState {
                    name: Register { value: "Series".into(), stamp: stamp(3) },
                    parent_id: Some(Register { value: None, stamp: stamp(3) }),
                    deleted: None,
                },
            )]),
            book_folders: BTreeMap::from([
                (hash_a.clone(), Register { value: Some(folder_id.into()), stamp: stamp(4) }),
                (hash_b.clone(), Register { value: None, stamp: stamp(50) }),
            ]),
            deleted: None,
        },
    );
    state_a.reading_activity.insert(
        A.into(),
        BTreeMap::from([(
            "2026-10-12".into(),
            BTreeMap::from([
                (
                    hash_a.clone(),
                    ReadingActivityBucket {
                        seconds: 120,
                        hours: BTreeMap::from([("21".into(), 120)]),
                        first_minute: Some(1260),
                        last_minute: Some(1262),
                    },
                ),
                (
                    hash_b.clone(),
                    ReadingActivityBucket {
                        seconds: 60,
                        hours: BTreeMap::from([("22".into(), 60)]),
                        first_minute: Some(1320),
                        last_minute: Some(1321),
                    },
                ),
            ]),
        )]),
    );
    state_a.schema_version = STATE_VERSION;
    let bytes_a = file(A, state_a);

    // Device B only holds hash_a locally (C6: hash_b is unbound locally).
    let mut local_b = book(B, &hash_a, 20);
    local_b.reading_activity.insert(
        B.into(),
        BTreeMap::from([(
            "2026-10-12".into(),
            BTreeMap::from([(
                hash_a.clone(),
                ReadingActivityBucket {
                    seconds: 90,
                    hours: BTreeMap::from([("21".into(), 90)]),
                    first_minute: Some(1265),
                    last_minute: Some(1266),
                },
            )]),
        )]),
    );
    local_b.schema_version = 10;

    let local_bound = BTreeSet::from([hash_a.clone()]);
    let plan = plan_round(
        &writer(B),
        None,
        &local_b,
        &local_bound,
        OwnRemote::Absent,
        &[RemoteFile { installation_id: A, json: &bytes_a }],
    )
    .unwrap();
    // Full cloud state preserves both devices' reading buckets and both hashes on the shelf.
    assert_eq!(plan.full.schema_version, STATE_VERSION);
    assert_eq!(plan.full.organization.shelves[shelf_id].books.len(), 2);
    let full_shelf = &plan.full.organization.shelves[shelf_id];
    assert_eq!(full_shelf.book_folders[&hash_b].value, None);
    assert_eq!(plan.full.reading_activity[A]["2026-10-12"][&hash_a].seconds, 120);
    assert_eq!(plan.full.reading_activity[A]["2026-10-12"][&hash_b].seconds, 60);
    assert_eq!(plan.full.reading_activity[B]["2026-10-12"][&hash_a].seconds, 90);
    // C6 local filter keeps the shelf and hash_a, but drops unbound hash_b from shelf books and reading activity.
    assert!(plan.apply_to_local);
    let selection = select_local_import(&local_b, &plan.full, &local_bound, &BTreeSet::new()).unwrap();
    assert_eq!(selection.received_organization_counter, 50);
    let filtered = selection.state;
    let local_shelf = &filtered.organization.shelves[shelf_id];
    assert_eq!(local_shelf.name.value, "轻小说");
    assert!(local_shelf.books.contains_key(&hash_a));
    assert!(!local_shelf.books.contains_key(&hash_b));
    assert_eq!(local_shelf.folders, full_shelf.folders);
    assert_eq!(local_shelf.book_folders.len(), 1);
    assert_eq!(local_shelf.book_folders[&hash_a].value.as_deref(), Some(folder_id));
    assert_eq!(filtered.reading_activity[A]["2026-10-12"].len(), 1);
    assert!(filtered.reading_activity[A]["2026-10-12"].contains_key(&hash_a));
    assert!(!filtered.reading_activity[A]["2026-10-12"].contains_key(&hash_b));
}

#[test]
fn smart_shelf_placements_are_filtered_even_without_membership_or_main_entries() {
    let hash = "a".repeat(64);
    let other = "b".repeat(64);
    let stamp = json!({"deviceId": A, "counter": 5});
    let mut remote = parse_portable_state_value(json!({
        "schemaVersion": 12, "books": {},
        "organization": {"schemaVersion": 4, "folders": {}, "books": {}, "shelves": { C: {
            "name": {"value": "Smart", "stamp": stamp},
            "kind": {"value": "smart", "stamp": stamp},
            "bookFolders": {
                (hash.clone()): {"value": null, "stamp": stamp},
                (other.clone()): {"value": null, "stamp": stamp}
            }
        }}}
    })).unwrap();
    let local = book(B, &hash, 20);
    let selection = select_local_import(&local, &remote, &BTreeSet::from([hash.clone()]), &BTreeSet::new()).unwrap();
    let kept = &selection.state.organization.shelves[C].book_folders;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[&hash].value, None);

    // Forgetting a cached assignment alone still invalidates the seen generation.
    let excluded = BTreeSet::from([other]);
    assert!(storage::exclude_books(&mut remote, &excluded));
    assert_eq!(&remote.organization.shelves[C].book_folders, kept);
    assert!(!storage::exclude_books(&mut remote, &excluded));
}

#[test]
fn v12_cloud_sync_imports_legacy_v10_v11_peers_and_blocks_future_org_versions() {
    let hash = "a".repeat(64);
    let shelf_id = "00000000-0000-4000-8000-000000000060";
    let stamp = json!({"deviceId": A, "counter": 3});

    // Simulate a v0.4.40 peer publishing stateSchemaVersion=11 with org v3 shelf + book review.
    let v11_device_json = serde_json::to_vec(&json!({
        "format": DEVICE_FORMAT,
        "formatVersion": FORMAT_VERSION,
        "stateSchemaVersion": 11,
        "spaceId": SPACE,
        "installationId": A,
        "writerNonce": NONCE,
        "deviceLabel": "v0.4.40 peer",
        "appVersion": "0.4.40",
        "publishedAtMs": 1000,
        "state": {
            "schemaVersion": 11,
            "books": {
                (hash.clone()): {
                    "metadata": {
                        "value": { "title": "Legacy Book", "creator": "Author", "fileName": "book.epub", "addedAtMs": 1000 },
                        "stamp": { "deviceId": A, "counter": 1 }
                    },
                    "progress": { "versions": [] },
                    "bookmarks": {},
                    "notes": {},
                    "review": {
                        "value": { "rating": 8, "comment": "Good", "updatedAtMs": 1000 },
                        "stamp": { "deviceId": A, "counter": 2 }
                    }
                }
            },
            "organization": {
                "schemaVersion": 3,
                "folders": {},
                "books": {},
                "shelves": {
                    shelf_id: {
                        "name": { "value": "LegacyShelf", "stamp": stamp },
                        "kind": { "value": "manual", "stamp": stamp },
                        "createdAtMs": 1000,
                        "books": { (hash.clone()): { "value": true, "stamp": stamp } }
                    }
                }
            }
        }
    }))
    .unwrap();

    let parsed = parse_device(&v11_device_json, SPACE, A).unwrap();
    assert_eq!(parsed.state_schema_version, 11);
    assert_eq!(parsed.state.organization.schema_version, 4);
    assert_eq!(parsed.state.books[&hash].review.as_ref().unwrap().value.as_ref().unwrap().rating, Some(8));

    let plan = plan_round(
        &writer(B),
        None,
        &empty(),
        &BTreeSet::from([hash.clone()]),
        OwnRemote::Absent,
        &[RemoteFile { installation_id: A, json: &v11_device_json }],
    )
    .unwrap();
    assert!(plan.issues.is_empty());
    assert_eq!(plan.full.schema_version, 12);
    assert_eq!(plan.full.organization.shelves[shelf_id].name.value, "LegacyShelf");

    // A future org v5 payload must abort with UnsupportedSyncVersion before DTO decoding.
    let mut future_org: serde_json::Value = serde_json::from_slice(&v11_device_json).unwrap();
    future_org["state"]["organization"]["schemaVersion"] = json!(5);
    future_org["state"]["organization"]["futureField"] = json!(true);
    let future_bytes = serde_json::to_vec(&future_org).unwrap();
    assert_eq!(
        parse_device(&future_bytes, SPACE, A).unwrap_err(),
        SyncError::UnsupportedSyncVersion
    );

    // A v11 peer with org v3 must reject custom-shelf folders/bookFolders as InvalidData.
    let mut bad_v3_shelf: serde_json::Value = serde_json::from_slice(&v11_device_json).unwrap();
    bad_v3_shelf["state"]["organization"]["shelves"][shelf_id]["folders"] = json!({});
    assert_eq!(
        parse_device(&serde_json::to_vec(&bad_v3_shelf).unwrap(), SPACE, A).unwrap_err(),
        SyncError::InvalidData
    );
}
