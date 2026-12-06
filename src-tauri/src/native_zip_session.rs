//! Native random-access ZIP session shared by chunked IPC reads and async `selis://` streaming.
//! Caller verifies the opened source and supplies the existing snapshot guard.
//! Uses the project's zip 2.4.2, flate2, serde and serde_json; zero unsafe.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, RwLock,
};
use zip::ZipArchive;

pub const CHUNK_BYTES: usize = 512 * 1024;
pub const DIRECTORY_PAGE_BYTES: usize = 64 * 1024;
const DIRECTORY_PAGE_ENTRIES: usize = 512;
const SLICE_BUFFER_BYTES: usize = 64 * 1024;
const MAX_DEFLATED_RANGE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    Closed,
    InvalidRequest,
    InvalidArchive,
    CorruptEntry,
    SourceChanged,
    DirectoryTooLarge,
    Io,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub entry_index: usize,
    pub name: String,
    pub compressed_bytes: u64,
    pub expanded_bytes: u64,
    #[serde(default)]
    pub stored: bool,
}

#[derive(Clone)]
pub struct EntryMeta {
    pub entry: Entry,
    pub data_offset: u64,
    pub crc: u32,
    pub method: zip::CompressionMethod,
    pub encrypted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub entries: Vec<Entry>,
    pub next: Option<usize>,
}

trait ReadSeekSend: Read + Seek + Send {}
impl<T: Read + Seek + Send> ReadSeekSend for T {}

type Guard = Box<dyn Fn() -> Result<(), Fault> + Send>;

struct ReaderHandle {
    reader: Box<dyn ReadSeekSend>,
    guard: Guard,
}

impl ReaderHandle {
    fn read_at_checked(&mut self, offset: u64, buf: &mut [u8]) -> Result<usize, Fault> {
        (self.guard)()?;
        self.reader
            .seek(SeekFrom::Start(offset))
            .map_err(|_| Fault::Io)?;
        let mut read_total = 0;
        while read_total < buf.len() {
            match self.reader.read(&mut buf[read_total..]) {
                Ok(0) => break,
                Ok(n) => read_total += n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return Err(Fault::Io),
            }
        }
        (self.guard)()?;
        Ok(read_total)
    }

    fn read_exact_checked(&mut self, offset: u64, len: usize) -> Result<Vec<u8>, Fault> {
        let mut buf = vec![0u8; len];
        let n = self.read_at_checked(offset, &mut buf)?;
        if n != len {
            return Err(Fault::CorruptEntry);
        }
        Ok(buf)
    }
}

struct ArchiveIndex {
    entries: Vec<Entry>,
    by_index: HashMap<usize, EntryMeta>,
    by_name: HashMap<String, usize>,
}

impl ArchiveIndex {
    fn from_metas(metas: Vec<EntryMeta>) -> Self {
        let mut entries = Vec::with_capacity(metas.len());
        let mut by_index = HashMap::with_capacity(metas.len());
        let mut by_name = HashMap::with_capacity(metas.len());
        for meta in metas {
            entries.push(meta.entry.clone());
            // Last-entry-wins duplicate-name semantics match NativeArchiveClient.
            by_name.insert(meta.entry.name.clone(), meta.entry.entry_index);
            by_index.insert(meta.entry.entry_index, meta);
        }
        Self {
            entries,
            by_index,
            by_name,
        }
    }
}

const COMPACT_DIRECTORY_JSON_MAX: usize = 4 * 1024 * 1024;

// An optional transport optimization. Each tuple has the same semantics as
// one paged row, without repeating field names on the wire.
fn compact_directory(entries: &[Entry]) -> Vec<u8> {
    let mut json = vec![b'['];
    for (i, row) in entries.iter().enumerate() {
        if i != 0 {
            json.push(b',');
        }
        if serde_json::to_writer(
            &mut json,
            &(
                row.entry_index,
                &row.name,
                row.compressed_bytes,
                row.expanded_bytes,
                row.stored,
            ),
        )
        .is_err()
            || json.len() >= COMPACT_DIRECTORY_JSON_MAX
        {
            return Vec::new();
        }
    }
    json.push(b']');
    let mut writer = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    if writer.write_all(&json).is_err() {
        return Vec::new();
    }
    writer
        .finish()
        .ok()
        .filter(|bytes| bytes.len() <= CHUNK_BYTES)
        .unwrap_or_default()
}

const MAX_STORED_INDEX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
struct StoredEntry {
    entry: Entry,
    data_offset: u64,
    crc: u32,
}

