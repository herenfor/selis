use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{BufReader, Cursor};
fn sample(encoding: &str) -> String {
    format!(
        r##"<?xml version="1.0" encoding="{encoding}"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info><book-title>Test &amp; Книга</book-title><author><first-name>Jane</first-name><last-name>Doe</last-name></author><lang>ru</lang><coverpage><image l:href="#cover"/></coverpage></title-info><document-info><id>sample</id></document-info></description>
<body><section id="s1"><title><p>One</p></title><p>Repeat 𠮷 repeat <a l:href="#n1" type="note">1</a>.</p><section id="nested"><title><p>Nested</p></title><poem><stanza><v>Verse</v></stanza></poem></section><image l:href="#cover"/></section><section id="s2"><title><p>Two</p></title><table><tr><td colspan="2">Cell</td></tr></table><empty-line/></section></body>
<body name="notes"><section id="n1"><title><p>Note</p></title><p>Explanation</p></section></body><binary id="cover" content-type="image/png">AQID BA==</binary></FictionBook>"##
    )
}
#[test]
fn fb2_import_and_header_scan_share_rich_metadata() {
    let xml = sample("UTF-16").replace("<title-info>", r#"<title-info>
        <sequence name="Saga" number="4.5"/><genre>sf</genre><genre>adventure</genre>"#);
    let bytes: Vec<_> = xml.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let meta = inspect(Cursor::new(&bytes), "book").unwrap().rich_meta.unwrap();
    assert_eq!(meta.creator(), "Jane Doe");
    assert_eq!(meta.subjects, ["sf", "adventure"]);
    assert_eq!(meta.series, Some(BookSeries::new("Saga", SeriesSource::Fb2, Some("4.5"))));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.fb2");
    std::fs::write(&path, bytes).unwrap();
    assert_eq!(read_rich_metadata(&path).unwrap(), Some(meta));
}

#[test]
fn fb2_archive_preserves_sections_notes_images_and_original_bytes() {
    let bytes = sample("UTF-8")
        .replace("<poem>", "<poem><title><p>Poem title</p></title>")
        .replace("<td colspan=\"2\">Cell</td>", r##"<td colspan="2">Cell <a l:href="#n1">Read note</a></td>"##)
        .into_bytes();
    let before = bytes.clone();
    let metadata = inspect(Cursor::new(&bytes), "Fallback").unwrap();
    assert_eq!(metadata.title, "Test & Книга");
    assert_eq!(metadata.creator, "Jane Doe");
    assert_eq!(
        metadata.spine,
        [format!("{ROOT}c0.xhtml"), format!("{ROOT}c1.xhtml")]
    );
    let mut file = archive(Cursor::new(&bytes), "Fallback").unwrap();
    // Optional one-off cross-language evidence; never required by CI.
    if let Ok(path) = std::env::var("FB2_TEST_ARCHIVE") {
        io::copy(&mut file, &mut File::create(path).unwrap()).unwrap();
        file.rewind().unwrap();
    }
    let mut zip = zip::ZipArchive::new(file).unwrap();
    let mut read = |path: &str| {
        let mut text = String::new();
        zip.by_name(path)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    };
    let first = read(&format!("{ROOT}c0.xhtml"));
    assert!(first.contains("Repeat 𠮷 repeat"));
    assert!(first.contains(&format!(
        "href=\"#{}\" epub:type=\"noteref\"",
        anchor("n1")
    )));
    assert!(first.contains(&format!("<aside epub:type=\"footnote\" id=\"{}\">", anchor("n1"))));
    assert!(first.contains("Explanation"));
    assert!(first.contains("class=\"fb2-poem\""));
    assert!(first.contains(&format!("src=\"b/{}\"", key("cover"))));
    let second = read(&format!("{ROOT}c1.xhtml"));
    assert!(second.contains("colspan=\"2\""));
    assert!(second.contains(&format!("href=\"c2.xhtml#{}\">Read note</a>", anchor("n1"))));
    let nav = read(&format!("{ROOT}nav.xhtml"));
    assert!(nav.contains("One</a><ol><li>"));
    assert!(nav.contains(">Nested</a>"));
    assert!(!nav.contains("Poem title"));
    assert!(!nav.contains("Note</a>"));
    let notes = read(&format!("{ROOT}c2.xhtml"));
    assert!(notes.contains(&format!("<aside class=\"fb2-section\" id=\"{}\">", anchor("n1"))));
    assert!(notes.contains("Explanation"));
    assert!(!notes.contains("epub:type=\"footnote\""));
    assert!(read(&format!("{ROOT}package.opf")).contains("idref=\"c2\" linear=\"no\""));
    let mut image = Vec::new();
    zip.by_name(&binary_path("cover"))
        .unwrap()
        .read_to_end(&mut image)
        .unwrap();
    assert_eq!(image, [1, 2, 3, 4]);
    assert_eq!(
        cover(Cursor::new(&bytes), &binary_path("cover"), 4).unwrap(),
        image
    );
    assert_eq!(
        super::super::read_cover(Cursor::new(&bytes), &binary_path("cover"), 4).unwrap(),
        image
    );
    assert!(cover(Cursor::new(&bytes), &binary_path("cover"), 3).is_err());
    assert_eq!(bytes, before);
    let parsed = crate::linked_library::epub_meta::inspect_epub_archive(zip).unwrap();
    assert_eq!(parsed.title, metadata.title);
    assert_eq!(parsed.spine, metadata.spine);
}
#[test]
fn fb2_declared_encodings_keep_the_same_chapter_identity_and_fail_invalid_xml() {
    let value = format!(" \n\t{}", sample("windows-1251").replace('𠮷', "X"));
    let (bytes, _, failed) = encoding_rs::WINDOWS_1251.encode(&value);
    assert!(!failed);
    let legacy = inspect(Cursor::new(bytes), "Fallback").unwrap();
    let value = sample("UTF-16");
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend(value.encode_utf16().flat_map(u16::to_le_bytes));
    let utf16 = inspect(Cursor::new(bytes), "Fallback").unwrap();
    assert_eq!(legacy.title, utf16.title);
    assert_eq!(legacy.spine, utf16.spine);
    assert_eq!(legacy.title, "Test & Книга");
    let without_decl = value.split_once("?>").unwrap().1;
    for encode in [u16::to_le_bytes, u16::to_be_bytes] {
        let bytes: Vec<_> = without_decl.encode_utf16().flat_map(encode).collect();
        let inferred = inspect(Cursor::new(bytes), "Fallback").unwrap();
        assert_eq!(inferred.title, utf16.title);
        assert_eq!(inferred.spine, utf16.spine);
    }
    for value in [
        sample("UTF-8").replace("</body>", ""),
        "<!DOCTYPE FictionBook SYSTEM 'file:///etc/passwd'><FictionBook/>".into(),
        "<not-a-book/>".into(),
    ] {
        assert!(archive(Cursor::new(value), "Fallback").is_err());
    }
}

#[test]
fn fb2_duplicate_ids_keep_first_target_and_binary() {
    let input = r##"<FictionBook><body><section id="same"><p id="same">first</p></section>
        <section id="same"><p><a href="#same">link</a></p></section></body>
        <binary id="image">AQ==</binary><binary id="image">Ag==</binary></FictionBook>"##;
    let mut zip = zip::ZipArchive::new(archive(Cursor::new(input), "Test").unwrap()).unwrap();
    let mut read = |path: &str| {
        let mut text = String::new();
        zip.by_name(path).unwrap().read_to_string(&mut text).unwrap();
        text
    };
    let first = read(&format!("{ROOT}c0.xhtml"));
    let id = anchor("same");
    assert_eq!(first.matches(&format!("id=\"{id}\"")).count(), 1);
    let second = read(&format!("{ROOT}c1.xhtml"));
    assert!(second.contains(&format!("href=\"c0.xhtml#{id}\"")));
    assert!(!second.contains(&format!("id=\"{id}\"")));
    let nav = read(&format!("{ROOT}nav.xhtml"));
    assert!(nav.contains("href=\"c1.xhtml#n"));
    let mut bytes = Vec::new();
    zip.by_name(&binary_path("image")).unwrap().read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, [1]);
}

#[test]
fn fb2_limits_xml_depth_and_event_size_and_writes_deep_nav_iteratively() {
    let nested = |depth: usize| format!("<FictionBook><body>{}<p>Deep</p>{}</body></FictionBook>",
        "<section>".repeat(depth), "</section>".repeat(depth));
    assert!(archive(Cursor::new(nested(xml::MAX_DEPTH - 3)), "Test").is_ok());
    assert!(archive(Cursor::new(nested(xml::MAX_DEPTH)), "Test").unwrap_err().contains("嵌套过深"));
    let big = format!("<FictionBook><body><p>{}</p></body></FictionBook>", "x".repeat(xml::MAX_EVENT_BYTES as usize + 1));
    assert!(inspect(Cursor::new(big), "Test").unwrap_err().contains("事件超出大小限制"));

    let depth = 20_000;
    let catalog = Catalog {
        sections: (0..depth).map(|i| Section {
            href: "c0.xhtml".into(), label: "Deep".into(),
            children: if i + 1 == depth { vec![] } else { vec![i + 1] },
        }).collect(),
        section_roots: vec![0],
        ..Catalog::default()
    };
    let mut nav = Vec::new();
    xhtml::items(&catalog, &mut nav).unwrap();
    let nav = String::from_utf8(nav).unwrap();
    assert_eq!(nav.matches("<li>").count(), depth);
    assert!(nav.ends_with(&"</ol></li>".repeat(depth - 1)));

    let mut bounded = xml::BoundedOutput::with_limit(Vec::new(), 8);
    assert!(xhtml::items(&catalog, &mut bounded).is_err());
}
#[test]
fn fb2_binary_decoding_is_chunked_across_whitespace_and_rejects_trailing_data() {
    let bytes: Vec<u8> = (0..50000).map(|n| n as u8).collect();
    let encoded = STANDARD.encode(&bytes);
    let encoded = encoded
        .as_bytes()
        .chunks(61)
        .map(|s| std::str::from_utf8(s).unwrap())
        .collect::<Vec<_>>()
        .join("\r\n")
        + "<";
    let mut input = BufReader::with_capacity(11, Cursor::new(encoded));
    let mut output = Vec::new();
    binary(&mut input, Some(&mut output)).unwrap();
    assert_eq!(output, bytes);
    assert_eq!(input.fill_buf().unwrap()[0], b'<');
    assert!(binary(&mut Cursor::new(b"AQ==AQ==<"), Some(&mut Vec::new())).is_err());
}
