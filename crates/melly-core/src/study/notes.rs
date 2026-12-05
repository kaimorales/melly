use super::*;
use crate::{projects::valid_id, storage::Store};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, Row, params};

pub(super) const SUMMARY: &str = "n.id,n.body,n.question,coalesce(n.source_title,'Project note'),n.updated_at,n.due_at,n.version";

pub(super) fn summary(row: &Row<'_>) -> rusqlite::Result<NoteSummary> {
    Ok(NoteSummary {
        id: row.get(0)?,
        body: row.get(1)?,
        question: row.get(2)?,
        title: row.get(3)?,
        updated_at: row.get(4)?,
        due_at: row.get(5)?,
        version: row.get(6)?,
    })
}

pub(super) fn source(row: &Row<'_>, offset: usize) -> rusqlite::Result<StudySource> {
    let kind: String = row.get(offset)?;
    Ok(StudySource {
        kind: match kind.as_str() {
            "file" => SourceKind::File,
            "wiki" => SourceKind::Wiki,
            _ => return Err(rusqlite::Error::InvalidQuery),
        },
        id: row.get(offset + 1)?,
        locator: row.get(offset + 2)?,
        title: row.get(offset + 3)?,
        quote: row.get(offset + 4)?,
    })
}

pub(super) fn origin(row: &Row<'_>, offset: usize) -> rusqlite::Result<Option<StudySource>> {
    if row.get_ref(offset)?.data_type() == rusqlite::types::Type::Null {
        return Ok(None);
    }
    source(row, offset).map(Some)
}

pub(super) fn validate_snapshot(s: &StudySource) -> Result<()> {
    bounded(&s.id, 4096, "Source identifier")?;
    bounded(&s.locator, 1024, "Passage location")?;
    bounded(&s.title, 2048, "Source title")?;
    bounded(&s.quote, 32768, "Passage")?;
    let page_anchor = s.kind == SourceKind::File
        && s.locator
            .strip_prefix("page:")
            .and_then(|n| n.parse::<u32>().ok())
            .is_some_and(|n| n > 0)
        && s.quote.is_empty();
    ensure!(
        !s.id.trim().is_empty()
            && !s.title.trim().is_empty()
            && (page_anchor || !s.quote.trim().is_empty()),
        "Select a source passage first"
    );
    Ok(())
}

pub(super) fn check_source(store: &Store, project_id: &str, s: &StudySource) -> Result<()> {
    validate_snapshot(s)?;
    if s.kind == SourceKind::File {
        let file = store.project_file(&s.id)?;
        ensure!(
            file.folder_id == project_id,
            "This source is outside the project"
        );
    }
    Ok(())
}

impl Store {
    pub fn study_note(&self, project_id: &str, id: &str) -> Result<StudyNote> {
        self.ensure_active_project(project_id)?;
        let query = format!(
            "SELECT {SUMMARY},n.source_kind,n.source_id,n.locator,n.source_title,n.source_quote
            FROM study_notes n WHERE n.project_id=?1 AND n.id=?2"
        );
        let (summary, source_snapshot) = self
            .conn
            .query_row(&query, [project_id, id], |r| {
                Ok((summary(r)?, origin(r, 7)?))
            })
            .optional()?
            .context("Note unavailable in this project")?;
        let links = self.conn.prepare("SELECT kind,source_id,locator,title,quote FROM study_links WHERE note_id=?1 ORDER BY rowid")?
            .query_map([id], |r| source(r,0))?.collect::<rusqlite::Result<_>>()?;
        Ok(StudyNote {
            summary,
            source: source_snapshot,
            links,
        })
    }

