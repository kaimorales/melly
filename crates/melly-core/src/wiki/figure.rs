//! Metadata supplied with a particular figure by its archive.
use super::{
    WikiImage,
    article::{local_url, text},
};
use scraper::{ElementRef, Selector};
use std::sync::LazyLock;
use url::Url;

static CAPTION: LazyLock<Selector> =
    LazyLock::new(|| Selector::parse("figcaption,.thumbcaption").unwrap());
static AUTHOR: LazyLock<Selector> = LazyLock::new(|| {
    Selector::parse(
        "[itemprop='creator'],[itemprop='author'],.licensetpl_attr,.fn[typeof='Person']",
    )
    .unwrap()
});
static LICENSE: LazyLock<Selector> = LazyLock::new(|| {
    Selector::parse("[rel~='license'],[itemprop='license'],.licensetpl_short").unwrap()
});
static LINK: LazyLock<Selector> = LazyLock::new(|| Selector::parse("a[href]").unwrap());

fn value(el: ElementRef<'_>, attr: &str) -> Option<String> {
    el.attr(attr)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(512).collect())
}
fn metadata(el: ElementRef<'_>) -> String {
    value(el, "content").unwrap_or_else(|| text(el).chars().take(512).collect())
}

fn file_credit_link(href: &str) -> Option<String> {
    if href.len() > 2048 {
        return None;
    }
    let url = if href.starts_with("//") {
        Url::parse(&format!("https:{href}")).ok()?
    } else {
        Url::parse(href).ok()?
    };
    let host = url.host_str()?;
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && (host == "commons.wikimedia.org" || host.ends_with(".wikipedia.org"))
        && url.path().starts_with("/wiki/File:"))
    .then(|| url.to_string())
}

pub(super) fn extract(
    img: ElementRef<'_>,
    article: &str,
    after_paragraph: usize,
) -> Option<WikiImage> {
    let (path, _) = local_url(article, img.attr("src")?)?;
    let mut figure = WikiImage {
        path,
        alt: value(img, "alt").unwrap_or_default(),
        after_paragraph,
        author: value(img, "data-file-author").unwrap_or_default(),
        license: value(img, "data-file-license").unwrap_or_default(),
        ..Default::default()
    };
    let wrapper = img.ancestors().filter_map(ElementRef::wrap).find(|node| {
        node.value().name() == "figure" || node.value().classes().any(|c| c == "thumbinner")
    });
    let file_link = img
        .ancestors()
        .filter_map(ElementRef::wrap)
        .find(|n| n.value().name() == "a")
        .and_then(|a| a.attr("href"));
    figure.credit_url = file_link.and_then(file_credit_link);
    if let Some(wrapper) = wrapper {
        if let Some(caption) = wrapper.select(&CAPTION).next() {
            figure.caption = text(caption).chars().take(1200).collect();
        }
        if figure.author.is_empty() {
            figure.author = value(wrapper, "data-file-author")
                .or_else(|| wrapper.select(&AUTHOR).next().map(metadata))
                .unwrap_or_default();
        }
        if figure.license.is_empty() {
            figure.license = value(wrapper, "data-file-license")
                .or_else(|| {
                    wrapper.select(&LICENSE).next().map(|el| {
                        let label = metadata(el);
                        if label.is_empty() {
                            value(el, "href").unwrap_or_default()
                        } else {
                            label
                        }
                    })
                })
                .unwrap_or_default();
        }
        if figure.credit_url.is_none() {
            figure.credit_url = wrapper
                .select(&LINK)
                .take(24)
                .find_map(|link| file_credit_link(link.attr("href")?));
        }
    }
    Some(figure)
}
