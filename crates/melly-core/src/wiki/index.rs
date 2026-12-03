use super::{Progress, archive, article, cluster::Cluster};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, params};
use std::path::Path;
use tokio_util::sync::CancellationToken;
use zim::{Namespace, Target, Zim};

pub(super) fn cancelled(token: &CancellationToken) -> Result<()> {
    ensure!(!token.is_cancelled(), "Pack operation cancelled");
    Ok(())
}

pub(super) fn titles(
    zim: &Zim,
    path: &Path,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64> {
    let mut conn = Connection::open(path)?;
    conn.execute_batch("
        PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=FILE;
        CREATE TABLE pages(id INTEGER PRIMARY KEY, path TEXT NOT NULL, title TEXT NOT NULL, cluster INTEGER NOT NULL, blob INTEGER NOT NULL);
        CREATE TABLE sections(id INTEGER PRIMARY KEY, page INTEGER NOT NULL, anchor TEXT NOT NULL);
        CREATE VIRTUAL TABLE content USING fts5(title,heading,body,content='',tokenize='unicode61 remove_diacritics 2');")?;
    let tx = conn.transaction()?;
    let mut pages = 0;
    {
        let mut add = tx.prepare("INSERT INTO pages VALUES (?,?,?,?,?)")?;
        for (i, entry) in zim.iterate_by_urls().enumerate() {
            if i % 1024 == 0 {
                cancelled(token)?;
                progress("titles", i as u64, u64::from(zim.header.article_count));
            }
            let e = entry?;
            if matches!(e.namespace, Namespace::UserContent | Namespace::Articles)
                && archive::html(&e)
                && let Some(Target::Cluster(cluster, blob)) = e.target
            {
                add.execute(params![
                    i as i64,
                    &e.url,
                    archive::page_title(&e),
                    cluster,
                    blob
                ])?;
                pages += 1;
            }
        }
    }
    ensure!(pages > 0, "This archive contains no readable HTML articles");
    tx.execute_batch("CREATE INDEX pages_cluster ON pages(cluster,blob,id);
        CREATE INDEX pages_title ON pages(title COLLATE NOCASE);
        CREATE TABLE index_state (id INTEGER PRIMARY KEY, processed INTEGER NOT NULL, cluster INTEGER NOT NULL, blob INTEGER NOT NULL, page INTEGER NOT NULL, ready INTEGER NOT NULL);
        INSERT INTO index_state VALUES(1,0,-1,-1,-1,0);")?;
    tx.commit()?;
    Ok(pages)
}

fn has_state(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='index_state')",
        [],
        |r| r.get(0),
    )
}
pub(super) fn status(db: &Path) -> Result<(u64, bool)> {
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !has_state(&conn)? {
        return Ok((0, true)); // Archives from the first index format were published only after completion.
    }
    Ok(conn.query_row(
        "SELECT processed,ready FROM index_state WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

pub(super) fn index_sections(
    zim: &Zim,
    db: &Path,
    pages: u64,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<()> {
    let mut conn = Connection::open(db)?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;",
    )?;
    let (mut completed, mut cursor, ready): (u64, (i64, i64, i64), bool) = conn.query_row(
        "SELECT processed,cluster,blob,page,ready FROM index_state WHERE id=1",
        [],
        |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?), r.get(4)?)),
    )?;
    if ready {
        return Ok(());
    }
    let mut cache = None;
    loop {
        cancelled(token)?;
        progress("indexing", completed, pages);
        let tx = conn.transaction()?;
        let mut batch = 0;
        {
            let mut query=tx.prepare("SELECT id,path,title,cluster,blob FROM pages WHERE (cluster,blob,id)>(?1,?2,?3) ORDER BY cluster,blob,id LIMIT 96")?;
            let mut rows = query.query(params![cursor.0, cursor.1, cursor.2])?;
            let mut save_section = tx.prepare("INSERT INTO sections(page,anchor) VALUES (?,?)")?;
            let mut save_terms =
                tx.prepare("INSERT INTO content(rowid,title,heading,body) VALUES(?,?,?,?)")?;
            while let Some(row) = rows.next()? {
                cancelled(token)?;
                let id: i64 = row.get(0)?;
                let key: String = row.get(1)?;
                let title: String = row.get(2)?;
                let group: u32 = row.get(3)?;
                let blob: u32 = row.get(4)?;
                if cache.as_ref().is_none_or(|(n, _)| *n != group) {
                    cache = Some((group, Cluster::open(zim, group)?));
                }
                let bytes = cache
                    .as_ref()
                    .context("Missing archive cluster")?
                    .1
                    .blob(blob)?;
                if bytes.len() > article::MAX_HTML {
                    save_section.execute(params![id, "lead"])?;
                    save_terms.execute(params![tx.last_insert_rowid(), title, "", ""])?;
                } else {
                    let article = article::extract("", &key, &title, bytes)?;
                    for section in article.sections {
                        save_section.execute(params![id, section.id])?;
                        save_terms.execute(params![
                            tx.last_insert_rowid(),
                            title,
                            section.heading,
                            section.paragraphs.join(" ")
                        ])?;
                    }
                }
                cursor = (i64::from(group), i64::from(blob), id);
                batch += 1;
            }
        }
        completed += batch;
        let done = completed >= pages || batch == 0;
        tx.execute(
            "UPDATE index_state SET processed=?,cluster=?,blob=?,page=?,ready=? WHERE id=1",
            params![completed, cursor.0, cursor.1, cursor.2, done],
        )?;
        cancelled(token)?;
        tx.commit()?;
        if done {
            break;
        }
    }
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    progress("indexing", completed, pages);
    Ok(())
}

pub(super) struct Match {
    pub path: String,
    pub title: String,
    pub anchor: String,
    pub score: f64,
}
pub(super) fn tokens(query: &str) -> Vec<String> {
    let terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .take(40)
        .map(str::to_lowercase)
        .collect();
    let mut selected = Vec::new();
    for term in &terms {
        if !matches!(
            term.as_str(),
            "the"
                | "a"
                | "an"
                | "it"
                | "to"
                | "on"
                | "this"
                | "what"
                | "how"
                | "why"
                | "do"
                | "does"
                | "i"
                | "my"
                | "can"
                | "could"
                | "would"
                | "you"
                | "is"
                | "was"
                | "are"
                | "were"
                | "of"
                | "in"
                | "and"
                | "with"
                | "for"
                | "me"
                | "did"
                | "from"
                | "that"
                | "explain"
                | "about"
        ) && !selected.contains(term)
        {
            selected.push(term.clone());
        }
    }
    if selected.is_empty() {
        selected = terms;
    }
    selected.truncate(16);
    selected
}

pub(super) fn matches(db: &Path, query: &str, limit: usize) -> Result<Vec<Match>> {
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if query.trim().is_empty() {
        let mut stmt =
            conn.prepare("SELECT path,title FROM pages ORDER BY title COLLATE NOCASE LIMIT ?")?;
        let rows = stmt.query_map([limit], |row| {
            Ok(Match {
                path: row.get(0)?,
                title: row.get(1)?,
                anchor: "lead".into(),
                score: 0.0,
            })
        })?;
        return Ok(rows.collect::<rusqlite::Result<_>>()?);
    }
    let exact = query.trim().replace('_', " ");
    let mut by_title =
        conn.prepare("SELECT path,title FROM pages WHERE title=? COLLATE NOCASE LIMIT 1")?;
    let mut exact_match = by_title
        .query_map([&exact], |row| {
            Ok(Match {
                path: row.get(0)?,
                title: row.get(1)?,
                anchor: "lead".into(),
                score: f64::NEG_INFINITY,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if has_state(&conn)?
        && !conn.query_row("SELECT ready FROM index_state WHERE id=1", [], |r| {
            r.get::<_, bool>(0)
        })?
    {
        let escaped = exact
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_")
            + "%";
        let mut prefix=conn.prepare("SELECT path,title FROM pages WHERE title LIKE ? ESCAPE '!' ORDER BY title COLLATE NOCASE LIMIT ?")?;
        for row in prefix.query_map(params![escaped, limit], |r| {
            Ok(Match {
                path: r.get(0)?,
                title: r.get(1)?,
                anchor: "lead".into(),
                score: -0.5,
            })
        })? {
            exact_match.push(row?);
        }
    }
    let words = tokens(query);
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let expr = words
        .iter()
        .map(|t| format!("\"{t}\"*"))
        .collect::<Vec<_>>()
        .join(" OR ");
    let mut stmt=conn.prepare("SELECT p.path,p.title,s.anchor,rank FROM content JOIN sections s ON s.id=content.rowid JOIN pages p ON p.id=s.page WHERE content MATCH ? AND rank MATCH 'bm25(6.0,3.0,1.0)' ORDER BY rank LIMIT ?")?;
    let rows = stmt.query_map(params![expr, limit], |row| {
        Ok(Match {
            path: row.get(0)?,
            title: row.get(1)?,
            anchor: row.get(2)?,
            score: row.get(3)?,
        })
    })?;
    for hit in rows {
        let mut hit = hit?;
        if [
            "Category:",
            "Template:",
            "File:",
            "Portal:",
            "Wikipedia:",
            "Help:",
        ]
        .iter()
        .any(|prefix| hit.title.starts_with(prefix))
        {
            hit.score *= 0.35;
        }
        exact_match.push(hit);
    }
    Ok(exact_match)
}
