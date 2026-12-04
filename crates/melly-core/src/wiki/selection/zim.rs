//! Small, text-only ZIM v6 archives. A single bounded Zstandard cluster contains the selection.
use super::super::{WikiArticle, WikiInlineLink, index::cancelled};
use anyhow::{Result, ensure};
use md5::{Digest, Md5};
use std::{collections::HashSet, fs::File, io::Write, path::Path};
use tokio_util::sync::CancellationToken;
use url::Url;
use uuid::Uuid;

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn wiki_url(path: &str) -> Url {
    let mut url = Url::parse("https://en.wikipedia.org/wiki/").expect("constant URL");
    url.path_segments_mut()
        .expect("hierarchical URL")
        .pop_if_empty()
        .extend(path.split('/'));
    url
}

fn paragraph(text: &str, links: &[&WikiInlineLink], source: &Url) -> String {
    if links.is_empty() {
        return escape(text);
    }
    // The reader records link positions as UTF-16 offsets. Use only scalar boundaries.
    let mut boundaries = vec![None; text.encode_utf16().count() + 1];
    let mut units = 0;
    for (byte, ch) in text.char_indices() {
        boundaries[units] = Some(byte);
        units += ch.len_utf16();
    }
    boundaries[units] = Some(text.len());
    let mut html = String::new();
    let mut tail = 0;
    for link in links {
        let (Some(Some(start)), Some(Some(end))) =
            (boundaries.get(link.start), boundaries.get(link.end))
        else {
            continue;
        };
        if *start < tail || start >= end {
            continue;
        }
        let mut href = wiki_url(&link.path);
        href.set_fragment(link.fragment.as_deref());
        let Some(relative) = source.make_relative(&href) else {
            continue;
        };
        let href = if relative.starts_with('#') || relative.is_empty() {
            relative
        } else {
            format!("./{relative}")
        };
        html.push_str(&escape(&text[tail..*start]));
        html.push_str(&format!(
            "<a href=\"{}\">{}</a>",
            escape(&href),
            escape(&text[*start..*end])
        ));
        tail = *end;
    }
    html.push_str(&escape(&text[tail..]));
    html
}

fn render(page: &WikiArticle, revision: u64, selected: &HashSet<&str>) -> String {
    let source = wiki_url(&page.path);
    let mut original = source.clone();
    original
        .query_pairs_mut()
        .append_pair("oldid", &revision.to_string());
    let mut html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>{}</title><link rel=\"canonical\" href=\"{}\"></head><body>",
        escape(&page.title),
        escape(original.as_str())
    );
    for section in &page.sections {
        if !section.heading.is_empty() {
            html.push_str(&format!(
                "<h2 id=\"{}\">{}</h2>",
                escape(&section.id),
                escape(&section.heading)
            ));
        }
        let links = section
            .inline_links
            .iter()
            .filter(|link| selected.contains(link.path.as_str()))
            .collect::<Vec<_>>();
        for (i, text) in section.paragraphs.iter().enumerate() {
            let in_paragraph = links
                .iter()
                .copied()
                .filter(|link| link.paragraph == i)
                .collect::<Vec<_>>();
            html.push_str("<p>");
            html.push_str(&paragraph(text, &in_paragraph, &source));
            html.push_str("</p>");
        }
    }
    html.push_str(&format!("<footer>Text adapted for offline reading from <a href=\"{}\">Wikipedia contributors</a>. <a rel=\"license\" href=\"https://creativecommons.org/licenses/by-sa/4.0/\">CC BY-SA 4.0</a>.</footer></body></html>",escape(original.as_str())));
    html
}

struct Entry {
    namespace: u8,
    mime: u16,
    path: String,
    title: String,
    body: Vec<u8>,
}

