//! Read a verified, project-scoped source and reopen the quoted passage.
use crate::{AppState, Reply, error};
use anyhow::{Context, Result, ensure};
use melly_core::{projects::FilePassage, storage::Store};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::State;

#[path = "reader_pdf.rs"]
mod pdf;

const CHUNKS_PER_SCREEN: usize = 5;
const QUOTE_LIMIT: usize = 8192;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderBlock {
    pub locator: String,
    pub label: String,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderPage {
    title: String,
    format: &'static str,
    page: u32,
    page_count: u32,
    blocks: Vec<ReaderBlock>,
    image: Option<pdf::PageImage>,
    anchor_missing: bool,
    resolved_locator: Option<String>,
}

#[derive(Serialize)]
pub struct ReaderPosition {
    page: u32,
    locator: String,
}

#[tauri::command]
pub fn reader_practice_draft(
    s: State<'_, AppState>,
    project_id: String,
    source: melly_core::learning::ReadingSelection,
) -> Reply<Option<String>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .reader_practice_draft(&project_id, source)
        .map_err(error)
}
#[tauri::command]
pub fn set_reader_practice_draft(
    s: State<'_, AppState>,
    project_id: String,
    source: melly_core::learning::ReadingSelection,
    draft: Option<String>,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .set_reader_practice_draft(&project_id, source, draft)
        .map_err(error)
}

#[tauri::command]
pub fn reader_chat(
    s: State<'_, AppState>,
    project_id: String,
    kind: String,
    source_id: String,
    title: String,
) -> Reply<melly_core::models::Chat> {
    s.engine
        .store
        .lock()
        .unwrap()
        .reader_chat(&project_id, &kind, &source_id, &title)
        .map_err(error)
}

#[tauri::command]
pub fn reader_progress(
    s: State<'_, AppState>,
    project_id: String,
    kind: String,
    source_id: String,
) -> Reply<Option<ReaderPosition>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .reader_position(&project_id, &kind, &source_id)
        .map(|row| row.map(|(page, locator)| ReaderPosition { page, locator }))
        .map_err(error)
}

