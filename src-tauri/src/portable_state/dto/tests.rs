use super::*;

mod archive_identity_tests {
    use super::*;

    #[test]
    fn obfuscated_zip_keys_roundtrip_locators_and_notes() {
        for key in [
            "OEBPS/Text/a?b#c%20.xhtml",
            "Text/*?:|.xhtml",
            "Text/%2e%2e.xhtml",
            "Text/%00.xhtml",
        ] {
            assert!(valid_chapter_path(key));
            let json = serde_json::json!({
                "locatorVersion": 1, "chapterPath": key, "spineIndexHint": 0,
                "target": { "kind": "chapter-start" }
            });
            let locator: Locator = serde_json::from_value(json.clone()).unwrap();
            validate_locator(&locator).unwrap();
            assert_eq!(serde_json::to_value(locator).unwrap(), json);
            let json = serde_json::json!({
                "chapterPath": key, "spineIndexHint": 0, "textProfile": TEXT_PROFILE,
                "startTextOffset": 0, "endTextOffset": 2,
                "startTextSnippet": "正文", "endTextSnippet": "正文", "selectedText": "正文",
                "content": "note", "createdAtMs": 1
            });
            let note: NoteValue = serde_json::from_value(json.clone()).unwrap();
            validate_note(&note).unwrap();
            assert_eq!(serde_json::to_value(note).unwrap(), json);
        }
        for key in ["", "/a", "C:/a", "a\\b", "a/../b", "a//b", "a/./b", "a/\0b"] {
            assert!(!valid_chapter_path(key));
        }
    }
}

mod note_highlight_contract_tests {
    use super::*;
    use serde_json::{json, Value};

    fn note_json(overrides: Value) -> Value {
        let mut base = json!({
            "chapterPath": "OEBPS/Text/chapter.xhtml",
            "spineIndexHint": 0,
            "textProfile": TEXT_PROFILE,
            "startTextOffset": 0,
            "endTextOffset": 2,
            "startTextSnippet": "正文",
            "endTextSnippet": "正文",
            "selectedText": "正文",
            "content": "note",
            "createdAtMs": 1
        });
        let object = base.as_object_mut().unwrap();
        for (key, value) in overrides.as_object().unwrap() {
            object.insert(key.clone(), value.clone());
        }
        base
    }

