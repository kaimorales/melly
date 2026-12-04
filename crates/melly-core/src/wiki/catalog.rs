use crate::providers::{public_client_builder, public_url};
use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use reqwest::Client;
use roxmltree::{Document, Node};
use serde::Serialize;
use std::{sync::OnceLock, time::Duration};
use url::Url;
use uuid::Uuid;

#[derive(Debug, Serialize)]
pub struct CatalogPage {
    pub entries: Vec<CatalogEntry>,
    pub next: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: String,
    pub title: String,
    pub description: String,
    pub language: String,
    pub date: String,
    pub edition: String,
    pub collection: String,
    pub article_count: Option<u64>,
    pub pictures: Option<bool>,
    pub bytes: u64,
    #[serde(skip)]
    pub(super) manifest: Url,
}

pub(super) fn client() -> Result<Client> {
    static HTTP: OnceLock<Client> = OnceLock::new();
    if let Some(client) = HTTP.get() {
        return Ok(client.clone());
    }
    let client = public_client_builder()
        .timeout(Duration::from_secs(48 * 3600))
        .build()?;
    Ok(HTTP.get_or_init(|| client).clone())
}

fn field<'a>(node: Node<'a, '_>, name: &str) -> &'a str {
    node.children()
        .find(|child| child.is_element() && child.tag_name().name() == name)
        .and_then(|child| child.text())
        .unwrap_or("")
        .trim()
}

fn catalog(doc: &Document<'_>) -> Vec<CatalogEntry> {
    let mut out = Vec::new();
    for node in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "entry")
        .take(100)
    {
        let Some(link) = node.children().find(|n| {
            n.is_element()
                && n.tag_name().name() == "link"
                && n.attribute("type") == Some("application/x-zim")
        }) else {
            continue;
        };
        let Some(url) = link.attribute("href").and_then(|url| public_url(url).ok()) else {
            continue;
        };
        if !matches!(
            url.host_str(),
            Some("download.kiwix.org" | "lb.download.kiwix.org")
        ) || !url.path().starts_with("/zim/wikipedia/")
            || !url.path().ends_with(".zim.meta4")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            continue;
        }
        let Some(id) = field(node, "id")
            .strip_prefix("urn:uuid:")
            .and_then(|id| Uuid::parse_str(id).ok())
        else {
            continue;
        };
        out.push(CatalogEntry {
            id: id.to_string(),
            title: field(node, "title").to_owned(),
            description: field(node, "summary").to_owned(),
            language: field(node, "language").to_owned(),
            date: field(node, "updated")
                .split('T')
                .next()
                .unwrap_or_default()
                .to_owned(),
            edition: field(node, "flavour").to_owned(),
            collection: field(node, "name").to_owned(),
            article_count: field(node, "articleCount").parse().ok(),
            pictures: field(node, "tags").split(';').find_map(|tag| match tag {
                "_pictures:yes" => Some(true),
                "_pictures:no" => Some(false),
                _ => None,
            }),
            bytes: link
                .attribute("length")
                .and_then(|n| n.parse().ok())
                .unwrap_or(0),
            manifest: url,
        });
    }
    out
}
pub(super) async fn metadata_xml(url: Url) -> Result<String> {
    let response = client()?
        .get(url)
        .timeout(Duration::from_secs(25))
        .send()
        .await?
        .error_for_status()?;
    ensure!(
        response.status().is_success(),
        "Kiwix returned an unsupported catalog redirect"
    );
    ensure!(
        response.content_length().unwrap_or(0) <= 4 * 1024 * 1024,
        "Catalog response is too large"
    );
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        ensure!(
            body.len() + chunk.len() <= 4 * 1024 * 1024,
            "Catalog response is too large"
        );
        body.extend(chunk);
    }
    Ok(String::from_utf8(body)?)
}
fn standalone_entry(xml: &str) -> Result<Vec<CatalogEntry>> {
    // Kiwix returns the entry as a fragment. Its dc:* and opds:* names inherit the feed declarations.
    let raw = xml.trim_start();
    let body = if raw.starts_with("<?xml ") {
        raw.split_once("?>")
            .context("Incomplete XML declaration")?
            .1
    } else {
        raw
    };
    Ok(catalog(&Document::parse(&format!(
        r#"<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="https://specs.opds.io/opds-1.2">{body}</feed>"#
    ))?))
}

pub async fn catalog_entry(id: &str) -> Result<CatalogEntry> {
    let uuid = Uuid::parse_str(id)?;
    ensure!(uuid.to_string() == id, "Invalid catalog identity");
    let url = Url::parse(&format!(
        "https://opds.library.kiwix.org/catalog/v2/entry/{uuid}"
    ))?;
    standalone_entry(&metadata_xml(url).await?)?
        .into_iter()
        .find(|entry| entry.id == id)
        .context("This edition is no longer available in the Kiwix catalog")
}

const PAGE_SIZE: u32 = 40;

fn catalog_page(xml: &str, start: u32) -> Result<CatalogPage> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    let total: u32 = field(root, "totalResults").parse()?;
    let at: u32 = field(root, "startIndex").parse()?;
    let count: u32 = field(root, "itemsPerPage").parse()?;
    ensure!(at == start && count <= PAGE_SIZE, "Unexpected catalog page");
    // Count source entries even if Melly skipped an unsupported archive on this page.
    let next = at
        .checked_add(count)
        .filter(|end| count > 0 && *end < total);
    Ok(CatalogPage {
        entries: catalog(&doc),
        next,
    })
}

