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

impl Store {
    pub(crate) fn initialize_reader_positions(&self) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let old: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('reader_positions') WHERE name='project_id')
             AND NOT EXISTS(SELECT 1 FROM pragma_table_info('reader_positions') WHERE name='scope')", [], |r| r.get(0)
        )?;
        if old {
            tx.execute_batch("ALTER TABLE reader_positions RENAME TO legacy_reader_positions;")?;
        }
        tx.execute_batch("CREATE TABLE IF NOT EXISTS reader_positions(
            scope TEXT NOT NULL,project_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,source_id TEXT NOT NULL,page INTEGER NOT NULL,locator TEXT NOT NULL,viewed INTEGER NOT NULL,
            PRIMARY KEY(scope,kind,source_id),CHECK(scope=coalesce(project_id,'')),CHECK(project_id IS NOT NULL OR kind='wiki')
        );")?;
        if old {
            tx.execute_batch("INSERT INTO reader_positions SELECT project_id,project_id,kind,source_id,page,locator,viewed
                FROM legacy_reader_positions; DROP TABLE legacy_reader_positions;")?;
        }
        tx.commit()?;
        Ok(())
    }
    fn validate_reader_source(&self, project: &str, kind: &str, source: &str) -> Result<()> {
        if !project.is_empty() {
            self.ensure_active_project(project)?;
        }
        ensure!(
            !project.is_empty() || kind == "wiki",
            "Choose a project to open a file"
        );
        ensure!(
            matches!(kind, "file" | "wiki") && !source.is_empty() && source.len() <= 8192,
            "Unknown reader source"
        );
        if kind == "file" {
            ensure!(
                self.project_file(source)?.folder_id == project,
                "File belongs to another project"
            );
        }
        Ok(())
    }
    pub fn reader_position(
        &self,
        project: &str,
        kind: &str,
        source: &str,
    ) -> Result<Option<(u32, String)>> {
        use rusqlite::OptionalExtension;
        self.validate_reader_source(project, kind, source)?;
        Ok(self.conn.query_row("SELECT page,locator FROM reader_positions WHERE scope=?1 AND kind=?2 AND source_id=?3",
          params![project,kind,source], |r|Ok((r.get(0)?,r.get(1)?))).optional()?)
    }
    pub fn save_reader_position(
        &self,
        project: &str,
        kind: &str,
        source: &str,
        page: u32,
        locator: &str,
    ) -> Result<()> {
        self.validate_reader_source(project, kind, source)?;
        ensure!(
            (1..=4096).contains(&page) && locator.len() <= 2048,
            "Unknown reader position"
        );
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO reader_positions(scope,project_id,kind,source_id,page,locator,viewed) VALUES(?1,nullif(?1,''),?2,?3,?4,?5,unixepoch('subsec')*1000)
            ON CONFLICT(scope,kind,source_id) DO UPDATE SET page=excluded.page,locator=excluded.locator,viewed=excluded.viewed",params![project,kind,source,page,locator])?;
        tx.execute("DELETE FROM reader_positions WHERE rowid IN (SELECT rowid FROM reader_positions WHERE scope=?1 ORDER BY viewed DESC,rowid DESC LIMIT -1 OFFSET 200)",[project])?;
        tx.commit()?;
        Ok(())
    }
}