    fn parse(value: Value) -> NoteValue {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn nested_organization_accepts_legacy_and_rejects_future_versions() {
        let device = "00000000-0000-4000-8000-000000000001";
        let folder = "00000000-0000-4000-8000-000000000010";
        let legacy = json!({
            "schemaVersion":7,
            "books":{},
            "organization":{"schemaVersion":1,"folders":{folder:{
                "name":{"value":"旧根","stamp":{"deviceId":device,"counter":1}}
            }},"books":{}}
        });
        let parsed = parse_portable_state_value(legacy).unwrap();
        assert_eq!(parsed.schema_version, 7);
        assert_eq!(parsed.organization.schema_version, 4);
        assert_eq!(parsed.organization.folders[folder].parent_id, None);

        let nested = json!({
            "schemaVersion":8,
            "books":{},
            "organization":{"schemaVersion":2,"folders":{folder:{
                "name":{"value":"新根","stamp":{"deviceId":device,"counter":1}},
                "parentId":{"value":null,"stamp":{"deviceId":device,"counter":1}}
            }},"books":{}}
        });
        let parsed = parse_portable_state_value(nested).unwrap();
        assert_eq!(parsed.schema_version, 8);
        assert_eq!(parsed.organization.schema_version, 4);
        assert_eq!(parsed.organization.folders[folder].parent_id.as_ref().unwrap().value, None);

        let mut future_org = json!({
            "schemaVersion":12,
            "books":{},
            "organization":{"schemaVersion":4,"folders":{},"books":{}}
        });
        future_org["organization"]["schemaVersion"] = json!(5);
        assert!(parse_portable_state_value(future_org).is_err());
        let mut future_state = json!({
            "schemaVersion":12,
            "books":{},
            "organization":{"schemaVersion":4,"folders":{},"books":{}}
        });
        future_state["schemaVersion"] = json!(13);
        assert!(parse_portable_state_value(future_state).is_err());

        // Custom shelves and readingActivity require PortableState v10.
        let hash = "a".repeat(64);
        let shelf = "00000000-0000-4000-8000-000000000020";
        let v10 = json!({
            "schemaVersion": 10,
            "books": {},
            "organization": {
                "schemaVersion": 3,
                "folders": {},
                "books": {},
                "shelves": {
                    shelf: {
                        "name": { "value": "名著", "stamp": { "deviceId": device, "counter": 1 } },
                        "kind": { "value": "manual", "stamp": { "deviceId": device, "counter": 1 } },
                        "createdAtMs": 1000,
                        "books": { hash.clone(): { "value": true, "stamp": { "deviceId": device, "counter": 2 } } }
                    }
                }
            },
            "readingActivity": {
                device: {
                    "2026-10-12": {
                        hash: { "seconds": 180, "hours": { "21": 180 }, "firstMinute": 1260, "lastMinute": 1263 }
                    }
                }
            }
        });
        let parsed_v10 = parse_portable_state_value(v10.clone()).unwrap();
        assert_eq!(parsed_v10.schema_version, 10);
        assert_eq!(parsed_v10.organization.shelves.len(), 1);
        assert_eq!(parsed_v10.reading_activity[device]["2026-10-12"][&"a".repeat(64)].seconds, 180);

        let mut v9_with_v10_data = v10;
        v9_with_v10_data["schemaVersion"] = json!(9);
        assert!(parse_portable_state_value(v9_with_v10_data).is_err());

        // PortableState v11: book reviews require schemaVersion 11 and support null LWW tombstones.
        let v11 = json!({
            "schemaVersion": 11,
            "books": {
                "a".repeat(64): {
                    "metadata": {
                        "stamp": { "deviceId": device, "counter": 1 },
                        "value": { "title": "Book", "creator": "Author", "fileName": "book.epub", "addedAtMs": 1 }
                    },
                    "progress": { "versions": [] },
                    "bookmarks": {},
                    "notes": {},
                    "review": {
                        "stamp": { "deviceId": device, "counter": 2 },
                        "value": {
                            "rating": 9,
                            "comment": "余韵悠长",
                            "dimensions": [
                                { "id": "plot", "label": "剧情", "score": 9 },
                                { "id": "writing", "label": "文笔", "score": 8 },
                                { "id": "character", "label": "人物", "score": 10 }
                            ],
                            "dimensionPreset": "fiction",
                            "tags": ["轻小说", "治愈"],
                            "featuredQuote": "夜色落在书页上。",
                            "bangumi": {
                                "subjectId": 42,
                                "subjectName": "Hoshimi",
                                "subjectNameCn": "星美君",
                                "collectionType": 2,
                                "lastSyncedAtMs": 5000
                            },
                            "updatedAtMs": 5000
                        }
                    }
                }
            },
            "organization": { "schemaVersion": 3, "folders": {}, "books": {} }
        });
        let parsed_v11 = parse_portable_state_value(v11.clone()).unwrap();
        assert_eq!(parsed_v11.schema_version, 11);
        assert_eq!(parsed_v11.organization.schema_version, 4);
        // Normalized org v4 writes portable schemaVersion 12; raw v3 org with review writes 11.
        assert_eq!(
            portable_schema_version(&parsed_v11.books, &parsed_v11.organization, &parsed_v11.reading_activity),
            12
        );
        let mut v3_org = parsed_v11.organization.clone();
        v3_org.schema_version = 3;
        assert_eq!(
            portable_schema_version(&parsed_v11.books, &v3_org, &parsed_v11.reading_activity),
            11
        );
        let mut v10_with_review = v11.clone();
        v10_with_review["schemaVersion"] = json!(10);
        assert!(parse_portable_state_value(v10_with_review).is_err());

        let mut v11_tombstone = v11;
        v11_tombstone["books"]["a".repeat(64)]["review"]["value"] = json!(null);
        let parsed_tombstone = parse_portable_state_value(v11_tombstone).unwrap();
        assert!(parsed_tombstone.books[&"a".repeat(64)].review.as_ref().unwrap().value.is_none());

        // PortableState v12 + org v4: custom-shelf folders/bookFolders require org v4 and state v12.
        let v12 = json!({
            "schemaVersion": 12,
            "books": {},
            "organization": {
                "schemaVersion": 4,
                "folders": {},
                "books": {},
                "shelves": {
                    shelf: {
                        "name": { "value": "名著", "stamp": { "deviceId": device, "counter": 1 } },
                        "kind": { "value": "manual", "stamp": { "deviceId": device, "counter": 1 } },
                        "createdAtMs": 1000,
                        "folders": {
                            folder: {
                                "name": { "value": "子夹", "stamp": { "deviceId": device, "counter": 2 } },
                                "parentId": { "value": null, "stamp": { "deviceId": device, "counter": 2 } }
                            }
                        },
                        "bookFolders": {
                            "a".repeat(64): { "value": folder, "stamp": { "deviceId": device, "counter": 3 } }
                        }
                    }
                }
            }
        });
        let parsed_v12 = parse_portable_state_value(v12.clone()).unwrap();
        assert_eq!(parsed_v12.schema_version, 12);
        assert_eq!(parsed_v12.organization.schema_version, 4);
        assert!(parsed_v12.organization.has_custom_shelf_folders());

        // Reject custom-shelf folders under portable schemaVersion < 12.
        for old_state in [10, 11] {
            let mut bad = v12.clone();
            bad["schemaVersion"] = json!(old_state);
            assert!(parse_portable_state_value(bad).is_err(), "accepted state v{old_state}");
        }
        // Reject custom-shelf folders/bookFolders keys under org schemaVersion < 4 (even empty maps).
        for fields in [
            json!({ "folders": {} }),
            json!({ "bookFolders": {} }),
            json!({ "folders": v12["organization"]["shelves"][shelf]["folders"] }),
        ] {
            let mut bad_v3 = json!({
                "schemaVersion": 12,
                "books": {},
                "organization": {
                    "schemaVersion": 3,
                    "folders": {},
                    "books": {},
                    "shelves": {
                        shelf: {
                            "name": { "value": "名著", "stamp": { "deviceId": device, "counter": 1 } },
                            "kind": { "value": "manual", "stamp": { "deviceId": device, "counter": 1 } },
                            "createdAtMs": 1000
                        }
                    }
                }
            });
            bad_v3["organization"]["shelves"][shelf]
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            assert!(parse_portable_state_value(bad_v3).is_err(), "accepted v3 shelf {fields}");
        }
    }

    #[test]
    fn highlight_data_requires_v6_across_concurrent_versions() {
        let hash = "a".repeat(64);
        let device = "00000000-0000-4000-8000-000000000001";
        let id = "00000000-0000-4000-8000-000000000002";
        for overrides in [json!({"content":""}), json!({"style":"underline"}), json!({"color":"#aabbcc"})] {
            let mut state = parse_portable_state_value(json!({
                "schemaVersion":6,
                "books":{hash.clone():{
                    "metadata":{"stamp":{"deviceId":device,"counter":1},"value":{"title":"Book","creator":"","fileName":"book.epub","addedAtMs":1}},
                    "progress":{"versions":[]},"bookmarks":{},
                    "notes":{id:{"versions":[{"stamp":{"deviceId":device,"counter":1},"clock":{device:1},"value":note_json(overrides),"updatedAtMs":1}]}}
                }},
                "organization":{"schemaVersion":1,"books":{},"folders":{}}
            })).unwrap();
            assert_eq!(source_schema_version(&state.books), 6);
            for old in [3, 4, 5] {
                state.schema_version = old;
                assert!(validate_portable_state(&state).is_err());
            }
            state.schema_version = 6;
            let annotation = state.books.get_mut(&hash).unwrap().notes.get_mut(id).unwrap();
            annotation.versions.push(Version {
                stamp: Stamp { device_id: id.into(), counter: 1 },
                clock: std::collections::BTreeMap::from([(id.into(), 1)]),
                value: parse(note_json(json!({}))), updated_at_ms: 1,
            });
            assert_eq!(source_schema_version(&state.books), 6);
            let encoded = serde_json::to_value(&state).unwrap();
            assert_eq!(parse_portable_state_value(encoded).unwrap(), state);
            let annotation = state.books.get_mut(&hash).unwrap().notes.get_mut(id).unwrap();
            annotation.deleted = Some(Stamp { device_id: device.into(), counter: 2 });
            annotation.versions.clear();
            assert_eq!(source_schema_version(&state.books), 3);
            validate_portable_state(&state).unwrap();
        }
    }

    #[test]
    fn kindle_source_requires_v7_and_rejects_older_capabilities() {
        let hash = "a".repeat(64);
        let mut state = parse_portable_state_value(json!({
            "schemaVersion":7,
            "books":{hash.clone():{
                "metadata":{"stamp":{"deviceId":"00000000-0000-4000-8000-000000000001","counter":1},"value":{"title":"Book","creator":"","fileName":"book.azw3","addedAtMs":1}},
                "progress":{"versions":[]},"bookmarks":{},"notes":{}
            }},
            "organization":{"schemaVersion":1,"books":{},"folders":{}}
        })).unwrap();
        assert_eq!(source_schema_version(&state.books), 7);
        for old in [3, 4, 5, 6] {
            state.schema_version = old;
            assert!(validate_portable_state(&state).is_err());
        }
        state.schema_version = 7;
        validate_portable_state(&state).unwrap();
        state.books.get_mut(&hash).unwrap().metadata.value.file_name = "book.mobi".into();
        assert_eq!(source_schema_version(&state.books), 7);
    }

    #[test]
    fn old_notes_without_style_or_color_roundtrip_unchanged() {
        let raw = note_json(json!({}));
        let note = parse(raw.clone());
        assert_eq!(note.style, None);
        assert_eq!(note.color, None);
        validate_note(&note).unwrap();
        assert_eq!(serde_json::to_value(note).unwrap(), raw);
    }

    #[test]
    fn style_and_color_roundtrip_with_lowercase_hex_and_empty_content() {
        let note = parse(note_json(json!({
            "content": "   ",
            "style": "squiggly",
            "color": "#AABBCC"
        })));
        assert_eq!(note.content, "");
        assert_eq!(note.style, Some(NoteStyle::Squiggly));
        assert_eq!(note.color.as_deref(), Some("#aabbcc"));
        validate_note(&note).unwrap();
        let stored = serde_json::to_value(&note).unwrap();
        assert_eq!(stored["content"], json!(""));
        assert_eq!(stored["style"], json!("squiggly"));
        assert_eq!(stored["color"], json!("#aabbcc"));

        for (style, color) in [
            ("highlight", "red"),
            ("underline", "yellow"),
            ("squiggly", "green"),
            ("highlight", "blue"),
            ("underline", "violet"),
            ("squiggly", "#010203"),
        ] {
            let value = parse(note_json(json!({ "style": style, "color": color })));
            validate_note(&value).unwrap();
            assert_eq!(value.style, Some(serde_json::from_value::<NoteStyle>(json!(style)).unwrap()));
            assert_eq!(value.color.as_deref(), Some(color));
        }
    }

    #[test]
    fn style_only_and_color_only_are_allowed() {
        let style_only = parse(note_json(json!({ "style": "underline", "content": "" })));
        assert_eq!(style_only.style, Some(NoteStyle::Underline));
        assert_eq!(style_only.color, None);
        validate_note(&style_only).unwrap();
        let color_only = parse(note_json(json!({ "color": "blue", "content": "" })));
        assert_eq!(color_only.style, None);
        assert_eq!(color_only.color.as_deref(), Some("blue"));
        validate_note(&color_only).unwrap();
    }

    #[test]
    fn empty_content_is_allowed_but_whitespace_is_normalized() {
        let empty = NoteValue {
            content: String::new(),
            ..parse(note_json(json!({})))
        };
        validate_note(&empty).unwrap();
        let whitespace = parse(note_json(json!({ "content": " \n\t " })));
        assert_eq!(whitespace.content, "");
        validate_note(&whitespace).unwrap();
        let too_long = NoteValue {
            content: "x".repeat(MAX_NOTE_CONTENT_CODE_POINTS + 1),
            ..parse(note_json(json!({})))
        };
        assert!(validate_note(&too_long).is_err());
        assert!(serde_json::from_value::<NoteValue>(note_json(json!({
            "content": " ".repeat(MAX_NOTE_CONTENT_CODE_POINTS + 1)
        })))
        .is_err());
    }

    #[test]
    fn invalid_style_or_color_is_rejected() {
        for style in ["wavy", "HIGHLIGHT", "", "highlight "] {
            assert!(serde_json::from_value::<NoteValue>(note_json(json!({ "style": style }))).is_err());
        }
        for color in ["pink", "RED", "#12345", "#1234567", "123456", "#gggggg", ""] {
            assert!(serde_json::from_value::<NoteValue>(note_json(json!({ "color": color }))).is_err());
        }
        let mut direct = parse(note_json(json!({ "color": "red" })));
        direct.color = Some("pink".into());
        assert!(validate_note(&direct).is_err());
        assert!(serde_json::from_value::<NoteValue>(note_json(json!({ "style": null }))).is_err());
        assert!(serde_json::from_value::<NoteValue>(note_json(json!({ "color": null }))).is_err());
    }
}
