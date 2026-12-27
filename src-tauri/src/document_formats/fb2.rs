//! FB2 -> temporary reading EPUB. The original source and its SHA-256 never change.
//! Two passes keep only the chapter/resource catalog in memory. Binary payloads
//! bypass quick-xml's text-event buffer and are decoded directly into ZIP entries.
use super::escape;
use crate::book_catalog::{BookCreator, BookRichMetadata, BookSeries, SeriesSource};
use crate::linked_library::ImportedMetadata;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{self, BufRead, Read, Seek, Write},
};

mod xhtml;
mod xml;
use xml::{binary, walk, xml_source, Visitor};

pub(super) fn archive(source: impl Read + Seek, fallback: &str) -> Result<File> {
    xhtml::archive(source, fallback)
}

const ROOT: &str = "__reader__/fb2/";
const NS: &str = "http://www.gribuser.ru/xml/fictionbook/2.0";
type Result<T> = std::result::Result<T, String>;
type Attrs = HashMap<String, String>;
fn error(e: impl std::fmt::Display) -> String {
    format!("FB2：{e}")
}
/// Local part of an XML name. quick-xml 0.42 hands names over as UTF-8 text,
/// so no byte-level validation is needed here anymore.
fn local(name: &str) -> Result<String> {
    Ok(name.rsplit(':').next().unwrap_or("").into())
}
fn key(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn binary_path(id: &str) -> String {
    format!("{ROOT}b/{}", key(id))
}
fn anchor(id: &str) -> String {
    format!("f{}", key(id))
}
#[derive(Default)]
struct Chapter {
    node: usize,
    path: String,
    linear: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Body {
    Main,
    Notes,
    Other,
}
struct Target {
    chapter: usize,
    node: usize,
    footnote: bool,
}
struct Section {
    href: String,
    label: String,
    children: Vec<usize>,
}
#[derive(Default)]
struct Catalog {
    stack: Vec<String>,
    body: Option<Body>,
    main_seen: bool,
    active: Option<usize>,
    chapters: Vec<Chapter>,
    sections: Vec<Section>,
    section_stack: Vec<usize>,
    section_roots: Vec<usize>,
    ids: HashMap<String, Target>,
    noterefs: HashSet<String>,
    images: Vec<(String, String)>,
    image_nodes: HashMap<String, usize>,
    title: String,
    language: String,
    rich: BookRichMetadata,
    author: String,
    genre: String,
    identifier: String,
    cover: Option<String>,
}
impl Catalog {
    fn chapter(&mut self, node: usize) -> usize {
        if let Some(index) = self.active {
            return index;
        }
        let index = self.chapters.len();
        self.chapters.push(Chapter {
            node,
            path: format!("{ROOT}c{index}.xhtml"),
            linear: self.body == Some(Body::Main),
        });
        self.active = Some(index);
        index
    }
    fn metadata(&self, fallback: &str) -> ImportedMetadata {
        ImportedMetadata {
            title: if self.title.trim().is_empty() {
                fallback.into()
            } else {
                self.title.trim().into()
            },
            creator: self.rich.creator(),
            rich_meta: self.rich.clone().nonempty(),
            language: self.language.trim().into(),
            spine: self
                .chapters
                .iter()
                .filter(|c| c.linear)
                .map(|c| c.path.clone())
                .collect(),
            cover_zip_path: self
                .cover
                .as_ref()
                .filter(|id| self.images.iter().any(|(i, _)| i == *id))
                .map(|id| binary_path(id)),
            cover_mime: self
                .cover
                .as_ref()
                .and_then(|id| self.images.iter().find(|(i, _)| i == id))
                .map(|(_, mime)| mime.clone())
                .unwrap_or_default(),
        }
    }
}
impl Visitor for Catalog {
    fn start(&mut self, name: &str, attrs: &Attrs, node: usize) -> Result<()> {
        if name == "body" && self.stack.len() == 1 {
            self.body = Some(if attrs.get("name").is_some_and(|name| name.eq_ignore_ascii_case("notes")) {
                Body::Notes
            } else if self.main_seen {
                Body::Other
            } else {
                self.main_seen = true;
                Body::Main
            });
        } else if let Some(body) = self.body {
            if self.stack.len() == 2 && name == "section" {
                self.active = None;
            }
            let chapter = self.chapter(node);
            let id = attrs.get("id").filter(|id| {
                self.ids.entry((*id).clone()).or_insert(Target {
                    chapter, node, footnote: body == Body::Notes && name == "section",
                }).node == node
            });
            if body != Body::Notes && let Some(id) = note_ref(name, attrs) {
                self.noterefs.insert(id.into());
            }
            if body == Body::Main && name == "section" {
                let id = id.map_or_else(|| format!("n{node}"), |id| anchor(id));
                let path = &self.chapters[chapter].path;
                let index = self.sections.len();
                self.sections.push(Section {
                    href: format!("{path}#{id}"),
                    label: String::new(),
                    children: Vec::new(),
                });
                if let Some(parent) = self.section_stack.last() {
                    self.sections[*parent].children.push(index);
                } else {
                    self.section_roots.push(index);
                }
                self.section_stack.push(index);
            }
        }
        if name == "sequence" && self.rich.series.is_none()
            && self.stack.last().is_some_and(|s| s == "title-info")
            && let Some(name) = attrs.get("name").filter(|s| !s.trim().is_empty())
        {
            self.rich.series = Some(BookSeries::new(name, SeriesSource::Fb2, attrs.get("number").map(String::as_str)));
        }
        if name == "image"
            && self.stack.last().is_some_and(|s| s == "coverpage")
            && self.stack.iter().any(|s| s == "title-info")
        {
            self.cover = attrs
                .get("href")
                .and_then(|s| s.strip_prefix('#'))
                .map(str::to_owned);
        }
        if name == "binary" {
            let id = attrs
                .get("id")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| error("binary 缺少 id"))?;
            if let std::collections::hash_map::Entry::Vacant(entry) = self.image_nodes.entry(id.clone()) {
                entry.insert(node);
                self.images.push((
                    id.clone(),
                    attrs.get("content-type").cloned().unwrap_or_else(|| "application/octet-stream".into()),
                ));
            }
        }
        self.stack.push(name.into());
        Ok(())
    }
    fn text(&mut self, text: &str) -> Result<()> {
        let tag = self.stack.last().map(String::as_str).unwrap_or("");
        if self.stack.iter().any(|s| s == "title-info") {
            match tag {
                "book-title" => self.title.push_str(text),
                "genre" => self.genre.push_str(text),
                "lang" => self.language.push_str(text),
                "first-name" | "middle-name" | "last-name" | "nickname"
                    if self.stack.iter().any(|s| s == "author") =>
                {
                    self.author.push_str(text)
                }
                _ => {}
            }
        }
        if tag == "id" && self.stack.iter().any(|s| s == "document-info") {
            self.identifier.push_str(text);
        }
        // A poem/citation can have its own title inside a section. Only the
        // section's direct title contributes to that section's TOC label.
        let section_title = self
            .stack
            .windows(2)
            .rev()
            .find(|pair| pair[1] == "title")
            .is_some_and(|pair| pair[0] == "section");
        if self.body == Some(Body::Main) && section_title {
            if let Some(index) = self.section_stack.last() {
                let label = &mut self.sections[*index].label;
                if label.len() < 4096 {
                    label.extend(text.chars().take(1024));
                }
            }
        }
        Ok(())
    }
    fn end(&mut self, name: &str) -> Result<()> {
        if matches!(
            name,
            "first-name" | "middle-name" | "last-name" | "nickname"
        ) && !self.author.ends_with(' ')
        {
            self.author.push(' ');
        }
        if name == "genre" {
            let genre = self.genre.trim().to_owned();
            if !genre.is_empty() && !self.rich.subjects.contains(&genre) {
                self.rich.subjects.push(genre);
            }
            self.genre.clear();
        }
        if name == "author" && self.stack.iter().any(|s| s == "title-info") {
            let author = self.author.split_whitespace().collect::<Vec<_>>().join(" ");
            if !author.is_empty() && !self.rich.creators.iter().any(|c| c.name == author) {
                self.rich.creators.push(BookCreator { name: author, role: None });
            }
            self.author.clear();
        }
        if self.body == Some(Body::Main) && name == "section" {
            self.section_stack.pop();
        }
        self.stack.pop();
        if name == "body" && self.stack.len() == 1 {
            self.body = None;
            self.active = None;
        }
        Ok(())
    }
    fn binary(&mut self, _: &Attrs, _: usize, reader: &mut dyn BufRead) -> Result<bool> {
        binary(reader, None)?;
        Ok(false)
    }
}

fn note_ref<'a>(name: &str, attrs: &'a Attrs) -> Option<&'a str> {
    if name == "a" && attrs.get("type").is_some_and(|value| value == "note") {
        attrs.get("href")?.strip_prefix('#')
    } else {
        None
    }
}

