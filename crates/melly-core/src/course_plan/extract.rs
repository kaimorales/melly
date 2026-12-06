//! The curriculum follows explicit course headings or a textbook's actual contents.
use super::*;
use crate::{course_materials::MaterialRole, courses::Course, projects::FilePassage};

pub(super) fn timed(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("vtt") || ext.eq_ignore_ascii_case("srt"))
}

#[derive(Clone, Copy)]
struct Line<'a> {
    text: &'a str,
    page: Option<u32>,
    number: u32,
    first: u32,
    last: u32,
}
impl Line<'_> {
    fn source(self, material: &Material) -> StudySource {
        let locator = if let Some(page) = self.page {
            format!("page:{page}")
        } else if timed(&material.file.name) {
            format!(
                "time:{}-{}",
                self.first.saturating_sub(1),
                self.last.saturating_sub(1)
            )
        } else {
            format!("lines:{0}-{0}", self.number)
        };
        StudySource {
            kind: SourceKind::File,
            id: material.file.id.clone(),
            locator,
            quote: self.text.trim().chars().take(260).collect(),
            title: material.file.name.clone(),
        }
    }
}

fn lines(passages: &[FilePassage]) -> impl Iterator<Item = Line<'_>> {
    passages
        .iter()
        .flat_map(|p| {
            p.text.lines().enumerate().map(|(index, text)| Line {
                text: text.trim(),
                page: p.page,
                number: p.first_line + index as u32,
                first: p.first_line,
                last: p.last_line,
            })
        })
        .filter(|line| !line.text.is_empty())
}

struct Outline<'a> {
    course: &'a Course,
    nodes: Vec<PlanNode>,
    keys: HashSet<String>,
    siblings: HashMap<Option<String>, String>,
    positions: HashMap<String, usize>,
}
impl Outline<'_> {
    fn add(
        &mut self,
        label: &str,
        parent_id: Option<String>,
        origin: PlanOrigin,
        source: Option<StudySource>,
        sequence: bool,
    ) -> Option<String> {
        let label = label.trim();
        if !valid_label(label) {
            return None;
        }
        let id = heading_id(&self.course.id, parent_id.as_deref(), label);
        if let Some(&idx) = self.positions.get(&id) {
            let node = &mut self.nodes[idx];
            if let Some(source) = source
                && node.sources.len() < 4
                && !node.sources.contains(&source)
            {
                node.sources.push(source);
            }
            return Some(id);
        }
        if self.nodes.len() >= MAX_NODES {
            return None;
        }
        let prerequisites = if sequence {
            self.siblings.get(&parent_id).into_iter().cloned().collect()
        } else {
            Vec::new()
        };
        if sequence {
            self.siblings.insert(parent_id.clone(), id.clone());
        }
        self.positions.insert(id.clone(), self.nodes.len());
        self.nodes.push(PlanNode {
            id: id.clone(),
            label: label.to_owned(),
            concept: unique_concept(label, &mut self.keys),
            parent_id,
            prerequisite_ids: prerequisites,
            sources: source.into_iter().collect(),
            origin,
        });
        Some(id)
    }
}

pub(super) fn generate(
    store: &Store,
    course: &Course,
    materials: &[&Material],
    old_outline: &[OutlineItem],
) -> Result<Vec<PlanNode>> {
    let mut outline = Outline {
        course,
        nodes: Vec::new(),
        keys: HashSet::new(),
        siblings: HashMap::new(),
        positions: HashMap::new(),
    };
    // Explicitly saved topics remain alongside the material-derived outline.
    for item in old_outline {
        let source = if let Some(id) = &item.source_id
            && let Ok(chunk) = store.file_source(id)
            && let Some(file) = materials.iter().find(|m| m.file.id == chunk.file_id)
        {
            let locator = if let Some(page) = chunk.page {
                format!("page:{page}")
            } else if timed(&file.file.name) {
                format!(
                    "time:{}-{}",
                    chunk.first_line.saturating_sub(1),
                    chunk.last_line.saturating_sub(1)
                )
            } else {
                format!("lines:{}-{}", chunk.first_line, chunk.last_line)
            };
            Some(StudySource {
                kind: SourceKind::File,
                id: file.file.id.clone(),
                locator,
                title: file.file.name.clone(),
                quote: chunk.text.trim_start().chars().take(230).collect(),
            })
        } else {
            None
        };
        outline.add(&item.name, None, PlanOrigin::Learner, source, false);
    }

    let mut ordered = materials.to_vec();
    ordered.sort_by_key(|m| match m.details.role {
        MaterialRole::Syllabus => 0,
        MaterialRole::Reading => 1,
        MaterialRole::Slides => 2,
        MaterialRole::Notes => 3,
        _ => 4,
    });
    for material in ordered {
        if outline.nodes.len() >= MAX_NODES {
            break;
        }
        let passages = store.reader_passages(&course.id, &material.file.id)?;
        let lines = lines(&passages).collect::<Vec<_>>();
        if material.file.name.to_ascii_lowercase().ends_with(".pdf")
            && textbook(&mut outline, material, &lines)
        {
            continue;
        }
        structured(&mut outline, material, &lines);
    }
    if outline.nodes.is_empty() {
        let label = if valid_label(&course.title) {
            course.title.as_str()
        } else {
            "Course foundations"
        };
        outline.add(label, None, PlanOrigin::Course, None, false);
    }
    Ok(outline.nodes)
}

