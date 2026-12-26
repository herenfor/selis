//! The reader's navigation contract counts visible Unicode scalars, whereas ranges use UTF-16.
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExactHit {
    start: usize,
    end: usize,
    exact_text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    text_offset: usize,
    text_snippet: String,
    matched_text: String,
    text_hits: Vec<ExactHit>,
    before: String,
    after: String,
}

fn is_trailing_surrogate(units: &[u16], index: usize) -> bool {
    units
        .get(index)
        .is_some_and(|unit| (0xDC00..=0xDFFF).contains(unit))
}

pub(super) fn resolve(units: &[u16], ranges: &[[u32; 2]]) -> Option<Target> {
    let mut iter = ranges.iter();
    let &[first_start, first_end] = iter.next()?;
    let (mut start, mut end) = (first_start as usize, first_end as usize);
    if start > end
        || end > units.len()
        || is_trailing_surrogate(units, start)
        || is_trailing_surrogate(units, end)
    {
        return None;
    }
    for &[a, b] in iter {
        let (a, b) = (a as usize, b as usize);
        if a > b || b > units.len() || is_trailing_surrogate(units, a) || is_trailing_surrogate(units, b) {
            return None;
        }
        start = start.min(a);
        end = end.max(b);
    }

    let mut offsets = vec![0usize; end + 1];
    let mut points = Vec::new();
    let mut raw = 0;
    for point in char::decode_utf16(units.iter().copied()) {
        let point = point.ok()?;
        if point != '\0' && !point.is_whitespace() {
            points.push(point);
        }
        raw += point.len_utf16();
        if raw <= end {
            offsets[raw] = points.len();
        }
        // 32 following points cover both the anchor snippet and 24-point occurrence context.
        if raw >= end && points.len() >= offsets[end] + 32 {
            break;
        }
    }
    let first = *offsets.get(start)?;
    let last = *offsets.get(end)?;
    let text_hits = ranges
        .iter()
        .map(|r| {
            let a = *offsets.get(r[0] as usize)?;
            let b = *offsets.get(r[1] as usize)?;
            Some(ExactHit {
                start: a,
                end: b,
                exact_text: points.get(a..b)?.iter().collect(),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let matched_text = String::from_utf16(units.get(start..end)?)
        .ok()?
        .replace('\0', "\n");
    Some(Target {
        text_offset: first,
        text_snippet: points
            .get(first..first.saturating_add(32).min(points.len()))?
            .iter()
            .collect(),
        matched_text,
        text_hits,
        before: points.get(first.saturating_sub(24)..first)?.iter().collect(),
        after: points
            .get(last..last.saturating_add(24).min(points.len()))?
            .iter()
            .collect(),
    })
}
