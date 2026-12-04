//! A self-rating schedules the next review. It never changes a concept's assessed state.
use super::Rating;
use anyhow::{Result, ensure};
use fsrs::{FSRS, MemoryState};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub(super) const DAY: i64 = 86_400_000;
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Memory {
    stability: f32,
    difficulty: f32,
    at: i64,
}
impl Memory {
    pub(super) fn validate(self) -> Result<()> {
        ensure!(
            self.stability.is_finite()
                && self.stability > 0.0
                && (1.0..=10.0).contains(&self.difficulty)
                && (0..=4_102_444_800_000i64).contains(&self.at),
            "Invalid recall memory in backup"
        );
        Ok(())
    }
    pub(super) fn read(db: &Connection, id: &str) -> Result<Option<Self>> {
        Ok(db
            .query_row(
                "SELECT stability,difficulty,reviewed_at FROM study_memory WHERE note=?1",
                [id],
                |r| {
                    Ok(Self {
                        stability: r.get(0)?,
                        difficulty: r.get(1)?,
                        at: r.get(2)?,
                    })
                },
            )
            .optional()?)
    }
    pub(super) fn write(self, db: &Connection, id: &str) -> Result<()> {
        db.execute("INSERT INTO study_memory(note,stability,difficulty,reviewed_at) VALUES(?1,?2,?3,?4)
            ON CONFLICT(note) DO UPDATE SET stability=excluded.stability,difficulty=excluded.difficulty,reviewed_at=excluded.reviewed_at",
            params![id,self.stability,self.difficulty,self.at])?;
        Ok(())
    }
}
pub(super) fn advance(
    fsrs: &FSRS,
    previous: Option<Memory>,
    rating: Rating,
    at: i64,
) -> Result<(Memory, i64)> {
    let elapsed = previous.map_or(0, |m| {
        (at.saturating_sub(m.at) / DAY).clamp(0, u32::MAX as i64) as u32
    });
    let states = fsrs.next_states(
        previous.map(|m| MemoryState {
            stability: m.stability,
            difficulty: m.difficulty,
        }),
        0.9,
        elapsed,
    )?;
    let next = match rating {
        Rating::Again => states.again,
        Rating::Hard => states.hard,
        Rating::Good => states.good,
        Rating::Easy => states.easy,
    };
    let interval = if rating == Rating::Again {
        600_000
    } else {
        (next.interval.round().clamp(1.0, 365.0) as i64) * DAY
    };
    Ok((
        Memory {
            stability: next.memory.stability,
            difficulty: next.memory.difficulty,
            at,
        },
        interval,
    ))
}
pub(super) fn schedule(
    db: &Connection,
    id: &str,
    question: &str,
    rating: Rating,
    at: i64,
) -> Result<i64> {
    let fsrs = FSRS::default();
    let mut memory = Memory::read(db, id)?;
    if memory.is_none()
        && db.query_row(
            "SELECT interval_ms>0 FROM study_notes WHERE id=?1",
            [id],
            |r| r.get::<_, bool>(0),
        )?
    {
        // One lazy translation of legacy ratings. Opening the project never rewrites its due dates.
        let mut history=db.prepare("SELECT rating,reviewed_at FROM study_attempts WHERE note_id=?1 AND question=?2 ORDER BY reviewed_at,rowid")?;
        let mut rows = history.query([id, question])?;
        while let Some(row) = rows.next()? {
            let rating = Rating::parse(&row.get::<_, String>(0)?)?;
            memory = Some(advance(&fsrs, memory, rating, row.get(1)?)?.0);
        }
    }
    let (memory, interval) = advance(&fsrs, memory, rating, at)?;
    memory.write(db, id)?;
    Ok(interval)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Store;
    use crate::study::{NoteInput, ReviewInput};
    #[test]
    fn legacy_schedule_waits_until_review_and_memory_roundtrips() -> Result<()> {
        let db = Store::memory()?;
        let project = db.create_folder("Schedule")?.id;
        let mut n = NoteInput {
            id: uuid::Uuid::new_v4().to_string(),
            expected_version: None,
            source: None,
            body: String::new(),
            question: "How do rings form?".into(),
        };
        db.study_save_note(&project, &n)?;
        let mut attempt = ReviewInput {
            id: uuid::Uuid::new_v4().to_string(),
            expected_version: 1,
            used_hint: false,
            rating: Rating::Good,
            answer: "Particles remain in orbit.".into(),
        };
        let at = 1_800_000_000_000;
        let first = db.study_review_at(&project, &n.id, &attempt, at)?;
        let due = first.summary.due_at.unwrap();
        // This is exactly the pre-FSRS representation: a due date and a historical self-rating.
        db.conn
            .execute("DELETE FROM study_memory WHERE note=?1", [&n.id])?;
        assert_eq!(db.study_note(&project, &n.id)?.summary.due_at, Some(due));
        attempt.id = uuid::Uuid::new_v4().to_string();
        attempt.expected_version = 2;
        let next = db.study_review_at(&project, &n.id, &attempt, due)?;
        assert!(next.summary.due_at.unwrap() - due > due - at);
        let expected = Memory::read(&db.conn, &n.id)?.unwrap();
        let target = Store::memory()?;
        target.restore_backup(db.backup(Some(&project), |_| unreachable!())?)?;
        let p = target.folders()?[0].id.clone();
        let id = target.study_notes(&p, "", None)?.items[0].id.clone();
        let memory = Memory::read(&target.conn, &id)?.unwrap();
        assert_eq!(memory.stability, expected.stability);
        assert_eq!(memory.difficulty, expected.difficulty);
        n.question = "A different question?".into();
        n.expected_version = Some(next.summary.version);
        db.study_save_note(&project, &n)?;
        assert!(Memory::read(&db.conn, &n.id)?.is_none());
        Ok(())
    }
}