pub(super) fn heading_id(project: &str, parent: Option<&str>, label: &str) -> String {
    let key = format!("heading:{}:{}", parent.unwrap_or(""), key_text(label));
    id_for(project, &key)
}

fn key_text(value: &str) -> String {
    value
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

fn useful_label(value: &str) -> bool {
    valid_label(value) && (2..=18).contains(&value.split_whitespace().count())
        || valid_label(value)
            && value.split_whitespace().count() == 1
            && value.chars().filter(|c| c.is_alphabetic()).count() >= 3
}

fn heading_label(value: &str) -> Option<&str> {
    heading_label_with(value, false)
}

fn heading_label_with(value: &str, allow_question: bool) -> Option<&str> {
    let label = value.trim().trim_matches(['*', '#', '_', ' ']).trim();
    let bad_end = if allow_question {
        label.ends_with(['.', '!', ';'])
    } else {
        label.ends_with(['.', '?', '!', ';'])
    };
    if !useful_label(label)
        || label.starts_with(['!', '/', '<', '>', '@', '*', '“'])
        || bad_end
        || [
            "table of contents",
            "contents",
            "summary",
            "preface",
            "introduction",
            "overview",
            "index",
            "glossary",
            "references",
            "bibliography",
            "learning objectives",
            "objectives",
            "course syllabus",
            "syllabus",
            "course schedule",
            "credits",
            "acknowledgments",
            "acknowledgements",
            "notes",
            "more resources",
            "reading",
            "lecture notes",
        ]
        .contains(&label.to_ascii_lowercase().as_str())
    {
        return None;
    }
    Some(label)
}

fn structure_line(text: &str, role: MaterialRole) -> Option<(usize, &str)> {
    let hashes = text.bytes().take_while(|&b| b == b'#').count();
    if (1..=6).contains(&hashes) {
        return heading_label(text[hashes..].strip_prefix(' ')?).map(|name| (hashes, name));
    }
    if let Some((_, label)) = numbered_heading(
        text,
        &[
            "chapter", "part", "week", "unit", "module", "lecture", "topic",
        ],
    ) && let Some(label) = label.and_then(heading_label)
    {
        return Some((1, label));
    }
    if role == MaterialRole::Syllabus
        && let Some(raw) = text
            .strip_prefix("- ")
            .or_else(|| text.strip_prefix("* "))
            .or_else(|| text.strip_prefix("• "))
            .or_else(|| {
                text.split_once(". ")
                    .filter(|(prefix, _)| prefix.bytes().all(|b| b.is_ascii_digit()))
                    .map(|(_, text)| text)
            })
    {
        return heading_label(raw).map(|name| (7, name));
    }
    None
}

fn structured(outline: &mut Outline<'_>, material: &Material, lines: &[Line<'_>]) {
    let stem = std::path::Path::new(&material.file.name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .replace(['_', '-'], " ");
    let mut stack = Vec::<(usize, String)>::new();
    let mut in_fence = false;
    let mut previous_page = None;
    let mut count = 0;
    for (index, line) in lines.iter().copied().enumerate() {
        if line.text.starts_with("```") || line.text.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let first_in_page = line.page.is_some() && line.page != previous_page;
        previous_page = line.page;
        let candidate = structure_line(line.text, material.details.role).or_else(|| {
            (first_in_page && material.details.role == MaterialRole::Slides)
                .then(|| heading_label(line.text).map(|name| (1, name)))
                .flatten()
        });
        let Some((level, label)) = candidate else {
            continue;
        };
        if index == 0
            && level == 1
            && (material.details.role == MaterialRole::Syllabus
                || key_text(label) == key_text(&stem))
        {
            continue;
        }
        stack.retain(|(previous, _)| *previous < level);
        let parent = stack.last().map(|(_, id)| id.clone());
        if let Some(id) = outline.add(
            label,
            parent,
            PlanOrigin::Material,
            Some(line.source(material)),
            false,
        ) {
            stack.push((level, id));
            count += 1;
        }
        if count >= 20 {
            break;
        }
    }
    if count == 0
        && let Some(title) = heading_label(&stem)
        && let Some(first) = lines.first()
    {
        outline.add(
            title,
            None,
            PlanOrigin::Material,
            Some(first.source(material)),
            false,
        );
    }
}

// Accept numeric and Roman section markers, keeping the label from the source.
fn numbered_heading<'a>(text: &'a str, prefixes: &[&str]) -> Option<(&'a str, Option<&'a str>)> {
    let (prefix, rest) = text.split_once(char::is_whitespace)?;
    if !prefixes.iter().any(|p| prefix.eq_ignore_ascii_case(p)) {
        return None;
    }
    let split = rest
        .trim()
        .find(|c: char| !c.is_ascii_alphanumeric())
        .unwrap_or(rest.trim().len());
    let (number, label) = rest.trim().split_at(split);
    if number.is_empty()
        || !number.chars().all(|c| {
            c.is_ascii_digit() || matches!(c.to_ascii_uppercase(), 'I' | 'V' | 'X' | 'L' | 'C')
        })
    {
        return None;
    }
    let label = label.trim_start_matches([' ', '.', ':', '-', '–', '—']);
    Some((number, (!label.is_empty()).then_some(label)))
}

