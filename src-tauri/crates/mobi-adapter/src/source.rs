//! Bounded source windows and one-shot materialization.
//!
//! libmobi reads a platform handle, not a narrow Unicode path. Whole files are
//! passed through directly; other readers are copied once to an anonymous file
//! so libmobi can seek without reading outside the declared window.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::error::{MobiError, Result};
use crate::Limits;

/// One-shot bounded source for `inspect` or `convert`.
///
/// Whole-file and window constructors verify the declared bounds against the
/// real file length up front. `from_reader` is for callers that already own a
/// bounded stream; it reads exactly `length` bytes and fails if the stream ends
/// early.
pub struct Source {
    input: Input,
    length: u64,
    label: String,
}

enum Input {
    File(File),
    Reader(Box<dyn Read + Send>),
}

impl std::fmt::Debug for Source {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Source")
            .field("length", &self.length)
            .field("label", &self.label)
            .finish()
    }
}

impl Source {
    /// Own a whole regular file. The file is rewound before materialization.
    pub fn from_file(mut file: File) -> Result<Self> {
        let metadata = file
            .metadata()
            .map_err(|error| MobiError::io("read source metadata", error))?;
        if !metadata.is_file() {
            return Err(MobiError::source(
                "source must be a regular file (or use a bounded reader)",
            ));
        }
        let length = metadata.len();
        if length == 0 {
            return Err(MobiError::source("source file is empty"));
        }
        file.seek(SeekFrom::Start(0))
            .map_err(|error| MobiError::io("rewind source", error))?;
        Ok(Self {
            input: Input::File(file),
            length,
            label: "regular file".to_string(),
        })
    }

    /// Open a path with Rust's Unicode-aware path handling, then treat it as a
    /// whole regular file.
    pub fn from_path(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let file = File::open(path)
            .map_err(|error| MobiError::io(&format!("open {}", path.display()), error))?;
        Self::from_file(file)
    }

    /// A bounded window inside an owned file, e.g. an Android SAF descriptor
    /// whose real content starts at `offset` with an explicit `length`.
    pub fn from_file_window(mut file: File, offset: u64, length: u64) -> Result<Self> {
        if length == 0 {
            return Err(MobiError::source("bounded source length is zero"));
        }
        let end = offset
            .checked_add(length)
            .ok_or_else(|| MobiError::source("source window offset/length overflow"))?;
        let file_len = file
            .metadata()
            .map_err(|error| MobiError::io("read source metadata", error))?
            .len();
        if end > file_len {
            return Err(MobiError::source(format!(
                "source window {offset}..{end} exceeds file length {file_len}"
            )));
        }
        file.seek(SeekFrom::Start(offset))
            .map_err(|error| MobiError::io("seek source window", error))?;
        Ok(Self {
            input: Input::Reader(Box::new(file)),
            length,
            label: format!("file window {offset}..{end}"),
        })
    }

    /// Caller-owned bounded stream. The caller must guarantee that at least
    /// `length` bytes are available; the adapter never reads beyond it.
    pub fn from_reader(reader: Box<dyn Read + Send>, length: u64) -> Result<Self> {
        if length == 0 {
            return Err(MobiError::source("bounded reader length is zero"));
        }
        Ok(Self {
            input: Input::Reader(reader),
            length,
            label: "bounded reader".to_string(),
        })
    }

    /// Declared number of bytes in this source window.
    pub fn len(&self) -> u64 {
        self.length
    }

    pub fn is_empty(&self) -> bool {
        self.length == 0
    }

    /// Pass a whole file through, or copy exactly the declared window once.
    pub(crate) fn materialize(self, limits: &Limits) -> Result<File> {
        if self.length > limits.max_source_bytes {
            return Err(MobiError::budget(format!(
                "source is {} bytes, limit is {} bytes",
                self.length, limits.max_source_bytes
            )));
        }
        let mut reader = match self.input {
            Input::File(mut file) => {
                if file.metadata().map_err(|e| MobiError::io("read source metadata", e))?.len() != self.length {
                    return Err(MobiError::source("source length changed"));
                }
                file.rewind().map_err(|e| MobiError::io("rewind source", e))?;
                return Ok(file);
            }
            Input::Reader(reader) => reader,
        };
        let mut temp = tempfile::tempfile()
            .map_err(|error| MobiError::io("create anonymous source stream", error))?;
        let mut remaining = self.length;
        let mut buffer = [0u8; 128 * 1024];
        while remaining > 0 {
            let want = usize::try_from(remaining.min(buffer.len() as u64))
                .map_err(|_| MobiError::internal("source chunk conversion"))?;
            let read = reader
                .read(&mut buffer[..want])
                .map_err(|error| MobiError::io("read bounded source", error))?;
            if read == 0 {
                return Err(MobiError::source(format!(
                    "{} ended before its declared {}-byte length",
                    self.label, self.length
                )));
            }
            temp.write_all(&buffer[..read])
                .map_err(|error| MobiError::io("write anonymous source stream", error))?;
            remaining -= read as u64;
        }
        temp.seek(SeekFrom::Start(0))
            .map_err(|error| MobiError::io("rewind anonymous source stream", error))?;
        Ok(temp)
    }
}

/// Checkpoints checked by the adapter around synchronous libmobi work.
///
/// `mobi_parse_rawml_opt` has no callback and cannot be interrupted. A token
/// set while it runs is observed immediately after it returns; the conversion
/// then discards the parsed data and never publishes an EPUB.
#[derive(Clone, Default)]
pub struct CancelToken {
    cancelled: Arc<AtomicBool>,
}

impl std::fmt::Debug for CancelToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CancelToken")
            .field("cancelled", &self.is_cancelled())
            .finish()
    }
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub(crate) fn check(&self) -> Result<()> {
        if self.is_cancelled() {
            Err(MobiError::cancelled())
        } else {
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_file_probe_uses_the_original_handle_not_another_temp_copy() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"source").unwrap();
        let mut witness = file.try_clone().unwrap();
        let source = Source::from_file(file).unwrap();
        let mut materialized = source.materialize(&Limits::default()).unwrap();
        assert_eq!(materialized.stream_position().unwrap(), 0);
        materialized.seek(SeekFrom::Start(3)).unwrap();
        assert_eq!(witness.stream_position().unwrap(), 3);
    }
}
