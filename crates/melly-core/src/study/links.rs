use super::{
    notes::{check_source, summary},
    search::PREVIEW,
    *,
};
use crate::storage::{Store, fts_query};
use anyhow::{Result, ensure};
use rusqlite::params;

impl Store {
    pub fn study_suggestions(
        &self,
        project_id: &str,
        note_id: &str,
        query: &str,
    ) -> Result<Vec<StudySource>> {
        let note = self.study_note(project_id, note_id)?;
        bounded(query, 1024, "Search terms")?;
        let terms = if query.trim().is_empty() {
            fts_query(&format!(
                "{} {} {} {}",
                note.summary.body,
                note.summary.question,
                note.source.as_ref().map_or("", |s| &s.title),
                note.source.as_ref().map_or("", |s| &s.quote)
            ))
        } else {
            fts_query(query)
        };
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let mut st=self.conn.prepare("SELECT f.id,f.name,c.page,c.first_line,c.last_line,c.content
            FROM project_chunks_fts JOIN project_chunks c ON c.rowid=project_chunks_fts.rowid JOIN project_files f ON f.id=c.file_id
            WHERE project_chunks_fts MATCH ?1 AND f.folder_id=?2
            ORDER BY bm25(project_chunks_fts),f.id,c.first_line LIMIT 32")?;
        let mut found = Vec::new();
        for row in st.query_map(params![terms, project_id], |r| {
            let page: Option<u32> = r.get(2)?;
            let first: u32 = r.get(3)?;
            let last: u32 = r.get(4)?;
            Ok(StudySource {
                kind: SourceKind::File,
                id: r.get(0)?,
                title: r.get(1)?,
                locator: page
                    .map_or_else(|| format!("lines:{first}-{last}"), |n| format!("page:{n}")),
                quote: r.get::<_, String>(5)?.trim().chars().take(1200).collect(),
            })
        })? {
            let s = row?;
            if !note.source.as_ref().is_some_and(|origin| {
                origin.kind == s.kind && origin.id == s.id && origin.locator == s.locator
            }) && !note.links.contains(&s)
                && !found.contains(&s)
            {
                found.push(s);
                if found.len() == 5 {
                    break;
                }
            }
        }
        Ok(found)
    }

    pub fn study_link(&self, project_id: &str, note_id: &str, target: &StudySource) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let note = self.study_note(project_id, note_id)?;
        ensure!(
            note.source.as_ref() != Some(target),
            "This is the note’s original source"
        );
        if note.links.contains(target) {
            return Ok(());
        }
        ensure!(note.links.len() < 64, "A note can link to 64 passages");
        check_source(self, project_id, target)?;
        tx.execute("INSERT INTO study_links(note_id,kind,source_id,locator,title,quote) VALUES(?1,?2,?3,?4,?5,?6)
            ON CONFLICT(note_id,kind,source_id,locator,quote) DO NOTHING",params![note_id,target.kind.as_str(),target.id,target.locator,target.title,target.quote])?;
        tx.commit()?;
        Ok(())
    }

    pub fn study_unlink(
        &self,
        project_id: &str,
        note_id: &str,
        target: &StudySource,
    ) -> Result<()> {
        self.study_note(project_id, note_id)?;
        self.conn.execute("DELETE FROM study_links WHERE note_id=?1 AND kind=?2 AND source_id=?3 AND locator=?4 AND quote=?5",
            params![note_id,target.kind.as_str(),target.id,target.locator,target.quote])?;
        Ok(())
    }

    pub fn study_backlinks(
        &self,
        project_id: &str,
        source: &StudySource,
    ) -> Result<Vec<NoteSummary>> {
        self.ensure_active_project(project_id)?;
        let query=format!("SELECT {PREVIEW} FROM study_notes n WHERE n.project_id=?1 AND
            ((n.source_kind=?2 AND n.source_id=?3 AND n.locator=?4 AND (?5='' OR instr(n.source_quote,?5)>0 OR instr(?5,n.source_quote)>0))
             OR EXISTS (SELECT 1 FROM study_links l WHERE l.note_id=n.id AND l.kind=?2 AND l.source_id=?3 AND l.locator=?4 AND (?5='' OR instr(l.quote,?5)>0 OR instr(?5,l.quote)>0)))
            ORDER BY n.updated_at DESC,n.id DESC LIMIT 40");
        Ok(self
            .conn
            .prepare(&query)?
            .query_map(
                params![
                    project_id,
                    source.kind.as_str(),
                    source.id,
                    source.locator,
                    source.quote.trim()
                ],
                summary,
            )?
            .collect::<rusqlite::Result<_>>()?)
    }
}
