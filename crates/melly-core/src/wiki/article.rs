use super::{WikiArticle, WikiInlineLink, WikiLink, WikiSection};
use anyhow::Result;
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
static CANONICAL: LazyLock<Selector> =
    LazyLock::new(|| Selector::parse("head link[rel~=canonical][href]").unwrap());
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

/// Normalize whitespace once and record link ranges in the UTF-16 units used by DOM selections.
fn paragraph_text(
    e: ElementRef<'_>,
    path: Option<&str>,
    paragraph: usize,
    budget: usize,
) -> (String, Vec<WikiInlineLink>, bool) {
    let mut out = String::new();
    let mut links: Vec<WikiInlineLink> = Vec::new();
    let mut position = 0;
    let mut space = false;
    let mut last_href = None;
    let mut truncated = false;
    for node in e.descendants() {
        let Some(value) = node.value().as_text() else {
            continue;
        };
        if node.ancestors().filter_map(ElementRef::wrap).any(hidden) {
            continue;
        }
        let href = path.and_then(|_| {
            node.ancestors()
                .filter_map(ElementRef::wrap)
                .find(|el| el.value().name() == "a")
                .and_then(|a| a.attr("href"))
        });
        let mut start = None;
        for c in value.chars() {
            if c.is_whitespace() {
                space = !out.is_empty();
                continue;
            }
            if out.len() + c.len_utf8() + usize::from(space) > budget {
                truncated = true;
                break;
            }
            if space {
                out.push(' ');
                position += 1;
                space = false;
            }
            start.get_or_insert(position);
            out.push(c);
            position += c.len_utf16();
        }
        if let (Some(href), Some(start), Some(path)) = (href, start, path) {
            if last_href == Some(href)
                && let Some(link) = links.last_mut()
            {
                link.end = position;
            } else if links.len() < 128
                && let Some((path, fragment)) = local_url(path, href)
            {
                links.push(WikiInlineLink {
                    paragraph,
                    start,
                    end: position,
                    path,
                    fragment,
                });
                last_href = Some(href);
            } else {
                last_href = None;
            }
        } else if href.is_none() {
            last_href = None;
        }
        if truncated {
            break;
        }
    }
    (out, links, truncated)
}

pub(super) fn text(e: ElementRef<'_>) -> String {
    paragraph_text(e, None, 0, 4096).0
}

