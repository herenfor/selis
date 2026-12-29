use super::*;
use serde_json::json;
use std::collections::HashSet;

const DEVICE_A: &str = "0a0a0a0a-0000-4000-8000-00000000000a";
const DEVICE_B: &str = "0b0b0b0b-0000-4000-8000-00000000000b";
const DEVICE_C: &str = "0c0c0c0c-0000-4000-8000-00000000000c";
const FOLDER_F: &str = "00000000-0000-4000-8000-0000000000f0";
const FOLDER_G: &str = "00000000-0000-4000-8000-0000000000f1";
const FOLDER_X: &str = "00000000-0000-4000-8000-0000000000f2";
const SHELF: &str = "00000000-0000-4000-8000-0000000000a1";
const HASH_H1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_H2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn stamp(counter: u64, device_id: &str) -> Stamp {
    Stamp {
        counter,
        device_id: device_id.into(),
    }
}

fn reg<T>(value: T, counter: u64, device_id: &str) -> Register<T> {
    Register {
        value,
        stamp: stamp(counter, device_id),
    }
}

fn envelope(device_id: &str, counter: u64, state: LibraryOrganization) -> OrganizationEnvelope {
    OrganizationEnvelope {
        device_id: device_id.into(),
        counter,
        state,
    }
}

fn folder(name: &str, counter: u64, device_id: &str) -> FolderState {
    FolderState {
        name: reg(name.to_string(), counter, device_id),
        parent_id: None,
        deleted: None,
    }
}

fn state(
    folders: Vec<(&str, FolderState)>,
    books: Vec<(&str, BookOrganization)>,
) -> LibraryOrganization {
    LibraryOrganization {
        schema_version: ORGANIZATION_SCHEMA_VERSION,
        folders: folders
            .into_iter()
            .map(|(id, value)| (id.to_string(), value))
            .collect(),
        books: books
            .into_iter()
            .map(|(hash, value)| (hash.to_string(), value))
            .collect(),
        shelves: BTreeMap::new(),
    }
}

fn book_favorite(value: bool, counter: u64, device_id: &str) -> BookOrganization {
    BookOrganization {
        favorite: Some(reg(value, counter, device_id)),
        folder_id: None,
    }
}

fn book_folder(target: Option<&str>, counter: u64, device_id: &str) -> BookOrganization {
    BookOrganization {
        favorite: None,
        folder_id: Some(reg(target.map(str::to_string), counter, device_id)),
    }
}

fn known(hashes: &[&str]) -> HashSet<String> {
    hashes.iter().map(|hash| hash.to_string()).collect()
}

#[test]
fn command_json_requires_an_explicit_folder_id_field() {
    let with_target = format!(
        r#"{{"type":"moveBooks","contentHashes":["{HASH_H1}"],"folderId":"{FOLDER_F}"}}"#
    );
    assert_eq!(
        serde_json::from_str::<OrganizationCommand>(&with_target).unwrap(),
        OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H1.into()],
            folder_id: Some(FOLDER_F.into()),
        }
    );
    let explicit_null =
        format!(r#"{{"type":"moveBooks","contentHashes":["{HASH_H1}"],"folderId":null}}"#);
    assert_eq!(
        serde_json::from_str::<OrganizationCommand>(&explicit_null).unwrap(),
        OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H1.into()],
            folder_id: None,
        }
    );
    // A missing field is not the same event as an explicit move to the root.
    let missing = format!(r#"{{"type":"moveBooks","contentHashes":["{HASH_H1}"]}}"#);
    assert!(serde_json::from_str::<OrganizationCommand>(&missing).is_err());
}

