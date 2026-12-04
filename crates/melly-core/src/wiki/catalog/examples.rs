//! Sample directory records from a specific ZIM without requesting its article contents.
use super::{CatalogEntry, client, metadata_xml, metalink};
use anyhow::{Context, Result, bail, ensure};
use futures_util::future::try_join_all;
use reqwest::{StatusCode, header};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

const HEADER_WINDOW: u64 = 1024;
const DIRECTORY_WINDOW: u64 = 4096;
const POINTERS: u32 = 16;

fn is_expected_range(
    status: StatusCode,
    headers: &header::HeaderMap,
    start: u64,
    end: u64,
    size: u64,
) -> bool {
    let range = format!("bytes {start}-{}/{size}", end - 1);
    status == StatusCode::PARTIAL_CONTENT
        && headers
            .get(header::CONTENT_RANGE)
            .and_then(|h| h.to_str().ok())
            == Some(range.as_str())
        && headers
            .get(header::CONTENT_ENCODING)
            .is_none_or(|h| h == "identity")
        && headers
            .get(header::CONTENT_LENGTH)
            .is_none_or(|h| h.to_str().ok().and_then(|n| n.parse().ok()) == Some(end - start))
}

async fn read_range(url: &Url, size: u64, start: u64, len: u64) -> Result<Vec<u8>> {
    let end = start.checked_add(len).context("Invalid pack range")?;
    ensure!(
        len > 0 && len <= DIRECTORY_WINDOW && end <= size && len < size,
        "Invalid pack range"
    );
    let mut response = client()?
        .get(url.clone())
        .header(header::RANGE, format!("bytes={start}-{}", end - 1))
        .header(header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(6))
        .send()
        .await?;
    // Check status, bounds and representation before touching the body. Some mirrors ignore Range.
    ensure!(
        is_expected_range(response.status(), response.headers(), start, end, size),
        "The mirror did not serve the requested byte range"
    );
    let mut bytes = Vec::with_capacity(len as usize);
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= len as usize,
            "The mirror exceeded the preview size"
        );
        bytes.extend_from_slice(&chunk);
    }
    ensure!(
        bytes.len() == len as usize,
        "The mirror returned an incomplete pack range"
    );
    Ok(bytes)
}

struct Directory {
    count: u32,
    table: u64,
    html_types: Vec<u16>,
}
impl Directory {
    fn from_header(header: &[u8], id: Uuid, size: u64) -> Result<Self> {
        ensure!(
            header.len() >= 80
                && &header[..4] == b"ZIM\x04"
                && matches!(u16::from_le_bytes(header[4..6].try_into()?), 5 | 6)
                && &header[8..24] == id.as_bytes(),
            "This mirror has a different archive"
        );
        let count = u32::from_le_bytes(header[24..28].try_into()?);
        let table = u64::from_le_bytes(header[32..40].try_into()?);
        let mime = u64::from_le_bytes(header[56..64].try_into()?);
        ensure!(
            count > 0
                && matches!(mime, 72 | 80)
                && table >= mime
                && table
                    .checked_add(u64::from(count) * 8)
                    .is_some_and(|n| n <= size),
            "Invalid pack directory"
        );
        let html_types = header[mime as usize..]
            .split(|b| *b == 0)
            .take_while(|item| !item.is_empty())
            .enumerate()
            .filter_map(|(i, item)| {
                let kind = item.split(|b| *b == b';').next()?;
                matches!(kind, b"text/html" | b"application/xhtml+xml").then_some(i as u16)
            })
            .collect::<Vec<_>>();
        ensure!(
            !html_types.is_empty(),
            "No readable article format found in the pack header"
        );
        Ok(Self {
            count,
            table,
            html_types,
        })
    }

    fn article_title(&self, entry: &[u8]) -> Option<String> {
        if !matches!(entry.get(3)?, b'C' | b'A')
            || !self
                .html_types
                .contains(&u16::from_le_bytes(entry.get(..2)?.try_into().ok()?))
        {
            return None;
        }
        // Link targets, redirects and deleted entries have reserved MIME numbers, filtered above.
        let strings = entry.get(16..)?;
        let path_end = strings.iter().position(|b| *b == 0)?;
        let title = &strings[path_end + 1..];
        let title_end = title.iter().position(|b| *b == 0)?;
        let text = if title_end == 0 {
            &strings[..path_end]
        } else {
            &title[..title_end]
        };
        let title = std::str::from_utf8(text).ok()?.trim();
        if title.is_empty() || title.chars().count() > 200 || title.chars().any(char::is_control) {
            return None;
        }
        Some(title.replace('_', " "))
    }

