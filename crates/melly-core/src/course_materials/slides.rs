//! Read only the presentation and its slide XML parts, in PowerPoint's presentation order.
use crate::projects::{FilePassage, text_passages};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read},
};
use zip::ZipArchive;
const MAX_XML: u64 = 2 * 1024 * 1024;
type Deck<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn xml(deck: &mut Deck<'_>, name: &str, budget: &mut u64) -> Result<String> {
    let part = deck
        .by_name(name)
        .context("Missing a PowerPoint slide or presentation part")?;
    let limit = MAX_XML.min(*budget);
    ensure!(part.size() <= limit, "PowerPoint slide XML is too large");
    let mut body = String::new();
    part.take(limit + 1)
        .read_to_string(&mut body)
        .context("Unreadable PowerPoint slide XML")?;
    ensure!(
        body.len() as u64 <= limit,
        "PowerPoint content limit exceeded"
    );
    *budget -= body.len() as u64;
    Ok(body)
}
fn parse(text: &str) -> Result<roxmltree::Document<'_>> {
    roxmltree::Document::parse_with_options(
        text,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 100_000,
        },
    )
    .context("Invalid PowerPoint XML")
}
pub fn extract(bytes: &[u8]) -> Result<(Vec<FilePassage>, Vec<u32>)> {
    let mut deck = ZipArchive::new(Cursor::new(bytes))
        .context("Choose a valid, unencrypted .pptx presentation")?;
    ensure!(deck.len() <= 10_000, "Presentation contains too many parts");
    let mut budget = 24 * 1024 * 1024;
    let presentation = xml(&mut deck, "ppt/presentation.xml", &mut budget)?;
    let links = xml(&mut deck, "ppt/_rels/presentation.xml.rels", &mut budget)?;
    let mut paths = HashMap::new();
    for node in parse(&links)?.descendants().filter(|n| {
        n.has_tag_name("Relationship") || n.is_element() && n.tag_name().name() == "Relationship"
    }) {
        if !node.attribute("Type").unwrap_or("").ends_with("/slide") {
            continue;
        }
        ensure!(
            node.attribute("TargetMode").is_none_or(|v| v == "Internal"),
            "External slide references are unsupported"
        );
        let path = node
            .attribute("Target")
            .context("Missing slide target")?
            .trim_start_matches("/ppt/");
        let name = path
            .strip_prefix("slides/")
            .context("Invalid slide location")?;
        ensure!(
            name.ends_with(".xml")
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                && !name.starts_with('.'),
            "Invalid slide location"
        );
        let id = node.attribute("Id").context("Missing slide relationship")?;
        ensure!(
            paths
                .insert(id.to_owned(), format!("ppt/slides/{name}"))
                .is_none(),
            "Duplicate slide relationship"
        );
    }
    let mut passages = Vec::new();
    let mut empty = Vec::new();
    let mut visited = HashSet::new();
    let mut text_bytes = 0;
    let doc = parse(&presentation)?;
    let slides: Vec<_> = doc
        .descendants()
        .filter(|n| {
            n.is_element()
                && n.tag_name().name() == "sldId"
                && n.parent_element()
                    .is_some_and(|p| p.tag_name().name() == "sldIdLst")
        })
        .collect();
    ensure!(
        !slides.is_empty() && slides.len() <= 500,
        "Choose a presentation with 1–500 slides"
    );
    for (index, slide) in slides.iter().enumerate() {
        let id = slide
            .attributes()
            .find(|a| {
                a.name() == "id" && a.namespace().is_some_and(|s| s.ends_with("/relationships"))
            })
            .context("Missing slide relationship")?
            .value();
        let path = paths.get(id).context("Missing slide XML")?;
        ensure!(visited.insert(path), "Duplicate slide in presentation");
        let body = xml(&mut deck, path, &mut budget)?;
        let document = parse(&body)?;
        let mut text = String::new();
        for para in document.descendants().filter(|n| {
            n.is_element()
                && n.tag_name().name() == "p"
                && n.tag_name().namespace().is_some_and(|s| {
                    s.ends_with("/drawingml/2006/main") || s.ends_with("/drawingml/main")
                })
        }) {
            for run in para
                .descendants()
                .filter(|n| n.is_element() && n.tag_name().name() == "t")
            {
                if let Some(value) = run.text() {
                    text.push_str(value);
                }
            }
            text.push('\n');
        }
        let page = index as u32 + 1;
        text_bytes += text.len();
        ensure!(text_bytes <= 2 * 1024 * 1024, "Slide text exceeds 2 MiB");
        if text.trim().is_empty() {
            empty.push(page);
            // Keep the physical slide count and let the reader show an empty page.
            passages.push(FilePassage {
                page: Some(page),
                first_line: 1,
                last_line: 1,
                text: String::new(),
            });
        } else {
            passages.extend(text_passages(&text, Some(page)));
        }
        ensure!(
            passages.len() <= 2000,
            "Presentation contains too much text"
        );
    }
    Ok((passages, empty))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    fn fixture(target: &str) -> Vec<u8> {
        let mut file = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let slide = |t: &str| {
            format!(
                r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>{t}</a:t></a:r></a:p></p:sld>"#
            )
        };
        let parts=[("ppt/presentation.xml",r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="112" r:id="two"/><p:sldId id="221" r:id="one"/></p:sldIdLst></p:presentation>"#.into()),("ppt/_rels/presentation.xml.rels",format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="one" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="two" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="{target}"/></Relationships>"#)),("ppt/slides/slide1.xml",slide("Last slide")),("ppt/slides/slide2.xml",slide("First slide"))];
        for (name, body) in parts {
            file.start_file(name, SimpleFileOptions::default()).unwrap();
            file.write_all(body.as_bytes()).unwrap();
        }
        file.finish().unwrap().into_inner()
    }
    #[test]
    fn follows_presentation_order_and_rejects_external_parts() {
        let (p, empty) = extract(&fixture("slides/slide2.xml")).unwrap();
        assert!(empty.is_empty());
        assert_eq!((p[0].page, p[0].text.trim()), (Some(1), "First slide"));
        assert_eq!(p[1].text.trim(), "Last slide");
        assert!(extract(&fixture("../external.xml")).is_err());
        assert!(extract(&fixture("https://invalid.example/slide.xml")).is_err());
    }
}
