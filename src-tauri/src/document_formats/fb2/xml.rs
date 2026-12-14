//! Bounded XML decoding and base64 streaming for the FB2 adapter.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use quick_xml::{events::Event, Reader, XmlVersion};
use std::io::{BufReader, SeekFrom};

pub(super) const MAX_DEPTH: usize = 256;
pub(super) const MAX_EVENT_BYTES: u64 = 4 * 1024 * 1024;
const MAX_BYTES: u64 = 256 * 1024 * 1024;

pub(super) struct BoundedOutput<W> {
    pub inner: W,
    remaining: u64,
}
impl<W> BoundedOutput<W> {
    pub(super) fn new(inner: W) -> Self {
        Self::with_limit(inner, MAX_BYTES)
    }
    pub(super) fn with_limit(inner: W, remaining: u64) -> Self {
        Self { inner, remaining }
    }
}
impl<W: Write> Write for BoundedOutput<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() as u64 > self.remaining {
            return Err(io::Error::other("FB2 输出超出大小限制"));
        }
        let written = self.inner.write(bytes)?;
        self.remaining -= written as u64;
        Ok(written)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}
impl<W: Seek> Seek for BoundedOutput<W> {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        self.inner.seek(position)
    }
}

fn attrs(start: &quick_xml::events::BytesStart<'_>) -> Result<Attrs> {
    start
        .attributes()
        .map(|a| {
            let a = a.map_err(error)?;
            Ok((
                local(a.key.as_ref())?,
                // quick-xml 0.42 stores attribute values as normalized UTF-8,
                // so the decoder argument (and `Reader::decoder`) is gone.
                a.normalized_value(XmlVersion::Implicit1_0)
                    .map_err(error)?
                    .into_owned(),
            ))
        })
        .collect()
}

/// Decode XML before parsing so UTF-16 and declared legacy encodings follow
/// exactly the same chapter/character identity as UTF-8, without a full String.
pub(super) enum XmlSource<R> {
    Original(R),
    Converted(File),
}
impl<R: Read> Read for XmlSource<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Original(source) => source.read(bytes),
            Self::Converted(source) => source.read(bytes),
        }
    }
}
impl<R: Seek> Seek for XmlSource<R> {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        match self {
            Self::Original(source) => source.seek(position),
            Self::Converted(source) => source.seek(position),
        }
    }
}
fn xml_encoding(source: &mut (impl Read + Seek)) -> Result<&'static encoding_rs::Encoding> {
    use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
    if source.seek(SeekFrom::End(0)).map_err(error)? > MAX_BYTES {
        return Err(error("XML 超出大小限制"));
    }
    source.rewind().map_err(error)?;
    let mut sample = Vec::new();
    source.take(4096).read_to_end(&mut sample).map_err(error)?;
    let starts_utf16 = |decode: fn([u8; 2]) -> u16| {
        sample.chunks_exact(2).map(|pair| decode([pair[0], pair[1]]))
            .find(|u| !matches!(u, 9 | 10 | 13 | 32)) == Some(u16::from(b'<'))
    };
    let encoding = if let Some((encoding, _)) = Encoding::for_bom(&sample) {
        encoding
    } else if starts_utf16(u16::from_le_bytes) {
        UTF_16LE
    } else if starts_utf16(u16::from_be_bytes) {
        UTF_16BE
    } else {
        let mut probe = Reader::from_reader(sample.trim_ascii_start());
        match probe.read_event() {
            Ok(Event::Decl(d)) => match d.encoding() {
                // quick-xml 0.42 exposes declaration values as UTF-8 text.
                Some(label) => Encoding::for_label(label.map_err(error)?.as_bytes())
                    .ok_or_else(|| error("不支持的 XML 编码"))?,
                None => UTF_8,
            },
            _ => UTF_8,
        }
    };
    source.rewind().map_err(error)?;
    Ok(encoding)
}

// Both the two-pass reader and the description-only scan decode on demand.
struct XmlDecoder<R> {
    input: BufReader<R>,
    decoder: encoding_rs::Decoder,
    finished: bool,
}

impl<R: Read> XmlDecoder<R> {
    fn new(source: R, encoding: &'static encoding_rs::Encoding) -> Self {
        Self { input: BufReader::new(source), decoder: encoding.new_decoder_with_bom_removal(), finished: false }
    }
}

impl<R: Read> Read for XmlDecoder<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while !self.finished && !out.is_empty() {
            let input = self.input.fill_buf()?;
            let last = input.is_empty();
            let (status, read, written, replaced) = self.decoder.decode_to_utf8(input, out, last);
            if replaced { return Err(io::Error::new(io::ErrorKind::InvalidData, "XML 编码无效")); }
            self.input.consume(read);
            self.finished = last && status == encoding_rs::CoderResult::InputEmpty;
            if written > 0 || read == 0 { return Ok(written); }
        }
        Ok(0)
    }
}

pub(super) fn xml_source<R: Read + Seek>(mut source: R) -> Result<XmlSource<R>> {
    let encoding = xml_encoding(&mut source)?;
    // Common UTF-8 books require no extra whole-source copy or temporary XML.
    if encoding == encoding_rs::UTF_8 {
        return Ok(XmlSource::Original(source));
    }
    let mut output = BoundedOutput::new(tempfile::tempfile().map_err(error)?);
    io::copy(&mut XmlDecoder::new(source, encoding), &mut output).map_err(error)?;
    output.rewind().map_err(error)?;
    Ok(XmlSource::Converted(output.inner))
}

