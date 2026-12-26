//! A query keeps compact UTF-16 ranges. Only the requested slice crosses the bridge.
use super::text::Chapter;
use memchr::memmem::Finder;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::mem::size_of;
use std::sync::Arc;

type Span = [u32; 2];

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub(crate) enum Request {
    Count,
    Window {
        offset: usize,
        limit: usize,
        #[serde(default, rename = "includeTarget")]
        include_target: bool,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Row {
    pub ranges: Vec<Span>,
    pub keywords: bool,
}

#[derive(Serialize)]
pub(crate) struct WindowRow {
    #[serde(flatten)]
    hit: Row,
    // JS snippets can end in half a surrogate pair. Preserve the exact UTF-16 slice.
    context: Vec<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<super::target::Target>,
}

fn span_envelope(ranges: &[Span]) -> Option<(u32, u32)> {
    let mut iter = ranges.iter();
    let &[mut start, mut end] = iter.next()?;
    if start > end {
        return None;
    }
    for &[a, b] in iter {
        if a > b {
            return None;
        }
        start = start.min(a);
        end = end.max(b);
    }
    Some((start, end))
}

pub(super) fn excerpts(chapter: &Chapter, rows: Vec<Row>, include_target: bool) -> Vec<WindowRow> {
    if rows.is_empty() {
        return Vec::new();
    }
    excerpts_from_units(chapter.utf16_units(), rows, include_target)
}

fn excerpts_from_units(units: &[u16], rows: Vec<Row>, include_target: bool) -> Vec<WindowRow> {
    rows.into_iter()
        .filter_map(|hit| {
            let (start, end) = span_envelope(&hit.ranges)?;
            let (start, end) = (start as usize, end as usize);
            if end > units.len() {
                return None;
            }
            let context_start = start.saturating_sub(48);
            let context_end = end.saturating_add(96).min(units.len());
            let context = units.get(context_start..context_end)?.to_vec();
            let target = if include_target {
                Some(super::target::resolve(units, &hit.ranges)?)
            } else {
                None
            };
            Some(WindowRow {
                hit,
                context,
                target,
            })
        })
        .collect()
}

// Common single-term queries pay exactly two u32s per hit, including dense CJK text.
pub(super) enum Matches {
    Phrase(Vec<Span>),
    Mixed(Vec<Row>),
}

impl Matches {
    pub fn build(chapter: &Chapter, phrase: &Finder, tokens: &[Finder]) -> Self {
        let hay = chapter.normalized.as_bytes();
        let phrases = phrase.find_iter(hay);
        let mut blocks = Vec::new();
        if tokens.len() > 1 {
            let mut base = 0;
            for block in hay.split(|b| *b == 0) {
                let spans: Option<Vec<_>> = tokens
                    .iter()
                    .map(|t| {
                        let start = base + t.find(block)?;
                        Some((start, start + t.needle().len()))
                    })
                    .collect();
                if let Some(spans) = spans {
                    blocks.push(spans);
                }
                base += block.len() + 1;
            }
        }
        let mut phrases = phrases.peekable();
        if phrases.peek().is_none() && blocks.is_empty() {
            return Self::Phrase(Vec::new());
        }
        let map = chapter.raw_byte_spans();
        let raw = |start: usize, end: usize| -> Option<Span> {
            if start >= end {
                return None;
            }
            Some([map.get(start)?[0], map.get(end - 1)?[1]])
        };
        let mut spans = Vec::new();
        for start in phrases {
            let Some(span) = raw(start, start + phrase.needle().len()) else {
                continue;
            };
            if spans.last() != Some(&span) {
                spans.push(span);
            }
        }
        if blocks.is_empty() {
            return Self::Phrase(spans);
        }
        // Phrase wins when a keyword group encloses the same original occurrence.
        let mut seen: HashSet<_> = spans.iter().copied().collect();
        let mut rows: Vec<_> = spans
            .into_iter()
            .map(|s| {
                (
                    s[0],
                    Row {
                        keywords: false,
                        ranges: vec![s],
                    },
                )
            })
            .collect();
        for block in blocks {
            let Some(ranges): Option<Vec<_>> =
                block.into_iter().map(|(a, b)| raw(a, b)).collect()
            else {
                continue;
            };
            let Some((start, end)) = span_envelope(&ranges) else {
                continue;
            };
            if seen.insert([start, end]) {
                rows.push((
                    start,
                    Row {
                        keywords: true,
                        ranges,
                    },
                ));
            }
        }
        rows.sort_by_key(|(start, _)| *start);
        Self::Mixed(rows.into_iter().map(|(_, row)| row).collect())
    }

    pub fn len(&self) -> usize {
        match self {
            Self::Phrase(v) => v.len(),
            Self::Mixed(v) => v.len(),
        }
    }
    fn bytes(&self) -> usize {
        match self {
            Self::Phrase(v) => v.capacity() * size_of::<Span>(),
            Self::Mixed(v) => {
                v.capacity() * size_of::<Row>()
                    + v.iter()
                        .map(|row| row.ranges.capacity() * size_of::<Span>())
                        .sum::<usize>()
            }
        }
    }
    pub fn window(&self, offset: usize, limit: usize) -> Vec<Row> {
        let start = offset.min(self.len());
        let end = start.saturating_add(limit).min(self.len());
        match self {
            Self::Phrase(v) => v[start..end]
                .iter()
                .map(|s| Row {
                    ranges: vec![*s],
                    keywords: false,
                })
                .collect(),
            Self::Mixed(v) => v[start..end]
                .iter()
                .map(|r| Row {
                    ranges: r.ranges.clone(),
                    keywords: r.keywords,
                })
                .collect(),
        }
    }
}

// Entries evicted from this memo can be recomputed from the same verified archive.
#[derive(Default)]
pub(super) struct IndexCache {
    phrase: String,
    tokens: Vec<String>,
    chapters: HashMap<usize, Arc<Matches>>,
    fifo: VecDeque<(usize, usize)>,
    bytes: usize,
}
impl IndexCache {
    pub fn select(&mut self, phrase: &str, tokens: &[String]) {
        if self.phrase != phrase || self.tokens != tokens {
            *self = Self {
                phrase: phrase.to_owned(),
                tokens: tokens.to_vec(),
                ..Self::default()
            };
        }
    }
    pub fn get(&self, index: usize) -> Option<Arc<Matches>> {
        self.chapters.get(&index).cloned()
    }
    pub fn put(&mut self, index: usize, hits: Arc<Matches>) {
        let bytes = hits.bytes() + 128;
        const BUDGET: usize = 8 * 1024 * 1024;
        if bytes > BUDGET || self.chapters.contains_key(&index) {
            return;
        }
        while self.bytes + bytes > BUDGET {
            if let Some((old, charge)) = self.fifo.pop_front() {
                self.chapters.remove(&old);
                self.bytes -= charge;
            } else {
                break;
            }
        }
        self.fifo.push_back((index, bytes));
        self.chapters.insert(index, hits);
        self.bytes += bytes;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_use_original_utf16_ranges_and_deduplicate_expansions() {
        let chapter =
            Chapter::parse("<p>😀<ruby>字<rt>zi</rt></ruby>ﬃ f f</p>".as_bytes()).unwrap();
        let hits = Matches::build(&chapter, &Finder::new("f"), &[]);
        assert_eq!(hits.len(), 3);
        assert_eq!(hits.window(0, 1)[0].ranges, vec![[3, 4]]);
        assert_eq!(hits.window(2, 128)[0].ranges, vec![[7, 8]]);
        assert!(hits.window(3, 1).is_empty());
        let rows = excerpts(&chapter, hits.window(2, 1), true);
        assert_eq!(String::from_utf16(&rows[0].context).unwrap(), "😀字ﬃ f f");
        let target = serde_json::to_value(&rows[0]).unwrap();
        assert_eq!(target["target"]["textOffset"], 4);
        assert_eq!(target["target"]["textHits"][0]["exactText"], "f");
        assert_eq!(target["target"]["before"], "😀字ﬃf");
    }

    #[test]
    fn reuses_chapter_utf16_buffer_across_multi_hit_cjk_and_surrogate_windows() {
        let prefix = "😀测".repeat(20); // 0..60: [3n..3n+2]="😀", [3n+2..3n+3]="测"
        let suffix = "🧪文".repeat(40); // 68..188: [68+3m..68+3m+2]="🧪", [68+3m+2..68+3m+3]="文"
        let xml = format!(
            "<body><p>{prefix}<ruby>字<rt>かんじ</rt></ruby>线索😀线索甲{suffix}</p><p>第二段𠀋线索末</p></body>"
        );
        let chapter = Chapter::parse(xml.as_bytes()).unwrap();
        let hits = Matches::build(&chapter, &Finder::new("线索"), &[]);
        assert_eq!(hits.len(), 3);
        assert!(!chapter.has_cached_utf16());

        assert!(excerpts(&chapter, Vec::new(), false).is_empty());
        assert!(!chapter.has_cached_utf16());

        let first_window = excerpts(&chapter, hits.window(0, 2), false);
        assert!(chapter.has_cached_utf16());
        let cached_ptr = chapter.utf16_units().as_ptr();
        let cached_len = chapter.utf16_units().len();
        assert_eq!(first_window.len(), 2);
        // Hit 0 is [61, 63], so context [13..159] splits both leading "😀" (12..14) and trailing "🧪" (158..160).
        assert_eq!(first_window[0].hit.ranges, vec![[61, 63]]);
        assert!(String::from_utf16(&first_window[0].context).is_err());
        assert!(String::from_utf16_lossy(&first_window[0].context).contains("字线索😀线索甲"));
        // Hit 1 is [65, 67], so context [17..163] aligns cleanly on "测" (17) and after "🧪" (163).
        assert_eq!(first_window[1].hit.ranges, vec![[65, 67]]);
        assert!(String::from_utf16(&first_window[1].context).unwrap().contains("字线索😀线索甲"));

        let second_window = excerpts(&chapter, hits.window(2, 1), true);
        assert_eq!(chapter.utf16_units().as_ptr(), cached_ptr);
        assert_eq!(chapter.utf16_units().len(), cached_len);
        assert_eq!(second_window.len(), 1);
        let target_json = serde_json::to_value(&second_window[0]).unwrap();
        assert_eq!(target_json["target"]["matchedText"], "线索");
        assert_eq!(target_json["target"]["textHits"][0]["exactText"], "线索");
        assert_eq!(target_json["target"]["after"], "末");
    }

    #[test]
    fn malformed_ranges_and_empty_needles_never_panic() {
        let chapter = Chapter::parse("<p>😀漢字末</p>".as_bytes()).unwrap();
        let units = chapter.utf16_units();
        assert_eq!(units.len(), 5); // 😀 (2) + 漢 (1) + 字 (1) + 末 (1)

        let bad_rows = vec![
            Row {
                ranges: Vec::new(),
                keywords: false,
            },
            Row {
                ranges: vec![[3, 2]],
                keywords: false,
            },
            Row {
                ranges: vec![[0, 6]],
                keywords: false,
            },
            Row {
                ranges: vec![[u32::MAX - 1, u32::MAX]],
                keywords: false,
            },
            // Surrogate-splitting range [1, 2] rejected when resolving scalar targets:
            Row {
                ranges: vec![[1, 2]],
                keywords: false,
            },
            // Valid CJK range [2, 4] ("漢字") succeeds alongside invalid rows:
            Row {
                ranges: vec![[2, 4]],
                keywords: false,
            },
        ];
        let valid = excerpts(&chapter, bad_rows, true);
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].hit.ranges, vec![[2, 4]]);
        let serialized = serde_json::to_value(&valid[0]).unwrap();
        assert_eq!(serialized["target"]["matchedText"], "漢字");

        // Empty needles in Matches::build return empty matches instead of underflowing end - 1.
        let empty_hits = Matches::build(
            &chapter,
            &Finder::new(""),
            &[Finder::new(""), Finder::new("字")],
        );
        assert_eq!(empty_hits.len(), 0);
    }

    #[test]
    fn keyword_windows_preserve_reading_order_and_prefer_phrase_duplicates() {
        let chapter = Chapter::parse(b"<body><p>b.ax</p><p>ab</p><p>a</p><p>b</p></body>").unwrap();
        let hits = Matches::build(
            &chapter,
            &Finder::new("ab"),
            &[Finder::new("a"), Finder::new("b")],
        );
        let rows = hits.window(0, 2);
        assert_eq!(hits.len(), 2);
        assert!(rows[0].keywords);
        assert_eq!(rows[0].ranges, vec![[2, 3], [0, 1]]);
        assert!(!rows[1].keywords);
        assert_eq!(rows[1].ranges, vec![[5, 7]]);
    }
}
