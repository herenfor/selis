//! Generate only reader-owned XHTML/OPF/navigation resources.
use super::*;
use std::{collections::BTreeSet, ops::Range};
use xml::BoundedOutput;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

type Archive = ZipWriter<BoundedOutput<File>>;

// FB2 has semantic tags, rather than author HTML. Emit a small, safe XHTML
// vocabulary; EPUB sanitization/resource rewriting remains the reader's job.
fn html_tag(name: &str) -> &'static str {
    match name {
        "section" | "title" | "epigraph" | "cite" | "poem" | "stanza" | "annotation" => "div",
        "subtitle" => "h3",
        "strong" => "strong",
        "emphasis" => "em",
        "strikethrough" => "s",
        "code" => "code",
        "sub" => "sub",
        "sup" => "sup",
        "p" => "p",
        "table" => "table",
        "tr" => "tr",
        "td" => "td",
        "th" => "th",
        "a" => "a",
        "v" | "text-author" | "date" => "p",
        "empty-line" => "br",
        "image" => "img",
        _ => "span",
    }
}
fn start_tag(
    out: &mut impl Write,
    catalog: &Catalog,
    name: &str,
    tag: &str,
    attrs: &Attrs,
    id: Option<&str>,
    inline_note: Option<&str>,
) -> io::Result<()> {
    write!(out, "<{tag} class=\"fb2-{}\"", escape(name))?;
    if let Some(id) = id {
        write!(out, " id=\"{id}\"")?;
    }
    if let Some(lang) = attrs.get("lang") {
        write!(out, " lang=\"{}\"", escape(lang))?;
    }
    if matches!(name, "td" | "th") {
        for attribute in ["colspan", "rowspan"] {
            if let Some(value) = attrs.get(attribute).filter(|v| v.parse::<u16>().is_ok()) {
                write!(out, " {attribute}=\"{value}\"")?;
            }
        }
    }
    if name == "a" {
        let href = attrs.get("href").and_then(|href| {
            if let Some(id) = href.strip_prefix('#') {
                let target = catalog.ids.get(id)?;
                let path = if inline_note == Some(id) {
                    ""
                } else {
                    catalog.chapters[target.chapter].path.trim_start_matches(ROOT)
                };
                Some(format!("{path}#{}", anchor(id)))
            } else if href.starts_with("https://") || href.starts_with("http://") || href.starts_with("mailto:") {
                Some(href.clone())
            } else {
                None
            }
        });
        if let Some(href) = href {
            write!(out, " href=\"{}\"", escape(&href))?;
        }
        if attrs.get("type").is_some_and(|s| s == "note") {
            out.write_all(b" epub:type=\"noteref\"")?;
        }
    }
    if name == "image" {
        if let Some(id) = attrs.get("href").and_then(|s| s.strip_prefix('#')) {
            write!(out, " src=\"b/{}\" alt=\"{}\"", key(id), escape(attrs.get("alt").map(String::as_str).unwrap_or("")))?;
        }
    }
    out.write_all(if matches!(tag, "br" | "img") { b"/>" } else { b">" })
}
fn end_tag(out: &mut impl Write, tag: &str) -> io::Result<()> {
    if !matches!(tag, "br" | "img") {
        write!(out, "</{tag}>")?;
    }
    Ok(())
}

// Popups resolve asides in the current chapter DOM. Collect referenced notes
// once and append only the notes each chapter needs, preserving the original
// non-linear chapters for ordinary cross-chapter links.
struct Notes<'a> {
    catalog: &'a Catalog,
    wanted: HashMap<usize, &'a str>,
    html: BoundedOutput<Vec<u8>>,
    spans: HashMap<&'a str, Range<usize>>,
    stack: Vec<Option<(&'a str, usize)>>,
    active: usize,
}
impl<'a> Notes<'a> {
    fn read(catalog: &'a Catalog, source: &mut (impl Read + Seek)) -> Result<Self> {
        let wanted: HashMap<_, _> = catalog.noterefs.iter().filter_map(|id| {
            catalog.ids.get(id).filter(|target| target.footnote).map(|target| (target.node, id.as_str()))
        }).collect();
        let mut notes = Self {
            catalog, wanted, html: BoundedOutput::with_limit(Vec::new(), 16 * 1024 * 1024),
            spans: HashMap::new(), stack: Vec::new(), active: 0,
        };
        if !notes.wanted.is_empty() {
            walk(source, &mut notes)?;
        }
        Ok(notes)
    }
}
impl Visitor for Notes<'_> {
    fn start(&mut self, name: &str, attrs: &Attrs, node: usize) -> Result<()> {
        let id = self.wanted.get(&node).copied();
        self.active += usize::from(id.is_some());
        if self.active > 0 {
            // Duplicated markup must not introduce duplicate descendant IDs.
            start_tag(&mut self.html, self.catalog, name, html_tag(name), attrs, None, None).map_err(error)?;
        }
        self.stack.push(id.map(|id| (id, self.html.inner.len())));
        Ok(())
    }
    fn text(&mut self, text: &str) -> Result<()> {
        if self.active > 0 {
            self.html.write_all(escape(text).as_bytes()).map_err(error)?;
        }
        Ok(())
    }
    fn end(&mut self, name: &str) -> Result<()> {
        let span = self.stack.pop().unwrap();
        if self.active > 0 {
            let end = self.html.inner.len();
            end_tag(&mut self.html, html_tag(name)).map_err(error)?;
            if let Some((id, start)) = span {
                self.spans.insert(id, start..end);
                self.active -= 1;
            }
        }
        Ok(())
    }
    fn binary(&mut self, _: &Attrs, _: usize, reader: &mut dyn BufRead) -> Result<bool> {
        binary(reader, None)?;
        Ok(false)
    }
}