/// FB2 base64 contains XML whitespace, but no markup. Stop before the closing
/// '<' so the normal XML parser still checks the matching </binary>.
pub(super) fn binary(reader: &mut dyn BufRead, mut output: Option<&mut dyn Write>) -> Result<()> {
    let mut encoded = Vec::with_capacity(8192);
    let mut decoded = [0; 6144];
    let mut padded = false;
    loop {
        let input = reader.fill_buf().map_err(error)?;
        if input.is_empty() {
            return Err(error("binary 未结束"));
        }
        let count = input.iter().position(|b| *b == b'<').unwrap_or(input.len());
        if output.is_some() {
            for b in &input[..count] {
                if b.is_ascii_whitespace() {
                    continue;
                }
                if padded {
                    return Err(error("binary 的 base64 填充无效"));
                }
                encoded.push(*b);
                if encoded.len() == 8192 {
                    padded = encoded.ends_with(b"=");
                    let n = STANDARD
                        .decode_slice(&encoded, &mut decoded)
                        .map_err(error)?;
                    output
                        .as_deref_mut()
                        .unwrap()
                        .write_all(&decoded[..n])
                        .map_err(error)?;
                    encoded.clear();
                }
            }
        }
        let end = count < input.len();
        reader.consume(count);
        if end {
            break;
        }
    }
    if let Some(output) = output {
        let n = STANDARD
            .decode_slice(&encoded, &mut decoded)
            .map_err(error)?;
        output.write_all(&decoded[..n]).map_err(error)?;
    }
    Ok(())
}

pub(super) trait Visitor {
    fn start(&mut self, name: &str, attrs: &Attrs, node: usize) -> Result<()>;
    fn text(&mut self, text: &str) -> Result<()>;
    fn end(&mut self, name: &str) -> Result<()>;
    fn binary(&mut self, attrs: &Attrs, node: usize, reader: &mut dyn BufRead) -> Result<bool>;
}
pub(super) fn walk(source: &mut (impl Read + Seek), visitor: &mut impl Visitor) -> Result<()> {
    source.rewind().map_err(error)?;
    walk_xml(source, visitor, false)
}

pub(super) fn walk_description(mut source: File, visitor: &mut impl Visitor) -> Result<()> {
    let encoding = xml_encoding(&mut source)?;
    walk_xml(XmlDecoder::new(source, encoding), visitor, true)
}

fn walk_xml(source: impl Read, visitor: &mut impl Visitor, description_only: bool) -> Result<()> {
    let mut reader = Reader::from_reader(BufReader::new(source).take(0));
    let mut buffer = Vec::new();
    let (mut depth, mut node, mut roots) = (0usize, 0usize, 0usize);
    let mut binary_end = false;
    loop {
        // Limit what quick-xml can buffer, rather than checking after allocation.
        reader.get_mut().set_limit(MAX_EVENT_BYTES + 1);
        let event = reader.read_event_into(&mut buffer);
        if reader.get_ref().limit() == 0 {
            return Err(error("XML 事件超出大小限制"));
        }
        let event = event.map_err(error)?;
        if binary_end && !matches!(&event, Event::End(e) if e.local_name().as_ref() == "binary") {
            return Err(error("binary 内含非 base64 标记"));
        }
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(e) | Event::Empty(e) => {
                if depth == MAX_DEPTH {
                    return Err(error("XML 嵌套过深"));
                }
                let name = local(e.name().as_ref())?;
                if description_only && depth == 1 && matches!(name.as_str(), "body" | "binary") {
                    return Ok(());
                }
                let attributes = attrs(&e)?;
                if depth == 0 {
                    roots += 1;
                    if roots != 1 || name != "FictionBook" {
                        return Err(error("缺少 FictionBook 根元素"));
                    }
                    if attributes.get("xmlns").is_some_and(|ns| ns != NS) {
                        return Err(error("不是 FB2 命名空间"));
                    }
                }
                node += 1;
                visitor.start(&name, &attributes, node)?;
                depth += 1;
                if name == "binary" {
                    if depth != 2 {
                        return Err(error("binary 必须位于根元素下"));
                    }
                    let stop = if empty {
                        visitor.binary(&attributes, node, &mut io::Cursor::new(b"<"))?
                    } else {
                        reader.get_mut().set_limit(u64::MAX);
                        visitor.binary(&attributes, node, reader.get_mut())?
                    };
                    if stop {
                        return Ok(());
                    }
                    binary_end = !empty;
                }
                if empty {
                    visitor.end(&name)?;
                    depth -= 1;
                }
            }
            Event::End(e) => {
                let name = local(e.name().as_ref())?;
                if binary_end && name != "binary" {
                    return Err(error("binary 未结束"));
                }
                binary_end = false;
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| error("多余的结束标签"))?;
                visitor.end(&name)?;
                if description_only && depth == 1 && name == "description" { return Ok(()); }
            }
            // quick-xml 0.42 yields already-decoded UTF-8 text.
            Event::Text(e) => visitor.text(&e.xml_content(XmlVersion::Implicit1_0))?,
            Event::CData(e) => visitor.text(&e.xml_content(XmlVersion::Implicit1_0))?,
            Event::GeneralRef(e) => {
                if let Some(ch) = e.resolve_char_ref().map_err(error)? {
                    visitor.text(&ch.to_string())?;
                } else {
                    let entity = e.into_inner();
                    visitor.text(
                        quick_xml::escape::resolve_xml_entity(&entity)
                            .ok_or_else(|| error("不支持的 XML 实体"))?,
                    )?;
                }
            }
            Event::DocType(_) => return Err(error("不支持 DTD/外部实体")),
            Event::Eof => break,
            _ => {}
        }
        buffer.clear();
    }
    if depth != 0 || roots != 1 {
        return Err(error("XML 未完整结束"));
    }
    Ok(())
}
