//! EPUB metadata and bounded XML/cover entry parsing.

use super::{ImportedMetadata, MAX_XML_BYTES};
use crate::book_catalog::{BookCreator, BookRichMetadata, BookSeries, SeriesSource};
use indexmap::IndexSet;
use quick_xml::events::Event;
use quick_xml::{Reader, XmlVersion};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

#[derive(Debug, Clone)]
struct OpfManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

#[derive(Debug, Default)]
struct ParsedOpfMetadata {
    title: String,
    creator: String,
    rich_meta: Option<BookRichMetadata>,
    language: String,
    spine: Vec<String>,
    manifest: Vec<OpfManifestItem>,
    epub2_cover_id: Option<String>,
    base: String,
}

fn zip_path_from_relative(base: &str, href: &str) -> Option<String> {
    let href = href
        .split('#')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    let href = percent_decode_path(href);
    if href.is_empty() || href.contains('\\') || href.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = base.split('/').filter(|part| !part.is_empty()).collect();
    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return None;
                }
            }
            component => parts.push(component),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// EPUB 内部 URI 使用 UTF-8 百分号编码。错误的转义保留原字节，和前端
/// `decodeURIComponent` 失败时保留原值的容错策略一致。
fn percent_decode_path(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hi = (bytes[index + 1] as char).to_digit(16);
            let lo = (bytes[index + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                decoded.push((hi * 16 + lo) as u8);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(decoded).unwrap_or_else(|_| value.to_string())
}

/// Local part of an XML name. quick-xml 0.42 delivers names as UTF-8 text, so
/// the previous byte-level validation is gone.
fn xml_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn xml_attr(
    event: &quick_xml::events::BytesStart<'_>,
    wanted: &str,
) -> Option<String> {
    event.attributes().flatten().find_map(|attribute| {
        (xml_name(attribute.key.as_ref()) == wanted).then(|| {
            attribute
                // XML 1.0-compatible EPUB metadata; the value is already
                // decoded UTF-8 in 0.42, only normalization is left.
                .normalized_value(XmlVersion::Implicit1_0)
                .ok()
                .map(|value| value.into_owned())
        })?
    })
}

fn parse_container(xml: &[u8]) -> Result<String, String> {
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().trim_text(true);
    let mut buffer = Vec::new();
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if xml_name(event.name().into_inner()) == "rootfile" =>
            {
                return xml_attr(&event, "full-path")
                    .map(|path| percent_decode_path(&path).trim_start_matches('/').to_owned())
                    .filter(|path| !path.is_empty())
                    .ok_or_else(|| "EPUB container.xml 缺少 rootfile 路径".into());
            }
            Ok(Event::Eof) => return Err("EPUB container.xml 没有 rootfile".into()),
            Err(error) => return Err(format!("无法解析 EPUB container.xml：{error}")),
            _ => {}
        }
        buffer.clear();
    }
}

