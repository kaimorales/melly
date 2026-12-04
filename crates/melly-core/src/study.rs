//! Local, project-owned notes keep the original passage even if the source changes.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    File,
    Wiki,
}

impl SourceKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Wiki => "wiki",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct StudySource {
    pub kind: SourceKind,
    pub id: String,
    pub locator: String,
    pub title: String,
    pub quote: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInput {
    pub id: String,
    pub expected_version: Option<i64>,
    pub source: Option<StudySource>,
    pub body: String,
    pub question: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub body: String,
    pub question: String,
    pub title: String,
    pub updated_at: i64,
    pub due_at: Option<i64>,
    pub version: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyNote {
    #[serde(flatten)]
    pub summary: NoteSummary,
    pub source: Option<StudySource>,
    pub links: Vec<StudySource>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePage {
    pub items: Vec<NoteSummary>,
    pub next: Option<NoteCursor>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteCursor {
    pub updated_at: i64,
    pub id: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewInput {
    pub id: String,
    pub expected_version: i64,
    pub answer: String,
    pub rating: Rating,
    pub used_hint: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String,
    pub question: String,
    pub answer: String,
    pub rating: Rating,
    pub used_hint: bool,
    pub reviewed_at: i64,
    pub next_due_at: i64,
}

impl crate::storage::Store {
    pub(crate) fn initialize_study(&self) -> anyhow::Result<()> {
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        let anchored_only: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info('study_notes') WHERE name='source_kind' AND [notnull]=1)",
            [], |row| row.get(0)
        )?;
        if anchored_only {
            tx.execute_batch(include_str!("study/migrate_origins.sql"))?;
        }
        tx.execute_batch(include_str!("study/schema.sql"))?;
        if anchored_only {
            tx.execute_batch(
                "INSERT INTO study_notes SELECT * FROM old_study_notes;
                INSERT INTO study_links SELECT * FROM old_study_links;
                INSERT INTO study_attempts SELECT * FROM old_study_attempts;
                INSERT INTO study_attempt_drafts SELECT * FROM old_study_drafts;
                DROP TABLE old_study_notes; DROP TABLE old_study_links;
                DROP TABLE old_study_attempts; DROP TABLE old_study_drafts;",
            )?;
        }
        tx.execute_batch(include_str!("study/knowledge/schema.sql"))?;
        tx.commit()?;
        Ok(())
    }
}

mod notes;

fn current_time() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn bounded(value: &str, limit: usize, label: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        value.len() <= limit && !value.contains('\0'),
        "{label} is too long or contains a null character"
    );
    Ok(())
}
mod annotations;
pub use annotations::{AnnotationRegion, NoteMark, NoteMarks};
mod links;
mod markdown;
mod practice;
mod schedule;
mod search;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DueQuestion {
    pub id: String,
    pub question: String,
    pub version: i64,
    pub due_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptDraft {
    pub answer: String,
    pub used_hint: bool,
}

pub(crate) mod portable;
#[cfg(test)]
mod tests;

pub mod knowledge;