#[derive(Clone)]
enum Contents<'a> {
    Part {
        label: &'a str,
        line: Line<'a>,
    },
    Chapter {
        label: &'a str,
        printed: u32,
        line: Line<'a>,
    },
    Section {
        label: &'a str,
        printed: u32,
        line: Line<'a>,
    },
}

fn strip_numeric_prefixes(mut title: &str) -> &str {
    // PDFKit can concatenate list item numbers at the start of a TOC page.
    while let Some((item, rest)) = title.split_once(". ")
        && !item.is_empty()
        && item.bytes().all(|byte| byte.is_ascii_digit())
    {
        title = rest.trim_start();
    }
    title
}

fn contents_row(line: Line<'_>) -> Option<Contents<'_>> {
    if let Some((_, Some(label))) = numbered_heading(line.text, &["part"])
        && let Some(label) = heading_label_with(label, true)
    {
        return Some(Contents::Part { label, line });
    }
    let (description, printed) = line.text.rsplit_once(char::is_whitespace)?;
    let printed = printed.parse::<u32>().ok()?;
    let txt = description.trim_end();
    if let Some(leader) = txt.find(". . .").or_else(|| txt.find("...")) {
        let title = strip_numeric_prefixes(txt[..leader].trim());
        return heading_label_with(title, true).map(|label| Contents::Chapter {
            label,
            printed,
            line,
        });
    }
    let title = strip_numeric_prefixes(txt);
    heading_label_with(title, true).map(|label| Contents::Section {
        label,
        printed,
        line,
    })
}

fn actual_heading<'a>(lines: &'a [Line<'a>], marker: &str, label: &str) -> Option<Line<'a>> {
    let key = key_text(label);
    for (index, line) in lines.iter().copied().enumerate() {
        if line.number > 3 {
            continue;
        }
        if let Some((_, Some(inline))) = numbered_heading(line.text, &[marker])
            && key_text(inline) == key
        {
            return Some(line);
        }
        if numbered_heading(line.text, &[marker]).is_some_and(|(_, rest)| rest.is_none()) {
            let same_page = lines
                .iter()
                .skip(index + 1)
                .take(3)
                .take_while(|next| next.page == line.page);
            let mut joined = String::new();
            for next in same_page {
                joined.push(' ');
                joined.push_str(next.text);
                if key_text(&joined) == key {
                    return lines.get(index + 1).copied();
                }
            }
        }
    }
    None
}

fn section_line<'a>(
    lines: &'a [Line<'a>],
    printed: u32,
    offset: i64,
    label: &str,
) -> Option<Line<'a>> {
    let actual: u32 = (i64::from(printed) + offset).try_into().ok()?;
    let key = key_text(label);
    lines
        .iter()
        .copied()
        .filter(|line| line.page.is_some_and(|page| page.abs_diff(actual) <= 1))
        .filter(|line| key_text(line.text) == key)
        .min_by_key(|line| line.page.unwrap_or_default().abs_diff(actual))
        .or_else(|| {
            lines
                .windows(2)
                .filter_map(|pair| {
                    let first = pair[0];
                    let second = pair[1];
                    let page = first.page?;
                    (second.page == Some(page)
                        && page.abs_diff(actual) <= 1
                        && key_text(&format!("{} {}", first.text, second.text)) == key)
                        .then_some(first)
                })
                .min_by_key(|line| line.page.unwrap_or_default().abs_diff(actual))
        })
}

