//! Local course sources. All model-facing references resolve through a course and an indexed chunk.
use crate::{
    course_lectures::{has_timestamps, timestamp_locator},
    learning::{ReadingKind, ReadingLocation},
    models::Source,
    projects::{FilePassage, ProjectFile},
    storage::Store,
    study::{SourceKind, StudySource},
};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

mod retrieval;
pub mod slides;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaterialRole {
    Syllabus,
    Slides,
    Notes,
    Reading,
    Practice,
    AnswerKey,
    Disputed,
}
impl MaterialRole {
    fn classify(name: &str) -> Self {
        let lower = name.to_lowercase().replace(['_', '-'], " ");
        if [
            "answer key",
            "solutions",
            "mark scheme",
            "marking scheme",
            "answers.",
        ]
        .iter()
        .any(|term| lower.contains(term))
        {
            Self::AnswerKey
        } else if ["syllabus", "objectives", "course schedule"]
            .iter()
            .any(|term| lower.contains(term))
        {
            Self::Syllabus
        } else if lower.contains("slides") || lower.ends_with(".pptx") {
            Self::Slides
        } else if [
            "homework",
            "practice",
            "worksheet",
            "exam",
            "problem set",
            "quiz",
        ]
        .iter()
        .any(|term| lower.contains(term))
        {
            Self::Practice
        } else if lower.contains("notes") || lower.ends_with(".md") || lower.ends_with(".txt") {
            Self::Notes
        } else {
            Self::Reading
        }
    }
    pub fn excluded(self) -> bool {
        matches!(self, Self::AnswerKey | Self::Disputed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaterialDetails {
    pub role: MaterialRole,
    pub warning: String,
    pub answer_content: bool,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub file: ProjectFile,
    pub indexed_passages: usize,
    #[serde(flatten)]
    pub details: MaterialDetails,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OutlineItem {
    pub name: String,
    pub source_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CourseGuidance {
    pub kind: &'static str,
    pub source: StudySource,
}

fn guidance_kind(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    if [
        "prerequisite",
        "requires prior knowledge",
        "before studying",
    ]
    .iter()
    .any(|v| lower.contains(v))
    {
        return Some("prerequisite");
    }
    let assessment = ["exam", "assessment", "quiz", "midterm", "final test"]
        .iter()
        .any(|v| lower.contains(v));
    let scope = [
        "cover",
        "include",
        "focus",
        "assess your",
        "assess the",
        "test your",
        "topics:",
        "scope:",
    ]
    .iter()
    .any(|v| lower.contains(v));
    (assessment && scope).then_some("assessment")
}
pub fn contains_key(text: &str) -> bool {
    text.lines().any(|line| {
        let line = line
            .trim_matches(|c: char| c.is_whitespace() || "#*_".contains(c))
            .to_lowercase();
        [
            "answer key",
            "answer sheet",
            "model answers",
            "mark scheme",
            "worked solutions",
            "solutions",
            "answers",
        ]
        .iter()
        .any(|marker| {
            line == *marker
                || line.starts_with(&format!("{marker}:"))
                || line.starts_with(&format!("{marker} —"))
        }) || line.starts_with("answer:")
            || line.starts_with("solution:")
            || line.starts_with("correct answer:")
    })
}

impl MaterialDetails {
    pub fn new(name: &str, passages: &[FilePassage], warning: String) -> Self {
        let answer_content = passages.iter().any(|p| contains_key(&p.text));
        Self {
            role: if answer_content {
                MaterialRole::AnswerKey
            } else {
                MaterialRole::classify(name)
            },
            warning,
            answer_content,
        }
    }
    pub fn allowed(&self) -> bool {
        !self.role.excluded() && !self.answer_content
    }
}

pub(crate) const SCHEMA:&str = "
    CREATE TABLE IF NOT EXISTS course_material_info(file TEXT PRIMARY KEY REFERENCES project_files(id) ON DELETE CASCADE,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS course_import_recovery(project TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE, pending INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS course_outlines(project TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,items TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS course_outline_cache(project TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE, items TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS course_file_added AFTER INSERT ON project_files BEGIN DELETE FROM course_outline_cache WHERE project=NEW.folder_id; END;
    CREATE TRIGGER IF NOT EXISTS course_file_removed AFTER DELETE ON project_files BEGIN DELETE FROM course_outline_cache WHERE project=OLD.folder_id; END;
    CREATE TRIGGER IF NOT EXISTS course_material_added AFTER INSERT ON course_material_info BEGIN DELETE FROM course_outline_cache WHERE project=(SELECT folder_id FROM project_files WHERE id=NEW.file); END;
    CREATE TRIGGER IF NOT EXISTS course_material_changed AFTER UPDATE OF data ON course_material_info BEGIN DELETE FROM course_outline_cache WHERE project=(SELECT folder_id FROM project_files WHERE id=NEW.file); END;";

pub fn validate_outline(items: &[OutlineItem]) -> Result<()> {
    ensure!(
        items.len() <= 32,
        "Use up to 32 concepts per course outline"
    );
    let mut names = HashSet::new();
    for item in items {
        ensure!(
            !crate::course_plan::is_artifact(&item.name)
                && !item.name.trim().is_empty()
                && item.name == item.name.trim()
                && item.name.len() <= 120
                && !item.name.chars().any(char::is_control),
            "Use a concept name of up to 120 bytes"
        );
        ensure!(
            names.insert(item.name.to_lowercase()),
            "This concept appears twice"
        );
        if let Some(id) = &item.source_id {
            crate::projects::valid_id(
                id.strip_prefix("file:")
                    .context("Invalid course reference")?,
            )?;
        }
    }
    Ok(())
}

impl Store {
    pub fn set_material_details(&self, file_id: &str, details: &MaterialDetails) -> Result<()> {
        self.conn.execute("INSERT INTO course_material_info(file,data) VALUES(?1,?2) ON CONFLICT(file) DO UPDATE SET data=excluded.data",params![file_id,serde_json::to_string(details)?])?;
        Ok(())
    }
    /// A running import records -1; a finished batch retains only the number of failures.
    pub fn set_course_import_pending(&self, project: &str, pending: i32) -> Result<()> {
        self.ensure_active_project(project)?;
        if pending == 0 {
            self.conn.execute(
                "DELETE FROM course_import_recovery WHERE project=?1",
                [project],
            )?;
        } else {
            self.conn.execute(
                "INSERT INTO course_import_recovery(project,pending) VALUES(?1,?2) ON CONFLICT(project) DO UPDATE SET pending=excluded.pending",
                params![project, pending],
            )?;
        }
        Ok(())
    }

    pub fn course_import_pending(&self, project: &str) -> Result<Option<i32>> {
        self.ensure_active_project(project)?;
        Ok(self
            .conn
            .query_row(
                "SELECT pending FROM course_import_recovery WHERE project=?1",
                [project],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn course_materials(&self, project: &str) -> Result<Vec<Material>> {
        self.ensure_active_project(project)?;
        self.project_files(project)?
            .into_iter()
            .filter(|f| f.linked_path.is_none())
            .map(|file| {
                let (stored, indexed_passages): (Option<String>, usize) = self.conn.query_row(
                    "SELECT (SELECT data FROM course_material_info WHERE file=?1), (SELECT count(*) FROM project_chunks WHERE file_id=?1)", [&file.id], |r| Ok((r.get(0)?,r.get(1)?)))?;
                let details = match stored {
                    Some(s) => serde_json::from_str(&s)?,
                    None => {
                        let passages = self.reader_passages(project, &file.id)?;
                        let d = MaterialDetails::new(
                            &file.name,
                            &passages,
                            default_warning(&file.name).into(),
                        );
                        self.set_material_details(&file.id, &d)?;
                        d
                    }
                };
                Ok(Material { file, details, indexed_passages })
            })
            .collect()
    }
    pub fn course_set_role(&self, project: &str, id: &str, role: MaterialRole) -> Result<()> {
        let mut m = self
            .course_materials(project)?
            .into_iter()
            .find(|m| m.file.id == id)
            .context("Source is no longer in this course")?;
        m.details.role = role;
        self.set_material_details(id, &m.details)
    }
    fn allowed_course_files(&self, project: &str) -> Result<HashSet<String>> {
        let mut allowed: HashSet<_> = self
            .course_materials(project)?
            .into_iter()
            .filter(|m| m.details.allowed())
            .map(|m| m.file.id)
            .collect();
        let mut links = self.conn.prepare(
            "SELECT transcript,lecture FROM course_lecture_transcripts
             JOIN project_files f ON f.id=transcript WHERE f.folder_id=?1",
        )?;
        for link in links.query_map([project], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })? {
            let (transcript, lecture) = link?;
            if !allowed.contains(&lecture) {
                allowed.remove(&transcript);
            }
        }
        Ok(allowed)
    }
    pub(crate) fn course_lecture_transcript_access(
        &self,
        project: &str,
        lecture: &str,
    ) -> Result<()> {
        ensure!(
            self.allowed_course_files(project)?.contains(lecture),
            "This recording is excluded from course tutor requests"
        );
        Ok(())
    }
    fn resolve_course_chunk(
        &self,
        project: &str,
        id: &str,
        allowed: &HashSet<String>,
    ) -> Result<Source> {
        let chunk = self.file_source(id)?;
        ensure!(
            allowed.contains(&chunk.file_id),
            "Source is unavailable for this lesson"
        );
        let file = self.project_file(&chunk.file_id)?;
        ensure!(
            file.folder_id == project && file.linked_path.is_none(),
            "Source belongs to another course"
        );
        let locator = if has_timestamps(&file.name) {
            timestamp_locator(chunk.first_line, chunk.last_line).context("Invalid caption time")?
        } else {
            chunk.page.map_or_else(
                || format!("lines:{}-{}", chunk.first_line, chunk.last_line),
                |p| format!("page:{p}"),
            )
        };
        let title = if file.name.to_lowercase().ends_with(".pptx") {
            format!("{} · slide {}", file.name, chunk.page.unwrap_or(1))
        } else {
            chunk.title
        };
        Ok(Source {
            id: id.into(),
            kind: "file".into(),
            title,
            reading: Some(ReadingLocation {
                kind: ReadingKind::File,
                id: file.id,
                locator,
            }),
            snippet: retrieval::teaching_excerpt(&chunk.text)
                .chars()
                .take(900)
                .collect(),
            ..Source::default()
        })
    }
    pub fn course_reference(&self, project: &str, id: &str) -> Result<Source> {
        self.course_reference_batch(project, &[id])?
            .pop()
            .context("Missing course reference")
    }

    pub(crate) fn course_reference_batch(
        &self,
        project: &str,
        ids: &[&str],
    ) -> Result<Vec<Source>> {
        let allowed = self.allowed_course_files(project)?;
        let sources = ids
            .iter()
            .map(|id| self.resolve_course_chunk(project, id, &allowed))
            .collect::<Result<Vec<_>>>()?;
        self.verify_file_sources(&sources)?;
        Ok(sources)
    }
    pub fn course_snapshot_reference(
        &self,
        project: &str,
        snapshot: &StudySource,
    ) -> Result<Option<Source>> {
        if snapshot.kind != SourceKind::File
            || snapshot.quote.trim().is_empty()
            || snapshot.quote.len() > 3600
        {
            return Ok(None);
        }
        let allowed = self.allowed_course_files(project)?;
        if !allowed.contains(&snapshot.id) {
            return Ok(None);
        }
        let file = self.project_file(&snapshot.id)?;
        if self.verify_project_file(&file).is_err() {
            return Ok(None);
        }
        let timed = has_timestamps(&file.name);
        let mut statement=self.conn.prepare("SELECT id FROM project_chunks WHERE file_id=?1 AND (CASE WHEN ?3 THEN 'time:'||(first_line-1)||'-'||(last_line-1) WHEN page IS NULL THEN 'lines:'||first_line||'-'||last_line ELSE 'page:'||page END)=?2 ORDER BY rowid LIMIT 2000")?;
        for row in statement.query_map(params![snapshot.id, snapshot.locator, timed], |r| {
            r.get::<_, String>(0)
        })? {
            let source = self.resolve_course_chunk(project, &format!("file:{}", row?), &allowed)?;
            if source.snippet.starts_with(&snapshot.quote)
                || self
                    .file_source(&source.id)?
                    .text
                    .trim_start()
                    .starts_with(&snapshot.quote)
            {
                return Ok(Some(source));
            }
        }
        Ok(None)
    }
    pub fn course_study_source(&self, project: &str, id: &str) -> Result<StudySource> {
        let source = self.course_reference(project, id)?;
        let r = source.reading.context("Missing document location")?;
        Ok(StudySource {
            kind: SourceKind::File,
            id: r.id,
            locator: r.locator,
            title: source.title,
            quote: source.snippet,
        })
    }
    pub fn course_references(&self, project: &str, query: &str) -> Result<Vec<Source>> {
        ensure!(query.len() <= 4096, "Course search is too long");
        let allowed = self.allowed_course_files(project)?;
        let terms = crate::storage::fts_query(query);
        let ids = if !terms.is_empty() {
            let mut s=self.conn.prepare("SELECT c.id FROM project_chunks_fts JOIN project_chunks c ON c.rowid=project_chunks_fts.rowid JOIN project_files f ON f.id=c.file_id JOIN course_material_info m ON m.file=f.id WHERE project_chunks_fts MATCH ?1 AND f.folder_id=?2 AND json_extract(m.data,'$.role') NOT IN ('answer_key','disputed') AND json_extract(m.data,'$.answerContent')=0 ORDER BY bm25(project_chunks_fts),c.rowid LIMIT 16")?;
            s.query_map(params![terms, project], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?
        } else {
            return self.course_overview_references(project, &allowed);
        };
        let mut verified = HashMap::new();
        let mut sources = Vec::new();
        for id in ids {
            let reference = format!("file:{id}");
            if !allowed.contains(&self.file_source(&reference)?.file_id) {
                continue;
            }
            let source = self.resolve_course_chunk(project, &reference, &allowed)?;
            let file = &source
                .reading
                .as_ref()
                .context("Missing document location")?
                .id;
            if *verified.entry(file.clone()).or_insert_with(|| {
                self.verify_file_sources(std::slice::from_ref(&source))
                    .is_ok()
            }) {
                sources.push(source);
                if sources.len() == 5 {
                    break;
                }
            }
        }
        Ok(sources)
    }
    /// Surface explicit statements from a syllabus. Every quote keeps its real page or physical line.
    pub fn course_guidance(&self, project: &str) -> Result<Vec<CourseGuidance>> {
        let files = self.course_materials(project)?;
        let mut result = Vec::new();
        let mut seen = HashSet::new();
        let mut chunks=self.conn.prepare("SELECT page,first_line,content FROM project_chunks WHERE file_id=?1 ORDER BY rowid LIMIT 128")?;
        for file in files
            .iter()
            .filter(|m| m.details.role == MaterialRole::Syllabus && m.details.allowed())
            .take(8)
        {
            if self.verify_project_file(&file.file).is_err() {
                continue;
            }
            let rows = chunks.query_map([&file.file.id], |r| {
                Ok((
                    r.get::<_, Option<u32>>(0)?,
                    r.get::<_, u32>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            for row in rows {
                let (page, first, text) = row?;
                for (index, line) in text.lines().enumerate() {
                    let quote = line.trim();
                    if !(12..=520).contains(&quote.len()) {
                        continue;
                    }
                    let Some(kind) = guidance_kind(quote) else {
                        continue;
                    };
                    if !seen.insert(quote.to_lowercase()) {
                        continue;
                    }
                    let line = first + index as u32;
                    let locator = page
                        .map_or_else(|| format!("lines:{line}-{line}"), |p| format!("page:{p}"));
                    result.push(CourseGuidance {
                        kind,
                        source: StudySource {
                            kind: SourceKind::File,
                            id: file.file.id.clone(),
                            locator,
                            title: file.file.name.clone(),
                            quote: quote.into(),
                        },
                    });
                    if result.len() == 6 {
                        return Ok(result);
                    }
                }
            }
        }
        Ok(result)
    }
    pub fn course_proposed_outline(&self, project: &str) -> Result<Vec<OutlineItem>> {
        self.ensure_active_project(project)?;
        let cached: Option<String> = self
            .conn
            .query_row(
                "SELECT items FROM course_outline_cache WHERE project=?1",
                [project],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(cached) = cached {
            let items: Vec<OutlineItem> = serde_json::from_str(&cached)?;
            if !items
                .iter()
                .any(|item| crate::course_plan::is_artifact(&item.name))
            {
                return Ok(items);
            }
        }
        let mut files = self.course_materials(project)?;
        files.retain(|m| m.details.allowed());
        files.sort_by_key(|m| match m.details.role {
            MaterialRole::Syllabus => 0,
            MaterialRole::Slides => 1,
            MaterialRole::Notes => 2,
            _ => 3,
        });
        let mut items = Vec::new();
        let mut seen = HashSet::new();
        let mut sql = self.conn.prepare(
            "SELECT id,content FROM project_chunks WHERE file_id=?1 AND length(trim(content))>0 ORDER BY rowid LIMIT 128",
        )?;
        'files: for m in files.into_iter().take(64) {
            let chunks = sql.query_map([&m.file.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            let mut first = None;
            let before = items.len();
            for row in chunks {
                let (id, content) = row?;
                first.get_or_insert_with(|| id.clone());
                for line in content.lines() {
                    if let Some(name) = objective_line(line, m.details.role)
                        && seen.insert(name.to_lowercase())
                    {
                        items.push(OutlineItem {
                            name,
                            source_id: Some(format!("file:{id}")),
                        });
                    }
                    if items.len() >= 16 || items.len() - before >= 8 {
                        break;
                    }
                }
                if items.len() >= 16 {
                    break 'files;
                }
                if items.len() - before >= 8 {
                    break;
                }
            }
            if items.len() == before
                && let Some(id) = first
            {
                let stem = std::path::Path::new(&m.file.name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .replace(['_', '-'], " ");
                if let Some(name) = valid_candidate(&stem)
                    && seen.insert(name.to_lowercase())
                {
                    items.push(OutlineItem {
                        name,
                        source_id: Some(format!("file:{id}")),
                    });
                }
            }
            if items.len() >= 16 {
                break;
            }
        }
        self.conn.execute("INSERT INTO course_outline_cache(project,items) VALUES(?1,?2) ON CONFLICT(project) DO UPDATE SET items=excluded.items",params![project,serde_json::to_string(&items)?])?;
        Ok(items)
    }
    pub(crate) fn saved_course_outline(&self, project: &str) -> Result<Option<Vec<OutlineItem>>> {
        let value: Option<String> = self
            .conn
            .query_row(
                "SELECT items FROM course_outlines WHERE project=?1",
                [project],
                |r| r.get(0),
            )
            .optional()?;
        value
            .map(|s| {
                let mut items: Vec<OutlineItem> = serde_json::from_str(&s)?;
                items.retain(|item| !crate::course_plan::is_artifact(&item.name));
                Ok(items)
            })
            .transpose()
    }
    pub fn course_outline(&self, project: &str) -> Result<Vec<OutlineItem>> {
        self.ensure_active_project(project)?;
        let Some(mut items) = self.saved_course_outline(project)? else {
            return self.course_proposed_outline(project);
        };
        let allowed = self.allowed_course_files(project)?;
        if items.is_empty() {
            return self.course_proposed_outline(project);
        }
        for item in &mut items {
            if item
                .source_id
                .as_ref()
                .is_some_and(|id| self.resolve_course_chunk(project, id, &allowed).is_err())
            {
                item.source_id = None;
            }
        }
        Ok(items)
    }
    pub fn course_set_outline(&self, project: &str, items: &[OutlineItem]) -> Result<()> {
        let allowed = self.allowed_course_files(project)?;
        validate_outline(items)?;
        for item in items {
            if let Some(id) = &item.source_id {
                self.resolve_course_chunk(project, id, &allowed)?;
            }
        }
        self.conn.execute("INSERT INTO course_outlines(project,items) VALUES(?1,?2) ON CONFLICT(project) DO UPDATE SET items=excluded.items",params![project,serde_json::to_string(items)?])?;
        Ok(())
    }
}

pub fn default_warning(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".pdf") {
        "Indexed text may omit notation, tables and figures. Check the original page."
    } else if lower.ends_with(".pptx") {
        "Slide text is indexed. Open the original for diagrams, equations, animations and speaker notes."
    } else if [".png", ".jpg", ".jpeg", ".heic", ".tiff", ".tif"]
        .iter()
        .any(|x| lower.ends_with(x))
    {
        "On-device OCR can misread handwriting, symbols and diagrams. Check the original image."
    } else {
        ""
    }
}

fn valid_candidate(s: &str) -> Option<String> {
    let value = s.trim().trim_matches(|c: char| "#*;:.".contains(c)).trim();
    let lower = value.to_lowercase();
    if crate::course_plan::is_artifact(value)
        || !(3..=120).contains(&value.len())
        || value.chars().any(char::is_control)
        || value.split_whitespace().count() > 16
        || [
            "syllabus",
            "course syllabus",
            "learning objectives",
            "objectives",
            "goals",
            "topics",
            "notes",
            "lecture notes",
            "practice",
            "homework",
            "answers",
            "answer key",
            "introduction",
            "course schedule",
            "overview",
            "reading",
            "slides",
            "course objectives",
            "practice set",
            "assessment",
            "assessment dates",
        ]
        .contains(&lower.as_str())
    {
        return None;
    }
    Some(value.into())
}

fn objective_line(line: &str, role: MaterialRole) -> Option<String> {
    let line = line.trim();
    if crate::course_plan::is_artifact(line)
        || role == MaterialRole::Syllabus && line.starts_with("# ")
    {
        return None;
    }
    let bullet = line.starts_with(['-', '*', '•'])
        || line
            .split_once(". ")
            .is_some_and(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
    let heading = line.starts_with('#');
    let text = line.trim_start_matches(['#', '-', '*', '•', ' ']);
    let text = if bullet {
        text.split_once(". ")
            .filter(|(n, _)| n.chars().all(|c| c.is_ascii_digit()))
            .map_or(text, |(_, s)| s)
    } else {
        text
    };
    let lower = text.to_lowercase();
    if [
        "week ",
        "unit ",
        "module ",
        "topic ",
        "lecture ",
        "objective:",
        "learning objective:",
    ]
    .iter()
    .any(|p| lower.starts_with(p))
        && let Some((_, name)) = text.split_once([':', '—', '–'])
    {
        return valid_candidate(name);
    }
    if heading
        || (bullet && role == MaterialRole::Syllabus)
        || [
            "explain ",
            "compare ",
            "derive ",
            "predict ",
            "apply ",
            "distinguish ",
            "calculate ",
            "analyze ",
            "interpret ",
            "describe ",
            "evaluate ",
        ]
        .iter()
        .any(|p| lower.starts_with(p))
    {
        return valid_candidate(text);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::projects::{ProjectFile, text_passages};

    #[test]
    fn legacy_materials_migrate_without_enrolling_projects_or_exposing_embedded_keys() -> Result<()>
    {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("legacy.sqlite");
        let (course, file) = {
            let store = Store::open(&path)?;
            let project = store.create_project("Legacy project")?;
            let bytes = "Lab worksheet\n# Answer key\n1. Five.";
            let file = ProjectFile {
                id: uuid::Uuid::new_v4().to_string(),
                folder_id: project.id.clone(),
                name: "Lab worksheet.md".into(),
                bytes: bytes.len() as u64,
                revision: crate::linked::revision(bytes.as_bytes()),
                linked_path: None,
            };
            store.index_project_file(&file, &text_passages(bytes, None))?;
            store.conn.execute_batch("DROP TABLE course_material_info; DROP TABLE course_outlines; DROP TABLE course_outline_cache;")?;
            (project.id, file.id)
        };
        let store = Store::open(&path)?;
        let files = store.course_materials(&course)?;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].file.id, file);
        assert_eq!(files[0].details.role, MaterialRole::AnswerKey);
        store.course_set_role(&course, &file, MaterialRole::Notes)?;
        assert!(store.course_references(&course, "worksheet")?.is_empty());
        assert!(store.course_proposed_outline(&course)?.is_empty());
        assert!(store.courses()?.is_empty());
        Ok(())
    }
}
