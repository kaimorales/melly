//! Small, project-scoped list of documents the learner actually opened.
use crate::{
    learning::{ReadingKind, ReadingLocation},
    storage::Store,
};
use anyhow::{Result, ensure};
use rusqlite::params;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentReading {
    #[serde(flatten)]
    location: ReadingLocation,
    title: String,
    page: Option<u32>,
}

impl Store {
    pub(crate) fn initialize_reading_history(&self) -> Result<()> {
        self.conn.execute_batch("CREATE TABLE IF NOT EXISTS reading_history (
            scope TEXT NOT NULL, project TEXT REFERENCES folders(id) ON DELETE CASCADE,
            kind TEXT NOT NULL, doc TEXT NOT NULL, locator TEXT NOT NULL, title TEXT NOT NULL,
            sequence INTEGER NOT NULL, PRIMARY KEY(scope,kind,doc), CHECK(scope=coalesce(project,''))
        ); CREATE INDEX IF NOT EXISTS reading_history_sequence ON reading_history(scope,sequence DESC);")?;
        Ok(())
    }
    pub fn remember_reading(
        &self,
        project: Option<&str>,
        location: &ReadingLocation,
        title: &str,
    ) -> Result<()> {
        if let Some(project) = project {
            self.ensure_active_project(project)?;
        }
        ensure!(
            !location.id.trim().is_empty()
                && location.id.len() <= 4096
                && location.locator.len() <= 1024
                && !title.trim().is_empty()
                && title.len() <= 1024,
            "Invalid reading position"
        );
        let kind = match location.kind {
            ReadingKind::Wiki => "wiki",
            ReadingKind::File => {
                let file = self.project_file(&location.id)?;
                ensure!(
                    Some(file.folder_id.as_str()) == project,
                    "This file belongs to another project"
                );
                "file"
            }
        };
        let scope = project.unwrap_or("");
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO reading_history(scope,project,kind,doc,locator,title,sequence)
            VALUES(?1,?2,?3,?4,?5,?6,(SELECT coalesce(max(sequence),0)+1 FROM reading_history WHERE scope=?1))
            ON CONFLICT(scope,kind,doc) DO UPDATE SET locator=excluded.locator,title=excluded.title,sequence=excluded.sequence",
            params![scope,project,kind,location.id,location.locator,title])?;
        tx.execute("DELETE FROM reading_history WHERE rowid IN (SELECT rowid FROM reading_history WHERE scope=?1 ORDER BY sequence DESC LIMIT -1 OFFSET 12)",[scope])?;
        tx.commit()?;
        Ok(())
    }
    pub fn recent_reading(&self, project: Option<&str>) -> Result<Vec<RecentReading>> {
        if let Some(project) = project {
            self.ensure_active_project(project)?;
        }
        let mut q=self.conn.prepare("SELECT h.kind,h.doc,coalesce(p.locator,h.locator),h.title,p.page
            FROM reading_history h LEFT JOIN reader_positions p ON p.scope=h.scope AND p.kind=h.kind AND p.source_id=h.doc
            WHERE h.scope=?1 AND (h.kind!='file' OR EXISTS(SELECT 1 FROM project_files WHERE id=h.doc AND folder_id=h.project))
            ORDER BY h.sequence DESC LIMIT 12")?;
        Ok(q.query_map([project.unwrap_or("")], |r| {
            let kind: String = r.get(0)?;
            Ok(RecentReading {
                location: ReadingLocation {
                    kind: if kind == "wiki" {
                        ReadingKind::Wiki
                    } else {
                        ReadingKind::File
                    },
                    id: r.get(1)?,
                    locator: r.get(2)?,
                },
                title: r.get(3)?,
                page: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
    }
}