fn running_headers(lines: &[Line<'_>]) -> HashMap<String, Vec<u32>> {
    let mut bounds: HashMap<u32, (Line<'_>, Line<'_>)> = HashMap::new();
    for line in lines {
        if let Some(page) = line.page
            && !line.text.is_empty()
        {
            bounds
                .entry(page)
                .and_modify(|(_, last)| *last = *line)
                .or_insert((*line, *line));
        }
    }
    let mut headers: HashMap<String, Vec<u32>> = HashMap::new();
    for (first, last) in bounds.into_values() {
        for text in [first.text, last.text] {
            let Some((left, right)) = text.split_once('|') else {
                continue;
            };
            let (left, right) = (left.trim(), right.trim());
            let parsed = if let Ok(page) = right.parse::<u32>() {
                Some((left, page))
            } else if let Ok(page) = left.parse::<u32>() {
                Some((right, page))
            } else {
                None
            };
            if let Some((title, page)) = parsed {
                let key = key_text(title);
                if !key.is_empty() {
                    headers.entry(key).or_default().push(page);
                }
            }
        }
    }
    headers
}

fn textbook(outline: &mut Outline<'_>, material: &Material, lines: &[Line<'_>]) -> bool {
    let Some(start) = lines.iter().position(|line| {
        line.page.is_some_and(|p| p <= 45)
            && matches!(
                line.text.to_ascii_lowercase().as_str(),
                "table of contents" | "contents"
            )
    }) else {
        return false;
    };
    let origin_page = lines[start].page.unwrap_or(1);
    let toc_lines = lines
        .iter()
        .copied()
        .skip(start + 1)
        .take_while(|line| {
            line.page.is_some_and(|p| p <= origin_page + 16)
                && (line.number != 1
                    || !matches!(
                        line.text.to_ascii_lowercase().as_str(),
                        "preface" | "foreword" | "acknowledgments"
                    ) && !numbered_heading(line.text, &["chapter", "part"])
                        .is_some_and(|(_, tail)| tail.is_none()))
        })
        .collect::<Vec<_>>();
    let toc_end_page = toc_lines
        .last()
        .and_then(|line| line.page)
        .unwrap_or(origin_page);
    let rows = toc_lines
        .into_iter()
        .filter_map(contents_row)
        .collect::<Vec<_>>();

    if rows
        .iter()
        .filter(|row| matches!(row, Contents::Chapter { .. }))
        .count()
        < 2
    {
        return false;
    }

    let body_lines = lines
        .iter()
        .copied()
        .filter(|line| line.page.is_some_and(|p| p > toc_end_page))
        .collect::<Vec<_>>();
    let search_lines = if body_lines.is_empty() {
        lines
    } else {
        &body_lines
    };
    let headers = running_headers(search_lines);

    let mut part = None;
    for (index, row) in rows.iter().enumerate() {
        match row {
            Contents::Part { label, line } => {
                let verified = actual_heading(search_lines, "part", label).unwrap_or(*line);
                part = outline.add(
                    label,
                    None,
                    PlanOrigin::Material,
                    Some(verified.source(material)),
                    true,
                );
            }
            Contents::Chapter {
                label,
                printed,
                line,
            } => {
                let actual = actual_heading(search_lines, "chapter", label);
                let verified = actual.unwrap_or(*line);
                let Some(chapter) = outline.add(
                    label,
                    part.clone(),
                    PlanOrigin::Material,
                    Some(verified.source(material)),
                    true,
                ) else {
                    break;
                };
                let offset = actual
                    .and_then(|anchor| anchor.page)
                    .map(|page| i64::from(page) - i64::from(*printed));
                let sections = rows
                    .iter()
                    .skip(index + 1)
                    .take_while(|next| matches!(next, Contents::Section { .. }))
                    .filter_map(|next| match next {
                        Contents::Section {
                            label,
                            printed: page,
                            line,
                        } if *page >= *printed => Some((*label, *page, *line)),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                let last_page = sections.last().map_or(*printed, |(_, page, _)| *page);
                let has_running = |sec_label: &str| {
                    headers.get(&key_text(sec_label)).is_some_and(|pages| {
                        pages
                            .iter()
                            .any(|&p| p >= *printed && p <= last_page.saturating_add(2))
                    })
                };
                let major_count = sections
                    .iter()
                    .filter(|(sec_label, _, _)| has_running(sec_label))
                    .count();
                let span = last_page
                    .saturating_sub(*printed)
                    .saturating_add(1)
                    .div_ceil(5)
                    .max(1);
                let mut slots = HashSet::new();
                for (pos, (label, page, line)) in sections.into_iter().enumerate() {
                    let keep = if major_count >= 2 {
                        pos == 0 || has_running(label)
                    } else {
                        slots.insert((page - *printed) / span)
                    };
                    if !keep {
                        continue;
                    }
                    let verified = offset
                        .and_then(|n| section_line(search_lines, page, n, label))
                        .unwrap_or(line);
                    outline.add(
                        label,
                        Some(chapter.clone()),
                        PlanOrigin::Material,
                        Some(verified.source(material)),
                        true,
                    );
                }
            }
            Contents::Section { .. } => {}
        }
    }
    true
}
