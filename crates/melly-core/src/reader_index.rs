//! Ordered source text retained from the native PDF/OCR importer.
use crate::{projects::FilePassage, storage::Store};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};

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
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS reader_chats(
            scope TEXT NOT NULL, kind TEXT NOT NULL, source_id TEXT NOT NULL,
            chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
            PRIMARY KEY(scope,kind,source_id)
        );
        CREATE TABLE IF NOT EXISTS reader_practice_drafts(
            project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
            passage TEXT NOT NULL, draft TEXT NOT NULL, updated INTEGER NOT NULL,
            PRIMARY KEY(project_id,passage)
        );
        CREATE TRIGGER IF NOT EXISTS reader_chat_moved AFTER UPDATE OF folder_id ON chats
        WHEN OLD.folder_id IS NOT NEW.folder_id BEGIN
            DELETE FROM reader_chats WHERE chat_id=NEW.id;
        END;",
        )?;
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
    /// Reading discussions resume for the same source, inside the same project only.
    pub fn reader_chat(
        &self,
        project: &str,
        kind: &str,
        source: &str,
        title: &str,
    ) -> Result<crate::models::Chat> {
        self.validate_reader_source(project, kind, source)?;
        let tx = self.conn.unchecked_transaction()?;
        let id: Option<String> = tx
            .query_row(
                "SELECT chat_id FROM reader_chats WHERE scope=?1 AND kind=?2 AND source_id=?3",
                params![project, kind, source],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = id {
            return self.chat(&id);
        }
        let folder = (!project.is_empty()).then_some(project);
        let chat = self.create_chat(folder)?;
        let title = title.trim().chars().take(84).collect::<String>();
        self.rename_chat(&chat.id, &format!("Reading · {title}"))?;
        tx.execute(
            "INSERT INTO reader_chats(scope,kind,source_id,chat_id) VALUES(?1,?2,?3,?4)",
            params![project, kind, source, chat.id],
        )?;
        tx.commit()?;
        self.chat(&chat.id)
    }
    pub fn require_reader_chat(
        &self,
        chat_id: &str,
        location: &crate::learning::ReadingLocation,
    ) -> Result<()> {
        let kind = if location.kind == crate::learning::ReadingKind::File {
            "file"
        } else {
            "wiki"
        };
        let matches:bool = self.conn.query_row("SELECT EXISTS(SELECT 1 FROM reader_chats r JOIN chats c ON c.id=r.chat_id
            WHERE r.chat_id=?1 AND r.kind=?2 AND r.source_id=?3 AND r.scope=coalesce(c.folder_id,''))",
            params![chat_id,kind,location.id],|r|r.get(0))?;
        ensure!(
            matches,
            "This reading conversation moved. Reopen the tutor before sending."
        );
        Ok(())
    }

    pub fn reader_practice_draft(
        &self,
        project: &str,
        source: crate::learning::ReadingSelection,
    ) -> Result<Option<String>> {
        let kind = if source.location.kind == crate::learning::ReadingKind::File {
            "file"
        } else {
            "wiki"
        };
        self.validate_reader_source(project, kind, &source.location.id)?;
        let key = source.into_source()?.id;
        Ok(self
            .conn
            .query_row(
                "SELECT draft FROM reader_practice_drafts WHERE project_id=?1 AND passage=?2",
                params![project, key],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn set_reader_practice_draft(
        &self,
        project: &str,
        source: crate::learning::ReadingSelection,
        draft: Option<String>,
    ) -> Result<()> {
        let kind = if source.location.kind == crate::learning::ReadingKind::File {
            "file"
        } else {
            "wiki"
        };
        self.validate_reader_source(project, kind, &source.location.id)?;
        self.ensure_active_project(project)?;
        let key = source.into_source()?.id;
        let tx = self.conn.unchecked_transaction()?;
        if let Some(draft) = draft {
            ensure!(draft.len() <= 65_536, "Practice draft is too long");
            tx.execute("INSERT INTO reader_practice_drafts VALUES(?1,?2,?3,unixepoch('subsec')*1000)
              ON CONFLICT(project_id,passage) DO UPDATE SET draft=excluded.draft,updated=excluded.updated",
              params![project,key,draft])?;
            tx.execute("DELETE FROM reader_practice_drafts WHERE rowid IN
              (SELECT rowid FROM reader_practice_drafts WHERE project_id=?1 ORDER BY updated DESC,rowid DESC LIMIT -1 OFFSET 64)",[project])?;
        } else {
            tx.execute(
                "DELETE FROM reader_practice_drafts WHERE project_id=?1 AND passage=?2",
                params![project, key],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn reader_position(
        &self,
        project: &str,
        kind: &str,
        source: &str,
    ) -> Result<Option<(u32, String)>> {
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

#[cfg(test)]
mod reader_chat_tests {
    use super::*;

    #[test]
    fn unfinished_attempts_reopen_only_for_the_exact_passage_and_project() -> Result<()> {
        use crate::learning::{ReadingKind, ReadingLocation, ReadingSelection};
        let temp = tempfile::tempdir()?;
        let db = temp.path().join("practice.sqlite");
        let store = Store::open(&db)?;
        let project = store.create_folder("Math")?;
        let other = store.create_folder("History")?;
        let mut selected = ReadingSelection {
            location: ReadingLocation {
                kind: ReadingKind::Wiki,
                id: "article".into(),
                locator: "Mechanism".into(),
            },
            title: "An article".into(),
            quote: "A synthetic claim.".into(),
        };
        store.set_reader_practice_draft(
            &project.id,
            selected.clone(),
            Some("unfinished".into()),
        )?;
        drop(store);
        let reopened = Store::open(&db)?;
        assert_eq!(
            reopened
                .reader_practice_draft(&project.id, selected.clone())?
                .as_deref(),
            Some("unfinished")
        );
        assert!(
            reopened
                .reader_practice_draft(&other.id, selected.clone())?
                .is_none()
        );
        selected.quote = "A different synthetic claim.".into();
        assert!(
            reopened
                .reader_practice_draft(&project.id, selected)?
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn resumes_only_in_the_original_source_and_scope() -> Result<()> {
        let store = Store::memory()?;
        let project = store.create_folder("Study")?;
        let get = |scope: &str| store.reader_chat(scope, "wiki", "article", "An article");
        let local = get(&project.id)?;
        assert_eq!(local.id, get(&project.id)?.id);
        let global = get("")?;
        assert_ne!(local.id, global.id);
        let location = crate::learning::ReadingLocation {
            kind: crate::learning::ReadingKind::Wiki,
            id: "article".into(),
            locator: "intro".into(),
        };
        store.require_reader_chat(&local.id, &location)?;
        store.move_chat(&local.id, None)?;
        assert!(store.require_reader_chat(&local.id, &location).is_err());
        assert_ne!(local.id, get(&project.id)?.id);
        assert_eq!(global.id, get("")?.id);
        store.delete_chat(&global.id)?;
        assert_ne!(get("")?.id, global.id);
        Ok(())
    }
}
