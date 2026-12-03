//! Ordered source text retained from the native PDF/OCR importer.
use crate::{projects::FilePassage, storage::Store};
use anyhow::{Result, ensure};
use rusqlite::params;

impl Store {
    pub fn reader_passages(&self, project_id: &str, file_id: &str) -> Result<Vec<FilePassage>> {
        self.ensure_active_project(project_id)?;
        ensure!(
            self.project_file(file_id)?.folder_id == project_id,
            "File belongs to another project"
        );
        let mut statement = self.conn.prepare(
            "SELECT page,first_line,last_line,content FROM project_chunks WHERE file_id=?1 ORDER BY rowid",
        )?;
        Ok(statement
            .query_map(params![file_id], |row| {
                Ok(FilePassage {
                    page: row.get(0)?,
                    first_line: row.get(1)?,
                    last_line: row.get(2)?,
                    text: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}