// Match DOM textContent, including CDATA, nested text and XML references.
fn element_text(reader: &mut Reader<&[u8]>) -> quick_xml::Result<String> {
    let mut text = String::new();
    let mut depth = 0;
    loop {
        match reader.read_event()? {
            Event::Start(_) => depth += 1,
            Event::End(_) if depth == 0 => break,
            Event::End(_) => depth -= 1,
            Event::Text(t) => text.push_str(&t.xml_content(XmlVersion::Implicit1_0)),
            Event::CData(t) => text.push_str(&t.xml_content(XmlVersion::Implicit1_0)),
            Event::GeneralRef(r) => {
                if let Some(ch) = r.resolve_char_ref()? {
                    text.push(ch);
                } else if let Some(value) = quick_xml::escape::resolve_xml_entity(&r.into_inner()) {
                    text.push_str(value);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(text.trim().to_owned())
}

fn description(mut text: &str) -> Option<String> {
    let mut plain = String::new();
    while let Some((before, tag)) = text.split_once('<') {
        let Some((_, after)) = tag.split_once('>') else { break };
        plain.push_str(before);
        plain.push(' ');
        text = after;
    }
    plain.push_str(text);
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    (!plain.is_empty()).then(|| plain.chars().take(1000).collect())
}

fn parse_metadata(reader: &mut Reader<&[u8]>, opf: &mut ParsedOpfMetadata) -> quick_xml::Result<()> {
    let mut rich = BookRichMetadata::default();
    let mut people = Vec::new();
    let mut collections = Vec::new();
    let mut subjects = IndexSet::new();
    let mut refinements = HashMap::<String, HashMap<String, String>>::new();
    let mut calibre = HashMap::new();
    loop {
        let el = match reader.read_event()? {
            Event::Start(el) => el,
            Event::End(_) | Event::Eof => break,
            _ => continue,
        };
        let text = element_text(reader)?;
        let attr = |name| xml_attr(&el, name).unwrap_or_default();
        match xml_name(el.name().into_inner()) {
            "meta" => {
                let name = attr("name");
                let content = attr("content");
                if name == "cover" { opf.epub2_cover_id = Some(content.clone()); }
                if name.starts_with("calibre:") && !content.trim().is_empty() {
                    calibre.entry(name).or_insert_with(|| content.trim().to_owned());
                }
                if text.is_empty() { continue; }
                let prop = attr("property");
                if prop == "belongs-to-collection" {
                    collections.push((attr("id"), text));
                } else if let Some(id) = attr("refines").trim().strip_prefix('#').filter(|id| !id.is_empty()) {
                    refinements.entry(id.into()).or_default().entry(prop).or_insert(text);
                }
            }
            _ if text.is_empty() => {}
            "title" if opf.title.is_empty() => opf.title = text,
            "language" if opf.language.is_empty() => opf.language = text,
            kind @ ("creator" | "contributor") => people.push((kind == "creator", text, attr("id"), attr("role"))),
            "subject" => subjects.extend(text.split([',', '，', ';', '；']).map(str::trim)
                .filter(|s| !s.is_empty()).map(str::to_owned)),
            "publisher" if rich.publisher.is_none() => rich.publisher = Some(text),
            "description" if rich.description.is_none() => rich.description = description(&text),
            _ => {}
        }
    }

    let refined = |id: &str, key: &str| refinements.get(id)?.get(key).map(String::as_str);
    for (creator, name, id, role) in people {
        let role = refined(&id, "role").unwrap_or(&role).trim().to_lowercase();
        if !creator && role.is_empty() { continue; }
        let person = BookCreator { name, role: (!role.is_empty()).then_some(role) };
        let list = if creator { &mut rich.creators } else { &mut rich.contributors };
        if !list.contains(&person) { list.push(person); }
    }
    rich.creators.sort_by_key(|c| !matches!(c.role.as_deref(), None | Some("aut")));
    rich.subjects = subjects.into_iter().collect();
    let best = collections.iter().min_by_key(|(id, _)| {
        match refined(id, "collection-type").map(str::to_lowercase).as_deref() {
            Some("series") => 0, None => 1, Some("set") => 2, _ => 3,
        }
    });
    if let Some((id, name)) = best {
        rich.series = Some(BookSeries::new(name, SeriesSource::Epub3, refined(id, "group-position")));
    } else if let Some(name) = calibre.get("calibre:series") {
        rich.series = Some(BookSeries::new(name, SeriesSource::Calibre, calibre.get("calibre:series_index").map(String::as_str)));
    }
    opf.creator = rich.creator();
    opf.rich_meta = rich.nonempty();
    Ok(())
}

fn parse_opf(xml: &[u8], opf_path: &str) -> Result<ParsedOpfMetadata, String> {
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let error = |e| format!("无法解析 EPUB OPF：{e}");
    let mut opf = ParsedOpfMetadata {
        base: opf_path.rsplit_once('/').map_or("", |(parent, _)| parent).into(),
        ..Default::default()
    };
    let mut metadata_seen = false;
    let mut manifest_indexes = HashMap::new();
    let mut spine_ids = Vec::new();
    loop {
        let el = match reader.read_event().map_err(error)? {
            Event::Start(el) => el,
            Event::Eof => break,
            _ => continue,
        };
        match xml_name(el.name().into_inner()) {
            "metadata" if !metadata_seen => {
                metadata_seen = true;
                parse_metadata(&mut reader, &mut opf).map_err(error)?;
            }
            "item" => {
                if let (Some(id), Some(href)) = (xml_attr(&el, "id"), xml_attr(&el, "href")) {
                    manifest_indexes.insert(id.clone(), opf.manifest.len());
                    opf.manifest.push(OpfManifestItem {
                        id, href,
                        media_type: xml_attr(&el, "media-type").unwrap_or_default(),
                        properties: xml_attr(&el, "properties").unwrap_or_default(),
                    });
                }
            }
            "itemref" if xml_attr(&el, "linear").as_deref() != Some("no") => {
                spine_ids.extend(xml_attr(&el, "idref"));
            }
            _ => {}
        }
    }
    opf.spine = spine_ids.iter().filter_map(|id| manifest_indexes.get(id))
        .filter_map(|&index| zip_path_from_relative(&opf.base, &opf.manifest[index].href))
        .collect();
    Ok(opf)
}

fn inferred_cover_mime(path: &str) -> Option<&'static str> {
    let extension = path.rsplit_once('.')?.1;
    if extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg") {
        Some("image/jpeg")
    } else if extension.eq_ignore_ascii_case("png") {
        Some("image/png")
    } else if extension.eq_ignore_ascii_case("webp") {
        Some("image/webp")
    } else if extension.eq_ignore_ascii_case("avif") {
        Some("image/avif")
    } else if extension.eq_ignore_ascii_case("gif") {
        Some("image/gif")
    } else if extension.eq_ignore_ascii_case("svg") {
        Some("image/svg+xml")
    } else {
        None
    }
}

fn cover_mime(item: &OpfManifestItem, zip_path: &str) -> Option<String> {
    let declared = item.media_type.trim();
    if declared
        .get(..6)
        .map(|prefix| prefix.eq_ignore_ascii_case("image/"))
        .unwrap_or(false)
    {
        return Some(declared.to_ascii_lowercase());
    }
    inferred_cover_mime(zip_path).map(str::to_string)
}

fn is_cover_filename(path: &str) -> bool {
    let Some(file_name) = path.rsplit('/').next() else {
        return false;
    };
    let Some((stem, _)) = file_name.rsplit_once('.') else {
        return false;
    };
    stem.eq_ignore_ascii_case("cover")
}

/// 产生封面候选的优先级：EPUB3 → EPUB2 → 精确的 `cover.*` 文件名。
/// `exists` 只查询 ZIP 中央目录，不读取、解压或解码图片。
fn select_cover<F>(parsed: &ParsedOpfMetadata, mut exists: F) -> (Option<String>, String)
where
    F: FnMut(&str) -> bool,
{
    let mut candidate_indexes = Vec::new();
    candidate_indexes.extend(
        parsed
            .manifest
            .iter()
            .enumerate()
            .filter(|(_, item)| {
                item.properties
                    .split_ascii_whitespace()
                    .any(|property| property == "cover-image")
            })
            .map(|(index, _)| index),
    );
    if let Some(cover_id) = &parsed.epub2_cover_id {
        candidate_indexes.extend(
            parsed
                .manifest
                .iter()
                .enumerate()
                .filter(|(_, item)| item.id == *cover_id)
                .map(|(index, _)| index),
        );
    }
    candidate_indexes.extend(
        parsed
            .manifest
            .iter()
            .enumerate()
            .filter(|(_, item)| {
                zip_path_from_relative(&parsed.base, &item.href)
                    .as_deref()
                    .map(is_cover_filename)
                    .unwrap_or(false)
            })
            .map(|(index, _)| index),
    );

    for index in candidate_indexes {
        let Some(item) = parsed.manifest.get(index) else {
            continue;
        };
        let Some(path) = zip_path_from_relative(&parsed.base, &item.href) else {
            continue;
        };
        let Some(mime) = cover_mime(item, &path) else {
            continue;
        };
        if exists(&path) {
            return (Some(path), mime);
        }
    }
    (None, String::new())
}

pub(crate) fn read_zip_entry_bounded<R: Read>(
    entry: &mut R,
    limit: u64,
    label: &str,
) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    entry
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法读取 EPUB {label}：{error}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("EPUB {label} 解压后超过允许大小"));
    }
    Ok(bytes)
}

