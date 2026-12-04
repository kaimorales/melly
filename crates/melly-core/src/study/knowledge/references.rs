use crate::{models::Source, storage::Store};
use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};

pub(crate) fn citation_id(project: &str, concept: &str) -> String {
    let digest = format!("{:x}", Sha256::digest(concept.as_bytes()));
    format!("concept:{project}:{}", &digest[..12])
}

impl Store {
    /// Only an explicitly scoped turn can request these records. The active chat supplies the owner.
    pub fn knowledge_references(&self, chat_id: &str, query: &str) -> Result<Vec<Source>> {
        let project = self
            .chat(chat_id)?
            .folder_id
            .context("Select a project for learning history")?;
        self.ensure_active_project(&project)?;
        let mut concepts = self.conn.prepare(
            "SELECT name, state FROM concepts WHERE project=?1 AND encountered=1
             ORDER BY (instr(lower(?2),lower(name))>0) DESC,
                      (state='learning') DESC, last_attempt DESC, name LIMIT 3",
        )?;
        let mut latest = self.conn.prepare(
            "SELECT json_extract(input,'$.question'), json_extract(input,'$.firstAnswer'),
                    json_extract(input,'$.usedHint'), json_extract(input,'$.basis'), date(at/1000,'unixepoch'),
                    coalesce((SELECT json_extract(change,'$.outcome') FROM concept_amendments
                       WHERE attempt=a.id AND json_type(change,'$.outcome')='text' ORDER BY rowid DESC LIMIT 1),
                    (SELECT json_extract(change,'$.proposal.outcome') FROM concept_amendments
                       WHERE attempt=a.id AND json_type(change,'$.proposal')='object' ORDER BY rowid DESC LIMIT 1),
                    json_extract(input,'$.outcome'))
               FROM concept_attempts a WHERE project=?1 AND name=?2 ORDER BY at DESC,rowid DESC LIMIT 1")?;
        let mut sources = Vec::new();
        let mut rows = concepts.query(params![project, query])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(0)?;
            let state: String = row.get(1)?;
            let attempt = latest.query_row(params![project,name], |r| {
                let prompt: String = r.get(0)?;
                let answer: String = r.get(1)?;
                let hint: bool = r.get(2)?;
                let basis: String = r.get(3)?;
                let day: String = r.get(4)?;
                let outcome: String = r.get(5)?;
                Ok(format!("Last attempt {day} ({basis}, {outcome}, {}). Question: {}. First answer: {}",
                    if hint { "used help" } else { "unaided" },
                    prompt.chars().take(160).collect::<String>(), answer.chars().take(200).collect::<String>()))
            }).optional()?;
            sources.push(Source {
                id: citation_id(&project, &name),
                kind: "concept".into(),
                title: name,
                snippet: format!(
                    "Project learning record. Status: {state}. {}",
                    attempt
                        .as_deref()
                        .unwrap_or("No assessed attempt recorded.")
                ),
                ..Default::default()
            });
        }
        Ok(sources)
    }
}