fn load_stored_index(path: &Path, archive_size: u64) -> Option<Vec<StoredEntry>> {
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take((MAX_STORED_INDEX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() <= 32 || bytes.len() > MAX_STORED_INDEX_BYTES {
        return None;
    }
    let (checksum, json) = bytes.split_at(32);
    if Sha256::digest(json).as_slice() != checksum {
        return None;
    }
    let entries: Vec<StoredEntry> = serde_json::from_slice(json).ok()?;
    if entries.is_empty()
        || entries
            .windows(2)
            .any(|w| w[0].entry.entry_index >= w[1].entry.entry_index)
        || entries.iter().any(|item| {
            item.entry.compressed_bytes != item.entry.expanded_bytes
                || item
                    .data_offset
                    .checked_add(item.entry.expanded_bytes)
                    .is_none_or(|end| end > archive_size)
        })
    {
        return None;
    }
    Some(entries)
}

fn encode_stored_index(rows: &[StoredEntry]) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(rows).ok()?;
    if json.len() + 32 > MAX_STORED_INDEX_BYTES {
        return None;
    }
    let mut bytes = Sha256::digest(&json).to_vec();
    bytes.extend(json);
    Some(bytes)
}

/// Pulls bounded raw slices from `ReaderHandle` under a short lock per read so
/// streaming `DeflateDecoder` / `Stored` cursors never hold the file locked
/// across IPC chunks and never block or evict concurrent `selis://` reads.
struct SharedSliceReader {
    handle: Arc<Mutex<ReaderHandle>>,
    cancelled: Arc<AtomicBool>,
    base_offset: u64,
    pos: u64,
    len: u64,
    last_fault: Option<Fault>,
}

impl SharedSliceReader {
    fn new(
        handle: Arc<Mutex<ReaderHandle>>,
        cancelled: Arc<AtomicBool>,
        base_offset: u64,
        len: u64,
    ) -> Self {
        Self {
            handle,
            cancelled,
            base_offset,
            pos: 0,
            len,
            last_fault: None,
        }
    }
}

impl Read for SharedSliceReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.cancelled.load(Ordering::Acquire) {
            self.last_fault = Some(Fault::Closed);
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "closed"));
        }
        let remaining = self.len.saturating_sub(self.pos);
        if remaining == 0 || buf.is_empty() {
            return Ok(0);
        }
        let want = (buf.len() as u64).min(remaining).min(SLICE_BUFFER_BYTES as u64) as usize;
        let offset = self.base_offset.checked_add(self.pos).ok_or_else(|| {
            self.last_fault = Some(Fault::CorruptEntry);
            io::Error::new(io::ErrorKind::InvalidData, "offset overflow")
        })?;
        let mut guard = self.handle.lock().map_err(|_| {
            self.last_fault = Some(Fault::Closed);
            io::Error::new(io::ErrorKind::BrokenPipe, "poisoned")
        })?;
        match guard.read_at_checked(offset, &mut buf[..want]) {
            Ok(0) => {
                self.last_fault = Some(Fault::CorruptEntry);
                Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated"))
            }
            Ok(n) => {
                self.pos += n as u64;
                Ok(n)
            }
            Err(fault) => {
                self.last_fault = Some(fault);
                Err(io::Error::new(io::ErrorKind::Other, "fault"))
            }
        }
    }
}

enum ChunkDecoder {
    Stored(SharedSliceReader),
    Deflated(flate2::read::DeflateDecoder<SharedSliceReader>),
}

impl ChunkDecoder {
    fn read_exact_or_fault(&mut self, buf: &mut [u8]) -> Result<(), Fault> {
        let mut total = 0;
        while total < buf.len() {
            match self.read_inner(&mut buf[total..]) {
                Ok(0) => return Err(self.take_fault().unwrap_or(Fault::CorruptEntry)),
                Ok(n) => total += n,
                Err(_) => return Err(self.take_fault().unwrap_or(Fault::CorruptEntry)),
            }
        }
        Ok(())
    }

    fn verify_eof(&mut self) -> Result<(), Fault> {
        let mut extra = [0u8; 1];
        match self.read_inner(&mut extra) {
            Ok(0) => Ok(()),
            Ok(_) => Err(Fault::CorruptEntry),
            Err(_) => Err(self.take_fault().unwrap_or(Fault::CorruptEntry)),
        }
    }

    fn read_inner(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Stored(reader) => reader.read(buf),
            Self::Deflated(decoder) => decoder.read(buf),
        }
    }

    fn take_fault(&mut self) -> Option<Fault> {
        match self {
            Self::Stored(reader) => reader.last_fault.take(),
            Self::Deflated(decoder) => decoder.get_mut().last_fault.take(),
        }
    }
}

struct ChunkCursor {
    index: usize,
    offset: u64,
    expanded_bytes: u64,
    expected_crc: u32,
    crc: flate2::Crc,
    decoder: ChunkDecoder,
}