pub async fn search_catalog_page(query: &str, language: &str, start: u32) -> Result<CatalogPage> {
    ensure!(query.len() <= 256, "Catalog search is too long");
    ensure!(
        language.is_empty()
            || (language.len() == 3 && language.bytes().all(|c| c.is_ascii_lowercase())),
        "Invalid catalog language"
    );
    let mut url = Url::parse("https://opds.library.kiwix.org/catalog/v2/entries")?;
    {
        let mut params = url.query_pairs_mut();
        params
            .append_pair("category", "wikipedia")
            .append_pair("count", &PAGE_SIZE.to_string())
            .append_pair("start", &start.to_string());
        if !language.is_empty() {
            params.append_pair("lang", language);
        }
        if !query.trim().is_empty() {
            params.append_pair("q", query.trim());
        }
    }
    catalog_page(&metadata_xml(url).await?, start)
}

pub async fn search_catalog(query: &str) -> Result<Vec<CatalogEntry>> {
    let language = if query.trim().is_empty() { "eng" } else { "" };
    Ok(search_catalog_page(query, language, 0).await?.entries)
}
pub(super) struct Manifest {
    pub bytes: u64,
    pub sha256: String,
    pub mirrors: Vec<Url>,
}
pub(super) fn metalink(xml: &str) -> Result<Manifest> {
    let doc = Document::parse(xml)?;
    let file = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "file")
        .context("Missing pack manifest")?;
    let bytes = field(file, "size").parse::<u64>()?;
    ensure!(bytes >= 96, "Pack has no usable archive");
    let sha256 = file
        .children()
        .find(|n| {
            n.is_element()
                && n.tag_name().name() == "hash"
                && n.attribute("type") == Some("sha-256")
        })
        .and_then(|n| n.text())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    ensure!(
        sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit()),
        "Pack manifest has no SHA-256 checksum"
    );
    let name = file.attribute("name").context("Missing pack name")?;
    let urls = file
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "url")
        .filter_map(|n| n.text().and_then(|u| public_url(u.trim()).ok()))
        .filter(|u| {
            u.path_segments()
                .is_some_and(|mut parts| parts.next_back() == Some(name))
                && u.port().is_none()
        })
        .take(12)
        .collect::<Vec<_>>();
    if urls.is_empty() {
        bail!("No secure download mirror in the Kiwix manifest");
    }
    Ok(Manifest {
        bytes,
        sha256,
        mirrors: urls,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn groups_available_editions_and_pages_over_filtered_entries() {
        let xml = r#"<feed><totalResults>6</totalResults><startIndex>2</startIndex><itemsPerPage>2</itemsPerPage>
          <entry><id>urn:uuid:c257ef3f-a2a8-752d-ccce-745fd2bad7b7</id><name>sky</name><articleCount>73</articleCount>
          <tags>_pictures:no;_details:yes</tags><flavour>nopic</flavour>
          <link href="https://download.kiwix.org/zim/wikipedia/sky.zim.meta4" type="application/x-zim" length="1000"/></entry>
          <entry><title>Unsupported link</title></entry></feed>"#;
        let page = catalog_page(xml, 2).unwrap();
        assert_eq!(page.entries.len(), 1);
        let entry = &page.entries[0];
        assert_eq!(entry.collection, "sky");
        assert_eq!(entry.article_count, Some(73));
        assert_eq!(entry.pictures, Some(false));
        assert_eq!(page.next, Some(4));
        assert!(catalog_page(xml, 0).is_err());
        assert!(
            catalog_page(&xml.replace(">6<", ">4<"), 2)
                .unwrap()
                .next
                .is_none()
        );
    }
    #[test]
    fn ignores_non_kiwix_catalog_destinations() {
        let entry = |url: &str| {
            format!(
                r#"<entry><id>urn:uuid:c257ef3f-a2a8-752d-ccce-745fd2bad7b7</id><title>Wikipedia</title><link href="{url}" type="application/x-zim" length="1000"/></entry>"#
            )
        };
        assert_eq!(
            standalone_entry(&entry(
                "https://lb.download.kiwix.org/zim/wikipedia/sample.zim.meta4"
            ))
            .unwrap()[0]
                .bytes,
            1000
        );
        assert!(
            standalone_entry(&entry("https://example.com/zim/wikipedia/x.zim.meta4"))
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn restores_namespaces_used_by_the_standalone_catalog_fragment() {
        let entry = r#"<?xml version="1.0"?><entry><id>urn:uuid:c257ef3f-a2a8-752d-ccce-745fd2bad7b7</id><dc:issued>2026-01</dc:issued><link type="application/x-zim" href="https://download.kiwix.org/zim/wikipedia/sample.zim.meta4"/></entry>"#;
        assert_eq!(standalone_entry(entry).unwrap().len(), 1);
    }
    #[test]
    fn manifest_requires_a_checksum_and_matching_filename() {
        let xml = format!(
            r#"<metalink><file name="x.zim"><size>2345</size><hash type="sha-256">{}</hash><url>https://mirror.example.org/x.zim</url><url>http://mirror.example.org/x.zim</url><url>https://127.0.0.1/x.zim</url></file></metalink>"#,
            "e".repeat(64)
        );
        assert_eq!(metalink(&xml).unwrap().mirrors.len(), 1);
        assert!(metalink(&xml.replace("sha-256", "md5")).is_err());
        assert!(metalink(&xml.replace("name=\"x.zim\"", "name=\"y.zim\"")).is_err());
    }
}
