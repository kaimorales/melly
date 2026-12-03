use super::{WikiArticle, article::extract, cluster::Cluster};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use zim::{DirectoryEntry, MimeType, Namespace, Target, Zim};

pub(super) fn html(entry: &DirectoryEntry) -> bool {
    matches!(&entry.mime_type, MimeType::Type(t) if matches!(t.as_str(),"text/html" | "application/xhtml+xml"))
}

pub(super) fn page_title(entry: &DirectoryEntry) -> &str {
    if entry.title.is_empty() {
        &entry.url
    } else {
        &entry.title
    }
}
fn lookup(archive: &Zim, path: &str) -> Result<DirectoryEntry> {
    ensure!(
        !path.is_empty() && path.len() <= 2048,
        "Invalid article path"
    );
    for ns in [Namespace::UserContent, Namespace::Articles] {
        if let Some(e) = archive.get_by_path(ns, path)? {
            return Ok(archive.resolve(e)?);
        }
    }
    bail!("The article is unavailable in this edition")
}

fn content<T>(a: &Zim, entry: &DirectoryEntry, f: impl FnOnce(&[u8]) -> Result<T>) -> Result<T> {
    let Some(Target::Cluster(cluster, blob)) = entry.target else {
        bail!("Entry has no content")
    };
    let cluster = Cluster::open(a, cluster)?;
    f(cluster.blob(blob)?)
}

pub(super) fn metadata(a: &Zim, key: &str) -> Result<Option<String>> {
    let Some(entry) = a.get_by_path(Namespace::Metadata, key)? else {
        return Ok(None);
    };
    content(a, &entry, |value| {
        ensure!(value.len() <= 4096, "Invalid archive metadata");
        Ok(Some(std::str::from_utf8(value)?.trim().to_owned()))
    })
}

pub(super) fn article(a: &Zim, pack_id: &str, path: &str) -> Result<WikiArticle> {
    let entry = lookup(a, path)?;
    ensure!(html(&entry), "This entry is not a readable article");
    content(a, &entry, |bytes| {
        extract(pack_id, &entry.url, page_title(&entry), bytes)
    })
}

pub(super) fn image(a: &Zim, path: &str) -> Result<String> {
    ensure!(!path.is_empty() && path.len() <= 2048, "Invalid image key");
    let mut entry = a.get_by_path(Namespace::UserContent, path)?;
    if entry.is_none() {
        entry = a.get_by_path(
            Namespace::ImagesFile,
            path.strip_prefix("I/").unwrap_or(path),
        )?;
    }
    let entry = a.resolve(entry.context("Image is unavailable in this pack")?)?;
    let MimeType::Type(mime) = &entry.mime_type else {
        bail!("Image is unavailable")
    };
    ensure!(
        matches!(
            mime.as_str(),
            "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif"
        ),
        "Unsupported image format"
    );
    content(a, &entry, |data| {
        ensure!(
            data.len() <= 4 * 1024 * 1024,
            "This image exceeds the inline image size limit"
        );
        let valid = match mime.as_str() {
            "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => data.starts_with(&[255, 216, 255]),
            "image/gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
            "image/webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
            "image/avif" => {
                data.get(4..8) == Some(b"ftyp")
                    && data
                        .get(8..12)
                        .is_some_and(|brand| brand == b"avif" || brand == b"avis")
            }
            _ => false,
        };
        ensure!(valid, "Archive image contents do not match its format");
        Ok(format!("data:{mime};base64,{}", STANDARD.encode(data)))
    })
}