fn catalog(source: &mut (impl Read + Seek)) -> Result<Catalog> {
    let mut catalog = Catalog::default();
    walk(source, &mut catalog)?;
    if !catalog.chapters.iter().any(|c| c.linear) {
        return Err(error("没有可阅读的 body"));
    }
    Ok(catalog)
}

pub(super) fn inspect(source: impl Read + Seek, fallback: &str) -> Result<ImportedMetadata> {
    let mut source = xml_source(source).map_err(|error| format!("invalid-fb2: {error}"))?;
    Ok(catalog(&mut source)
        .map_err(|error| format!("invalid-fb2: {error}"))?
        .metadata(fallback))
}

pub(crate) fn read_rich_metadata(path: &std::path::Path) -> Result<Option<BookRichMetadata>> {
    let mut catalog = Catalog::default();
    xml::walk_description(File::open(path).map_err(error)?, &mut catalog)?;
    Ok(catalog.rich.nonempty())
}

struct Cover<'a> {
    target: &'a str,
    limit: u64,
    bytes: Vec<u8>,
    found: bool,
}
impl Write for Cover<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.bytes.len() as u64 + bytes.len() as u64 > self.limit {
            return Err(io::Error::other("封面超出允许大小"));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Visitor for Cover<'_> {
    fn start(&mut self, _: &str, _: &Attrs, _: usize) -> Result<()> {
        Ok(())
    }
    fn text(&mut self, _: &str) -> Result<()> {
        Ok(())
    }
    fn end(&mut self, _: &str) -> Result<()> {
        Ok(())
    }
    fn binary(&mut self, attrs: &Attrs, _: usize, reader: &mut dyn BufRead) -> Result<bool> {
        if attrs
            .get("id")
            .is_some_and(|id| binary_path(id) == self.target)
        {
            binary(reader, Some(self))?;
            self.found = true;
            Ok(true)
        } else {
            binary(reader, None)?;
            Ok(false)
        }
    }
}
pub(super) fn cover(source: impl Read + Seek, path: &str, limit: u64) -> Result<Vec<u8>> {
    let mut source = xml_source(source)?;
    let mut cover = Cover {
        target: path,
        limit,
        bytes: Vec::new(),
        found: false,
    };
    walk(&mut source, &mut cover)?;
    if !cover.found {
        return Err(error("找不到封面 binary"));
    }
    Ok(cover.bytes)
}

#[cfg(test)]
mod tests;