    async fn sample(&self, url: &Url, size: u64, at: u32) -> Result<Vec<String>> {
        let count = POINTERS.min(self.count - at);
        let pointers = read_range(
            url,
            size,
            self.table + u64::from(at) * 8,
            u64::from(count) * 8,
        )
        .await?;
        let addresses: Vec<u64> = pointers
            .chunks_exact(8)
            .map(|p| u64::from_le_bytes(p.try_into().expect("eight-byte pointer")))
            .collect();
        let first = addresses[0];
        ensure!(
            first >= 72 && first < size - 16,
            "Invalid article directory pointer"
        );
        let buffer = read_range(url, size, first, DIRECTORY_WINDOW.min(size - 16 - first)).await?;
        let mut titles = Vec::new();
        for address in addresses {
            let Some(bytes) = address
                .checked_sub(first)
                .and_then(|off| usize::try_from(off).ok())
                .and_then(|i| buffer.get(i..))
            else {
                continue;
            };
            if let Some(title) = self.article_title(bytes)
                && !titles.contains(&title)
            {
                titles.push(title);
            }
        }
        Ok(titles)
    }
}

async fn from_mirrors(entry: &CatalogEntry) -> Result<Vec<String>> {
    let id = Uuid::parse_str(&entry.id)?;
    let manifest = metalink(&metadata_xml(entry.manifest.clone()).await?)?;
    let size = manifest.bytes; // OPDS rounds sizes to KiB; the Metalink has the exact length.
    for url in manifest.mirrors.iter().take(3) {
        let Ok(header) = read_range(url, size, 0, HEADER_WINDOW.min(size - 16)).await else {
            continue;
        };
        let Ok(directory) = Directory::from_header(&header, id, size) else {
            continue;
        };
        let mut starts = [22u64, 52, 78]
            .map(|percent| {
                ((u64::from(directory.count) * percent / 100) as u32)
                    .min(directory.count.saturating_sub(POINTERS))
            })
            .to_vec();
        starts.dedup();
        let Ok(groups) =
            try_join_all(starts.into_iter().map(|at| directory.sample(url, size, at))).await
        else {
            continue;
        };
        let mut titles = Vec::new();
        for group in groups {
            for title in [group.first(), group.last()].into_iter().flatten() {
                if !titles.contains(title) {
                    titles.push(title.clone());
                }
            }
        }
        return Ok(titles);
    }
    bail!("Could not read article examples from this edition's download mirrors.")
}

pub async fn pack_examples(entry: &CatalogEntry) -> Result<Vec<String>> {
    tokio::time::timeout(Duration::from_secs(18), from_mirrors(entry))
        .await
        .context("The article preview timed out. Try again.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_status_bounds_and_size_before_reading() {
        let mut headers = header::HeaderMap::new();
        headers.insert(header::CONTENT_RANGE, "bytes 100-119/900".parse().unwrap());
        assert!(is_expected_range(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            100,
            120,
            900
        ));
        assert!(!is_expected_range(StatusCode::OK, &headers, 100, 120, 900));
        assert!(!is_expected_range(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            100,
            119,
            900
        ));
        assert!(!is_expected_range(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            100,
            120,
            999
        ));
        headers.insert(header::CONTENT_LENGTH, "901".parse().unwrap());
        assert!(!is_expected_range(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            100,
            120,
            900
        ));
    }

    #[test]
    fn matches_exact_archive_uuid_and_only_readable_article_dirents() {
        let id = Uuid::from_u128(1);
        let mut header = [0u8; 128];
        header[..8].copy_from_slice(b"ZIM\x04\x06\0\x03\0");
        header[8..24].copy_from_slice(id.as_bytes());
        header[24..28].copy_from_slice(&4u32.to_le_bytes());
        header[32..40].copy_from_slice(&200u64.to_le_bytes());
        header[56..64].copy_from_slice(&80u64.to_le_bytes());
        let mimes = b"image/png\0text/html; charset=utf-8\0\0";
        header[80..80 + mimes.len()].copy_from_slice(mimes);
        let directory = Directory::from_header(&header, id, 1000).unwrap();
        assert!(Directory::from_header(&header, Uuid::from_u128(2), 1000).is_err());
        assert!(Directory::from_header(&header, id, 207).is_err());
        let mut entry = vec![0; 16];
        entry[0] = 1;
        entry[3] = b'C';
        entry.extend_from_slice(b"Computer_architecture\0\0");
        assert_eq!(
            directory.article_title(&entry).as_deref(),
            Some("Computer architecture")
        );
        entry[3] = b'A';
        assert!(directory.article_title(&entry).is_some());
        entry[3] = b'M';
        assert!(directory.article_title(&entry).is_none());
        entry[3] = b'C';
        entry[..2].copy_from_slice(&0xffffu16.to_le_bytes());
        assert!(directory.article_title(&entry).is_none());
        entry[..2].copy_from_slice(&0u16.to_le_bytes());
        assert!(directory.article_title(&entry).is_none());
    }

    #[tokio::test]
    #[ignore = "requests only the current computer science pack manifest and bounded title-directory ranges"]
    async fn live_computer_science_titles_without_downloading_archive() -> Result<()> {
        let editions = super::super::catalog_editions("wikipedia_en_computer", "eng").await?;
        let entry = editions
            .iter()
            .find(|item| item.edition == "nopic")
            .context("No computer science text edition")?;
        let started = std::time::Instant::now();
        let titles = pack_examples(entry).await?;
        assert!(!titles.is_empty() && titles.len() <= 6);
        println!("{}: {titles:?} ({:?})", entry.id, started.elapsed());
        Ok(())
    }
}