pub(crate) fn inspect_epub(path: &Path) -> Result<ImportedMetadata, String> {
    inspect_book(path, path.file_name().and_then(|s| s.to_str()).unwrap_or("book.epub"))
}

pub(crate) fn inspect_book(path: &Path, file_name: &str) -> Result<ImportedMetadata, String> {
    if !crate::document_formats::extension(file_name).eq_ignore_ascii_case("epub") {
        return crate::document_formats::inspect(path, file_name);
    }
    inspect_epub_package(path)
}

pub(crate) fn inspect_epub_package(path: &Path) -> Result<ImportedMetadata, String> {
    let file = File::open(path).map_err(|error| format!("source-io: 无法打开 EPUB ZIP：{error}"))?;
    let archive =
        ZipArchive::new(file).map_err(|error| format!("invalid-epub: EPUB 不是有效 ZIP：{error}"))?;
    inspect_epub_archive(archive)
}

fn read_package<R: Read + std::io::Seek>(archive: &mut ZipArchive<R>) -> Result<ParsedOpfMetadata, String> {
    let mut container_entry = archive
        .by_name("META-INF/container.xml")
        .map_err(|_| "invalid-epub: EPUB 缺少 META-INF/container.xml".to_string())?;
    let container = read_zip_entry_bounded(&mut container_entry, MAX_XML_BYTES, "container.xml")?;
    drop(container_entry);
    let opf_path = parse_container(&container)?;
    let mut opf_entry = archive
        .by_name(&opf_path)
        .map_err(|_| "invalid-epub: EPUB container.xml 指向的 OPF 不存在".to_string())?;
    let opf = read_zip_entry_bounded(&mut opf_entry, MAX_XML_BYTES, "OPF")?;
    parse_opf(&opf, &opf_path)
}