/// Registry stores Arc<NativeZipSession> under an opaque, window-owned ID.
/// Chunked IPC reads keep their own sequential cursor, while `selis://` protocol
/// reads acquire only the short raw-I/O lock and decompress in parallel.
pub struct NativeZipSession {
    index: Arc<ArchiveIndex>,
    handle: Arc<Mutex<ReaderHandle>>,
    chunk_cursor: Mutex<Option<ChunkCursor>>,
    verified_mimes: RwLock<HashMap<usize, &'static str>>,
    cancelled: Arc<AtomicBool>,
    pub entry_count: usize,
    pub(crate) reader_search: Mutex<crate::reader_search::SearchCache>,
}

impl NativeZipSession {
    /// Called from spawn_blocking AFTER same-handle SHA-256 verification.
    /// `unchanged` uses a descriptor clone ONLY for metadata(), never seek/read.
    /// The original verified File is moved here and never reopened by path.
    pub fn from_verified_file(
        file: File,
        unchanged: impl Fn() -> Result<(), Fault> + Send + 'static,
    ) -> Result<Self, Fault> {
        Self::from_verified_file_indexed(file, unchanged, None)
    }

    /// Only a caller with a strong source receipt may reuse the stored index.
    pub(crate) fn from_verified_file_indexed(
        file: File,
        unchanged: impl Fn() -> Result<(), Fault> + Send + 'static,
        index: Option<(PathBuf, bool)>,
    ) -> Result<Self, Fault> {
        let length = file.metadata().ok().map(|metadata| metadata.len());
        Self::open(file, unchanged, index, length)
    }

