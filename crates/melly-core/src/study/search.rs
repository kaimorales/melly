use super::{notes::summary, *};
use crate::{
    models::Source,
    storage::{Store, fts_query},
};
use anyhow::{Context, Result};
use rusqlite::params;

pub(super) const PREVIEW: &str = "n.id,substr(n.body,1,320),n.question,coalesce(n.source_title,'Project note'),n.updated_at,n.due_at,n.version";

impl Store {
    pub fn study_notes(
        &self,
        project_id: &str,
        query: &str,
        before: Option<&NoteCursor>,
    ) -> Result<NotePage> {
        self.ensure_active_project(project_id)?;
        bounded(query, 1024, "Search terms")?;
        let terms = fts_query(query);
        let filter = if terms.is_empty() {
            "?2=''"
        } else {
            "n.rowid IN (SELECT rowid FROM study_notes_fts WHERE study_notes_fts MATCH ?2)"
        };
        let sql = format!(
            "SELECT {PREVIEW} FROM study_notes n WHERE n.project_id=?1 AND {filter}
            AND (n.updated_at,n.id)<(?3,?4) ORDER BY n.updated_at DESC,n.id DESC LIMIT 41"
        );
        let mut rows = self
            .conn
            .prepare(&sql)?
            .query_map(
                params![
                    project_id,
                    terms,
                    before.map_or(i64::MAX, |c| c.updated_at),
                    before.map_or("", |c| c.id.as_str())
                ],
                summary,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = if rows.len() > 40 {
            rows.pop();
            rows.last().map(|n| NoteCursor {
                updated_at: n.updated_at,
                id: n.id.clone(),
            })
        } else {
            None
        };
        Ok(NotePage { items: rows, next })
    }

    pub fn study_references(&self, chat_id: &str, query: &str) -> Result<Vec<Source>> {
        let project_id = self
            .chat(chat_id)?
            .folder_id
            .context("This chat has no project")?;
        self.ensure_active_project(&project_id)?;
        let terms = fts_query(query);
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let mut st=self.conn.prepare("SELECT n.id,n.source_title,n.question,n.body,coalesce(n.source_quote,'')
            FROM study_notes_fts JOIN study_notes n ON n.rowid=study_notes_fts.rowid
            WHERE study_notes_fts MATCH ?1 AND n.project_id=?2 ORDER BY bm25(study_notes_fts,3,3,1,1) LIMIT 5")?;
        Ok(st
            .query_map(params![terms, project_id], |r| {
                let question: String = r.get(2)?;
                let body: String = r.get(3)?;
                let quote: String = r.get(4)?;
                Ok(Source {
                    id: r.get(0)?,
                    kind: "study".into(),
                    title: r
                        .get::<_, Option<String>>(1)?
                        .map_or_else(|| "Project note".into(), |title| format!("Note on {title}")),
                    snippet: [question, body, quote]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n")
                        .chars()
                        .take(1200)
                        .collect(),
                    ..Source::default()
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}