struct Renderer<'a> {
    catalog: &'a Catalog,
    notes: &'a Notes<'a>,
    zip: &'a mut Archive,
    stack: Vec<Option<&'static str>>,
    inline: BTreeSet<&'a str>,
    active: bool,
    body: bool,
    next_chapter: usize,
}
impl Renderer<'_> {
    fn close_chapter(&mut self) -> Result<()> {
        if self.active {
            for id in std::mem::take(&mut self.inline) {
                write!(self.zip, "<aside epub:type=\"footnote\" id=\"{}\">", anchor(id)).map_err(error)?;
                self.zip.write_all(&self.notes.html.inner[self.notes.spans[id].clone()]).map_err(error)?;
                self.zip.write_all(b"</aside>").map_err(error)?;
            }
            self.zip.write_all(b"</body></html>").map_err(error)?;
            self.active = false;
        }
        Ok(())
    }
}
impl Visitor for Renderer<'_> {
    fn start(&mut self, name: &str, attrs: &Attrs, node: usize) -> Result<()> {
        if name == "body" && self.stack.len() == 1 {
            self.body = true;
        }
        if let Some(chapter) = self.catalog.chapters.get(self.next_chapter).filter(|c| c.node == node) {
            self.close_chapter()?;
            self.zip.start_file(&chapter.path, options()).map_err(error)?;
            self.zip.write_all(b"<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"><head><meta charset=\"utf-8\"/><link rel=\"stylesheet\" href=\"style.css\"/></head><body>").map_err(error)?;
            self.active = true;
            self.next_chapter += 1;
        }
        let mut emitted = None;
        if self.body && self.active && name != "body" {
            let target = attrs.get("id").and_then(|id| {
                self.catalog.ids.get(id).filter(|target| target.node == node).map(|target| (id, target))
            });
            // The original aside must stay visible for ordinary navigation.
            // Only the popup copies emitted in close_chapter are hidden.
            let tag = if target.is_some_and(|(_, target)| target.footnote) { "aside" } else { html_tag(name) };
            let id = target.map(|(id, _)| anchor(id)).or_else(|| (name == "section").then(|| format!("n{node}")));
            let inline_note = note_ref(name, attrs).and_then(|id| {
                let (id, _) = self.notes.spans.get_key_value(id)?;
                let target = &self.catalog.ids[*id];
                (target.chapter + 1 != self.next_chapter).then_some(*id)
            });
            if let Some(id) = inline_note {
                self.inline.insert(id);
            }
            start_tag(self.zip, self.catalog, name, tag, attrs, id.as_deref(), inline_note).map_err(error)?;
            emitted = Some(tag);
        }
        self.stack.push(emitted);
        Ok(())
    }
    fn text(&mut self, text: &str) -> Result<()> {
        if self.stack.last().is_some_and(Option::is_some) {
            self.zip.write_all(escape(text).as_bytes()).map_err(error)?;
        }
        Ok(())
    }
    fn end(&mut self, name: &str) -> Result<()> {
        if let Some(tag) = self.stack.pop().unwrap() {
            end_tag(self.zip, tag).map_err(error)?;
        }
        if name == "body" && self.stack.len() == 1 {
            self.close_chapter()?;
            self.body = false;
        }
        Ok(())
    }
    fn binary(&mut self, attrs: &Attrs, node: usize, reader: &mut dyn BufRead) -> Result<bool> {
        let id = &attrs["id"];
        let output: Option<&mut dyn Write> = if self.catalog.image_nodes[id] == node {
            self.zip.start_file(binary_path(id), options()).map_err(error)?;
            Some(self.zip)
        } else {
            None
        };
        binary(reader, output)?;
        Ok(false)
    }
}
fn options() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Stored)
}
fn entry(zip: &mut Archive, name: &str, contents: &str) -> Result<()> {
    zip.start_file(name, options()).map_err(error)?;
    zip.write_all(contents.as_bytes()).map_err(error)
}