    pub(crate) fn from_verified_reader<R: Read + Seek + Send + 'static>(
        reader: R,
        unchanged: impl Fn() -> Result<(), Fault> + Send + 'static,
    ) -> Result<Self, Fault> {
        Self::open(reader, unchanged, None, None)
    }

    fn open<R: Read + Seek + Send + 'static>(
        file: R,
        unchanged: impl Fn() -> Result<(), Fault> + Send + 'static,
        index: Option<(PathBuf, bool)>,
        length: Option<u64>,
    ) -> Result<Self, Fault> {
        unchanged()?;
        let cached = index
            .as_ref()
            .filter(|(_, reuse)| *reuse)
            .and_then(|(path, _)| load_stored_index(path, length?));
        let mut publish = None;
        let (reader, metas): (Box<dyn ReadSeekSend>, Vec<EntryMeta>) = if let Some(rows) = cached {
            let metas = rows
                .into_iter()
                .map(|mut row| {
                    row.entry.stored = true;
                    EntryMeta {
                        entry: row.entry,
                        data_offset: row.data_offset,
                        crc: row.crc,
                        method: zip::CompressionMethod::Stored,
                        encrypted: false,
                    }
                })
                .collect();
            (Box::new(file), metas)
        } else {
            let mut zip = ZipArchive::new(file).map_err(|_| Fault::InvalidArchive)?;
            let mut metas = Vec::new();
            let mut stored = index.is_some() && zip.len() >= 512;
            let mut rows = Vec::new();
            for i in 0..zip.len() {
                let entry = zip.by_index_raw(i).map_err(|_| Fault::InvalidArchive)?;
                if entry.is_dir() {
                    continue;
                }
                let method = entry.compression();
                let encrypted = entry.encrypted();
                let row = Entry {
                    entry_index: i,
                    // `by_index_raw` parsed the local header already, so the
                    // name and data offset of this entry are both known.
                    name: entry
                        .name()
                        .map_err(|_| Fault::InvalidArchive)?
                        .into_owned(),
                    compressed_bytes: entry.compressed_size(),
                    expanded_bytes: entry.size(),
                    stored: method == zip::CompressionMethod::Stored,
                };
                let data_offset = entry.data_start().ok_or(Fault::InvalidArchive)?;
                let crc = entry.crc32();
                stored &= method == zip::CompressionMethod::Stored
                    && !encrypted
                    && row.compressed_bytes == row.expanded_bytes
                    && row.name != "META-INF/container.xml";
                if stored {
                    rows.push(StoredEntry {
                        entry: row.clone(),
                        data_offset,
                        crc,
                    });
                }
                metas.push(EntryMeta {
                    entry: row,
                    data_offset,
                    crc,
                    method,
                    encrypted,
                });
            }
            if let Some((path, _)) = index.filter(|_| stored && !rows.is_empty()) {
                publish = Some((path, rows));
            }
            (Box::new(zip.into_inner()), metas)
        };
        unchanged()?;
        let archive_index = Arc::new(ArchiveIndex::from_metas(metas));
        let entry_count = archive_index.entries.len();
        if let Some((path, rows)) = publish {
            // This derived data never gates a reader open.
            let _ = std::thread::Builder::new()
                .name("comic-index-save".into())
                .spawn(move || {
                    if let Some(bytes) = encode_stored_index(&rows) {
                        let _ = crate::linked_library::atomic_write_bytes(&path, &bytes);
                    }
                });
        }
        Ok(Self {
            index: archive_index,
            handle: Arc::new(Mutex::new(ReaderHandle {
                reader,
                guard: Box::new(unchanged),
            })),
            chunk_cursor: Mutex::new(None),
            verified_mimes: RwLock::new(HashMap::new()),
            cancelled: Arc::new(AtomicBool::new(false)),
            entry_count,
            reader_search: Mutex::default(),
        })
    }

    fn check_open_and_guard(&self) -> Result<(), Fault> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let handle = self.handle.lock().map_err(|_| Fault::Closed)?;
        (handle.guard)()?;
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        Ok(())
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    pub fn stat_entry(&self, index: usize) -> Option<EntryMeta> {
        if self.cancelled.load(Ordering::Acquire) {
            return None;
        }
        self.index.by_index.get(&index).cloned()
    }

    pub fn cached_verified_mime(&self, index: usize) -> Option<&'static str> {
        if self.cancelled.load(Ordering::Acquire) {
            return None;
        }
        self.verified_mimes
            .read()
            .ok()
            .and_then(|map| map.get(&index).copied())
    }

    pub fn cache_verified_mime(&self, index: usize, mime: &'static str) {
        if self.cancelled.load(Ordering::Acquire) {
            return;
        }
        if let Ok(mut map) = self.verified_mimes.write() {
            map.insert(index, mime);
        }
    }

    /// Reads up to `max_len` leading uncompressed bytes from offset 0 without
    /// decompressing the whole entry, used for consistent MIME sniffing across
    /// HEAD, GET and non-zero Range requests.
    pub fn peek_entry_prefix(&self, index: usize, max_len: usize) -> Result<Vec<u8>, Fault> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let meta = self
            .index
            .by_index
            .get(&index)
            .ok_or(Fault::InvalidArchive)?;
        if meta.encrypted {
            return Err(Fault::InvalidArchive);
        }
        let want = usize::try_from(meta.entry.expanded_bytes)
            .unwrap_or(max_len)
            .min(max_len);
        if want == 0 {
            return Ok(Vec::new());
        }
        match meta.method {
            zip::CompressionMethod::Stored => {
                if meta.entry.compressed_bytes != meta.entry.expanded_bytes {
                    return Err(Fault::CorruptEntry);
                }
                let mut handle = self.handle.lock().map_err(|_| Fault::Closed)?;
                if self.cancelled.load(Ordering::Acquire) {
                    return Err(Fault::Closed);
                }
                handle.read_exact_checked(meta.data_offset, want)
            }
            zip::CompressionMethod::Deflated => {
                let slice_reader = SharedSliceReader::new(
                    Arc::clone(&self.handle),
                    Arc::clone(&self.cancelled),
                    meta.data_offset,
                    meta.entry.compressed_bytes,
                );
                let mut decoder = ChunkDecoder::Deflated(flate2::read::DeflateDecoder::new(slice_reader));
                let mut out = vec![0u8; want];
                decoder.read_exact_or_fault(&mut out)?;
                Ok(out)
            }
            _ => Err(Fault::InvalidArchive),
        }
    }

    pub fn entry_index_by_name(&self, name: &str) -> Option<usize> {
        if self.cancelled.load(Ordering::Acquire) {
            return None;
        }
        self.index.by_name.get(name).copied()
    }

    pub fn directory_page(&self, start: usize) -> Result<DirectoryPage, Fault> {
        self.check_open_and_guard()?;
        directory_page(&self.index.entries, start)
    }

    pub fn compact_directory(&self) -> Result<Vec<u8>, Fault> {
        self.check_open_and_guard()?;
        let bytes = compact_directory(&self.index.entries);
        self.check_open_and_guard()?;
        Ok(bytes)
    }

    /// Offset 0 starts/restarts an entry; subsequent calls must be sequential.
    /// Raw response contains exactly min(CHUNK_BYTES, declared_size - offset).
    /// The last chunk is returned ONLY after EOF/CRC and snapshot validation.
    pub fn read_chunk(&self, index: usize, offset: u64) -> Result<Vec<u8>, Fault> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let mut cursor_slot = self.chunk_cursor.lock().map_err(|_| Fault::Closed)?;
        if self.cancelled.load(Ordering::Acquire) {
            *cursor_slot = None;
            return Err(Fault::Closed);
        }
        self.check_open_and_guard()?;

        if offset == 0 {
            let meta = self
                .index
                .by_index
                .get(&index)
                .ok_or(Fault::InvalidArchive)?;
            if meta.encrypted {
                return Err(Fault::InvalidArchive);
            }
            let slice = SharedSliceReader::new(
                Arc::clone(&self.handle),
                Arc::clone(&self.cancelled),
                meta.data_offset,
                meta.entry.compressed_bytes,
            );
            let decoder = match meta.method {
                zip::CompressionMethod::Stored => {
                    if meta.entry.compressed_bytes != meta.entry.expanded_bytes {
                        return Err(Fault::CorruptEntry);
                    }
                    ChunkDecoder::Stored(slice)
                }
                zip::CompressionMethod::Deflated => {
                    ChunkDecoder::Deflated(flate2::read::DeflateDecoder::new(slice))
                }
                _ => return Err(Fault::InvalidArchive),
            };
            *cursor_slot = Some(ChunkCursor {
                index,
                offset: 0,
                expanded_bytes: meta.entry.expanded_bytes,
                expected_crc: meta.crc,
                crc: flate2::Crc::new(),
                decoder,
            });
        }

        let Some(cursor) = cursor_slot.as_mut() else {
            return Err(Fault::InvalidRequest);
        };
        if cursor.index != index || cursor.offset != offset {
            return Err(Fault::InvalidRequest);
        }

        let remaining = cursor
            .expanded_bytes
            .checked_sub(offset)
            .ok_or(Fault::InvalidRequest)?;
        let len = remaining.min(CHUNK_BYTES as u64) as usize;
        let mut bytes = vec![0u8; len];
        let read_result = (|| -> Result<(), Fault> {
            cursor.decoder.read_exact_or_fault(&mut bytes)?;
            cursor.crc.update(&bytes);
            if remaining == len as u64 {
                cursor.decoder.verify_eof()?;
                if cursor.crc.sum() != cursor.expected_crc {
                    return Err(Fault::CorruptEntry);
                }
            }
            Ok(())
        })();

        if let Err(fault) = read_result {
            *cursor_slot = None;
            return Err(fault);
        }
        self.check_open_and_guard()?;
        cursor.offset += len as u64;
        if cursor.offset == cursor.expanded_bytes {
            *cursor_slot = None;
        }
        Ok(bytes)
    }

    /// Atomic, cursor-independent entry read used by `selis://` custom protocol.
    /// Reads compressed payload under a short lock and inflates/CRC-verifies
    /// outside the lock so concurrent images/fonts decode in parallel without
    /// disturbing `read_chunk` cursors.
    pub fn read_entry_bounded(&self, index: usize, max_bytes: u64) -> Result<Vec<u8>, Fault> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let meta = self
            .index
            .by_index
            .get(&index)
            .ok_or(Fault::InvalidArchive)?;
        if meta.encrypted {
            return Err(Fault::InvalidArchive);
        }
        if meta.entry.expanded_bytes > max_bytes {
            return Err(Fault::InvalidRequest);
        }
        let compressed_len = usize::try_from(meta.entry.compressed_bytes)
            .map_err(|_| Fault::InvalidRequest)?;
        let expanded_len =
            usize::try_from(meta.entry.expanded_bytes).map_err(|_| Fault::InvalidRequest)?;

        // Bound compressed input too so malformed archives cannot OOM before inflate.
        if meta.entry.compressed_bytes > max_bytes.saturating_add(1024 * 1024) {
            return Err(Fault::InvalidRequest);
        }

        let compressed = {
            let mut handle = self.handle.lock().map_err(|_| Fault::Closed)?;
            if self.cancelled.load(Ordering::Acquire) {
                return Err(Fault::Closed);
            }
            handle.read_exact_checked(meta.data_offset, compressed_len)?
        };
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }

        let bytes = match meta.method {
            zip::CompressionMethod::Stored => {
                if compressed.len() != expanded_len {
                    return Err(Fault::CorruptEntry);
                }
                let mut crc = flate2::Crc::new();
                crc.update(&compressed);
                if crc.sum() != meta.crc {
                    return Err(Fault::CorruptEntry);
                }
                compressed
            }
            zip::CompressionMethod::Deflated => {
                let mut decoder = flate2::read::DeflateDecoder::new(compressed.as_slice());
                let mut out = vec![0u8; expanded_len];
                decoder
                    .read_exact(&mut out)
                    .map_err(|_| Fault::CorruptEntry)?;
                let mut extra = [0u8; 1];
                if decoder.read(&mut extra).map_err(|_| Fault::CorruptEntry)? != 0 {
                    return Err(Fault::CorruptEntry);
                }
                let mut crc = flate2::Crc::new();
                crc.update(&out);
                if crc.sum() != meta.crc {
                    return Err(Fault::CorruptEntry);
                }
                out
            }
            _ => return Err(Fault::InvalidArchive),
        };
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        Ok(bytes)
    }

    /// Inclusive byte-range read for `selis://` HTTP `206 Partial Content`.
    /// Stored entries perform an O(1) direct slice seek without reading the
    /// whole asset; Deflated entries decompress up to `MAX_DEFLATED_RANGE_BYTES`.
    pub fn read_entry_range(
        &self,
        index: usize,
        start: u64,
        end_inclusive: u64,
    ) -> Result<Vec<u8>, Fault> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let meta = self
            .index
            .by_index
            .get(&index)
            .ok_or(Fault::InvalidArchive)?;
        if meta.encrypted {
            return Err(Fault::InvalidArchive);
        }
        if meta.entry.expanded_bytes == 0
            || start > end_inclusive
            || end_inclusive >= meta.entry.expanded_bytes
        {
            return Err(Fault::InvalidRequest);
        }
        let range_len = usize::try_from(end_inclusive - start + 1)
            .map_err(|_| Fault::InvalidRequest)?;

        match meta.method {
            zip::CompressionMethod::Stored => {
                if meta.entry.compressed_bytes != meta.entry.expanded_bytes {
                    return Err(Fault::CorruptEntry);
                }
                // P2-02 #06: When a Range covers the entire Stored entry, verify
                // CRC identically to a full GET so corrupted archives are rejected.
                if start == 0 && end_inclusive + 1 == meta.entry.expanded_bytes {
                    return self.read_entry_bounded(index, meta.entry.expanded_bytes);
                }
                let seek_offset = meta
                    .data_offset
                    .checked_add(start)
                    .ok_or(Fault::InvalidRequest)?;
                let mut handle = self.handle.lock().map_err(|_| Fault::Closed)?;
                if self.cancelled.load(Ordering::Acquire) {
                    return Err(Fault::Closed);
                }
                handle.read_exact_checked(seek_offset, range_len)
            }
            zip::CompressionMethod::Deflated => {
                let full = self.read_entry_bounded(index, MAX_DEFLATED_RANGE_BYTES)?;
                let s = usize::try_from(start).map_err(|_| Fault::InvalidRequest)?;
                let e = usize::try_from(end_inclusive).map_err(|_| Fault::InvalidRequest)?;
                Ok(full[s..=e].to_vec())
            }
            _ => Err(Fault::InvalidArchive),
        }
    }

    /// Non-blocking cancellation flag; drops any held cursor lazily when next
    /// touched or dropped.
    pub fn close(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Ok(mut slot) = self.chunk_cursor.try_lock() {
            *slot = None;
        }
    }
}