pub(super) fn write(
    path: &Path,
    id: Uuid,
    name: &str,
    pages: &[(WikiArticle, u64)],
    cancel: &CancellationToken,
) -> Result<()> {
    let selected = pages
        .iter()
        .map(|(p, _)| p.path.as_str())
        .collect::<HashSet<_>>();
    ensure!(
        selected.len() == pages.len(),
        "Several selected pages resolve to the same article"
    );
    let mut entries = Vec::with_capacity(pages.len() + 7);
    let mut length = 0;
    for (page, revision) in pages {
        cancelled(cancel)?;
        let body = render(page, *revision, &selected).into_bytes();
        length += body.len();
        ensure!(
            length < 40 * 1024 * 1024,
            "Choose fewer articles for this pack"
        );
        entries.push(Entry {
            namespace: b'C',
            mime: 0,
            path: page.path.clone(),
            title: page.title.clone(),
            body,
        });
    }
    for (key, value) in [
        ("Title", name),
        ("Language", "eng"),
        ("Creator", "English Wikipedia contributors"),
        ("Publisher", "Melly"),
        ("License", "CC BY-SA 4.0"),
        (
            "Description",
            "A personal selection of English Wikipedia articles in reading order by title.",
        ),
    ] {
        entries.push(Entry {
            namespace: b'M',
            mime: 1,
            path: key.into(),
            title: String::new(),
            body: value.as_bytes().to_vec(),
        });
    }
    entries.sort_by(|a, b| (a.namespace, &a.path).cmp(&(b.namespace, &b.path)));
    let mut data = vec![0u8; 80];
    data.extend_from_slice(b"text/html\0text/plain\0\0");
    let mut pointers = Vec::new();
    for (blob, entry) in entries.iter().enumerate() {
        pointers.push(data.len() as u64);
        data.extend(entry.mime.to_le_bytes());
        data.extend([0, entry.namespace]);
        data.extend(0u32.to_le_bytes()); // Revision field and the only cluster's index.
        data.extend(0u32.to_le_bytes());
        data.extend((blob as u32).to_le_bytes());
        data.extend(entry.path.as_bytes());
        data.push(0);
        data.extend(entry.title.as_bytes());
        data.push(0);
    }
    let url_table = data.len() as u64;
    for ptr in &pointers {
        data.extend(ptr.to_le_bytes());
    }
    // Readers such as libzim require a title listing. Its order is independent of URL order.
    let title_table = data.len() as u64;
    let mut by_title: Vec<usize> = (0..entries.len()).collect();
    by_title.sort_by_key(|&i| {
        let entry = &entries[i];
        (
            entry.namespace,
            if entry.title.is_empty() {
                &entry.path
            } else {
                &entry.title
            },
        )
    });
    for i in by_title {
        data.extend((i as u32).to_le_bytes());
    }
    let cluster_table = data.len() as u64;
    data.extend((cluster_table + 8).to_le_bytes());
    data.push(5); // Zstandard, 32-bit offsets.
    let mut encoder = zstd::Encoder::new(&mut data, 3)?;
    let mut offset = ((entries.len() + 1) * 4) as u32;
    encoder.write_all(&offset.to_le_bytes())?;
    for entry in &entries {
        offset += entry.body.len() as u32;
        encoder.write_all(&offset.to_le_bytes())?;
    }
    for entry in entries {
        cancelled(cancel)?;
        encoder.write_all(&entry.body)?;
    }
    encoder.finish()?;
    let checksum_at = data.len() as u64;
    data[0..4].copy_from_slice(&0x044d495au32.to_le_bytes());
    data[4..6].copy_from_slice(&6u16.to_le_bytes());
    data[6..8].copy_from_slice(&3u16.to_le_bytes());
    data[8..24].copy_from_slice(id.as_bytes());
    data[24..28].copy_from_slice(&(pointers.len() as u32).to_le_bytes());
    data[28..32].copy_from_slice(&1u32.to_le_bytes());
    data[32..40].copy_from_slice(&url_table.to_le_bytes());
    data[40..48].copy_from_slice(&title_table.to_le_bytes());
    data[48..56].copy_from_slice(&cluster_table.to_le_bytes());
    data[56..64].copy_from_slice(&80u64.to_le_bytes());
    data[64..68].copy_from_slice(&0u32.to_le_bytes()); // First article in URL order.
    data[68..72].fill(0xff); // No layout page.
    data[72..80].copy_from_slice(&checksum_at.to_le_bytes());
    let mut file = File::create(path)?;
    file.write_all(&data)?;
    file.write_all(&Md5::digest(&data))?;
    file.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wiki::{WikiLibrary, article};
    use tempfile::tempdir;

    #[test]
    fn saved_selection_reopens_with_search_provenance_and_only_selected_links() {
        let dir = tempdir().unwrap();
        let library = WikiLibrary::new(dir.path().join("wiki"));
        let page = |path: &str, text: &str| {
            (
                article::extract("selection", path, path, text.as_bytes()).unwrap(),
                123,
            )
        };
        let docs = vec![
            page(
                "A",
                "<h2 id='Parts'>Parts</h2><p>✨ Read <a href='/wiki/B'>B</a> before <a href='/wiki/Missing'>another page</a> to understand the processor.</p>",
            ),
            page("B", "<p>A decoder interprets instructions.</p>"),
        ];
        let token = CancellationToken::new();
        let stage = library.stage().unwrap();
        let id = Uuid::new_v4();
        write(
            &stage.path().join("archive.zim"),
            id,
            "My architecture pack",
            &docs,
            &token,
        )
        .unwrap();
        let archive = ::zim::Zim::new(stage.path().join("archive.zim")).unwrap();
        assert!(archive.entry_list_by_title().unwrap().is_some());
        let pack = library
            .publish_selection(stage, &token, &|_, _, _| {})
            .unwrap();
        assert!(pack.search_ready);
        assert_eq!(pack.articles, 2);
        drop(library);
        let library = WikiLibrary::new(dir.path().join("wiki"));
        let saved = library.article(&pack.id, "A").unwrap();
        assert_eq!(
            saved.original_url.as_deref(),
            Some("https://en.wikipedia.org/wiki/A?oldid=123")
        );
        assert_eq!(saved.sections[0].links.len(), 1);
        assert_eq!(saved.sections[0].inline_links[0].path, "B");
        assert_eq!(saved.sections[0].inline_links[0].start, 7);
        assert!(
            !library
                .search("decoder", Some(&pack.id), 4)
                .unwrap()
                .is_empty()
        );
        assert!(library.article(&pack.id, "Missing").is_err());
    }
}
