use super::{WikiArticle, WikiImage, WikiLink, WikiSection};
use anyhow::{Result, ensure};
use percent_encoding::percent_decode_str;
use scraper::{ElementRef, Html, Selector};
use std::collections::HashSet;
use std::sync::LazyLock;
use url::Url;

pub(crate) const MAX_HTML: usize = 12 * 1024 * 1024;
const MAX_TEXT: usize = 2 * 1024 * 1024;
const MAX_ELEMENTS: usize = 48_000;
static CONTENT: LazyLock<Selector> = LazyLock::new(|| {
    Selector::parse("h1,h2,h3,h4,h5,h6,p,li,dd,dt,pre,figcaption,td,th,a[href],img[src]").unwrap()
});
static BODY: LazyLock<Selector> = LazyLock::new(|| Selector::parse("body").unwrap());
static ID: LazyLock<Selector> = LazyLock::new(|| Selector::parse("[id]").unwrap());

fn hidden(e: ElementRef<'_>) -> bool {
    e.value().attr("hidden").is_some()
        || e.value().attr("aria-hidden") == Some("true")
        || matches!(
            e.value().name(),
            "script"
                | "style"
                | "nav"
                | "noscript"
                | "template"
                | "head"
                | "footer"
                | "form"
                | "iframe"
                | "svg"
        )
        || e.value()
            .classes()
            .any(|c| matches!(c, "mw-editsection" | "navbox" | "noprint"))
}