pub(super) fn items(c: &Catalog, output: &mut impl Write) -> io::Result<()> {
    let mut stack = vec![c.section_roots.iter()];
    while let Some(indices) = stack.last_mut() {
        let Some(&index) = indices.next() else {
            stack.pop();
            if !stack.is_empty() {
                output.write_all(b"</ol></li>")?;
            }
            continue;
        };
        let section = &c.sections[index];
        let label = section.label.trim();
        write!(output, "<li><a href=\"{}\">{}</a>", escape(section.href.trim_start_matches(ROOT)),
            escape(if label.is_empty() { "§" } else { label }))?;
        if section.children.is_empty() {
            output.write_all(b"</li>")?;
        } else {
            output.write_all(b"<ol>")?;
            stack.push(section.children.iter());
        }
    }
    Ok(())
}

pub(super) fn archive(source: impl Read + Seek, fallback: &str) -> Result<File> {
    let mut source = xml_source(source)?;
    let catalog = catalog(&mut source)?;
    let metadata = catalog.metadata(fallback);
    let notes = Notes::read(&catalog, &mut source)?;
    let mut zip = ZipWriter::new(BoundedOutput::new(tempfile::tempfile().map_err(error)?));
    entry(&mut zip, "mimetype", "application/epub+zip")?;
    let mut renderer = Renderer {
        catalog: &catalog, notes: &notes, zip: &mut zip, stack: Vec::new(), inline: BTreeSet::new(),
        active: false, body: false, next_chapter: 0,
    };
    walk(&mut source, &mut renderer)?;
    entry(
        &mut zip,
        "META-INF/container.xml",
        &format!(
            r#"<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="{ROOT}package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#
        ),
    )?;
    entry(&mut zip, &format!("{ROOT}style.css"), "p{margin:.5em 0;text-align:justify}.fb2-title{font-size:1.25em;margin:1em 0;text-align:center}.fb2-title p{margin:0;text-align:inherit}.fb2-epigraph,.fb2-cite{margin:1em 2em}.fb2-v{white-space:pre-wrap;margin:0}.fb2-stanza{margin:1em 0}.fb2-text-author{text-align:right}.fb2-image{max-width:100%;height:auto}.fb2-table{max-width:100%;border-collapse:collapse}td,th{border:1px solid;padding:.2em}")?;
    entry(&mut zip, &format!("{ROOT}nav.xhtml"),
        r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>"#)?;
    items(&catalog, &mut zip).map_err(error)?;
    if catalog.sections.is_empty() {
        let path = &metadata.spine[0];
        write!(zip, "<li><a href=\"{}\">{}</a></li>", path.trim_start_matches(ROOT), escape(&metadata.title)).map_err(error)?;
    }
    zip.write_all(b"</ol></nav></body></html>").map_err(error)?;
    write_package(&mut zip, &catalog, &metadata).map_err(error)?;
    let mut file = zip.finish().map_err(error)?.inner;
    file.rewind().map_err(error)?;
    Ok(file)
}

fn write_package(zip: &mut Archive, catalog: &Catalog, metadata: &ImportedMetadata) -> io::Result<()> {
    zip.start_file(format!("{ROOT}package.opf"), options())?;
    write!(zip,
        r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">{}</dc:identifier><dc:title>{}</dc:title><dc:creator>{}</dc:creator><dc:language>{}</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="style.css" media-type="text/css"/>"#,
        escape(&catalog.identifier), escape(&metadata.title), escape(&metadata.creator), escape(&metadata.language)
    )?;
    for (i, chapter) in catalog.chapters.iter().enumerate() {
        write!(zip, "<item id=\"c{i}\" href=\"{}\" media-type=\"application/xhtml+xml\"/>", chapter.path.trim_start_matches(ROOT))?;
    }
    for (i, (id, mime)) in catalog.images.iter().enumerate() {
        let cover = if catalog.cover.as_ref() == Some(id) { " properties=\"cover-image\"" } else { "" };
        write!(zip, "<item id=\"b{i}\" href=\"b/{}\" media-type=\"{}\"{cover}/>", key(id), escape(mime))?;
    }
    zip.write_all(b"</manifest><spine>")?;
    for (i, chapter) in catalog.chapters.iter().enumerate() {
        let linear = if chapter.linear { "yes" } else { "no" };
        write!(zip, "<itemref idref=\"c{i}\" linear=\"{linear}\"/>")?;
    }
    zip.write_all(b"</spine></package>")
}
