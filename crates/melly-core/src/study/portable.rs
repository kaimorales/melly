//! Preserve authored learning material independently of the current archive or Finder folder.
use super::{
    notes::{origin, source, validate_snapshot},
    practice::{read_draft, read_review},
    *,
};
use crate::{projects::valid_id, storage::Store};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::{HashMap, HashSet};

const MAX_NOTES: usize = 5_000;
const MAX_ATTEMPTS: usize = 50_000;
const MAX_TIMESTAMP: i64 = 4_102_444_800_000;
const DAY: i64 = 86_400_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BackupNote {
    pub id: String,
    pub project_id: String,
    source: Option<StudySource>,
    body: String,
    question: String,
    created_at: i64,
    updated_at: i64,
    due_at: Option<i64>,
    interval_ms: i64,
    links: Vec<StudySource>,
    attempts: Vec<Review>,
    draft: Option<AttemptDraft>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    memory: Option<schedule::Memory>,
}

pub(crate) fn validate(
    notes: &[BackupNote],
    folders: &HashSet<String>,
    files: &HashMap<&str, &str>,
) -> Result<usize> {
    ensure!(notes.len() <= MAX_NOTES, "Backup has too many study notes");
    let mut ids = HashSet::new();
    let mut bytes = 0usize;
    let mut attempts = 0usize;
    for n in notes {
        valid_id(&n.id)?;
        ensure!(
            ids.insert(&n.id) && folders.contains(&n.project_id),
            "Invalid note owner or duplicate note"
        );
        bounded(&n.body, 16384, "Note")?;
        bounded(&n.question, 2048, "Review question")?;
        ensure!(
            !n.body.trim().is_empty() || !n.question.trim().is_empty(),
            "Empty backup note"
        );
        ensure!(
            (0..=MAX_TIMESTAMP).contains(&n.created_at)
                && (n.created_at..=MAX_TIMESTAMP).contains(&n.updated_at)
                && (0..=365 * DAY).contains(&n.interval_ms)
                && n.due_at
                    .is_none_or(|v| (0..=MAX_TIMESTAMP + 365 * DAY).contains(&v))
                && (n.question.is_empty() == n.due_at.is_none()),
            "Invalid note schedule in backup"
        );
        ensure!(n.links.len() <= 64, "Too many study connections in backup");
        for s in n.source.iter().chain(n.links.iter()) {
            validate_snapshot(s)?;
            if s.kind == SourceKind::File {
                valid_id(&s.id)?;
                ensure!(
                    files
                        .get(s.id.as_str())
                        .is_none_or(|owner| *owner == n.project_id),
                    "Note contains a file from another project"
                );
            }
        }
        attempts += n.attempts.len();
        ensure!(
            attempts <= MAX_ATTEMPTS,
            "Backup has too many practice attempts"
        );
        for r in &n.attempts {
            valid_id(&r.id)?;
            if let Some(c) = &r.context {
                c.validate()?;
                ensure!(
                    c.id == r.id && c.first_answer.is_some(),
                    "Invalid first answer in review"
                );
            }
            ensure!(ids.insert(&r.id), "Duplicate review identifier");
            bounded(&r.question, 2048, "Review question")?;
            bounded(&r.answer, 16384, "Answer")?;
            ensure!(
                !r.answer.trim().is_empty()
                    && !r.question.trim().is_empty()
                    && (0..=MAX_TIMESTAMP).contains(&r.reviewed_at)
                    && (r.reviewed_at..=r.reviewed_at + 365 * DAY).contains(&r.next_due_at),
                "Invalid review in backup"
            );
        }
        if let Some(memory) = n.memory {
            memory.validate()?;
        }
        if let Some(d) = &n.draft {
            bounded(&d.answer, 16384, "Answer draft")?;
            if let Some(c) = &d.context {
                c.validate()?;
                ensure!(ids.insert(&c.id), "Duplicate draft identifier");
            }
            ensure!(!n.question.is_empty(), "Draft has no question");
        }
        bytes += serde_json::to_vec(n)?.len();
    }
    Ok(bytes)
}