#[test]
fn nested_commands_and_parent_registers_keep_explicit_null_semantics() {
    let create = format!(r#"{{"type":"createFolder","folderId":"{FOLDER_F}","name":"根"}}"#);
    assert_eq!(
        serde_json::from_str::<OrganizationCommand>(&create).unwrap(),
        OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "根".into(),
            parent_id: None,
        }
    );
    let move_root =
        format!(r#"{{"type":"moveFolder","folderId":"{FOLDER_F}","parentId":null}}"#);
    assert_eq!(
        serde_json::from_str::<OrganizationCommand>(&move_root).unwrap(),
        OrganizationCommand::MoveFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            parent_id: None,
        }
    );
    let missing =
        format!(r#"{{"type":"moveFolder","folderId":"{FOLDER_F}"}}"#);
    assert!(serde_json::from_str::<OrganizationCommand>(&missing).is_err());

    let register = format!(
        r#"{{"value":null,"stamp":{{"counter":4,"deviceId":"{DEVICE_A}"}}}}"#
    );
    let folder: FolderState = serde_json::from_str(&format!(
        r#"{{"name":{{"value":"根","stamp":{{"counter":1,"deviceId":"{DEVICE_A}"}}}},"parentId":{register}}}"#
    ))
    .unwrap();
    assert_eq!(folder.parent_id.unwrap().value, None);
    assert!(serde_json::from_str::<FolderState>(&format!(
        r#"{{"name":{{"value":"根","stamp":{{"counter":1,"deviceId":"{DEVICE_A}"}}}},"parentId":null}}"#
    ))
    .is_err());
}

#[test]
fn legacy_parent_shape_and_future_versions_are_gated_at_validation() {
    let mut legacy = state(vec![(FOLDER_F, folder("旧根", 1, DEVICE_A))], vec![]);
    legacy.schema_version = ORGANIZATION_LEGACY_SCHEMA_VERSION;
    assert!(validate_organization(&legacy).is_ok());
    let normalized = normalize_organization(legacy.clone()).unwrap();
    assert_eq!(normalized.schema_version, ORGANIZATION_SCHEMA_VERSION);
    assert_eq!(normalized.folders[FOLDER_F].parent_id, None);

    legacy.folders.get_mut(FOLDER_F).unwrap().parent_id =
        Some(reg(Some(FOLDER_G.to_string()), 2, DEVICE_A));
    assert!(validate_organization(&legacy).is_err());

    let future = OrganizationEnvelope {
        device_id: DEVICE_A.into(),
        counter: 0,
        state: frontend_future_state(),
    };
    assert!(validate_envelope(&future).is_err());
}

fn frontend_future_state() -> LibraryOrganization {
    let mut state = state(vec![(FOLDER_F, folder("未来", 1, DEVICE_A))], vec![]);
    state.schema_version = 5;
    state
}

#[test]
fn register_json_requires_a_value_but_keeps_an_explicit_null() {
    let explicit_null =
        format!(r#"{{"value":null,"stamp":{{"counter":4,"deviceId":"{DEVICE_A}"}}}}"#);
    let register: Register<Option<String>> = serde_json::from_str(&explicit_null).unwrap();
    assert_eq!(register.value, None);
    assert_eq!(register.stamp, stamp(4, DEVICE_A));
    // A stamped register without a value must never act as an event.
    let missing = format!(r#"{{"stamp":{{"counter":4,"deviceId":"{DEVICE_A}"}}}}"#);
    assert!(serde_json::from_str::<Register<Option<String>>>(&missing).is_err());
    assert!(serde_json::from_str::<Register<bool>>(&missing).is_err());
}

#[test]
fn optional_objects_reject_json_null_and_still_allow_omission() {
    let name = format!(r#"{{"value":"科幻","stamp":{{"counter":1,"deviceId":"{DEVICE_A}"}}}}"#);
    // Outer null would silently drop a deletion marker, favorite or folder.
    assert!(serde_json::from_str::<FolderState>(&format!(
        r#"{{"name":{name},"deleted":null}}"#
    ))
    .is_err());
    let folder: FolderState = serde_json::from_str(&format!(r#"{{"name":{name}}}"#)).unwrap();
    assert_eq!(folder.deleted, None);
    assert!(serde_json::from_str::<BookOrganization>(r#"{"favorite":null}"#).is_err());
    assert!(serde_json::from_str::<BookOrganization>(r#"{"folderId":null}"#).is_err());
    let empty: BookOrganization = serde_json::from_str("{}").unwrap();
    assert_eq!(
        empty,
        BookOrganization {
            favorite: None,
            folder_id: None,
        }
    );
    // The inner register value may still be an explicit null (move to root).
    let root = format!(
        r#"{{"folderId":{{"value":null,"stamp":{{"counter":7,"deviceId":"{DEVICE_A}"}}}}}}"#
    );
    let book: BookOrganization = serde_json::from_str(&root).unwrap();
    assert_eq!(book.folder_id.unwrap().value, None);
    // ... and `false` is a real value, not an omitted field.
    let unfavorite = format!(
        r#"{{"favorite":{{"value":false,"stamp":{{"counter":2,"deviceId":"{DEVICE_A}"}}}}}}"#
    );
    let book: BookOrganization = serde_json::from_str(&unfavorite).unwrap();
    assert_eq!(book.favorite.unwrap().value, false);
}

#[test]
fn merge_keeps_favorite_and_folder_as_independent_fields() {
    let favorite = state(vec![], vec![(HASH_H1, book_favorite(true, 2, DEVICE_A))]);
    let moved = state(
        vec![(FOLDER_F, folder("F", 1, DEVICE_B))],
        vec![(HASH_H1, book_folder(Some(FOLDER_F), 2, DEVICE_B))],
    );
    let forward = merge_organization(&favorite, &moved).unwrap();
    let backward = merge_organization(&moved, &favorite).unwrap();
    assert_eq!(forward, backward);
    assert!(is_favorite(&forward, HASH_H1));
    assert_eq!(effective_folder_id(&forward, HASH_H1), Some(FOLDER_F));
}

#[test]
fn simultaneous_favorite_events_resolve_by_device_and_old_import_cannot_return() {
    let older = state(vec![], vec![(HASH_H1, book_favorite(false, 5, DEVICE_B))]);
    let newer = state(vec![], vec![(HASH_H1, book_favorite(true, 5, DEVICE_A))]);
    let merged = merge_organization(&newer, &older).unwrap();
    assert!(!is_favorite(&merged, HASH_H1));
    // A stale snapshot from another device must not restore the old value.
    let stale = state(vec![], vec![(HASH_H1, book_favorite(true, 4, DEVICE_B))]);
    let merged_again = merge_organization(&merged, &stale).unwrap();
    assert!(!is_favorite(&merged_again, HASH_H1));
}

#[test]
fn deleted_folder_is_hidden_but_keeps_raw_reference_and_later_moves_work() {
    let renamed = state(vec![(FOLDER_F, folder("新名", 8, DEVICE_A))], vec![]);
    let mut tombstoned = folder("旧名", 2, DEVICE_B);
    tombstoned.deleted = Some(stamp(3, DEVICE_B));
    let deleted = state(vec![(FOLDER_F, tombstoned)], vec![]);
    let moved = state(
        vec![],
        vec![(HASH_H1, book_folder(Some(FOLDER_F), 10, DEVICE_A))],
    );
    let merged =
        merge_organization(&merge_organization(&renamed, &deleted).unwrap(), &moved).unwrap();
    let stored = &merged.folders[FOLDER_F];
    assert_eq!(stored.name.value, "新名");
    assert_eq!(stored.deleted, Some(stamp(3, DEVICE_B)));
    // Projection hides it, but the raw reference stays for the merge.
    assert_eq!(effective_folder_id(&merged, HASH_H1), None);
    assert_eq!(
        merged.books[HASH_H1].folder_id.as_ref().unwrap().value,
        Some(FOLDER_F.to_string())
    );
    // Moving to a live folder afterwards still succeeds.
    let with_target = state(vec![(FOLDER_G, folder("G", 1, DEVICE_A))], vec![]);
    let merged = merge_organization(&merged, &with_target).unwrap();
    let moved = apply_command(
        &envelope(DEVICE_A, 10, merged),
        &OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H1.into()],
            folder_id: Some(FOLDER_G.into()),
        },
        &known(&[HASH_H1]),
    )
    .unwrap();
    assert_eq!(
        moved.state.books[HASH_H1].folder_id.as_ref().unwrap().stamp,
        stamp(11, DEVICE_A)
    );
    assert_eq!(effective_folder_id(&moved.state, HASH_H1), Some(FOLDER_G));
}

#[test]
fn unknown_folder_reference_projects_to_root_and_converges_either_order() {
    let moved_first = state(
        vec![],
        vec![(HASH_H1, book_folder(Some(FOLDER_F), 3, DEVICE_A))],
    );
    assert_eq!(effective_folder_id(&moved_first, HASH_H1), None);
    let folder_later = state(vec![(FOLDER_F, folder("F", 5, DEVICE_A))], vec![]);
    let forward = merge_organization(&moved_first, &folder_later).unwrap();
    let backward = merge_organization(&folder_later, &moved_first).unwrap();
    assert_eq!(forward, backward);
    assert_eq!(effective_folder_id(&forward, HASH_H1), Some(FOLDER_F));
}

#[test]
fn import_advances_local_counter_without_taking_over_device_id() {
    let local = envelope(
        DEVICE_A,
        3,
        state(vec![], vec![(HASH_H1, book_favorite(false, 2, DEVICE_A))]),
    );
    let incoming = state(vec![], vec![(HASH_H1, book_favorite(true, 9, DEVICE_B))]);
    let merged = merge_into_envelope(&local, &incoming).unwrap();
    assert_eq!(merged.device_id, DEVICE_A);
    assert_eq!(merged.counter, 9);
    assert!(is_favorite(&merged.state, HASH_H1));
    // Import itself makes no event.
    assert_eq!(merge_into_envelope(&merged, &incoming).unwrap(), merged);
    let next = apply_command(
        &merged,
        &OrganizationCommand::SetFavorite {
            content_hashes: vec![HASH_H1.into()],
            value: false,
        },
        &known(&[HASH_H1]),
    )
    .unwrap();
    let register = next.state.books[HASH_H1].favorite.as_ref().unwrap();
    assert_eq!(register.value, false);
    assert_eq!(register.stamp, stamp(10, DEVICE_A));
}

#[test]
fn same_stamp_collision_converges_and_cross_field_stamp_sharing_is_legal() {
    let favorite_true = state(vec![], vec![(HASH_H1, book_favorite(true, 5, DEVICE_A))]);
    let favorite_false = state(vec![], vec![(HASH_H1, book_favorite(false, 5, DEVICE_A))]);
    assert_eq!(merge_organization(&favorite_true, &favorite_false).unwrap(), favorite_true);
    assert_eq!(merge_organization(&favorite_false, &favorite_true).unwrap(), favorite_true);
    // Sharing one stamp across favorite and folderId is not a conflict, and a
    // different value on a different field must not be treated as one either.
    let folder_f = state(
        vec![],
        vec![(HASH_H1, book_folder(Some(FOLDER_F), 5, DEVICE_A))],
    );
    let folder_null = state(vec![], vec![(HASH_H1, book_folder(None, 5, DEVICE_A))]);
    let shared = merge_organization(&favorite_true, &folder_f).unwrap();
    assert_eq!(
        shared.books[HASH_H1].favorite.as_ref().unwrap().stamp,
        shared.books[HASH_H1].folder_id.as_ref().unwrap().stamp
    );
    assert!(merge_organization(&favorite_false, &folder_null).is_ok());
}

#[test]
fn folder_name_collision_uses_javascript_utf16_order() {
    let supplementary = state(vec![(FOLDER_F, folder("𐀀", 5, DEVICE_A))], vec![]);
    let bmp = state(vec![(FOLDER_F, folder("\u{e000}", 5, DEVICE_A))], vec![]);
    assert_eq!(merge_organization(&supplementary, &bmp).unwrap(), bmp);
    assert_eq!(merge_organization(&bmp, &supplementary).unwrap(), bmp);
}

#[test]
fn three_snapshots_merge_commutatively_associatively_and_idempotently() {
    let a = state(
        vec![(FOLDER_F, folder("F", 1, DEVICE_A))],
        vec![(HASH_H1, book_favorite(true, 2, DEVICE_A))],
    );
    let b = state(
        vec![(FOLDER_F, folder("F-重命名", 5, DEVICE_B))],
        vec![
            (HASH_H1, book_folder(Some(FOLDER_F), 3, DEVICE_B)),
            (HASH_H2, book_favorite(true, 4, DEVICE_B)),
        ],
    );
    let c = state(
        vec![(FOLDER_G, folder("G", 2, DEVICE_C))],
        vec![
            (HASH_H1, book_favorite(false, 1, DEVICE_C)),
            (HASH_H2, book_folder(Some(FOLDER_G), 6, DEVICE_C)),
        ],
    );
    let ab = merge_organization(&a, &b).unwrap();
    let forward = merge_organization(&ab, &c).unwrap();
    let middle = merge_organization(&merge_organization(&a, &c).unwrap(), &b).unwrap();
    let backward = merge_organization(&a, &merge_organization(&b, &c).unwrap()).unwrap();
    assert_eq!(forward, middle);
    assert_eq!(middle, backward);
    assert_eq!(
        merge_organization(&a, &b).unwrap(),
        merge_organization(&b, &a).unwrap()
    );
    assert_eq!(merge_organization(&a, &a).unwrap(), a);
    // Repeated imports neither add folders nor duplicate events.
    let again = merge_organization(&forward, &forward).unwrap();
    assert_eq!(again, forward);
    assert_eq!(again.folders.len(), 2);
    assert_eq!(again.books.len(), 2);
}

#[test]
fn batch_commands_share_one_stamp_and_keep_explicit_false_and_null() {
    let state = state(vec![(FOLDER_F, folder("F", 1, DEVICE_A))], vec![]);
    let start = envelope(DEVICE_A, 1, state);
    let favorited = apply_command(
        &start,
        &OrganizationCommand::SetFavorite {
            content_hashes: vec![HASH_H1.into(), HASH_H2.into(), HASH_H1.into()],
            value: true,
        },
        &known(&[HASH_H1, HASH_H2]),
    )
    .unwrap();
    assert_eq!(favorited.counter, 2);
    for hash in [HASH_H1, HASH_H2] {
        let register = favorited.state.books[hash].favorite.as_ref().unwrap();
        assert!(register.value);
        assert_eq!(register.stamp, stamp(2, DEVICE_A));
    }
    // Explicit "取消收藏" persists a false register instead of dropping it.
    let unfavorited = apply_command(
        &favorited,
        &OrganizationCommand::SetFavorite {
            content_hashes: vec![HASH_H1.into()],
            value: false,
        },
        &known(&[HASH_H1, HASH_H2]),
    )
    .unwrap();
    let register = unfavorited.state.books[HASH_H1].favorite.as_ref().unwrap();
    assert!(!register.value);
    assert_eq!(register.stamp, stamp(3, DEVICE_A));
    // Explicit "移出到未归类" persists a null register.
    let unclassified = apply_command(
        &unfavorited,
        &OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H2.into()],
            folder_id: None,
        },
        &known(&[HASH_H1, HASH_H2]),
    )
    .unwrap();
    let register = unclassified.state.books[HASH_H2]
        .folder_id
        .as_ref()
        .unwrap();
    assert_eq!(register.value, None);
    assert_eq!(register.stamp, stamp(4, DEVICE_A));
    let json = serde_json::to_string(&unclassified.state).unwrap();
    assert!(json.contains(r#""value":false"#));
    assert!(json.contains(r#""value":null"#));
}

#[test]
fn rejected_batches_leave_the_previous_envelope_untouched() {
    let state = state(
        vec![(FOLDER_F, folder("F", 1, DEVICE_A))],
        vec![(HASH_H1, book_favorite(true, 2, DEVICE_A))],
    );
    let start = envelope(DEVICE_A, 2, state);
    let before = start.clone();
    let missing_book = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    assert!(apply_command(
        &start,
        &OrganizationCommand::SetFavorite {
            content_hashes: vec![HASH_H1.into(), missing_book.into()],
            value: false,
        },
        &known(&[HASH_H1]),
    )
    .is_err());
    assert!(apply_command(
        &start,
        &OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H1.into()],
            folder_id: Some(FOLDER_X.into()),
        },
        &known(&[HASH_H1]),
    )
    .is_err());
    // Other commands do not depend on book records and still work.
    assert!(apply_command(
        &start,
        &OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![HASH_H1.into()],
            folder_id: Some(FOLDER_F.into()),
        },
        &known(&[HASH_H1]),
    )
    .is_ok());
    // Empty array is an explicit no-op with no new stamp, even when the
    // (unused) target is unknown.
    let noop = apply_command(
        &start,
        &OrganizationCommand::SetFavorite {
            content_hashes: vec![],
            value: true,
        },
        &known(&[HASH_H1]),
    )
    .unwrap();
    assert_eq!(noop, before);
    let noop_move = apply_command(
        &start,
        &OrganizationCommand::MoveBooks {
            shelf_id: None,
            content_hashes: vec![],
            folder_id: Some(FOLDER_X.into()),
        },
        &known(&[HASH_H1]),
    )
    .unwrap();
    assert_eq!(noop_move, before);
    assert_eq!(start, before);
}

#[test]
fn nested_folder_projection_breaks_cycles_and_promotes_deleted_children() {
    let f1 = "00000000-0000-4000-8000-000000000101";
    let f2 = "00000000-0000-4000-8000-000000000102";
    let f3 = "00000000-0000-4000-8000-000000000103";
    let with_parent = |name: &str, parent: Option<&str>, counter: u64| FolderState {
        name: reg(name.to_string(), counter, DEVICE_A),
        parent_id: Some(reg(parent.map(str::to_string), counter, DEVICE_A)),
        deleted: None,
    };

    // f1 < f2, so the cycle is broken at f1 even though f2 is visited first.
    let cycle = state(
        vec![
            (f2, with_parent("二", Some(f1), 2)),
            (f1, with_parent("一", Some(f2), 1)),
            (f3, with_parent("三", Some(f1), 3)),
        ],
        vec![],
    );
    assert_eq!(effective_folder_parent(&cycle, f1), None);
    assert_eq!(effective_folder_parent(&cycle, f2), Some(f1.to_string()));
    assert_eq!(effective_folder_parent(&cycle, f3), Some(f1.to_string()));
    assert_eq!(effective_folder_depth(&cycle, f2), Some(2));

    let mut promoted = state(
        vec![
            (f1, with_parent("一", None, 1)),
            (f2, with_parent("二", Some(f1), 2)),
            (f3, with_parent("三", Some(f2), 3)),
        ],
        vec![(HASH_H1, book_folder(Some(f2), 5, DEVICE_A))],
    );
    promoted.folders.get_mut(f2).unwrap().deleted = Some(stamp(4, DEVICE_A));
    assert_eq!(effective_folder_id(&promoted, HASH_H1), Some(f1));
    assert_eq!(effective_folder_parent(&promoted, f3), Some(f1.to_string()));
    assert_eq!(effective_folder_ancestors(&promoted, f3), vec![f1.to_string()]);
    assert_eq!(
        promoted.books[HASH_H1]
            .folder_id
            .as_ref()
            .unwrap()
            .value
            .as_deref(),
        Some(f2)
    );

    let mut deleted_loop = state(
        vec![(f1, with_parent("环", Some(f1), 1))],
        vec![(HASH_H1, book_folder(Some(f1), 3, DEVICE_A))],
    );
    deleted_loop.folders.get_mut(f1).unwrap().deleted = Some(stamp(2, DEVICE_A));
    assert_eq!(effective_folder_id(&deleted_loop, HASH_H1), None);
}

#[test]
fn parent_registers_merge_by_stamp_and_advance_the_local_clock() {
    let a = state(
        vec![(FOLDER_F, FolderState {
            name: reg("A".into(), 1, DEVICE_A),
            parent_id: Some(reg(None, 5, DEVICE_A)),
            deleted: None,
        })],
        vec![],
    );
    let b = state(
        vec![(FOLDER_F, FolderState {
            name: reg("A".into(), 1, DEVICE_A),
            parent_id: Some(reg(Some(FOLDER_G.to_string()), 5, DEVICE_A)),
            deleted: None,
        })],
        vec![],
    );
    assert_eq!(merge_organization(&a, &b).unwrap().folders[FOLDER_F].parent_id,
        b.folders[FOLDER_F].parent_id);
    let merged = merge_organization(&a, &state(vec![(FOLDER_G, folder("G", 9, DEVICE_A))], vec![])).unwrap();
    assert_eq!(merged.folders[FOLDER_F].parent_id.as_ref().unwrap().value, None);
    assert_eq!(max_observed_counter(&merged), 9);
}

#[test]
fn nested_create_move_enforce_five_levels_and_no_cycles() {
    let ids = [
        "00000000-0000-4000-8000-000000000201",
        "00000000-0000-4000-8000-000000000202",
        "00000000-0000-4000-8000-000000000203",
        "00000000-0000-4000-8000-000000000204",
        "00000000-0000-4000-8000-000000000205",
        "00000000-0000-4000-8000-000000000206",
    ];
    let names = ["一", "二", "三", "四", "五", "六"];
    let mut envelope = envelope(DEVICE_A, 0, empty_organization());
    for index in 0..5 {
        envelope = apply_command(
            &envelope,
            &OrganizationCommand::CreateFolder {
                shelf_id: None,
                folder_id: ids[index].into(),
                name: names[index].into(),
                parent_id: (index > 0).then(|| ids[index - 1].to_string()),
            },
            &HashSet::new(),
        )
        .unwrap();
    }
    assert_eq!(
        effective_folder_ancestors(&envelope.state, ids[4]),
        ids[..4].iter().map(|id| id.to_string()).collect::<Vec<_>>()
    );
    assert_eq!(effective_folder_depth(&envelope.state, ids[4]), Some(5));
    assert_eq!(
        effective_folder_children(&envelope.state, Some(ids[0])),
        vec![ids[1].to_string()]
    );
    assert_eq!(
        effective_folder_descendants(&envelope.state, ids[0]),
        ids[1..5].iter().map(|id| id.to_string()).collect::<Vec<_>>()
    );

    let sixth = OrganizationCommand::CreateFolder {
        shelf_id: None,
        folder_id: ids[5].into(),
        name: names[5].into(),
        parent_id: Some(ids[4].into()),
    };
    assert!(apply_command(&envelope, &sixth, &HashSet::new())
        .unwrap_err()
        .contains("不能超过 5 层"));

    envelope = apply_command(
        &envelope,
        &OrganizationCommand::MoveFolder {
            shelf_id: None,
            folder_id: ids[4].into(),
            parent_id: None,
        },
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(effective_folder_depth(&envelope.state, ids[4]), Some(1));
    let cycle = OrganizationCommand::MoveFolder {
        shelf_id: None,
        folder_id: ids[0].into(),
        parent_id: Some(ids[3].into()),
    };
    assert!(apply_command(&envelope, &cycle, &HashSet::new())
        .unwrap_err()
        .contains("形成环"));
    let self_parent = OrganizationCommand::MoveFolder {
        shelf_id: None,
        folder_id: ids[0].into(),
        parent_id: Some(ids[0].into()),
    };
    assert!(apply_command(&envelope, &self_parent, &HashSet::new())
        .unwrap_err()
        .contains("自身"));
}

#[test]
fn nested_depth_clamps_for_remote_data_but_keeps_raw_parents() {
    let ids = [
        "00000000-0000-4000-8000-000000000301",
        "00000000-0000-4000-8000-000000000302",
        "00000000-0000-4000-8000-000000000303",
        "00000000-0000-4000-8000-000000000304",
        "00000000-0000-4000-8000-000000000305",
        "00000000-0000-4000-8000-000000000306",
        "00000000-0000-4000-8000-000000000307",
    ];
    let folders = ids
        .iter()
        .enumerate()
        .map(|(index, id)| {
            (
                *id,
                FolderState {
                    name: reg(format!("夹{index}"), index as u64 + 1, DEVICE_A),
                    parent_id: Some(reg(
                        (index > 0).then(|| ids[index - 1].to_string()),
                        index as u64 + 1,
                        DEVICE_A,
                    )),
                    deleted: None,
                },
            )
        })
        .collect();
    let deep = state(folders, vec![]);
    for id in ids {
        let depth = effective_folder_depth(&deep, id).unwrap();
        assert!(depth <= MAX_FOLDER_DEPTH);
        assert_eq!(effective_folder_ancestors(&deep, id).len() + 1, depth);
    }
    assert_eq!(effective_folder_depth(&deep, ids[5]), Some(5));
    assert_eq!(effective_folder_depth(&deep, ids[6]), Some(5));
    assert_eq!(effective_folder_parent(&deep, ids[5]), Some(ids[3].into()));
    assert_eq!(effective_folder_parent(&deep, ids[6]), Some(ids[3].into()));
    assert_eq!(
        effective_folder_ancestors(&deep, ids[5]),
        ids[..4].iter().map(|id| id.to_string()).collect::<Vec<_>>()
    );
    assert_eq!(
        effective_folder_children(&deep, Some(ids[3])),
        ids[4..].iter().map(|id| id.to_string()).collect::<Vec<_>>()
    );
    // Raw registers and original fifth-level nodes are not rewritten.
    assert_eq!(
        deep.folders[ids[6]]
            .parent_id
            .as_ref()
            .unwrap()
            .value
            .as_deref(),
        Some(ids[5])
    );
    assert_eq!(
        deep.folders[ids[4]]
            .parent_id
            .as_ref()
            .unwrap()
            .value
            .as_deref(),
        Some(ids[3])
    );
}

#[test]
fn two_independently_legal_moves_merge_without_creating_a_sixth_level() {
    let ids = [
        "00000000-0000-4000-8000-000000000401",
        "00000000-0000-4000-8000-000000000402",
        "00000000-0000-4000-8000-000000000403",
        "00000000-0000-4000-8000-000000000404",
        "00000000-0000-4000-8000-000000000405",
        "00000000-0000-4000-8000-000000000406",
    ];
    let [a, b, c, d, x, y] = ids;
    let base = state(
        vec![
            (a, FolderState {
                name: reg("a".into(), 1, DEVICE_A),
                parent_id: Some(reg(None, 1, DEVICE_A)),
                deleted: None,
            }),
            (b, FolderState {
                name: reg("b".into(), 1, DEVICE_A),
                parent_id: Some(reg(Some(a.into()), 1, DEVICE_A)),
                deleted: None,
            }),
            (c, FolderState {
                name: reg("c".into(), 1, DEVICE_A),
                parent_id: Some(reg(Some(b.into()), 1, DEVICE_A)),
                deleted: None,
            }),
            (d, FolderState {
                name: reg("d".into(), 1, DEVICE_A),
                parent_id: Some(reg(Some(c.into()), 1, DEVICE_A)),
                deleted: None,
            }),
            (x, FolderState {
                name: reg("x".into(), 1, DEVICE_A),
                parent_id: Some(reg(None, 1, DEVICE_A)),
                deleted: None,
            }),
            (y, FolderState {
                name: reg("y".into(), 1, DEVICE_A),
                parent_id: Some(reg(None, 1, DEVICE_A)),
                deleted: None,
            }),
        ],
        vec![],
    );
    let left = apply_command(
        &envelope(DEVICE_A, 1, base.clone()),
        &OrganizationCommand::MoveFolder {
            shelf_id: None,
            folder_id: a.into(),
            parent_id: Some(x.into()),
        },
        &HashSet::new(),
    )
    .unwrap()
    .state;
    let right = apply_command(
        &envelope(DEVICE_B, 1, base),
        &OrganizationCommand::MoveFolder {
            shelf_id: None,
            folder_id: x.into(),
            parent_id: Some(y.into()),
        },
        &HashSet::new(),
    )
    .unwrap()
    .state;
    assert_eq!(effective_folder_ancestors(&left, d).len(), 4);
    assert_eq!(effective_folder_ancestors(&right, d).len(), 3);

    let merged = merge_organization(&left, &right).unwrap();
    for id in ids {
        let depth = effective_folder_depth(&merged, id).unwrap();
        assert!(depth <= MAX_FOLDER_DEPTH);
        assert_eq!(effective_folder_ancestors(&merged, id).len() + 1, depth);
    }
    assert_eq!(effective_folder_depth(&merged, d), Some(5));
    assert_eq!(
        merged.folders[d].parent_id.as_ref().unwrap().value.as_deref(),
        Some(c)
    );
    assert_eq!(
        merged.folders[x].parent_id.as_ref().unwrap().value.as_deref(),
        Some(y)
    );
}

#[test]
fn folder_lifecycle_trims_names_and_keeps_permanent_tombstones() {
    let created = apply_command(
        &envelope(DEVICE_A, 0, empty_organization()),
        &OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "  科幻  ".into(),
            parent_id: None,
        },
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(created.state.folders[FOLDER_F].name.value, "科幻");
    assert_eq!(
        created.state.folders[FOLDER_F].name.stamp,
        stamp(1, DEVICE_A)
    );
    assert_eq!(
        created.state.folders[FOLDER_F].parent_id.as_ref().unwrap().value,
        None
    );
    assert_eq!(created.counter, 1);
    // A used UUID cannot be created again, live or tombstoned.
    assert!(apply_command(
        &created,
        &OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "另一个".into(),
            parent_id: None,
        },
        &HashSet::new(),
    )
    .is_err());
    let renamed = apply_command(
        &created,
        &OrganizationCommand::RenameFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "改名".into(),
        },
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(renamed.state.folders[FOLDER_F].name.value, "改名");
    let deleted = apply_command(
        &renamed,
        &OrganizationCommand::DeleteFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
        },
        &HashSet::new(),
    )
    .unwrap();
    // Deleting keeps the name register and only adds the tombstone.
    assert_eq!(deleted.state.folders[FOLDER_F].name.value, "改名");
    assert_eq!(
        deleted.state.folders[FOLDER_F].name.stamp,
        renamed.state.folders[FOLDER_F].name.stamp
    );
    assert_eq!(
        deleted.state.folders[FOLDER_F].deleted,
        Some(stamp(3, DEVICE_A))
    );
    // Deleting again is a no-op; creating or renaming the tombstoned UUID fails.
    let deleted_again = apply_command(
        &deleted,
        &OrganizationCommand::DeleteFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
        },
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(deleted_again, deleted);
    assert!(apply_command(
        &deleted,
        &OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "复活".into(),
            parent_id: None,
        },
        &HashSet::new(),
    )
    .is_err());
    assert!(apply_command(
        &deleted,
        &OrganizationCommand::RenameFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "复活".into(),
        },
        &HashSet::new(),
    )
    .is_err());
    assert!(apply_command(
        &deleted,
        &OrganizationCommand::DeleteFolder {
            shelf_id: None,
            folder_id: FOLDER_X.into(),
        },
        &HashSet::new(),
    )
    .is_err());
}

#[test]
fn folder_name_validation_uses_javascript_trim_and_code_points() {
    assert_eq!(js_trim("\u{FEFF}名\u{FEFF}"), "名");
    assert_eq!(js_trim("\u{0085}名\u{0085}"), "\u{0085}名\u{0085}");
    assert_eq!(js_trim("\t\r\n 名 \u{3000}\u{00A0}"), "名");
    assert_eq!(normalize_folder_name("  科幻  "), Ok("科幻".to_string()));
    assert!(normalize_folder_name("").is_err());
    assert!(normalize_folder_name(" \u{FEFF}\t").is_err());
    let forty = "😀".repeat(40);
    assert_eq!(normalize_folder_name(&forty), Ok(forty.clone()));
    assert!(normalize_folder_name(&"😀".repeat(41)).is_err());
    assert!(valid_folder_name(&forty));
    assert!(!valid_folder_name(" 名"));
    assert!(!valid_folder_name("名 "));
}

#[test]
fn command_and_state_json_are_camel_case_and_tagged() {
    let command = OrganizationCommand::MoveBooks {
        shelf_id: None,
        content_hashes: vec![HASH_H1.into()],
        folder_id: None,
    };
    assert_eq!(
        serde_json::to_string(&command).unwrap(),
        format!(r#"{{"type":"moveBooks","contentHashes":["{HASH_H1}"],"folderId":null}}"#)
    );
    assert_eq!(
        serde_json::from_str::<OrganizationCommand>(&serde_json::to_string(&command).unwrap())
            .unwrap(),
        command
    );
    assert_eq!(
        serde_json::to_string(&OrganizationCommand::CreateFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
            name: "科幻".into(),
            parent_id: None,
        })
        .unwrap(),
        format!(r#"{{"type":"createFolder","folderId":"{FOLDER_F}","name":"科幻"}}"#)
    );
    assert_eq!(
        serde_json::to_string(&OrganizationCommand::SetFavorite {
            content_hashes: vec![HASH_H1.into()],
            value: true,
        })
        .unwrap(),
        format!(r#"{{"type":"setFavorite","contentHashes":["{HASH_H1}"],"value":true}}"#)
    );
    assert_eq!(
        serde_json::to_string(&OrganizationCommand::DeleteFolder {
            shelf_id: None,
            folder_id: FOLDER_F.into(),
        })
        .unwrap(),
        format!(r#"{{"type":"deleteFolder","folderId":"{FOLDER_F}"}}"#)
    );
    let envelope = envelope(
        DEVICE_A,
        4,
        state(
            vec![(FOLDER_F, folder("科幻", 1, DEVICE_A))],
            vec![(
                HASH_H1,
                BookOrganization {
                    favorite: Some(reg(false, 2, DEVICE_A)),
                    folder_id: Some(reg(None, 3, DEVICE_A)),
                },
            )],
        ),
    );
    let json = serde_json::to_string(&envelope).unwrap();
    assert_eq!(
        json,
        format!(
            r#"{{"deviceId":"{DEVICE_A}","counter":4,"state":{{"schemaVersion":4,"folders":{{"{FOLDER_F}":{{"name":{{"value":"科幻","stamp":{{"counter":1,"deviceId":"{DEVICE_A}"}}}}}}}},"books":{{"{HASH_H1}":{{"favorite":{{"value":false,"stamp":{{"counter":2,"deviceId":"{DEVICE_A}"}}}},"folderId":{{"value":null,"stamp":{{"counter":3,"deviceId":"{DEVICE_A}"}}}}}}}}}}}}"#
        )
    );
    assert_eq!(
        serde_json::from_str::<OrganizationEnvelope>(&json).unwrap(),
        envelope
    );
    // Deleted markers are optional on the wire and omitted when absent.
    assert!(!json.contains("deleted"));
}

#[test]
fn validation_rejects_invalid_identity_hash_clock_and_names() {
    let valid = state(
        vec![(FOLDER_F, folder("科幻", 1, DEVICE_A))],
        vec![(
            HASH_H1,
            BookOrganization {
                favorite: Some(reg(true, 2, DEVICE_A)),
                folder_id: Some(reg(Some(FOLDER_F.to_string()), 3, DEVICE_A)),
            },
        )],
    );
    assert!(validate_organization(&valid).is_ok());
    assert!(validate_envelope(&envelope(DEVICE_A, 3, valid.clone())).is_ok());

    let mut wrong_version = valid.clone();
    wrong_version.schema_version = 5;
    assert!(validate_organization(&wrong_version).is_err());

    let uppercase_folder = state(
        vec![(FOLDER_F.to_uppercase().as_str(), folder("F", 1, DEVICE_A))],
        vec![],
    );
    assert!(validate_organization(&uppercase_folder).is_err());

    let bad_hash = state(
        vec![],
        vec![("not-a-hash", book_favorite(true, 1, DEVICE_A))],
    );
    assert!(validate_organization(&bad_hash).is_err());

    let zero_clock = state(vec![], vec![(HASH_H1, book_favorite(true, 0, DEVICE_A))]);
    assert!(validate_organization(&zero_clock).is_err());

    let untrimmed = state(vec![(FOLDER_F, folder(" F", 1, DEVICE_A))], vec![]);
    assert!(validate_organization(&untrimmed).is_err());

    let bad_target = state(
        vec![],
        vec![(HASH_H1, book_folder(Some("not-a-uuid"), 1, DEVICE_A))],
    );
    assert!(validate_organization(&bad_target).is_err());

    assert!(validate_envelope(&envelope("NOT-A-UUID", 0, empty_organization())).is_err());
    assert!(validate_envelope(&envelope(
        DEVICE_A,
        MAX_SAFE_COUNTER + 1,
        empty_organization()
    ))
    .is_err());
}

#[test]
fn clock_exhaustion_is_reported_without_overflow() {
    assert!(next_stamp(&envelope(DEVICE_A, MAX_SAFE_COUNTER, empty_organization())).is_err());
    let observed_at_limit = state(
        vec![],
        vec![(HASH_H1, book_favorite(true, MAX_SAFE_COUNTER, DEVICE_B))],
    );
    assert!(next_stamp(&envelope(DEVICE_A, 0, observed_at_limit)).is_err());
}

#[test]
fn legacy_v3_shelf_without_folder_fields_upgrades_and_rejects_v4_fields() {
    let legacy = serde_json::json!({
        "schemaVersion": 3, "folders": {}, "books": {},
        "shelves": { (FOLDER_F): {
            "name": reg("Shelf", 1, DEVICE_A),
            "kind": reg("manual", 1, DEVICE_A),
            "books": { (HASH_H1): reg(true, 2, DEVICE_A) },
            "createdAtMs": 123,
        } },
    });
    let state: LibraryOrganization = serde_json::from_value(legacy.clone()).unwrap();
    validate_organization(&state).unwrap();
    let merged = merge_organization(&state, &empty_organization()).unwrap();
    assert_eq!(merged.schema_version, ORGANIZATION_SCHEMA_VERSION);
    let mut expected = legacy.clone();
    expected["schemaVersion"] = json!(ORGANIZATION_SCHEMA_VERSION);
    assert_eq!(serde_json::to_value(&merged).unwrap(), expected);

    // Non-empty custom-shelf folders or bookFolders are rejected under org schema v3.
    let mut v3_with_folder = state.clone();
    v3_with_folder
        .shelves
        .get_mut(FOLDER_F)
        .unwrap()
        .folders
        .insert(FOLDER_G.into(), folder("Nested", 3, DEVICE_A));
    assert!(validate_organization(&v3_with_folder).is_err());

    let mut v3_with_placement = state;
    v3_with_placement
        .shelves
        .get_mut(FOLDER_F)
        .unwrap()
        .book_folders
        .insert(HASH_H1.into(), reg(None, 3, DEVICE_A));
    assert!(validate_organization(&v3_with_placement).is_err());

    // Under org schema v4, both are valid.
    v3_with_folder.schema_version = ORGANIZATION_SCHEMA_VERSION;
    validate_organization(&v3_with_folder).unwrap();
    v3_with_placement.schema_version = ORGANIZATION_SCHEMA_VERSION;
    validate_organization(&v3_with_placement).unwrap();
}

fn run_command(
    env: &OrganizationEnvelope,
    wire: serde_json::Value,
) -> Result<OrganizationEnvelope, String> {
    let command: OrganizationCommand = serde_json::from_value(wire).unwrap();
    apply_command(env, &command, &known(&[HASH_H1, HASH_H2]))
}

fn with_shelf(kind: CustomShelfKind) -> OrganizationEnvelope {
    run_command(&envelope(DEVICE_A, 0, empty_organization()), json!({
        "type": "upsertCustomShelf", "shelfId": SHELF, "kind": kind, "name": "Shelf",
        "bookHashes": [HASH_H1]
    })).unwrap()
}

fn create_in_shelf(
    env: &OrganizationEnvelope,
    id: &str,
    parent: Option<&str>,
    name: &str,
) -> Result<OrganizationEnvelope, String> {
    run_command(env, json!({
        "type": "createFolder", "shelfId": SHELF, "folderId": id, "parentId": parent, "name": name
    }))
}

#[test]
fn nested_manual_and_smart_shelf_lifecycle_is_isolated_from_main_library() {
    for kind in [CustomShelfKind::Manual, CustomShelfKind::Smart] {
        let mut env = with_shelf(kind);
        // Explicit null and omitted shelfId both address the main library.
        env = run_command(&env, json!({
            "type": "createFolder", "shelfId": null, "folderId": FOLDER_F, "name": "Main"
        })).unwrap();
        env = run_command(&env, json!({
            "type": "moveBooks", "contentHashes": [HASH_H1], "folderId": FOLDER_F
        })).unwrap();
        env = run_command(&env, json!({
            "type": "setFavorite", "contentHashes": [HASH_H1], "value": true
        })).unwrap();
        let before = env.state.clone();

        // The same UUID can be used independently in each namespace.
        env = create_in_shelf(&env, FOLDER_F, None, "Root").unwrap();
        env = create_in_shelf(&env, FOLDER_G, None, "Second").unwrap();
        env = create_in_shelf(&env, FOLDER_X, Some(FOLDER_G), "Child").unwrap();
        env = run_command(&env, json!({
            "type": "renameFolder", "shelfId": SHELF, "folderId": FOLDER_G, "name": "  Renamed  "
        })).unwrap();
        env = run_command(&env, json!({
            "type": "moveFolder", "shelfId": SHELF, "folderId": FOLDER_G, "parentId": FOLDER_F
        })).unwrap();
        let move_books = json!({
            "type": "moveBooks", "shelfId": SHELF, "folderId": FOLDER_G,
            "contentHashes": [HASH_H1, HASH_H2, HASH_H1]
        });
        env = run_command(&env, move_books.clone()).unwrap();
        let shelf = &env.state.shelves[SHELF];
        assert_eq!(shelf.folders[FOLDER_G].name.value, "Renamed");
        assert_eq!(project_folders(&shelf.folders).depth_by_id[FOLDER_X], 3);
        assert_eq!(shelf.book_folders.len(), 2);
        assert_eq!(shelf.book_folders[HASH_H1], reg(Some(FOLDER_G.into()), env.counter, DEVICE_A));
        assert_eq!(shelf.book_folders[HASH_H2], shelf.book_folders[HASH_H1]);
        assert_eq!(env.state.books, before.books);
        assert_eq!(env.state.folders, before.folders);

        let delete = json!({"type": "deleteFolder", "shelfId": SHELF, "folderId": FOLDER_G});
        env = run_command(&env, delete.clone()).unwrap();
        assert_eq!(run_command(&env, delete).unwrap(), env);
        assert!(run_command(&env, move_books).unwrap_err().contains("已解散"));
        assert!(create_in_shelf(&env, FOLDER_G, None, "Reused").is_err());
        env = run_command(&env, json!({
            "type": "moveBooks", "shelfId": SHELF, "folderId": null, "contentHashes": [HASH_H1]
        })).unwrap();
        let cleared_at = env.counter;
        env = run_command(&env, json!({
            "type": "upsertCustomShelf", "shelfId": SHELF, "kind": kind, "name": "Edited"
        })).unwrap();
        let shelf = &env.state.shelves[SHELF];
        assert!(shelf.folders[FOLDER_G].deleted.is_some());
        assert_eq!(parent_value(&shelf.folders[FOLDER_X]), Some(FOLDER_G));
        assert_eq!(project_folders(&shelf.folders).parent_by_id[FOLDER_X].as_deref(), Some(FOLDER_F));
        assert_eq!(shelf.book_folders[HASH_H1], reg(None, cleared_at, DEVICE_A));
        assert_eq!(shelf.book_folders[HASH_H2].value.as_deref(), Some(FOLDER_G));
        assert_eq!(shelf.books, before.shelves[SHELF].books);
        assert_eq!(env.state.books, before.books);
        assert_eq!(env.state.folders, before.folders);
        validate_envelope(&env).unwrap();
        let wire = serde_json::to_value(&env).unwrap();
        assert_eq!(wire["state"]["shelves"][SHELF]["bookFolders"][HASH_H2]["value"], FOLDER_G);
        assert_eq!(serde_json::from_value::<OrganizationEnvelope>(wire).unwrap(), env);
    }
}

#[test]
fn shelf_placement_rejects_cycles_overdeep_subtrees_and_duplicate_effective_siblings() {
    let ids = [FOLDER_F, FOLDER_G, FOLDER_X, DEVICE_A, DEVICE_B];
    let mut env = with_shelf(CustomShelfKind::Manual);
    let mut parent = None;
    for (id, name) in ids.into_iter().zip(["One", "Two", "Three", "Four", "Five"]) {
        env = create_in_shelf(&env, id, parent, name).unwrap();
        parent = Some(id);
    }
    assert!(create_in_shelf(&env, DEVICE_C, parent, "Six").unwrap_err().contains('5'));
    let move_to = |id: &str, parent: &str| json!({
        "type": "moveFolder", "shelfId": SHELF, "folderId": id, "parentId": parent
    });
    assert!(run_command(&env, move_to(FOLDER_F, ids[4])).unwrap_err().contains('环'));
    assert!(create_in_shelf(&env, DEVICE_C, None, "  ").is_err());
    assert!(create_in_shelf(&env, DEVICE_C, Some(FOLDER_F), " Two ").unwrap_err().contains("同名"));
    env = create_in_shelf(&env, DEVICE_C, None, "Two").unwrap();
    assert!(run_command(&env, move_to(FOLDER_F, DEVICE_C)).unwrap_err().contains('5'));
    assert!(run_command(&env, move_to(DEVICE_C, FOLDER_F)).unwrap_err().contains("同名"));
    assert!(run_command(&env, json!({
        "type": "renameFolder", "shelfId": SHELF, "folderId": DEVICE_C, "name": "One"
    })).unwrap_err().contains("同名"));
    env = run_command(&env, json!({
        "type": "deleteFolder", "shelfId": SHELF, "folderId": FOLDER_G
    })).unwrap();
    // Three is now an effective child of One, not a child of Two.
    assert!(create_in_shelf(&env, SHELF, Some(FOLDER_F), "Three").unwrap_err().contains("同名"));
    env = create_in_shelf(&env, SHELF, Some(FOLDER_F), "Another").unwrap();
    assert!(run_command(&env, json!({
        "type": "renameFolder", "shelfId": SHELF, "folderId": FOLDER_X, "name": "Another"
    })).unwrap_err().contains("同名"));
    // The historical main-library reducer still accepts duplicates.
    for id in [FOLDER_F, FOLDER_G] {
        env = run_command(&env, json!({
            "type": "createFolder", "folderId": id, "name": "Same"
        })).unwrap();
    }
}

#[test]
fn shelf_commands_reject_invalid_missing_deleted_and_cross_namespace_targets() {
    let env = create_in_shelf(&with_shelf(CustomShelfKind::Manual), FOLDER_F, None, "A").unwrap();
    let env = run_command(&env, json!({
        "type": "upsertCustomShelf", "shelfId": DEVICE_B, "name": "B", "kind": "smart"
    })).unwrap();
    let env = run_command(&env, json!({
        "type": "createFolder", "folderId": FOLDER_F, "name": "Main"
    })).unwrap();
    assert!(run_command(&env, json!({
        "type": "moveBooks", "shelfId": DEVICE_B, "contentHashes": [HASH_H1], "folderId": FOLDER_F
    })).unwrap_err().contains("文件夹不存在"));
    assert!(run_command(&env, json!({
        "type": "createFolder", "shelfId": DEVICE_B, "folderId": FOLDER_G, "parentId": FOLDER_F, "name": "B"
    })).unwrap_err().contains("父文件夹不存在"));
    for bad in ["bad".to_string(), "c".repeat(64)] {
        assert!(run_command(&env, json!({
            "type": "moveBooks", "shelfId": SHELF, "folderId": null, "contentHashes": [HASH_H1, bad]
        })).is_err());
    }
    let env = run_command(&env, json!({"type": "deleteCustomShelf", "shelfId": SHELF})).unwrap();
    for (id, error) in [
        ("", "无效的书架 ID"),
        (&SHELF.to_uppercase(), "无效的书架 ID"),
        (DEVICE_C, "书架不存在"),
        (SHELF, "书架已删除"),
    ] {
        for mut command in [
            json!({"type": "createFolder", "folderId": FOLDER_G, "name": "Test"}),
            json!({"type": "renameFolder", "folderId": FOLDER_F, "name": "Test"}),
            json!({"type": "moveFolder", "folderId": FOLDER_F, "parentId": null}),
            json!({"type": "deleteFolder", "folderId": FOLDER_F}),
            json!({"type": "moveBooks", "folderId": null, "contentHashes": []}),
        ] {
            command["shelfId"] = json!(id);
            let decoded: OrganizationCommand = serde_json::from_value(command.clone()).unwrap();
            assert_eq!(serde_json::to_value(&decoded).unwrap(), command);
            assert!(apply_command(&env, &decoded, &HashSet::new()).unwrap_err().contains(error));
        }
    }
    assert!(serde_json::from_value::<OrganizationCommand>(json!({
        "type": "deleteFolder", "shelfId": 1, "folderId": FOLDER_F
    })).is_err());
}

#[test]
fn concurrent_shelf_folder_edits_and_tombstones_converge_and_advance_clocks() {
    let base = create_in_shelf(&with_shelf(CustomShelfKind::Smart), FOLDER_F, None, "Root").unwrap();
    let base = create_in_shelf(&base, FOLDER_G, None, "Other").unwrap();
    let mut left = run_command(&base, json!({
        "type": "renameFolder", "shelfId": SHELF, "folderId": FOLDER_G, "name": "Edited"
    })).unwrap();
    let mut right = run_command(&envelope(DEVICE_B, 0, base.state.clone()), json!({
        "type": "moveFolder", "shelfId": SHELF, "folderId": FOLDER_G, "parentId": FOLDER_F
    })).unwrap();
    assert_eq!(max_observed_counter(&left.state), left.counter);
    assert_eq!(max_observed_counter(&right.state), right.counter);
    left = run_command(&left, json!({
        "type": "deleteFolder", "shelfId": SHELF, "folderId": FOLDER_G
    })).unwrap();
    assert_eq!(max_observed_counter(&left.state), left.counter);
    right = run_command(&right, json!({
        "type": "moveBooks", "shelfId": SHELF, "folderId": FOLDER_G, "contentHashes": [HASH_H1]
    })).unwrap();
    let merged = merge_organization(&left.state, &right.state).unwrap();
    assert_eq!(merged, merge_organization(&right.state, &left.state).unwrap());
    assert_eq!(merged, merge_organization(&merged, &base.state).unwrap());
    assert_eq!(merged, merge_organization(&merged, &merged).unwrap());
    let shelf = &merged.shelves[SHELF];
    let edited = &shelf.folders[FOLDER_G];
    assert_eq!(edited.name.value, "Edited");
    assert_eq!(parent_value(edited), Some(FOLDER_F));
    assert_eq!(edited.deleted, Some(stamp(left.counter, DEVICE_A)));
    assert_eq!(shelf.book_folders[HASH_H1].value.as_deref(), Some(FOLDER_G));
    validate_organization(&merged).unwrap();

    let cleared = run_command(&envelope(DEVICE_A, 0, merged.clone()), json!({
        "type": "moveBooks", "shelfId": SHELF, "folderId": null, "contentHashes": [HASH_H1]
    })).unwrap();
    assert_eq!(cleared.counter, right.counter + 1);
    assert_eq!(cleared.state.shelves[SHELF].book_folders[HASH_H1].value, None);
    assert_eq!(merge_organization(&merged, &cleared.state).unwrap(), cleared.state);
    let received = merge_into_envelope(&base, &cleared.state).unwrap();
    assert_eq!(received.counter, cleared.counter);
    assert_eq!(next_stamp(&envelope(DEVICE_B, 0, received.state)).unwrap().counter, cleared.counter + 1);
}

#[test]
fn shelf_folder_wire_rejects_malformed_maps_registers_and_tombstones() {
    let base = serde_json::to_value(with_shelf(CustomShelfKind::Manual).state).unwrap();
    let name = reg("Folder", 2, DEVICE_A);
    for fields in [
        json!({"folders": null}),
        json!({"folders": []}),
        json!({"folders": {"bad": {"name": name}}}),
        json!({"folders": {FOLDER_F: {"name": reg(" Space", 2, DEVICE_A)}}}),
        json!({"folders": {FOLDER_F: {"name": name, "parentId": null}}}),
        json!({"folders": {FOLDER_F: {"name": name, "parentId": reg("bad", 3, DEVICE_A)}}}),
        json!({"folders": {FOLDER_F: {"name": name, "deleted": null}}}),
        json!({"folders": {FOLDER_F: {"name": name, "deleted": stamp(0, DEVICE_A)}}}),
        json!({"bookFolders": null}),
        json!({"bookFolders": []}),
        json!({"bookFolders": {"bad": reg(FOLDER_F, 2, DEVICE_A)}}),
        json!({"bookFolders": {HASH_H1: null}}),
        json!({"bookFolders": {HASH_H1: {"stamp": stamp(2, DEVICE_A)}}}),
        json!({"bookFolders": {HASH_H1: reg("bad", 2, DEVICE_A)}}),
        json!({"bookFolders": {HASH_H1: reg(FOLDER_F, MAX_SAFE_COUNTER + 1, DEVICE_A)}}),
        json!({"bookFolders": {HASH_H1: reg(FOLDER_F, 2, "bad")}}),
    ] {
        let mut raw = base.clone();
        raw["shelves"][SHELF].as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        if let Ok(state) = serde_json::from_value::<LibraryOrganization>(raw) {
            assert!(validate_organization(&state).is_err(), "accepted {fields}");
        }
    }
}

#[test]
fn custom_shelves_crdt_converges_concurrent_edits_and_permanent_delete() {
    let shelf_a = "00000000-0000-4000-8000-000000000081";
    let shelf_smart = "00000000-0000-4000-8000-000000000082";
    let hash_h3 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    let known: HashSet<String> = [HASH_H1, HASH_H2, hash_h3].into_iter().map(String::from).collect();

    let mut env_a = envelope(DEVICE_A, 0, empty_organization());
    env_a = apply_command(
        &env_a,
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: shelf_a.into(),
            name: "  轻小说  ".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: None,
            created_at_ms: Some(1_700_000_000_000),
        },
        &known,
    )
    .unwrap();
    env_a = apply_command(
        &env_a,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: shelf_a.into(),
            content_hashes: vec![HASH_H1.into()],
            member: true,
        },
        &known,
    )
    .unwrap();

    // Device B receives initial shelf, adds HASH_H2 and creates a smart shelf while Device A adds hash_h3.
    let mut env_b = envelope(DEVICE_B, 0, env_a.state.clone());
    env_b = apply_command(
        &env_b,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: shelf_a.into(),
            content_hashes: vec![HASH_H2.into()],
            member: true,
        },
        &known,
    )
    .unwrap();
    env_b = apply_command(
        &env_b,
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: shelf_smart.into(),
            name: "在读科幻".into(),
            kind: CustomShelfKind::Smart,
            rule: Some(SmartShelfRule {
                statuses: vec!["reading".into()],
                favorites_only: Some(true),
                tags: vec![" 科幻 ".into(), "科幻".into()],
                authors: vec!["刘慈欣".into()],
                languages: vec![],
                query: None,
            }),
            book_hashes: None,
            created_at_ms: Some(1_700_000_000_500),
        },
        &known,
    )
    .unwrap();

    env_a = apply_command(
        &env_a,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: shelf_a.into(),
            content_hashes: vec![hash_h3.into()],
            member: true,
        },
        &known,
    )
    .unwrap();

    let ab = merge_organization(&env_a.state, &env_b.state).unwrap();
    let ba = merge_organization(&env_b.state, &env_a.state).unwrap();
    assert_eq!(ab, ba);
    assert_eq!(ab.schema_version, ORGANIZATION_SCHEMA_VERSION);
    assert_eq!(ab.shelves[shelf_a].name.value, "轻小说");
    assert!(ab.shelves[shelf_a].books[HASH_H1].value);
    assert!(ab.shelves[shelf_a].books[HASH_H2].value);
    assert!(ab.shelves[shelf_a].books[hash_h3].value);
    assert_eq!(ab.shelves[shelf_smart].kind.value, CustomShelfKind::Smart);
    assert_eq!(
        ab.shelves[shelf_smart].rule.as_ref().unwrap().value.tags,
        vec!["科幻".to_string()]
    );

    // Permanent tombstone beats concurrent edit and never resurrects.
    let deleted = apply_command(
        &envelope(DEVICE_A, 10, ab.clone()),
        &OrganizationCommand::DeleteCustomShelf {
            shelf_id: shelf_a.into(),
        },
        &known,
    )
    .unwrap();
    let resurrected_attempt = apply_command(
        &envelope(DEVICE_B, 20, ab),
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: shelf_a.into(),
            content_hashes: vec![HASH_H1.into()],
            member: true,
        },
        &known,
    )
    .unwrap();
    let after_delete = merge_organization(&deleted.state, &resurrected_attempt.state).unwrap();
    let after_delete_rev = merge_organization(&resurrected_attempt.state, &deleted.state).unwrap();
    assert_eq!(after_delete, after_delete_rev);
    assert!(after_delete.shelves[shelf_a].deleted.is_some());
    assert!(after_delete.shelves[shelf_smart].deleted.is_none());

    // Org v1/v2 with non-empty shelves is rejected.
    let mut bad_v2 = deleted.state.clone();
    bad_v2.schema_version = 2;
    assert!(validate_organization(&bad_v2).is_err());
}

#[test]
fn custom_shelf_membership_enforces_stored_register_limit_atomically() {
    let hash_at = |n: usize| format!("{n:064x}");
    let initial_hashes: Vec<String> = (1..=MAX_CUSTOM_SHELF_BOOKS).map(hash_at).collect();
    let removed_hash = initial_hashes[MAX_CUSTOM_SHELF_BOOKS - 1].clone();
    let overflow_hash = hash_at(MAX_CUSTOM_SHELF_BOOKS + 1);
    let mut all_known: HashSet<String> = initial_hashes.iter().cloned().collect();
    all_known.insert(overflow_hash.clone());

    let mut env = apply_command(
        &envelope(DEVICE_A, 0, empty_organization()),
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: SHELF.into(),
            name: "Cap".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: Some(initial_hashes.clone()),
            created_at_ms: Some(1_000),
        },
        &all_known,
    )
    .unwrap();
    // Removing one member writes `false` while keeping all 5,000 stored CRDT registers.
    env = apply_command(
        &env,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![removed_hash.clone()],
            member: false,
        },
        &all_known,
    )
    .unwrap();
    assert_eq!(env.state.shelves[SHELF].books.len(), MAX_CUSTOM_SHELF_BOOKS);
    validate_organization(&env.state).unwrap();

    // Pushing past 5,000 stored registers via SetCustomShelfBooks rejects atomically without mutating state.
    let before = env.clone();
    let err = apply_command(
        &env,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![removed_hash.clone(), overflow_hash.clone()],
            member: true,
        },
        &all_known,
    )
    .unwrap_err();
    assert!(err.contains("5000"), "unexpected error: {err}");
    assert_eq!(env, before);

    // Pushing past 5,000 stored registers via UpsertCustomShelf rejects atomically.
    let err = apply_command(
        &env,
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: SHELF.into(),
            name: "Cap".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: Some(vec![overflow_hash.clone()]),
            created_at_ms: None,
        },
        &all_known,
    )
    .unwrap_err();
    assert!(err.contains("5000"), "unexpected error: {err}");
    assert_eq!(env, before);

    // Creating a shelf with > 5,000 distinct known hashes rejects instead of truncating.
    let mut too_many = initial_hashes;
    too_many.push(overflow_hash);
    let err = apply_command(
        &envelope(DEVICE_A, 0, empty_organization()),
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: SHELF.into(),
            name: "TooMany".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: Some(too_many),
            created_at_ms: Some(1_000),
        },
        &all_known,
    )
    .unwrap_err();
    assert!(err.contains("5000"), "unexpected error: {err}");

    // Operations at the 5,000 cap that reuse stored keys or only rename still succeed and validate.
    let reenabled = apply_command(
        &env,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![removed_hash.clone()],
            member: true,
        },
        &all_known,
    )
    .unwrap();
    assert!(reenabled.state.shelves[SHELF].books[&removed_hash].value);
    let renamed = apply_command(
        &reenabled,
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: SHELF.into(),
            name: "Renamed".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: None,
            created_at_ms: None,
        },
        &all_known,
    )
    .unwrap();
    assert_eq!(renamed.state.shelves[SHELF].name.value, "Renamed");
    assert_eq!(renamed.state.shelves[SHELF].books.len(), MAX_CUSTOM_SHELF_BOOKS);
    validate_organization(&renamed.state).unwrap();
}