pub(super) fn local_url(article_path: &str, href: &str) -> Option<(String, Option<String>)> {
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
    let bounded = &bytes[..bytes.len().min(MAX_HTML)];
    let html = Html::parse_document(&String::from_utf8_lossy(bounded));
    let reader = !pack_id.is_empty();
    let original_url = reader
        .then(|| {
            let candidate = html.select(&CANONICAL).next()?.attr("href")?;
            if candidate.len() > 2048 {
                return None;
            }
            let url = Url::parse(candidate).ok()?;
            (url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none()
                && url.port().is_none()
                && url.host_str()?.ends_with(".wikipedia.org")
                && url.path().starts_with("/wiki/"))
            .then(|| url.to_string())
        })
        .flatten();
    let mut sections = Vec::new();
    let mut current = WikiSection {
        id: "lead".into(),
        ..Default::default()
    };
    let mut ids = HashSet::from([String::from("lead")]);
    let mut used = 0;
    let mut truncated = bytes.len() > MAX_HTML;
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
                    .filter(|id| id.len() <= 2048)
                    .unwrap_or(&slug);
                let mut id = heading_id.to_owned();
                if !ids.insert(id.clone()) {
                    let mut suffix = 2;
                    while !ids.insert(format!("{heading_id}-{suffix}")) {
                        suffix += 1;
                    }
                    id = format!("{heading_id}-{suffix}");
                }
                used += heading.len() + id.len();
                current = WikiSection {
                    id,
                    heading,
                    ..Default::default()
                };
            }
            "a" => {
                if reader
                    && current.links.len() < 128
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
                        used += path.len() + label.len() + fragment.as_ref().map_or(0, String::len);
                        current.links.push(WikiLink {
                            path,
                            label,
                            fragment,
                        });
                    }
                }
            }
            "img" => {
                if reader
                    && current.images.len() < 12
                    && let Some(image) =
                        super::figure::extract(element, path, current.paragraphs.len())
                {
                    used += image.path.len()
                        + image.alt.len()
                        + image.caption.len()
                        + image.author.len()
                        + image.license.len()
                        + image.credit_url.as_ref().map_or(0, String::len);
                    current.images.push(image);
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
                let inline = reader && current.inline_links.len() < 512;
                let (paragraph, links, clipped) = paragraph_text(
                    element,
                    inline.then_some(path),
                    current.paragraphs.len(),
                    MAX_TEXT.saturating_sub(used),
                );
                truncated |= clipped;
                for link in links {
                    used += link.path.len() + link.fragment.as_ref().map_or(0, String::len);
                    current.inline_links.push(link);
                }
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
        let (fallback, links, clipped) = paragraph_text(
            body,
            reader.then_some(path),
            0,
            MAX_TEXT.saturating_sub(used),
        );
        truncated |= clipped;
        current.inline_links.extend(links);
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
        original_url,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn figures_keep_their_own_caption_and_credit() {
        let page = extract("pack", "Orbits", "Orbits", br#"
          <p>Introduction.</p><figure><a href="https://commons.wikimedia.org/wiki/File:Moon.png"><img src="../I/moon.png" alt="Orbit"></a>
          <figcaption>Orbital plane. <span itemprop="creator">Sample artist</span> <a rel="license">CC BY</a></figcaption></figure>
          <p>Details.</p><figure><img src="./diagram.webp"><figcaption>Second figure.</figcaption></figure>
          <img src="//example.com/tracker.png">
        "#).unwrap();
        let images = &page.sections[0].images;
        assert_eq!(images.len(), 2);
        assert_eq!(images[0].after_paragraph, 1);
        assert_eq!(images[0].author, "Sample artist");
        assert_eq!(images[0].license, "CC BY");
        assert_eq!(
            images[0].credit_url.as_deref(),
            Some("https://commons.wikimedia.org/wiki/File:Moon.png")
        );
        assert_eq!(images[1].caption, "Second figure.");
        assert!(
            images[1].author.is_empty()
                && images[1].license.is_empty()
                && images[1].credit_url.is_none()
        );
    }
    #[test]
    fn original_article_link_comes_from_wikipedia_canonical_metadata() {
        let page = |url: &str| {
            let markup = format!(
                "<head><link rel='canonical' href='{url}'></head><body><p>Orbit.</p></body>"
            );
            extract("pack", "Orbit", "Orbit", markup.as_bytes())
                .unwrap()
                .original_url
        };
        assert_eq!(
            page("https://fr.wikipedia.org/wiki/Orbite").as_deref(),
            Some("https://fr.wikipedia.org/wiki/Orbite")
        );
        for other in [
            "https://en.wikipedia.org.example/wiki/Orbit",
            "http://en.wikipedia.org/wiki/Orbit",
            "https://en.wikipedia.org@elsewhere.org/wiki/Orbit",
        ] {
            assert!(page(other).is_none());
        }
    }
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
    fn inline_offsets_match_normalized_js_text_even_when_labels_repeat() {
        let article = extract(
            "pack",
            "Moon",
            "Moon",
            "<p>🌙 Moon, then <a href='Orbit#axis'> Moon   <em>orbit</em></a> and Moon.</p>"
                .as_bytes(),
        )
        .unwrap();
        let section = &article.sections[0];
        assert_eq!(section.paragraphs[0], "🌙 Moon, then Moon orbit and Moon.");
        let link = &section.inline_links[0];
        let text: Vec<_> = section.paragraphs[link.paragraph].encode_utf16().collect();
        assert_eq!(
            String::from_utf16(&text[link.start..link.end]).unwrap(),
            "Moon orbit"
        );
        assert_eq!(link.start, 14);
        assert_eq!(link.fragment.as_deref(), Some("axis"));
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
