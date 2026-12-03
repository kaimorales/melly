//! A bounded, indexed lookup for an open reader surface. Coordinates come from saved passages.
use super::{SourceKind, bounded};
use crate::storage::Store;
use anyhow::{Result, ensure};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AnnotationRegion {
    Article,
    Page { page: u32 },
    Lines { first: u32, last: u32 },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMark {
    pub note_id: String,
    pub label: String,
    pub locator: String,
    pub quote: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMarks {
    pub items: Vec<NoteMark>,
    pub next: Option<u32>,
}

impl Store {
    pub fn study_annotations(
        &self,
        project: &str,
        kind: SourceKind,
        source_id: &str,
        region: AnnotationRegion,
        offset: u32,
    ) -> Result<NoteMarks> {
        self.ensure_active_project(project)?;
        bounded(source_id, 4096, "Source identifier")?;
        ensure!(!source_id.is_empty(), "Choose a source");
        if kind == SourceKind::File {
            ensure!(
                self.project_file(source_id)?.folder_id == project,
                "File belongs to another project"
            );
        }
        let (exact, first, last) = match (kind, region) {
            (SourceKind::Wiki, AnnotationRegion::Article) => (None, None, None),
            (SourceKind::File, AnnotationRegion::Page { page }) if page > 0 => {
                (Some(format!("page:{page}")), None, None)
            }
            (SourceKind::File, AnnotationRegion::Lines { first, last })
                if first > 0 && last >= first =>
            {
                (None, Some(first), Some(last))
            }
            _ => anyhow::bail!("Invalid source region"),
        };
        let mut st = self.conn.prepare(
            "WITH marks AS (
            SELECT n.id, n.body, n.question, n.updated_at, n.locator, n.source_quote AS quote
              FROM study_notes n WHERE n.project_id=?1 AND n.source_kind=?2 AND n.source_id=?3
            UNION ALL
            SELECT n.id, n.body, n.question, n.updated_at, l.locator, l.quote
              FROM study_links l JOIN study_notes n ON n.id=l.note_id
              WHERE l.kind=?2 AND l.source_id=?3 AND n.project_id=?1)
            SELECT id,substr(coalesce(nullif(body,''),question),1,160),locator,quote FROM marks
            WHERE (?4 IS NULL OR locator=?4) AND (?5 IS NULL OR
              (locator GLOB 'lines:[0-9]*-[0-9]*'
               AND cast(substr(locator,7,instr(locator,'-')-7) AS INTEGER)<=?6
               AND cast(substr(locator,instr(locator,'-')+1) AS INTEGER)>=?5))
            ORDER BY updated_at DESC,id,locator,quote LIMIT 21 OFFSET ?7",
        )?;
        let mut items = st
            .query_map(
                params![
                    project,
                    kind.as_str(),
                    source_id,
                    exact,
                    first,
                    last,
                    offset
                ],
                |r| {
                    Ok(NoteMark {
                        note_id: r.get(0)?,
                        label: r.get(1)?,
                        locator: r.get(2)?,
                        quote: r.get(3)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = if items.len() > 20 {
            items.pop();
            offset.checked_add(20)
        } else {
            None
        };
        Ok(NoteMarks { items, next })
    }
}