#[test]
fn merge_rejects_two_valid_5000_register_replicas_that_union_to_5001() {
    let hash_at = |n: usize| format!("{n:064x}");
    let shared_hashes: Vec<String> = (1..MAX_CUSTOM_SHELF_BOOKS).map(hash_at).collect();
    let hash_a = hash_at(MAX_CUSTOM_SHELF_BOOKS);
    let hash_b = hash_at(MAX_CUSTOM_SHELF_BOOKS + 1);
    let mut all_known: HashSet<String> = shared_hashes.iter().cloned().collect();
    all_known.insert(hash_a.clone());
    all_known.insert(hash_b.clone());

    let mut base = apply_command(
        &envelope(DEVICE_A, 0, empty_organization()),
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: SHELF.into(),
            name: "Shared".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: Some(shared_hashes.clone()),
            created_at_ms: Some(1_000),
        },
        &all_known,
    )
    .unwrap();
    // Include a false membership register in the shared 4,999 keys.
    base = apply_command(
        &base,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![shared_hashes[0].clone()],
            member: false,
        },
        &all_known,
    )
    .unwrap();

    let replica_a = apply_command(
        &base,
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![hash_a.clone()],
            member: true,
        },
        &all_known,
    )
    .unwrap();
    let replica_b = apply_command(
        &envelope(DEVICE_B, base.counter, base.state.clone()),
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![hash_b.clone()],
            member: true,
        },
        &all_known,
    )
    .unwrap();

    assert_eq!(replica_a.state.shelves[SHELF].books.len(), MAX_CUSTOM_SHELF_BOOKS);
    assert_eq!(replica_b.state.shelves[SHELF].books.len(), MAX_CUSTOM_SHELF_BOOKS);
    validate_organization(&replica_a.state).unwrap();
    validate_organization(&replica_b.state).unwrap();

    let err_ab = merge_organization(&replica_a.state, &replica_b.state).unwrap_err();
    assert!(err_ab.contains("5000"), "unexpected error: {err_ab}");
    let err_ba = merge_organization(&replica_b.state, &replica_a.state).unwrap_err();
    assert!(err_ba.contains("5000"), "unexpected error: {err_ba}");
    let err_env = merge_into_envelope(&replica_a, &replica_b.state).unwrap_err();
    assert!(err_env.contains("5000"), "unexpected error: {err_env}");

    // Merging two 5,000-register replicas with the same 5,000 keys stays at 5,000 and validates.
    let replica_b_same_key = apply_command(
        &envelope(DEVICE_B, base.counter, base.state),
        &OrganizationCommand::SetCustomShelfBooks {
            shelf_id: SHELF.into(),
            content_hashes: vec![hash_a],
            member: false,
        },
        &all_known,
    )
    .unwrap();
    let merged_at_cap = merge_organization(&replica_a.state, &replica_b_same_key.state).unwrap();
    assert_eq!(merged_at_cap.shelves[SHELF].books.len(), MAX_CUSTOM_SHELF_BOOKS);
    validate_organization(&merged_at_cap).unwrap();
}

