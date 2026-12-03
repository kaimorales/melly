use super::{CatalogEntry, Progress, WikiLibrary, WikiPack, catalog, index};
use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use reqwest::{StatusCode, header};
use sha2::{Digest, Sha256};
use std::{io::SeekFrom, sync::Arc};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

fn range_matches(value: Option<&str>, start: u64, total: u64) -> bool {
    value == Some(format!("bytes {start}-{}/{total}", total - 1).as_str())
}

pub async fn download(
    library: Arc<WikiLibrary>,
    entry: CatalogEntry,
    cancel: CancellationToken,
    progress: Arc<dyn Fn(&str, u64, u64) + Send + Sync>,
) -> Result<WikiPack> {
    let xml = tokio::select! {
        _=cancel.cancelled()=>bail!("Pack operation cancelled"),
        val=catalog::metadata_xml(entry.manifest)=>val?,
    };
    let manifest = catalog::metalink(&xml)?;
    let temp = library.stage()?;
    let mut file = tokio::fs::File::create(temp.path().join("archive.zim")).await?;
    let mut received = 0u64;
    let mut checksum = Sha256::new();
    let client = catalog::client()?;
    let mut verified = false;
    for mirror in manifest.mirrors {
        index::cancelled(&cancel)?;
        let mut request = client.get(mirror);
        if received > 0 {
            request = request.header(header::RANGE, format!("bytes={received}-"));
        }
        let response = tokio::select! {
            _=cancel.cancelled()=>bail!("Pack operation cancelled"),
            r=request.send()=>match r {Ok(response)=>response,Err(_)=>continue}
        };
        match response.status() {
            StatusCode::OK => {
                if received > 0 {
                    file.set_len(0).await?;
                    file.seek(SeekFrom::Start(0)).await?;
                    received = 0;
                    checksum = Sha256::new();
                }
            }
            StatusCode::PARTIAL_CONTENT
                if range_matches(
                    response
                        .headers()
                        .get(header::CONTENT_RANGE)
                        .and_then(|h| h.to_str().ok()),
                    received,
                    manifest.bytes,
                ) => {}
            _ => continue,
        }
        if response
            .content_length()
            .is_some_and(|n| n != manifest.bytes - received)
        {
            continue;
        }
        progress("downloading", received, manifest.bytes);
        let mut stream = response.bytes_stream();
        loop {
            let item = tokio::select! {
                _=cancel.cancelled()=>bail!("Pack operation cancelled"),
                chunk=stream.next()=>chunk,
            };
            let Some(Ok(chunk)) = item else { break };
            let next = received
                .checked_add(chunk.len() as u64)
                .context("Archive transfer overflow")?;
            ensure!(
                next <= manifest.bytes,
                "Mirror exceeded the verified pack size"
            );
            file.write_all(&chunk)
                .await
                .context("Could not write the archive. Check available storage.")?;
            checksum.update(&chunk);
            received = next;
            progress("downloading", received, manifest.bytes);
        }
        if received == manifest.bytes {
            if format!("{:x}", checksum.clone().finalize()) == manifest.sha256 {
                verified = true;
                break;
            }
            file.set_len(0).await?;
            file.seek(SeekFrom::Start(0)).await?;
            received = 0;
            checksum = Sha256::new();
        }
    }
    ensure!(
        verified,
        "Could not obtain the complete verified pack from Kiwix mirrors"
    );
    file.sync_all().await?;
    drop(file);
    tokio::task::spawn_blocking(move || library.install(temp, &cancel, &*progress as Progress<'_>))
        .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_append_exact_content_range() {
        assert!(range_matches(Some("bytes 200-499/500"), 200, 500));
        assert!(!range_matches(Some("bytes 0-499/500"), 200, 500));
        assert!(!range_matches(Some("bytes 200-499/900"), 200, 500));
        assert!(!range_matches(None, 200, 500));
    }
}
