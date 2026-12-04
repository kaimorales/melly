//! Keyset pagination over the existing title index. Browsing never decompresses articles.
use super::WikiHit;
use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TitleCursor {
    title: String,
    row: i64,
}

#[derive(Debug, Serialize)]
pub struct TitlePage {
    pub items: Vec<WikiHit>,
    pub next: Option<TitleCursor>,
}

pub(super) fn titles(
    db: &Path,
    pack_id: &str,
    after: Option<&TitleCursor>,
    limit: usize,
) -> Result<TitlePage> {
    let (title, row) = after.map_or(("", -1), |c| (c.title.as_str(), c.row));
    ensure!(title.len() <= 8192 && row >= -1, "Invalid title cursor");
    let limit = limit.clamp(1, 60);
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt = conn.prepare(
        "SELECT id, title, path FROM pages WHERE (title COLLATE NOCASE,id) > (?,?)
        ORDER BY title COLLATE NOCASE,id LIMIT ?",
    )?;
    let mut rows = stmt.query(params![title, row, limit + 1])?;
    let mut items = Vec::with_capacity(limit);
    let mut last = 0;
    let mut next = None;
    while let Some(row) = rows.next()? {
        if items.len() == limit {
            next = items.last().map(|item: &WikiHit| TitleCursor {
                title: item.title.clone(),
                row: last,
            });
            break;
        }
        last = row.get(0)?;
        items.push(WikiHit {
            pack_id: pack_id.to_owned(),
            title: row.get(1)?,
            path: row.get(2)?,
            snippet: String::new(),
        });
    }
    Ok(TitlePage { items, next })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn next_page_preserves_equal_titles_and_does_not_require_the_archive() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("titles.db");
        let connection = Connection::open(&db).unwrap();
        connection.execute_batch("CREATE TABLE pages(id INTEGER PRIMARY KEY,title TEXT,path TEXT);
            CREATE INDEX pages_title ON pages(title COLLATE NOCASE);
            INSERT INTO pages(title,path) VALUES ('Z','last'),('Ant','one'),('ANT','two'),('ant','three');").unwrap();
        let first = titles(&db, "sample", None, 2).unwrap();
        assert_eq!(first.items[0].path, "one");
        let second = titles(&db, "sample", first.next.as_ref(), 2).unwrap();
        assert_eq!(second.items[0].path, "three");
        assert_eq!(second.items[1].path, "last");
        assert!(second.next.is_none());
    }
}