#[test]
fn upsert_rejects_new_shelf_when_512_tombstoned_shelves_exist() {
    let mut org = state(vec![], vec![]);
    for i in 0..super::shelves::MAX_STORED_CUSTOM_SHELVES {
        let id = format!("00000000-0000-4000-8000-{:012}", 1000 + i);
        org.shelves.insert(
            id,
            CustomShelfState {
                name: reg(format!("Old {i}"), 1, DEVICE_A),
                kind: reg(CustomShelfKind::Manual, 1, DEVICE_A),
                rule: None,
                books: BTreeMap::new(),
                folders: BTreeMap::new(),
                book_folders: BTreeMap::new(),
                created_at_ms: 1_700_000_000_000 + i as u64,
                deleted: Some(stamp(2, DEVICE_A)),
            },
        );
    }
    validate_organization(&org).unwrap();
    let env = envelope(DEVICE_A, 2, org);
    let err = apply_command(
        &env,
        &OrganizationCommand::UpsertCustomShelf {
            shelf_id: "00000000-0000-4000-8000-000000009999".into(),
            name: "Overflow".into(),
            kind: CustomShelfKind::Manual,
            rule: None,
            book_hashes: None,
            created_at_ms: Some(1_700_000_001_000),
        },
        &HashSet::new(),
    )
    .unwrap_err();
    assert!(err.contains("512"), "unexpected error: {err}");
}