    pub fn study_save_note(&self, project_id: &str, input: &NoteInput) -> Result<StudyNote> {
        self.study_save_after(project_id, input, None)
    }
    pub fn study_save_after(
        &self,
        project_id: &str,
        input: &NoteInput,
        after_attempt: Option<&str>,
    ) -> Result<StudyNote> {
        self.ensure_active_project(project_id)?;
        valid_id(&input.id)?;
        let body = input.body.trim();
        let question = input.question.trim();
        bounded(body, 16384, "Note")?;
        bounded(question, 2048, "Review question")?;
        ensure!(
            !body.is_empty() || !question.is_empty(),
            "Write a note or a review question first"
        );
        let tx = self.conn.unchecked_transaction()?;
        let attempted = after_attempt
            .map(|id| -> Result<(String, i64)> {
                let (serialized, at): (String, i64) = tx
                    .query_row(
                        "SELECT input,at FROM concept_attempts WHERE id=?1 AND project=?2",
                        [id, project_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?
                    .context("Attempt unavailable in this project")?;
                let a: knowledge::Assessment = serde_json::from_str(&serialized)?;
                ensure!(
                    input.expected_version.is_none()
                        && a.question == question
                        && input.source == a.source,
                    "This question or passage differs from the saved exercise"
                );
                Ok((a.concept, at))
            })
            .transpose()?;
        let existing = self
            .conn
            .query_row(
                "SELECT project_id FROM study_notes WHERE id=?1",
                [&input.id],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let at = current_time();
        if let Some(owner) = existing {
            ensure!(owner == project_id, "Note unavailable in this project");
            let old = self.study_note(project_id, &input.id)?;
            ensure!(
                old.source == input.source,
                "A note’s original passage cannot change"
            );
            if old.summary.body != body || old.summary.question != question {
                ensure!(
                    input.expected_version == Some(old.summary.version),
                    "This note changed. Reopen it before saving"
                );
                if old.summary.question != question {
                    tx.execute("DELETE FROM study_memory WHERE note=?1", [&input.id])?;
                    tx.execute(
                        "DELETE FROM study_attempt_drafts WHERE note_id=?1",
                        [&input.id],
                    )?;
                }
                tx.execute("UPDATE study_notes SET body=?1,question=?2,updated_at=max(updated_at+1,?3),version=version+1,
                    due_at=CASE WHEN ?2='' THEN NULL WHEN question!=?2 THEN ?3 ELSE due_at END,
                    interval_ms=CASE WHEN question!=?2 THEN 0 ELSE interval_ms END WHERE id=?4",
                    params![body,question,at,input.id])?;
            }
        } else {
            ensure!(
                input.expected_version.is_none()
                    && !tx.query_row(
                        "SELECT EXISTS (SELECT 1 FROM study_removed_notes WHERE id=?1)",
                        [&input.id],
                        |r| r.get::<_, bool>(0)
                    )?,
                "The note has been removed"
            );
            let s = input.source.as_ref();
            if let Some(source) = s
                && attempted.is_none()
            {
                check_source(self, project_id, source)?;
            }
            let first_due = (!question.is_empty()).then(|| {
                attempted
                    .as_ref()
                    .map_or(at, |(_, at)| at + super::schedule::DAY)
            });
            tx.execute("INSERT INTO study_notes(id,project_id,source_kind,source_id,locator,source_title,source_quote,body,question,created_at,updated_at,due_at)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10,?11)",
                params![input.id,project_id,s.map(|s|s.kind.as_str()),s.map(|s|&s.id),s.map(|s|&s.locator),s.map(|s|&s.title),s.map(|s|&s.quote),body,question,at,first_due])?;
        }
        if let Some((concept, _)) = attempted {
            tx.execute(
                "INSERT OR IGNORE INTO concept_notes VALUES(?1,?2,?3)",
                params![project_id, concept, input.id],
            )?;
        }
        let saved = self.study_note(project_id, &input.id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn study_delete_note(&self, project_id: &str, id: &str, version: i64) -> Result<()> {
        self.ensure_active_project(project_id)?;
        let tx = self.conn.unchecked_transaction()?;
        ensure!(
            tx.execute(
                "DELETE FROM study_notes WHERE project_id=?1 AND id=?2 AND version=?3",
                params![project_id, id, version]
            )? == 1,
            "This note changed or is no longer available"
        );
        tx.execute(
            "INSERT INTO study_removed_notes(id, project_id) VALUES(?1, ?2)",
            params![id, project_id],
        )?;
        tx.commit()?;
        Ok(())
    }
}
