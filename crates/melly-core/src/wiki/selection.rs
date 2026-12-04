//! Build a small text-only offline Wikipedia pack from explicitly chosen pages.
mod zim;
use super::{WikiLibrary, WikiPack, article, catalog, index};
use anyhow::{Context, Result, bail, ensure};
use reqwest::header::USER_AGENT;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const API: &str = "https://en.wikipedia.org/w/api.php";
const MAX_ARTICLES: usize = 32;
const MAX_TOTAL: usize = 24 * 1024 * 1024;
const CONTACT: &str = "Melly/1.0 (https://github.com/kaimorales/melly; offline article selections)";

#[derive(Debug, Serialize, Deserialize)]
pub struct ArticleMatch {
    #[serde(rename(deserialize = "pageid"))]
    pub id: u64,
    pub title: String,
    #[serde(rename(deserialize = "wordcount"))]
    pub words: u64,
}

#[derive(Deserialize)]
struct Query {
    search: Vec<ArticleMatch>,
}
#[derive(Deserialize)]
struct SearchResult {
    query: Query,
}
#[derive(Deserialize)]
struct Parsed {
    title: String,
    pageid: u64,
    revid: u64,
    text: String,
}
#[derive(Deserialize)]
struct ParseResult {
    parse: Parsed,
}

async fn request<T: DeserializeOwned>(parameters: &[(&str, &str)], limit: usize) -> Result<T> {
    let mut response = catalog::client()?
        .get(API)
        .query(&[("format", "json"), ("formatversion", "2")])
        .query(parameters)
        .header(USER_AGENT, CONTACT)
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .context("Could not reach English Wikipedia")?
        .error_for_status()
        .context("Wikipedia could not serve this request")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= limit,
            "The Wikipedia response exceeds the size limit for this small pack"
        );
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes)
        .context("Wikipedia did not return the requested pages. Try again or change the selection.")
}

pub async fn find_articles(query: &str) -> Result<Vec<ArticleMatch>> {
    let query = query.trim();
    ensure!(
        !query.is_empty() && query.chars().count() <= 128,
        "Enter a topic or article title (up to 128 characters)"
    );
    let result: SearchResult = request(
        &[
            ("action", "query"),
            ("list", "search"),
            ("srsearch", query),
            ("srnamespace", "0"),
            ("srlimit", "15"),
            ("srprop", "wordcount"),
        ],
        256 * 1024,
    )
    .await?;
    Ok(result.query.search)
}

fn validate(name: &str, ids: &[u64]) -> Result<()> {
    ensure!(
        !name.is_empty() && name.chars().count() <= 100 && !name.chars().any(char::is_control),
        "Give the pack a name of up to 100 characters"
    );
    ensure!(
        (1..=MAX_ARTICLES).contains(&ids.len())
            && ids.iter().all(|id| *id > 0)
            && ids.iter().collect::<HashSet<_>>().len() == ids.len(),
        "Choose 1–32 different Wikipedia articles"
    );
    Ok(())
}

pub async fn save_articles(
    library: Arc<WikiLibrary>,
    id: Uuid,
    name: String,
    ids: Vec<u64>,
    token: CancellationToken,
    progress: Arc<super::ProgressCallback>,
) -> Result<WikiPack> {
    let name = name.trim().to_owned();
    validate(&name, &ids)?;
    let mut pages = Vec::with_capacity(ids.len());
    let mut total = 0;
    for (n, page_id) in ids.iter().enumerate() {
        index::cancelled(&token)?;
        progress("articles", n as u64, ids.len() as u64);
        let page_id_str = page_id.to_string();
        let args = [
            ("action", "parse"),
            ("pageid", &page_id_str),
            ("prop", "text|revid"),
            ("disableeditsection", "1"),
            ("disabletoc", "1"),
        ];
        let result: ParseResult = tokio::select! {
            _ = token.cancelled() => bail!("Pack operation cancelled"),
            response = request(&args, article::MAX_HTML + 1024 * 1024) => response?,
        };
        let page = result.parse;
        ensure!(
            page.pageid == *page_id
                && page.revid > 0
                && !page.title.is_empty()
                && !page.title.chars().any(char::is_control),
            "Wikipedia returned a different article. Search again."
        );
        let path = page.title.replace(' ', "_");
        let document = tokio::task::spawn_blocking(move || {
            let article = article::extract("selection", &path, &page.title, page.text.as_bytes())?;
            ensure!(
                !article.truncated,
                "“{}” is too large for a small text pack",
                page.title
            );
            ensure!(
                article.sections.iter().any(|s| !s.paragraphs.is_empty()),
                "“{}” has no readable article text",
                page.title
            );
            Ok::<_, anyhow::Error>((article, page.revid))
        })
        .await??;
        total += document
            .0
            .sections
            .iter()
            .flat_map(|s| &s.paragraphs)
            .map(String::len)
            .sum::<usize>();
        ensure!(
            total <= MAX_TOTAL,
            "This selection is too large for one small pack. Choose fewer articles."
        );
        pages.push(document);
    }
    tokio::task::spawn_blocking(move || {
        index::cancelled(&token)?;
        let stage = library.stage()?;
        zim::write(&stage.path().join("archive.zim"), id, &name, &pages, &token)?;
        library.publish_selection(stage, &token, &*progress)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_or_duplicate_selection() {
        assert!(validate("Computing", &[12, 15]).is_ok());
        assert!(validate("Computing", &[12, 12]).is_err());
        assert!(validate("Computing", &[]).is_err());
        assert!(validate("Computing", &[0]).is_err());
        assert!(validate("", &[1]).is_err());
    }

    #[tokio::test]
    #[ignore = "reads one small public English Wikipedia article into a temporary library"]
    async fn live_selected_article_reopens_offline() -> Result<()> {
        let matches = find_articles("Computer architecture").await?;
        let page = matches
            .iter()
            .find(|item| item.title == "Computer architecture")
            .context("Search missed the exact title")?;
        let dir = tempfile::tempdir()?;
        let id = Uuid::new_v4();
        let pack = save_articles(
            Arc::new(WikiLibrary::new(dir.path().to_owned())),
            id,
            "Architecture".into(),
            vec![page.id],
            CancellationToken::new(),
            Arc::new(|_, _, _| {}),
        )
        .await?;
        let fresh = WikiLibrary::new(dir.path().to_owned());
        let article = fresh.article(&pack.id, "Computer_architecture")?;
        assert_eq!(pack.articles, 1);
        assert!(pack.search_ready && article.sections.len() > 1);
        assert!(article.original_url.as_deref().unwrap().contains("oldid="));
        assert!(
            !fresh
                .references("architecture", Some(&pack.id), 3)?
                .is_empty()
        );
        let mut stored = 0;
        for entry in std::fs::read_dir(dir.path().join(&pack.id))? {
            stored += entry?.metadata()?.len();
        }
        println!(
            "One selected article: {} archive bytes, {stored} bytes including local index and metadata, {} sections",
            pack.bytes,
            article.sections.len()
        );
        Ok(())
    }
}
