use super::*;
use crate::{projects::valid_id, storage::Store};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};

impl Rating {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Again => "again",
            Self::Hard => "hard",
            Self::Good => "good",
            Self::Easy => "easy",
        }
    }
    pub(super) fn parse(value: &str) -> rusqlite::Result<Self> {
        match value {
            "again" => Ok(Self::Again),
            "hard" => Ok(Self::Hard),
            "good" => Ok(Self::Good),
            "easy" => Ok(Self::Easy),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

impl Store {
    pub fn study_due(&self, project_id: &str) -> Result<Vec<DueQuestion>> {
        self.ensure_active_project(project_id)?;
        Ok(self.conn.prepare("SELECT id,question,version,due_at FROM study_notes WHERE project_id=?1 AND due_at<=?2 ORDER BY due_at,id LIMIT 100")?
            .query_map(params![project_id,current_time()],|r|Ok(DueQuestion{id:r.get(0)?,question:r.get(1)?,version:r.get(2)?,due_at:r.get(3)?}))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn study_attempt_draft(
        &self,
        project_id: &str,
        note_id: &str,
    ) -> Result<Option<AttemptDraft>> {
        self.ensure_active_project(project_id)?;
        Ok(self.conn.query_row("SELECT d.answer,d.used_hint,d.context FROM study_attempt_drafts d JOIN study_notes n ON n.id=d.note_id
            WHERE n.project_id=?1 AND n.id=?2 AND n.question=d.question",[project_id,note_id],read_draft).optional()?)
    }

    pub fn study_save_draft(
        &self,
        project_id: &str,
        note_id: &str,
        version: i64,
        draft: &AttemptDraft,
    ) -> Result<()> {
        self.study_checkpoint(project_id, note_id, version, draft, None)
    }
    pub fn study_checkpoint(
        &self,
        project_id: &str,
        note_id: &str,
        version: i64,
        draft: &AttemptDraft,
        evidence: Option<&knowledge::Assessment>,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        bounded(&draft.answer, 16384, "Answer")?;
        let note = self.study_note(project_id, note_id)?;
        ensure!(
            note.summary.version == version && !note.summary.question.is_empty(),
            "This question changed. Reopen it before practicing"
        );
        if let Some(c) = &draft.context {
            c.validate()?;
        }
        if let Some(old) = self
            .study_attempt_draft(project_id, note_id)?
            .and_then(|d| d.context)
        {
            let new = draft.context.as_ref();
            ensure!(
                new.is_some_and(|n| n.id == old.id
                    && n.question == old.question
                    && (old.first_answer.is_none()
                        || (n.first_answer == old.first_answer && n.used_hint == old.used_hint))),
                "This practice already has a different first answer. Reopen it before continuing"
            );
        }
        if let Some(a) = evidence {
            ensure!(
                draft.context.as_ref().is_some_and(|c| c.id == a.id
                    && c.question == a.question
                    && c.first_answer.as_ref() == Some(&a.first_answer)
                    && c.used_hint == a.used_hint),
                "Assessment does not match this first answer"
            );
            ensure!(
                note.source == a.source
                    || a.source
                        .as_ref()
                        .is_some_and(|source| note.links.contains(source)),
                "Assessment source does not match this note"
            );
            Self::record_assessment(&tx, project_id, a, current_time(), || Ok(()))?;
            tx.execute(
                "INSERT OR IGNORE INTO concept_notes VALUES(?1,?2,?3)",
                params![project_id, a.concept, note_id],
            )?;
        }
        let context = draft
            .context
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        tx.execute("INSERT INTO study_attempt_drafts(note_id,question,answer,used_hint,context) VALUES(?1,?2,?3,?4,?5)
            ON CONFLICT(note_id) DO UPDATE SET question=excluded.question,answer=excluded.answer,used_hint=excluded.used_hint,context=excluded.context",
            params![note_id,note.summary.question,draft.answer,draft.used_hint,context])?;
        tx.commit()?;
        Ok(())
    }

    pub fn study_review(
        &self,
        project_id: &str,
        note_id: &str,
        input: &ReviewInput,
    ) -> Result<StudyNote> {
        self.study_review_at(project_id, note_id, input, current_time())
    }

    pub(super) fn study_review_at(
        &self,
        project_id: &str,
        note_id: &str,
        input: &ReviewInput,
        at: i64,
    ) -> Result<StudyNote> {
        valid_id(&input.id)?;
        let answer = input.answer.trim();
        bounded(answer, 16384, "Answer")?;
        ensure!(
            !answer.is_empty(),
            "Write an answer or what you want to revisit"
        );
        let tx = self.conn.unchecked_transaction()?;
        let note = self.study_note(project_id, note_id)?;
        let existing = self
            .conn
            .query_row(
                "SELECT note_id,answer,rating,used_hint FROM study_attempts WHERE id=?1",
                [&input.id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                    ))
                },
            )
            .optional()?;
        if let Some((id, old_answer, rating, hint)) = existing {
            ensure!(
                id == note_id
                    && old_answer == answer
                    && rating == input.rating.key()
                    && hint == input.used_hint,
                "This attempt was already saved"
            );
            return Ok(note);
        }
        ensure!(
            note.summary.version == input.expected_version && !note.summary.question.is_empty(),
            "This question changed. Reopen it before practicing"
        );
        let interval =
            super::schedule::schedule(&tx, note_id, &note.summary.question, input.rating, at)?;
        let due = at.saturating_add(interval);
        let context = self
            .study_attempt_draft(project_id, note_id)?
            .and_then(|d| d.context);
        if let Some(c) = &context {
            ensure!(
                c.id == input.id && c.first_answer.is_some(),
                "Compare your first answer before recording a rating"
            );
            if c.first_answer.as_deref() != Some(answer) {
                let revision = knowledge::AssessmentUpdate {
                    challenge: None,
                    revision: Some(answer.into()),
                    outcome: None,
                    reason: None,
                    proposal: None,
                };
                tx.execute("INSERT INTO concept_amendments(attempt,at,change) SELECT id,?3,?4 FROM concept_attempts WHERE project=?1 AND id=?2",
                    params![project_id,input.id,at,serde_json::to_string(&revision)?])?;
            }
        }
        tx.execute("INSERT INTO study_attempts(id,note_id,question,answer,rating,used_hint,reviewed_at,next_due_at,context) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
          params![input.id,note_id,note.summary.question,answer,input.rating.key(),input.used_hint,at,due,context.map(|c|serde_json::to_string(&c)).transpose()?])?;
        tx.execute("UPDATE study_notes SET version=version+1,updated_at=max(updated_at+1,?1),interval_ms=?2,due_at=?3 WHERE id=?4",
            params![at,interval,due,note_id])?;
        tx.execute(
            "DELETE FROM study_attempt_drafts WHERE note_id=?1",
            [note_id],
        )?;
        let saved = self.study_note(project_id, note_id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn study_history(&self, project_id: &str, note_id: &str) -> Result<Vec<Review>> {
        self.ensure_active_project(project_id)?;
        Ok(self.conn.prepare("SELECT a.id,a.question,a.answer,a.rating,a.used_hint,a.reviewed_at,a.next_due_at,a.context
            FROM study_attempts a JOIN study_notes n ON n.id=a.note_id WHERE n.project_id=?1 AND n.id=?2
            ORDER BY a.reviewed_at DESC,a.rowid DESC LIMIT 30")?
            .query_map([project_id,note_id],read_review)?.collect::<rusqlite::Result<_>>()?)
    }
}

pub(super) fn read_review(row: &rusqlite::Row<'_>) -> rusqlite::Result<Review> {
    let rating = Rating::parse(&row.get::<_, String>(3)?)?;
    Ok(Review {
        id: row.get(0)?,
        question: row.get(1)?,
        answer: row.get(2)?,
        rating,
        used_hint: row.get(4)?,
        reviewed_at: row.get(5)?,
        next_due_at: row.get(6)?,
        context: read_context(row, 7)?,
    })
}

pub(super) fn read_draft(r: &rusqlite::Row<'_>) -> rusqlite::Result<AttemptDraft> {
    Ok(AttemptDraft {
        answer: r.get(0)?,
        used_hint: r.get(1)?,
        context: read_context(r, 2)?,
    })
}
fn read_context(r: &rusqlite::Row<'_>, i: usize) -> rusqlite::Result<Option<RecallContext>> {
    r.get::<_, Option<String>>(i)?
        .map(|s| {
            serde_json::from_str(&s).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    i,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })
        })
        .transpose()
}

#[derive(Debug, Serialize)]
pub struct PracticeMaterial {
    pub note: StudyNote,
    pub draft: Option<AttemptDraft>,
    pub exercise: Option<PracticeExercise>,
}
#[derive(Debug, Serialize)]
pub struct PracticeExercise {
    pub concept: String,
    pub criterion: String,
    pub question: String,
    pub variant: String,
}
impl Store {
    pub fn study_practice_material(
        &self,
        project: &str,
        note_id: &str,
    ) -> Result<PracticeMaterial> {
        let note = self.study_note(project, note_id)?;
        let draft = self.study_attempt_draft(project, note_id)?;
        // A linked concept alone does not establish that this question used a particular rubric.
        let exercise = if let Some(s) = note.source.as_ref() {
            self.conn.query_row("SELECT a.name,json_extract(a.input,'$.criterion'),json_extract(a.input,'$.question'),json_extract(a.input,'$.variant')
                FROM concept_notes n JOIN concept_attempts a ON a.project=n.project AND a.name=n.name
                WHERE n.project=?1 AND n.note=?2 AND json_extract(a.input,'$.question')=?3
                AND json_extract(a.input,'$.source')=?4 ORDER BY a.at DESC,a.rowid DESC LIMIT 1",
                params![project,note_id,note.summary.question,serde_json::to_string(s)?],
                |r|Ok(PracticeExercise{concept:r.get(0)?,criterion:r.get(1)?,question:r.get(2)?,variant:r.get(3)?})).optional()?
        } else {
            None
        };
        Ok(PracticeMaterial {
            note,
            draft,
            exercise,
        })
    }
}