fn text(e: ElementRef<'_>) -> String {
    let mut out = String::new();
    for node in e.descendants() {
        if let Some(t) = node.value().as_text()
            && !node.ancestors().filter_map(ElementRef::wrap).any(hidden)
        {
            out.push_str(t);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn local_url(article_path: &str, href: &str) -> Option<(String, Option<String>)> {
    if href.len() > 4096
        || href.contains('\\')
        || href.chars().any(char::is_control)
        || href.starts_with("//")
        || Url::parse(href).is_ok()
    {
        return None;
    }
    let mut base = Url::parse("https://archive.invalid/C/").ok()?;
    base.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .extend(article_path.split('/'));
    let dest = base.join(href).ok()?;
    if dest.origin() != base.origin() || dest.query().is_some() {
        return None;
    }
    let decoded = percent_decode_str(dest.path().trim_start_matches('/'))
        .decode_utf8()
        .ok()?;
    let path = decoded
        .strip_prefix("C/")
        .or_else(|| decoded.strip_prefix("A/"))
        .or_else(|| decoded.strip_prefix("wiki/"))
        .unwrap_or(&decoded);
    if path.is_empty() || path.len() > 2048 || path.chars().any(char::is_control) {
        return None;
    }
    let fragment = dest
        .fragment()
        .and_then(|s| percent_decode_str(s).decode_utf8().ok())
        .filter(|s| !s.is_empty())
        .map(|s| s.into_owned());
    Some((path.to_owned(), fragment))
}

pub(crate) fn extract(pack_id: &str, path: &str, title: &str, bytes: &[u8]) -> Result<WikiArticle> {
    ensure!(
        bytes.len() <= MAX_HTML,
        "This article exceeds the reader's size limit"
    );
    let html = Html::parse_document(std::str::from_utf8(bytes)?);
    let mut sections = Vec::new();
    let mut current = WikiSection {
        id: "lead".into(),
        ..Default::default()
    };
    let mut ids = HashSet::from([String::from("lead")]);
    let mut used = 0;
    let mut truncated = false;
    for (count, element) in html.select(&CONTENT).enumerate() {
        if used >= MAX_TEXT || count >= MAX_ELEMENTS {
            truncated = true;
            break;
        }
        if hidden(element) || element.ancestors().filter_map(ElementRef::wrap).any(hidden) {
            continue;
        }
        match element.value().name() {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let heading = text(element);
                if heading.is_empty()
                    || (heading == title && sections.is_empty() && current.paragraphs.is_empty())
                {
                    continue;
                }
                if !current.paragraphs.is_empty()
                    || !current.heading.is_empty()
                    || !current.images.is_empty()
                    || !current.links.is_empty()
                {
                    sections.push(current);
                }
                let slug = heading.replace(' ', "_");
                let heading_id = element
                    .attr("id")
                    .or_else(|| element.select(&ID).next().and_then(|el| el.attr("id")))
                    .unwrap_or(&slug);
                let mut id = heading_id.to_owned();
                if !ids.insert(id.clone()) {
                    let mut suffix = 2;
                    while !ids.insert(format!("{heading_id}-{suffix}")) {
                        suffix += 1;
                    }
                    id = format!("{heading_id}-{suffix}");
                }
                used += heading.len();
                current = WikiSection {
                    id,
                    heading,
                    ..Default::default()
                };
            }
            "a" => {
                if current.links.len() < 128
                    && let Some((path, fragment)) =
                        element.attr("href").and_then(|href| local_url(path, href))
                {
                    let label = text(element);
                    if !label.is_empty()
                        && !current
                            .links
                            .iter()
                            .any(|l| l.path == path && l.fragment == fragment)
                    {
                        current.links.push(WikiLink {
                            path,
                            label,
                            fragment,
                        });
                    }
                }
            }
            "img" => {
                if current.images.len() < 12
                    && let Some((path, _)) =
                        element.attr("src").and_then(|href| local_url(path, href))
                {
                    current.images.push(WikiImage {
                        path,
                        alt: element.attr("alt").unwrap_or("").to_owned(),
                    });
                }
            }
            _ => {
                if element.ancestors().filter_map(ElementRef::wrap).any(|p| {
                    matches!(
                        p.value().name(),
                        "p" | "li" | "dd" | "dt" | "td" | "th" | "pre" | "figcaption"
                    )
                }) {
                    continue;
                }
                let paragraph = text(element);
                if !paragraph.is_empty() {
                    used += paragraph.len();
                    current.paragraphs.push(paragraph);
                }
            }
        }
    }
    if sections.is_empty()
        && current.paragraphs.is_empty()
        && let Some(body) = html.select(&BODY).next()
    {
        let fallback = text(body);
        if !fallback.is_empty() {
            current.paragraphs.push(fallback);
        }
    }
    sections.push(current);
    Ok(WikiArticle {
        pack_id: pack_id.into(),
        path: path.into(),
        title: title.into(),
        sections,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn navigation_stays_inside_the_archive() {
        assert_eq!(
            local_url("A/B", "../C%20page#The%20Moon"),
            Some(("C page".into(), Some("The Moon".into())))
        );
        assert_eq!(
            local_url("Planet", "#Orbit"),
            Some(("Planet".into(), Some("Orbit".into())))
        );
        for link in [
            "https://elsewhere.org",
            "//elsewhere.org",
            "javascript:void",
            "file:///tmp/x",
            "data:text/html,foo",
        ] {
            assert!(local_url("Planet", link).is_none());
        }
    }
    #[test]
    fn readable_sections_preserve_local_links_and_drop_active_markup() {
        let page=extract("id","Moon","Moon",br#"<title>ignored</title><h1>Moon</h1><p>The <em>Moon</em> orbits.</p><h2><span id="Motion">Motion</span></h2><p>One <a href="./Orbit">orbit</a>.<span hidden>secret</span></p><script>alert()</script><img src="../I/moon.png" alt="Moon">"#).unwrap();
        assert_eq!(page.sections[0].paragraphs, ["The Moon orbits."]);
        assert_eq!(page.sections[1].id, "Motion");
        assert_eq!(page.sections[1].paragraphs, ["One orbit."]);
        assert_eq!(page.sections[1].links[0].path, "Orbit");
        assert_eq!(page.sections[1].images[0].path, "I/moon.png");
    }
}