#[tauri::command]
pub fn set_reader_progress(
    s: State<'_, AppState>,
    project_id: String,
    kind: String,
    source_id: String,
    page: u32,
    locator: String,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .save_reader_position(&project_id, &kind, &source_id, page, &locator)
        .map_err(error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderHit {
    page: u32,
    locator: String,
    label: String,
    quote: String,
    snippet: String,
}

struct Snapshot {
    title: String,
    format: &'static str,
    bytes: Vec<u8>,
    passages: Vec<FilePassage>,
}

fn load(store: &Arc<Mutex<Store>>, project: &str, file: &str) -> Result<Snapshot> {
    let (file, read, passages) = {
        let db = store
            .lock()
            .map_err(|_| anyhow::anyhow!("Library unavailable"))?;
        let passages = db.reader_passages(project, file)?;
        let file = db.project_file(file)?;
        let read = db.project_read(&file)?;
        (file, read, passages)
    };
    let bytes = read.read()?;
    let format = if file.name.to_ascii_lowercase().ends_with(".pdf") {
        "pdf"
    } else if file.name.to_ascii_lowercase().ends_with(".pptx") {
        "slides"
    } else if crate::ocr::is_image(&file.name) {
        "ocr"
    } else {
        "text"
    };
    let passages = if passages.is_empty() && !matches!(format, "pdf" | "slides" | "ocr") {
        crate::pdf::extract(&file.name, &bytes).map_err(anyhow::Error::msg)?
    } else {
        passages
    };
    Ok(Snapshot {
        title: file.linked_path.unwrap_or(file.name),
        format,
        bytes,
        passages,
    })
}

#[derive(Debug, PartialEq)]
enum Location {
    Page(u32),
    Lines(u32, u32),
}

impl Location {
    fn parse(value: &str) -> Option<Self> {
        if let Some(n) = value.strip_prefix("page:") {
            let n: u32 = n.parse().ok()?;
            return (n > 0).then_some(Self::Page(n));
        }
        let (first, last) = value.strip_prefix("lines:")?.split_once('-')?;
        let first: u32 = first.parse().ok()?;
        let last: u32 = last.parse().ok()?;
        (first > 0 && first <= last).then_some(Self::Lines(first, last))
    }
}

fn normalized(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn quote_in(source: &str, quote: &str) -> bool {
    !quote.is_empty() && (source.contains(quote) || normalized(source).contains(quote))
}

impl Snapshot {
    fn page_for(&self, idx: usize, p: &FilePassage) -> u32 {
        p.page.unwrap_or((idx / CHUNKS_PER_SCREEN) as u32 + 1)
    }
    fn position(&self, location: &Location) -> Option<u32> {
        match location {
            Location::Page(n) if matches!(self.format, "pdf" | "slides") => Some(*n),
            Location::Lines(start, _) if !matches!(self.format, "pdf" | "slides") => self
                .passages
                .iter()
                .enumerate()
                .find(|(_, p)| p.first_line <= *start && *start <= p.last_line)
                .map(|(idx, p)| self.page_for(idx, p)),
            _ => None,
        }
    }

    fn relocate(&self, quote: &str) -> Option<(u32, String)> {
        if matches!(self.format, "pdf" | "slides") {
            let mut page_match = None;
            let mut pages = std::collections::BTreeMap::<u32, String>::new();
            for p in &self.passages {
                pages.entry(p.page?).or_default().push_str(&p.text);
            }
            for (page, text) in pages {
                for _ in normalized(&text).match_indices(quote) {
                    if page_match.is_some() {
                        return None;
                    }
                    page_match = Some((page, format!("page:{page}")));
                }
            }
            return page_match;
        }
        let text = if self.format == "text" {
            std::borrow::Cow::Borrowed(std::str::from_utf8(&self.bytes).ok()?)
        } else {
            std::borrow::Cow::Owned(self.indexed_lines(1, u32::MAX))
        };
        let (first, last) = unique_quote_lines(&text, quote)?;
        let location = Location::Lines(first, last);
        let page = self.position(&location)?;
        Some((page, format!("lines:{first}-{last}")))
    }
    fn indexed_lines(&self, first: u32, last: u32) -> String {
        let mut text = String::new();
        for p in self
            .passages
            .iter()
            .filter(|p| p.first_line <= last && p.last_line >= first)
        {
            for (i, line) in p.text.split_inclusive('\n').enumerate() {
                if (first..=last).contains(&(p.first_line + i as u32)) {
                    text.push_str(line);
                }
            }
        }
        text
    }
    fn blocks(&self, page: u32) -> Vec<ReaderBlock> {
        self.passages
            .iter()
            .enumerate()
            .filter(|(idx, p)| self.page_for(*idx, p) == page)
            .flat_map(|(_, p)| blocks(p))
            .collect()
    }
    fn scoped_text(&self, location: &Location) -> Result<String> {
        match location {
            Location::Page(n) if matches!(self.format, "pdf" | "slides") => Ok(self
                .passages
                .iter()
                .filter(|p| p.page == Some(*n))
                .map(|p| p.text.as_str())
                .collect()),
            Location::Lines(first, last) if self.format == "text" => {
                let raw = std::str::from_utf8(&self.bytes)?;
                Ok(raw
                    .lines()
                    .skip((*first - 1) as usize)
                    .take((last - first + 1) as usize)
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
            Location::Lines(first, last) if self.format == "ocr" => {
                Ok(self.indexed_lines(*first, *last))
            }
            _ => anyhow::bail!("The saved location does not belong to this type of file"),
        }
    }
}

/// Preserve line numbers while matching quotes copied across rendered soft wraps.
fn unique_quote_lines(text: &str, quote: &str) -> Option<(u32, u32)> {
    let mut flat = String::with_capacity(text.len());
    let mut starts = Vec::new();
    let mut line = 1u32;
    let mut recorded = 0;
    let mut gap = false;
    for c in text.chars() {
        if c.is_whitespace() {
            gap = !flat.is_empty();
            if c == '\n' {
                line += 1;
            }
        } else {
            if gap {
                flat.push(' ');
                gap = false;
            }
            if recorded != line {
                starts.push((flat.len(), line));
                recorded = line;
            }
            flat.push(c);
        }
    }
    let mut matches = flat.match_indices(quote);
    let (start, matched) = matches.next()?;
    if matches.next().is_some() || matched.is_empty() {
        return None;
    }
    let line_at = |offset| starts[starts.partition_point(|(at, _)| *at <= offset) - 1].1;
    Some((line_at(start), line_at(start + matched.len() - 1)))
}

fn blocks(p: &FilePassage) -> Vec<ReaderBlock> {
    let mut result = Vec::new();
    let mut lines = Vec::new();
    let mut start = p.first_line;
    let push = |lines: &mut Vec<&str>, start: u32, result: &mut Vec<ReaderBlock>| {
        if lines.is_empty() {
            return;
        }
        let end = start + lines.len() as u32 - 1;
        let text = lines.join("\n");
        lines.clear();
        let (locator, label) = if let Some(page) = p.page {
            (format!("page:{page}"), format!("Page {page}"))
        } else if end == start {
            (format!("lines:{start}-{end}"), format!("Line {start}"))
        } else {
            (
                format!("lines:{start}-{end}"),
                format!("Lines {start}–{end}"),
            )
        };
        result.push(ReaderBlock {
            locator,
            label,
            text,
        });
    };
    for (i, line) in p.text.lines().enumerate() {
        if line.trim().is_empty() {
            push(&mut lines, start, &mut result);
        } else {
            if lines.is_empty() {
                start = p.first_line + i as u32;
            }
            lines.push(line);
        }
    }
    push(&mut lines, start, &mut result);
    result
}

pub(crate) fn render_course_page_image(
    store: &Arc<Mutex<Store>>,
    project_id: &str,
    file_id: &str,
    page: u32,
) -> Result<Option<melly_core::models::WireImage>> {
    store
        .lock()
        .unwrap()
        .course_file_access(project_id, file_id)?;
    let doc = load(store, project_id, file_id)?;
    if doc.format != "pdf" {
        return Ok(None);
    }
    if let Ok(text) = pdf::page_text(&doc.bytes, page) {
        ensure!(
            !melly_core::course_materials::contains_key(&text),
            "This page contains answer material and is excluded from tutor discussions."
        );
    }
    let (_, rendered) = pdf::render(&doc.bytes, page)?;
    let Some(raw) = rendered.data_url.strip_prefix("data:image/jpeg;base64,") else {
        return Ok(None);
    };
    if raw.is_empty() || raw.len() > 1_800_000 {
        return Ok(None);
    }
    Ok(Some(melly_core::models::WireImage {
        mime: "image/jpeg".into(),
        base64: raw.to_owned(),
    }))
}

pub(crate) fn note_page_title(
    store: &Arc<Mutex<Store>>,
    project: &str,
    file: &str,
    locator: &str,
) -> Result<String> {
    let Some(Location::Page(page)) = Location::parse(locator) else {
        anyhow::bail!("Select a page or text passage first")
    };
    let doc = load(store, project, file)?;
    let count = match doc.format {
        "pdf" => pdf::page_count(&doc.bytes)?,
        "slides" => doc
            .passages
            .iter()
            .filter_map(|p| p.page)
            .max()
            .unwrap_or(1),
        _ => anyhow::bail!("Select a text passage to attach this note"),
    };
    ensure!(page <= count, "This page is unavailable");
    Ok(doc.title)
}

/// Use the original physical page when a quote falls outside the bounded PDF search index.
fn text_for_quote(
    doc: &Snapshot,
    location: &Location,
    quote: &str,
    course_discussion: bool,
) -> Result<String> {
    let indexed = doc.scoped_text(location)?;
    let allows_discussion = |text: &str| {
        ensure!(
            !melly_core::course_materials::contains_key(text),
            "This page contains answer material and is excluded from tutor discussions."
        );
        Ok::<(), anyhow::Error>(())
    };
    if course_discussion {
        allows_discussion(&indexed)?;
    }
    let in_index = quote_in(&indexed, quote);
    if (course_discussion || !in_index)
        && doc.format == "pdf"
        && let Location::Page(page) = location
    {
        let original = pdf::page_text(&doc.bytes, *page)?;
        if course_discussion {
            allows_discussion(&original)?;
        }
        if !in_index {
            return Ok(original);
        }
    }
    Ok(indexed)
}

pub(crate) fn resolve_course_passage(
    store: &Arc<Mutex<Store>>,
    project_id: &str,
    file_id: &str,
    locator: &str,
    quote: &str,
) -> Result<(String, String)> {
    resolve_quote(store, project_id, file_id, locator, quote, true)
}

pub fn resolve_passage(
    store: &Arc<Mutex<Store>>,
    project_id: &str,
    file_id: &str,
    locator: &str,
    quote: &str,
) -> Result<(String, String)> {
    resolve_quote(store, project_id, file_id, locator, quote, false)
}

/// The read descriptor checks the indexed revision and every path component.
fn resolve_quote(
    store: &Arc<Mutex<Store>>,
    project_id: &str,
    file_id: &str,
    locator: &str,
    quote: &str,
    course_discussion: bool,
) -> Result<(String, String)> {
    ensure!(
        !quote.trim().is_empty() && quote.len() <= QUOTE_LIMIT,
        "Select a passage up to 8 KiB"
    );
    let location = Location::parse(locator).context("Unknown file passage location")?;
    let doc = load(store, project_id, file_id)?;
    let normalized_quote = normalized(quote);
    let text = text_for_quote(&doc, &location, &normalized_quote, course_discussion)?;
    ensure!(
        quote_in(&text, &normalized_quote),
        "This quote is no longer present at its saved location. Reopen the file to select it again."
    );
    let verified = if let Some(at) = text.find(quote) {
        text[at..at + quote.len()].to_string()
    } else {
        let normalized_text = normalized(&text);
        let at = normalized_text
            .find(&normalized_quote)
            .context("Passage no longer available")?;
        normalized_text[at..at + normalized_quote.len()].to_string()
    };
    Ok((doc.title, verified))
}

fn select_page(
    doc: &Snapshot,
    requested: Option<u32>,
    locator: Option<&str>,
    quote: Option<&str>,
) -> (u32, bool, Option<String>) {
    let location = locator.and_then(Location::parse);
    let anchored = location.as_ref().and_then(|l| doc.position(l));
    let initial = requested.or(anchored).unwrap_or(1).max(1);
    let Some(quote) = quote.map(normalized).filter(|q| !q.is_empty()) else {
        return (initial, false, None);
    };
    if let Some(location) = location
        && text_for_quote(doc, &location, &quote, false).is_ok_and(|text| quote_in(&text, &quote))
    {
        let exact_page = doc
            .passages
            .iter()
            .enumerate()
            .find(|(_, p)| {
                let in_scope = match location {
                    Location::Page(n) => p.page == Some(n),
                    Location::Lines(first, last) => p.first_line <= last && p.last_line >= first,
                };
                in_scope && quote_in(&p.text, &quote)
            })
            .map(|(idx, p)| doc.page_for(idx, p));
        return (
            exact_page.or(anchored).unwrap_or(initial),
            false,
            locator.map(str::to_owned),
        );
    }
    match doc.relocate(&quote) {
        Some((page, anchor)) => (page, false, Some(anchor)),
        None => (initial, true, None),
    }
}

#[tauri::command]
pub async fn reader_file_page(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    page: Option<u32>,
    locator: Option<String>,
    quote: Option<String>,
) -> Reply<ReaderPage> {
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || -> Result<ReaderPage> {
        ensure!(
            quote.as_ref().is_none_or(|q| q.len() <= QUOTE_LIMIT),
            "Selected text is too long"
        );
        let doc = load(&store, &project_id, &file_id)?;
        let (page, missing, resolved_locator) =
            select_page(&doc, page, locator.as_deref(), quote.as_deref());
        let (count, image) = if doc.format == "pdf" {
            let (count, image) = pdf::render(&doc.bytes, page)?;
            (count, Some(image))
        } else if doc.format == "slides" {
            (
                doc.passages
                    .iter()
                    .filter_map(|p| p.page)
                    .max()
                    .unwrap_or(1),
                None,
            )
        } else {
            (
                doc.passages.len().div_ceil(CHUNKS_PER_SCREEN).max(1) as u32,
                None,
            )
        };
        ensure!(page <= count, "The selected page is unavailable");
        let blocks = doc.blocks(page);
        Ok(ReaderPage {
            title: doc.title,
            format: doc.format,
            page,
            page_count: count,
            blocks,
            image,
            anchor_missing: missing,
            resolved_locator,
        })
    })
    .await
    .map_err(|_| "Could not read the document")?
    .map_err(error)
}

/// Keep the matching words visible, including text whose lowercase expands in UTF-8.
fn search_excerpt(text: &str, needle: &str) -> Option<String> {
    let folded = text.to_lowercase();
    let offset = folded.find(needle)?;
    let mut folded_end = 0;
    let mut before = 0usize;
    for ch in text.chars() {
        folded_end += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
        if folded_end > offset {
            break;
        }
        before += 1;
    }
    let start = before.saturating_sub(45usize);
    let count = 180usize.max(before - start + needle.chars().count() + 24);
    Some(text.chars().skip(start).take(count).collect())
}

#[tauri::command]
pub async fn reader_find(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    query: String,
) -> Reply<Vec<ReaderHit>> {
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<ReaderHit>> {
        let needle = normalized(&query).to_lowercase();
        ensure!(
            !needle.is_empty() && needle.len() <= 512,
            "Enter a search of up to 512 bytes"
        );
        let doc = load(&store, &project_id, &file_id)?;
        let mut hits = Vec::new();
        for (i, p) in doc.passages.iter().enumerate() {
            for block in blocks(p) {
                let text = normalized(&block.text);
                if let Some(snippet) = search_excerpt(&text, &needle) {
                    hits.push(ReaderHit {
                        page: doc.page_for(i, p),
                        locator: block.locator,
                        label: block.label,
                        quote: block.text,
                        snippet,
                    });
                    if hits.len() == 50 {
                        return Ok(hits);
                    }
                }
            }
        }
        Ok(hits)
    })
    .await
    .map_err(|_| "Could not search the document")?
    .map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use melly_core::{
        linked,
        projects::{ProjectFile, text_passages},
    };
    #[test]
    fn moved_quotes_preserve_lines_and_repeated_quotes_stay_unresolved() {
        assert_eq!(
            unique_quote_lines("Before\n\nα phrase\ncontinues here", "phrase continues"),
            Some((3, 4))
        );
        assert_eq!(unique_quote_lines("a phrase\na phrase", "phrase"), None);
        let repeated = "İ".repeat(300);
        let text = format!("{repeated} Straße TURQUOISE, Ève.");
        let excerpt = search_excerpt(&text, "turquoise").unwrap();
        assert!(excerpt.contains("TURQUOISE") && excerpt.chars().count() < 180);
        assert!(search_excerpt(&text, "orange").is_none());
    }

    #[test]
    fn ocr_quote_must_occur_within_the_selected_physical_lines() {
        let doc = Snapshot {
            title: "observation.png".into(),
            format: "ocr",
            bytes: vec![],
            passages: text_passages("One\nTwo\nLater line", None),
        };
        assert_eq!(doc.scoped_text(&Location::Lines(2, 2)).unwrap(), "Two\n");
        assert_eq!(doc.relocate("Later line"), Some((1, "lines:3-3".into())));
    }

    #[test]
    fn selected_file_passage_is_checked_against_project_location_and_current_revision() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("reader.sqlite")).unwrap();
        let project = store.create_folder("Reading").unwrap();
        let other = store.create_folder("Another library").unwrap();
        let root = temp.path().join("sources");
        std::fs::create_dir(&root).unwrap();
        let data = "Two evenings.\nFirst crater.\n\nSame crater; new shadow.\n";
        std::fs::write(root.join("observations.md"), data).unwrap();
        let link = store.set_project_link(&project.id, &root).unwrap();
        let file = ProjectFile {
            id: uuid::Uuid::new_v4().to_string(),
            folder_id: project.id.clone(),
            name: "observations.md".into(),
            linked_path: Some("observations.md".into()),
            bytes: data.len() as u64,
            revision: linked::revision(data.as_bytes()),
        };
        let id = file.id.clone();
        store
            .replace_linked_index(&link, &[(file, text_passages(data, None))], "Ready")
            .unwrap();
        let store = Arc::new(Mutex::new(store));
        let quote = "Same crater; new shadow.";
        assert_eq!(
            resolve_passage(&store, &project.id, &id, "lines:4-4", quote)
                .unwrap()
                .1,
            quote
        );
        assert!(resolve_passage(&store, &other.id, &id, "lines:4-4", quote).is_err());
        assert!(resolve_passage(&store, &project.id, &id, "lines:1-2", quote).is_err());
        assert!(resolve_passage(&store, &project.id, &id, "lines:4-4", "invented").is_err());
        let doc = load(&store, &project.id, &id).unwrap();
        let blocks = doc.blocks(1);
        assert_eq!(blocks[1].locator, "lines:4-4");
        assert_eq!(
            select_page(&doc, None, Some("lines:1-2"), Some(quote)),
            (1, false, Some("lines:4-4".into()))
        );
        assert_eq!(
            select_page(&doc, None, Some("lines:1-2"), Some("Missing fact")),
            (1, true, None)
        );
        std::fs::write(root.join("observations.md"), "Replaced.").unwrap();
        assert!(resolve_passage(&store, &project.id, &id, "lines:4-4", quote).is_err());
    }
}