impl Store {
    pub(crate) fn backup_study(
        &self,
        project: Option<&str>,
        remaining: usize,
    ) -> Result<Vec<BackupNote>> {
        let mut stmt = self.conn.prepare(
            "SELECT id,project_id,source_kind,source_id,locator,source_title,source_quote,
            body,question,created_at,updated_at,due_at,interval_ms
            FROM study_notes WHERE (?1 IS NULL OR project_id=?1) ORDER BY project_id,id LIMIT 5001",
        )?;
        let mut result = Vec::new();
        let mut bytes = 0usize;
        let mut count = 0usize;
        for row in stmt.query_map([project], |r| {
            Ok(BackupNote {
                id: r.get(0)?,
                project_id: r.get(1)?,
                source: origin(r, 2)?,
                body: r.get(7)?,
                question: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
                due_at: r.get(11)?,
                interval_ms: r.get(12)?,
                links: vec![],
                attempts: vec![],
                draft: None,
                memory: None,
            })
        })? {
            ensure!(
                result.len() < MAX_NOTES,
                "Export a smaller set of study notes"
            );
            let mut note = row?;
            note.memory = schedule::Memory::read(&self.conn, &note.id)?;
            note.links=self.conn.prepare("SELECT kind,source_id,locator,title,quote FROM study_links WHERE note_id=?1 ORDER BY rowid")?
                .query_map([&note.id],|r|source(r,0))?.collect::<rusqlite::Result<_>>()?;
            note.draft=self.conn.query_row("SELECT answer,used_hint,context FROM study_attempt_drafts WHERE note_id=?1 AND question=?2",
              [&note.id,&note.question],read_draft).optional()?;
            bytes += serde_json::to_vec(&note)?.len();
            ensure!(
                bytes <= remaining,
                "Export a smaller project: study data exceeds the backup limit"
            );
            let mut history=self.conn.prepare("SELECT id,question,answer,rating,used_hint,reviewed_at,next_due_at,context FROM study_attempts WHERE note_id=?1 ORDER BY reviewed_at,rowid")?;
            for r in history.query_map([&note.id], read_review)? {
                let attempt = r?;
                count += 1;
                bytes += serde_json::to_vec(&attempt)?.len() + 1;
                ensure!(
                    count <= MAX_ATTEMPTS && bytes <= remaining,
                    "Export a smaller project: practice history exceeds the backup limit"
                );
                note.attempts.push(attempt);
            }
            result.push(note);
        }
        Ok(result)
    }
}

pub(crate) fn restore_study(
    tx: &Transaction<'_>,
    notes: &[BackupNote],
    map: &HashMap<String, String>,
    files: &HashMap<&str, &str>,
    missing: &mut HashMap<(String, String), String>,
    attempts: &HashMap<String, String>,
) -> Result<()> {
    for n in notes {
        let p = &map[&n.project_id];
        let id = &map[&n.id];
        let mut file_identity = |s: &StudySource| {
            if s.kind == SourceKind::Wiki {
                return s.id.clone();
            }
            if files.get(s.id.as_str()) == Some(&n.project_id.as_str()) {
                return map[&s.id].clone();
            }
            // An excluded linked file (or a removed original) must never resolve into the live source project.
            missing
                .entry((n.project_id.clone(), s.id.clone()))
                .or_insert_with(|| uuid::Uuid::new_v4().to_string())
                .clone()
        };
        let s = n.source.as_ref();
        tx.execute("INSERT INTO study_notes(id,project_id,source_kind,source_id,locator,source_title,source_quote,body,question,created_at,updated_at,due_at,interval_ms)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
          params![id,p,s.map(|s|s.kind.as_str()),s.map(&mut file_identity),s.map(|s|&s.locator),s.map(|s|&s.title),s.map(|s|&s.quote),n.body,n.question,n.created_at,n.updated_at,n.due_at,n.interval_ms])?;
        if let Some(memory) = n.memory {
            memory.write(tx, id)?;
        }
        for s in &n.links {
            tx.execute("INSERT INTO study_links(note_id,kind,source_id,locator,title,quote) VALUES(?1,?2,?3,?4,?5,?6)",
                params![id,s.kind.as_str(),file_identity(s),s.locator,s.title,s.quote])?;
        }
        for r in &n.attempts {
            let attempt_id = attempts[&r.id].clone();
            let ctx = r
                .context
                .clone()
                .map(|mut c| {
                    c.id = attempt_id.clone();
                    serde_json::to_string(&c)
                })
                .transpose()?;
            tx.execute("INSERT INTO study_attempts(id,note_id,question,answer,rating,used_hint,reviewed_at,next_due_at,context) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![attempt_id,id,r.question,r.answer,r.rating.key(),r.used_hint,r.reviewed_at,r.next_due_at,ctx])?;
        }
        if let Some(d) = &n.draft {
            let ctx = d
                .context
                .clone()
                .map(|mut c| {
                    c.id = attempts[&c.id].clone();
                    serde_json::to_string(&c)
                })
                .transpose()?;
            tx.execute("INSERT INTO study_attempt_drafts(note_id,question,answer,used_hint,context) VALUES(?1,?2,?3,?4,?5)",
                params![id,n.question,d.answer,d.used_hint,ctx])?;
        }
    }
    Ok(())
}

impl BackupNote {
    pub(crate) fn attempt_ids(&self) -> impl Iterator<Item = &str> {
        self.attempts.iter().map(|r| r.id.as_str()).chain(
            self.draft
                .iter()
                .filter_map(|d| d.context.as_ref().map(|c| c.id.as_str())),
        )
    }
}