impl Drop for NativeZipSession {
    fn drop(&mut self) {
        self.close();
    }
}

fn directory_page(entries: &[Entry], start: usize) -> Result<DirectoryPage, Fault> {
    if start > entries.len() {
        return Err(Fault::InvalidRequest);
    }
    let mut page = DirectoryPage {
        entries: Vec::new(),
        next: None,
    };
    // Reserve envelope/cursor overhead, including JSON escaping in each name.
    let mut bytes = 256;
    for entry in entries.iter().skip(start).take(DIRECTORY_PAGE_ENTRIES) {
        let encoded = serde_json::to_vec(entry).map_err(|_| Fault::InvalidArchive)?;
        if bytes + encoded.len() + 1 > DIRECTORY_PAGE_BYTES {
            break;
        }
        bytes += encoded.len() + 1;
        page.entries.push(entry.clone());
    }
    let end = start + page.entries.len();
    if end < entries.len() {
        if end == start {
            return Err(Fault::DirectoryTooLarge);
        }
        page.next = Some(end);
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::write::SimpleFileOptions;

    fn fixture(method: zip::CompressionMethod) -> (File, std::path::PathBuf, Vec<u8>) {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "m3-core-{}-{}-{}.zip",
            std::process::id(),
            seq,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let data: Vec<_> = (0..CHUNK_BYTES * 2 + 17)
            .map(|i| (i % 251) as u8)
            .collect();
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file(
                "synthetic.bin",
                SimpleFileOptions::default().compression_method(method),
            )
            .unwrap();
        writer.write_all(&data).unwrap();
        writer
            .start_file("empty", SimpleFileOptions::default())
            .unwrap();
        writer.finish().unwrap();
        (File::open(&path).unwrap(), path, data)
    }

    #[test]
    fn stored_index_hit_checks_crc_and_invalid_index_falls_back() {
        let (file, path, data) = fixture(zip::CompressionMethod::Stored);
        let scratch = tempfile::tempdir().unwrap();
        let index = scratch.path().join("index");
        let mut zip = ZipArchive::new(file).unwrap();
        let entry = zip.by_index_raw(0).unwrap();
        let row = StoredEntry {
            entry: Entry {
                entry_index: 0,
                name: entry.name().unwrap().into_owned(),
                compressed_bytes: entry.compressed_size(),
                expanded_bytes: entry.size(),
                stored: true,
            },
            data_offset: entry.data_start().unwrap(),
            crc: entry.crc32(),
        };
        let offset = row.data_offset;
        drop(entry);
        std::fs::write(&index, encode_stored_index(&[row]).unwrap()).unwrap();
        let session = NativeZipSession::from_verified_file_indexed(
            File::open(&path).unwrap(),
            || Ok(()),
            Some((index.clone(), true)),
        )
        .unwrap();
        assert_eq!(session.entry_count, 1);
        assert_eq!(session.read_chunk(0, 0).unwrap(), data[..CHUNK_BYTES]);
        session.close();

        let mut raw = std::fs::read(&path).unwrap();
        raw[offset as usize] ^= 1;
        std::fs::write(&path, raw).unwrap();
        let session = NativeZipSession::from_verified_file_indexed(
            File::open(&path).unwrap(),
            || Ok(()),
            Some((index.clone(), true)),
        )
        .unwrap();
        session.read_chunk(0, 0).unwrap();
        session.read_chunk(0, CHUNK_BYTES as u64).unwrap();
        assert_eq!(
            session.read_chunk(0, (CHUNK_BYTES * 2) as u64),
            Err(Fault::CorruptEntry)
        );

        let mut bad = std::fs::read(&index).unwrap();
        bad[0] ^= 1;
        std::fs::write(&index, bad).unwrap();
        let session = NativeZipSession::from_verified_file_indexed(
            File::open(&path).unwrap(),
            || Ok(()),
            Some((index, true)),
        )
        .unwrap();
        assert_eq!(session.entry_count, 2);
        session.close();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn document_slice_is_a_zip_without_copying_its_surroundings() {
        use crate::android_uri_bridge::RestrictedReader;
        use std::io::SeekFrom;

        let (_source, path, data) = fixture(zip::CompressionMethod::Deflated);
        let zip = std::fs::read(&path).unwrap();
        let mut backing = tempfile::tempfile().unwrap();
        backing.write_all(b"prefix").unwrap();
        backing.write_all(&zip).unwrap();
        backing.write_all(b"suffix").unwrap();
        let mut reader = RestrictedReader::from_file(backing, 6, zip.len() as i64)
            .unwrap()
            .into_seekable()
            .unwrap();
        reader.seek(SeekFrom::End(-1)).unwrap();
        let mut tail = Vec::new();
        reader.read_to_end(&mut tail).unwrap();
        assert_eq!(tail, zip[zip.len() - 1..]);
        assert!(reader.seek(SeekFrom::Start(0)).is_ok());
        assert!(reader.seek(SeekFrom::Current(-1)).is_err());

        let session = NativeZipSession::from_verified_reader(reader, || Ok(())).unwrap();
        assert_eq!(session.entry_count, 2);
        assert_eq!(session.read_chunk(0, 0).unwrap(), data[..CHUNK_BYTES]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn chunk_bound_empty_entry_and_persistent_deflate_cursor() {
        let (file, path, data) = fixture(zip::CompressionMethod::Deflated);
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        assert_eq!(session.entry_count, 2);
        let page = session.directory_page(0).unwrap();
        assert!(serde_json::to_vec(&page).unwrap().len() <= DIRECTORY_PAGE_BYTES);
        let compact = session.compact_directory().unwrap();
        let mut decoder = flate2::read::ZlibDecoder::new(compact.as_slice());
        let mut json = String::new();
        decoder.read_to_string(&mut json).unwrap();
        let rows: Vec<(usize, String, u64, u64, bool)> = serde_json::from_str(&json).unwrap();
        assert_eq!(
            rows[0],
            (
                page.entries[0].entry_index,
                page.entries[0].name.clone(),
                page.entries[0].compressed_bytes,
                page.entries[0].expanded_bytes,
                page.entries[0].stored
            )
        );
        let mut actual = Vec::new();
        while actual.len() < data.len() {
            let chunk = session.read_chunk(0, actual.len() as u64).unwrap();
            assert!(chunk.len() <= CHUNK_BYTES);
            actual.extend(chunk);
        }
        assert_eq!(actual, data);
        assert!(session.read_chunk(1, 0).unwrap().is_empty());
        session.close();
        assert_eq!(session.read_chunk(0, 0), Err(Fault::Closed));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn new_target_replaces_a_partially_read_entry() {
        let (file, path, data) = fixture(zip::CompressionMethod::Deflated);
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        session.read_chunk(0, 0).unwrap();
        assert!(session.read_chunk(1, 0).unwrap().is_empty());
        assert_eq!(
            session.read_chunk(0, CHUNK_BYTES as u64),
            Err(Fault::InvalidRequest)
        );
        assert_eq!(session.read_chunk(0, 0).unwrap(), data[..CHUNK_BYTES]);
        session.close();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn last_chunk_checks_crc_and_never_reports_a_corrupt_entry_as_success() {
        let (file, path, _) = fixture(zip::CompressionMethod::Stored);
        let mut raw = std::fs::read(&path).unwrap();
        let central = raw.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        raw[central + 16] ^= 1; // Only synthetic CRC metadata is corrupted.
        std::fs::write(&path, raw).unwrap();
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        session.read_chunk(0, 0).unwrap();
        session.read_chunk(0, CHUNK_BYTES as u64).unwrap();
        assert_eq!(
            session.read_chunk(0, (CHUNK_BYTES * 2) as u64),
            Err(Fault::CorruptEntry)
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn changed_source_is_rejected_before_a_later_chunk() {
        let (file, path, _) = fixture(zip::CompressionMethod::Deflated);
        let changed = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&changed);
        let session = NativeZipSession::from_verified_file(file, move || {
            if flag.load(Ordering::Acquire) {
                Err(Fault::SourceChanged)
            } else {
                Ok(())
            }
        })
        .unwrap();
        session.read_chunk(0, 0).unwrap();
        changed.store(true, Ordering::Release);
        assert_eq!(
            session.read_chunk(0, CHUNK_BYTES as u64),
            Err(Fault::SourceChanged)
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn protocol_entry_and_range_reads_do_not_disturb_active_chunk_cursor() {
        let (file, path, data) = fixture(zip::CompressionMethod::Deflated);
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        // Start a multi-chunk deflated IPC read on entry 0.
        assert_eq!(session.read_chunk(0, 0).unwrap(), data[..CHUNK_BYTES]);
        // Interleave full protocol read and byte-range reads (including another entry).
        assert_eq!(
            session.read_entry_bounded(0, (data.len() + 64) as u64).unwrap(),
            data
        );
        assert_eq!(session.read_entry_bounded(1, 64).unwrap(), Vec::<u8>::new());
        assert_eq!(session.read_entry_range(0, 10, 25).unwrap(), data[10..=25]);
        assert_eq!(session.entry_index_by_name("synthetic.bin"), Some(0));
        // The interrupted chunked IPC stream continues cleanly to EOF/CRC!
        assert_eq!(
            session.read_chunk(0, CHUNK_BYTES as u64).unwrap(),
            data[CHUNK_BYTES..CHUNK_BYTES * 2]
        );
        assert_eq!(
            session.read_chunk(0, (CHUNK_BYTES * 2) as u64).unwrap(),
            data[CHUNK_BYTES * 2..]
        );
        session.close();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn stored_range_read_and_crc_verification() {
        let (file, path, data) = fixture(zip::CompressionMethod::Stored);
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        assert_eq!(
            session.read_entry_range(0, 100, 299).unwrap(),
            data[100..=299]
        );
        assert_eq!(
            session.read_entry_range(0, data.len() as u64, data.len() as u64),
            Err(Fault::InvalidRequest)
        );
        assert_eq!(
            session.read_entry_bounded(0, (data.len() - 1) as u64),
            Err(Fault::InvalidRequest)
        );
        assert_eq!(
            session.peek_entry_prefix(0, 16).unwrap(),
            data[..16]
        );
        session.close();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn full_range_read_on_corrupt_stored_entry_verifies_crc() {
        let (file, path, data) = fixture(zip::CompressionMethod::Stored);
        let mut raw = std::fs::read(&path).unwrap();
        let central = raw.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        raw[central + 16] ^= 1; // Corrupt central-directory CRC.
        std::fs::write(&path, raw).unwrap();
        let session = NativeZipSession::from_verified_file(file, || Ok(())).unwrap();
        assert_eq!(
            session.read_entry_bounded(0, data.len() as u64),
            Err(Fault::CorruptEntry)
        );
        assert_eq!(
            session.read_entry_range(0, 0, (data.len() - 1) as u64),
            Err(Fault::CorruptEntry)
        );
        session.close();
        std::fs::remove_file(path).unwrap();
    }
}
