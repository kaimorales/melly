use super::*;

pub(super) fn challenge(db: &Connection, attempt: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT json_extract(change,'$.challenge') FROM concept_amendments
        WHERE attempt=?1 AND json_type(change,'$.challenge')='text' ORDER BY rowid LIMIT 1",
            [attempt],
            |row| row.get(0),
        )
        .optional()?)
}

impl Store {
    pub fn course_flag_feedback(&self, project: &str, attempt: &str, reason: &str) -> Result<()> {
        self.course(project)?;
        crate::projects::valid_id(attempt)?;
        let reason = reason.trim();
        field(reason, 600, "Reason for flagging feedback")?;
        ensure!(
            !reason.chars().any(|c| c.is_control() && c != '\n'),
            "Use plain text for the feedback flag"
        );
        let tx = self.conn.unchecked_transaction()?;
        let (lesson_id, is_rehearsal): (String, bool) = tx
            .query_row(
                "SELECT l.id,json_extract(a.input,'$.variant') LIKE 'course:exam-practice:%' FROM course_lessons l
            JOIN course_lesson_rounds r ON r.lesson=l.id
            JOIN concept_attempts a ON a.id=r.id AND a.project=l.project
            WHERE l.project=?1 AND r.id=?2 AND json_type(r.progress,'$.verdict')='text'",
                [project, attempt],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .context("No graded course response was found")?;
        if let Some(saved) = challenge(&tx, attempt)? {
            ensure!(
                saved == reason,
                "A reason was already recorded for this assessment"
            );
            return Ok(());
        }
        let mut lesson = session(&tx, project, &lesson_id)?;
        let at = current_time();
        let flag = knowledge::AssessmentUpdate {
            challenge: Some(reason.into()),
            revision: None,
            outcome: None,
            reason: None,
            proposal: None,
        };
        tx.execute(
            "INSERT INTO concept_amendments(attempt,at,change) VALUES(?1,?2,?3)",
            params![attempt, at, serde_json::to_string(&flag)?],
        )?;
        knowledge::map::recompute(&tx, project, &lesson.concept)?;
        if !is_rehearsal {
            lesson.state.memory = None;
            if lesson.state.stage == Stage::Complete {
                lesson.state.due_at = Some(at);
            }
            save_state(&tx, &lesson)?;
        }
        tx.commit()?;
        Ok(())
    }
}