pub(crate) fn read_rich_metadata(path: &Path) -> Result<Option<BookRichMetadata>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    Ok(read_package(&mut archive)?.rich_meta)
}

pub(crate) fn inspect_epub_archive<R: Read + std::io::Seek>(
    mut archive: ZipArchive<R>,
) -> Result<ImportedMetadata, String> {
    let parsed = read_package(&mut archive)?;
    if let Ok(mut encryption) = archive.by_name("META-INF/encryption.xml") {
        read_zip_entry_bounded(&mut encryption, MAX_XML_BYTES, "加密声明")?;
    }
    let (cover_zip_path, cover_mime) =
        select_cover(&parsed, |candidate| archive.by_name(candidate).is_ok());
    Ok(ImportedMetadata {
        title: parsed.title,
        creator: parsed.creator,
        rich_meta: parsed.rich_meta,
        language: parsed.language,
        spine: parsed.spine,
        cover_zip_path,
        cover_mime,
    })
}

/// Derived local cover metadata; never part of portable book identity/state.
pub(crate) fn inspect_epub_cover(path: &Path) -> Result<(Option<String>, String), String> {
    let metadata = inspect_epub(path)?;
    Ok((metadata.cover_zip_path, metadata.cover_mime))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rich_metadata_matches_browser_fixtures() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../../src/test/opfRichMeta.json")).unwrap();
        for case in cases {
            let fields: String = case["metadata"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            let xml = format!(r#"<package xmlns:dc="urn:dc" xmlns:opf="urn:opf">
                <dc:creator>outside</dc:creator><metadata>{fields}</metadata>
                <dc:subject>outside</dc:subject><meta name="calibre:series" content="outside"/>
            </package>"#);
            let opf = parse_opf(xml.as_bytes(), "book.opf").unwrap();
            assert_eq!(opf.creator, case["creator"].as_str().unwrap_or(""), "{}", case["case"]);
            assert_eq!(serde_json::json!(opf.rich_meta), case["richMeta"], "{}", case["case"]);
        }
    }

    #[test]
    fn descriptions_are_limited_by_character_and_positions_are_finite_decimals() {
        assert_eq!(description(&"𠮷".repeat(1001)), Some("𠮷".repeat(1000)));
        for raw in ["-1", "1e2", ".5", "2.", &"9".repeat(400)] {
            assert_eq!(BookSeries::new("S", SeriesSource::Calibre, Some(raw)).position_num, None);
        }
    }

    #[test]
    fn zip_relative_path_stays_inside_archive() {
        assert_eq!(
            zip_path_from_relative("OPS", "text/chapter.xhtml"),
            Some("OPS/text/chapter.xhtml".into())
        );
        assert_eq!(
            zip_path_from_relative("OPS", "../cover.jpg"),
            Some("cover.jpg".into())
        );
        assert_eq!(zip_path_from_relative("OPS", "../../escape.jpg"), None);
        assert_eq!(zip_path_from_relative("OPS", "/absolute.jpg"), None);
    }

    #[test]
    fn bounded_zip_reads_reject_inflated_entries() {
        assert_eq!(
            read_zip_entry_bounded(&mut std::io::Cursor::new(b"abc"), 3, "test").unwrap(),
            b"abc".to_vec()
        );
        assert!(read_zip_entry_bounded(&mut std::io::Cursor::new(b"abcd"), 3, "test").is_err());
    }

    #[test]
    fn opf_parser_finds_metadata_spine_and_epub3_cover() {
        let opf = br#"<package><metadata><dc:title xmlns:dc='x'>Title</dc:title><dc:creator xmlns:dc='x'>Author</dc:creator><dc:language xmlns:dc='x'>zh-CN</dc:language></metadata><manifest><item id='c' href='cover.jpg' media-type='image/jpeg' properties='cover-image'/><item id='a' href='text/a.xhtml' media-type='application/xhtml+xml'/></manifest><spine><itemref idref='a'/></spine></package>"#;
        let parsed = parse_opf(opf, "OPS/book.opf").unwrap();
        assert_eq!(parsed.title, "Title");
        assert_eq!(parsed.creator, "Author");
        assert_eq!(parsed.language, "zh-CN");
        assert_eq!(parsed.spine, vec!["OPS/text/a.xhtml"]);
        let (cover_path, cover_mime) = select_cover(&parsed, |_| true);
        assert_eq!(cover_path.as_deref(), Some("OPS/cover.jpg"));
        assert_eq!(cover_mime, "image/jpeg");
    }

    #[test]
    fn opf_parser_falls_back_to_cover_filename_in_manifest_order() {
        let opf = br#"<package><metadata><dc:title xmlns:dc='x'>Title</dc:title></metadata><manifest><item id='image001' href='Images/Cover%2EWEBP?cache=1#preview' media-type=''/><item id='cover-css' href='Styles/cover.css' media-type='text/css'/></manifest><spine/></package>"#;
        let parsed = parse_opf(opf, "OPS/book.opf").unwrap();
        let (cover_path, cover_mime) =
            select_cover(&parsed, |path| path == "OPS/Images/Cover.WEBP");
        assert_eq!(cover_path.as_deref(), Some("OPS/Images/Cover.WEBP"));
        assert_eq!(cover_mime, "image/webp");
    }

    #[test]
    fn container_rootfile_resolves_to_zip_entry_without_mimetype() {
        use std::io::{Cursor, Write};
        use zip::write::SimpleFileOptions;

        for (declared, directory) in [
            ("OEBPS/content.opf", "OEBPS"),
            ("My%20Book/content.opf", "My Book"),
            ("/OEBPS/content.opf", "OEBPS"),
            ("A&amp;B/content.opf", "A&B"),
        ] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            let options = SimpleFileOptions::default();
            zip.start_file("META-INF/container.xml", options).unwrap();
            write!(zip, r#"<container><rootfiles><!-- <rootfile full-path="decoy.opf"/> --><rootfile full-path="{declared}"/></rootfiles></container>"#).unwrap();
            zip.start_file(format!("{directory}/content.opf"), options).unwrap();
            zip.write_all(br#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#).unwrap();
            zip.start_file(format!("{directory}/ch1.xhtml"), options).unwrap();
            zip.write_all(b"<html><body>Hi</body></html>").unwrap();

            let archive = ZipArchive::new(zip.finish().unwrap()).unwrap();
            let metadata = inspect_epub_archive(archive).unwrap();
            assert_eq!(metadata.title, "T");
            assert_eq!(metadata.spine, vec![format!("{directory}/ch1.xhtml")]);
        }
    }

    #[test]
    fn missing_container_is_rejected_with_a_clear_message() {
        use std::io::{Cursor, Write};
        let mut bytes = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut bytes);
            zip.start_file("mimetype", zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"application/epub+zip").unwrap();
            zip.finish().unwrap();
        }
        bytes.set_position(0);
        let archive = ZipArchive::new(bytes).unwrap();
        let error = inspect_epub_archive(archive).unwrap_err();
        assert!(error.contains("container.xml"), "{error}");
    }

    #[test]
    fn cover_selection_skips_invalid_standard_candidates_before_filename_fallback() {
        let opf = br#"<package><metadata><meta name='cover' content='cover-css'/></metadata><manifest><item id='missing' href='missing.jpg' media-type='image/jpeg' properties='cover-image'/><item id='cover-css' href='Styles/cover.css' media-type='text/css'/><item id='image001' href='Images/cover.webp' media-type='text/plain'/></manifest><spine/></package>"#;
        let parsed = parse_opf(opf, "OPS/book.opf").unwrap();
        let (cover_path, cover_mime) =
            select_cover(&parsed, |path| path == "OPS/Images/cover.webp");
        assert_eq!(cover_path.as_deref(), Some("OPS/Images/cover.webp"));
        assert_eq!(cover_mime, "image/webp");
    }
}
