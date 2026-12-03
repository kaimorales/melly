use super::*;
use crate::{projects::valid_id, storage::Store};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

impl Rating {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Again => "again",
            Self::Hard => "hard",
            Self::Good => "good",
            Self::Easy => "easy",
        }
    }
    fn interval(self, previous: i64) -> i64 {
        let previous = previous.clamp(0, 365 * DAY);
        let days = match self {
            Self::Again => return 10 * MINUTE,
            Self::Hard => (previous * 6 / 5).max(DAY),
            Self::Good => (previous * 2).max(2 * DAY),
            Self::Easy => (previous * 3).max(4 * DAY),
        };
        days.min(365 * DAY)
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
        Ok(self.conn.query_row("SELECT d.answer,d.used_hint FROM study_attempt_drafts d JOIN study_notes n ON n.id=d.note_id
            WHERE n.project_id=?1 AND n.id=?2 AND n.question=d.question",[project_id,note_id],|r|Ok(AttemptDraft{answer:r.get(0)?,used_hint:r.get(1)?})).optional()?)
    }

    pub fn study_save_draft(
        &self,
        project_id: &str,
        note_id: &str,
        version: i64,
        draft: &AttemptDraft,
    ) -> Result<()> {
        bounded(&draft.answer, 16384, "Answer")?;
        let note = self.study_note(project_id, note_id)?;
        ensure!(
            note.summary.version == version && !note.summary.question.is_empty(),
            "This question changed. Reopen it before practicing"
        );
        self.conn.execute("INSERT INTO study_attempt_drafts(note_id,question,answer,used_hint) VALUES(?1,?2,?3,?4)
            ON CONFLICT(note_id) DO UPDATE SET question=excluded.question,answer=excluded.answer,used_hint=excluded.used_hint",
            params![note_id,note.summary.question,draft.answer,draft.used_hint])?;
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
        let previous = self.conn.query_row(
            "SELECT interval_ms FROM study_notes WHERE id=?1",
            [note_id],
            |r| r.get(0),
        )?;
        let interval = input.rating.interval(previous);
        let due = at.saturating_add(interval);
        tx.execute("INSERT INTO study_attempts(id,note_id,question,answer,rating,used_hint,reviewed_at,next_due_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
          params![input.id,note_id,note.summary.question,answer,input.rating.key(),input.used_hint,at,due])?;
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
        Ok(self.conn.prepare("SELECT a.id,a.question,a.answer,a.rating,a.used_hint,a.reviewed_at,a.next_due_at
            FROM study_attempts a JOIN study_notes n ON n.id=a.note_id WHERE n.project_id=?1 AND n.id=?2
            ORDER BY a.reviewed_at DESC,a.rowid DESC LIMIT 30")?
            .query_map([project_id,note_id],read_review)?.collect::<rusqlite::Result<_>>()?)
    }
}

pub(super) fn read_review(row: &rusqlite::Row<'_>) -> rusqlite::Result<Review> {
    let rating = match row.get::<_, String>(3)?.as_str() {
        "again" => Rating::Again,
        "hard" => Rating::Hard,
        "good" => Rating::Good,
        "easy" => Rating::Easy,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(Review {
        id: row.get(0)?,
        question: row.get(1)?,
        answer: row.get(2)?,
        rating,
        used_hint: row.get(4)?,
        reviewed_at: row.get(5)?,
        next_due_at: row.get(6)?,
    })
}
