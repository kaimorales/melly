//! Offline reference archives owned by the user's local Melly profile.
mod selection;
pub use selection::{ArticleMatch, find_articles, save_articles};
mod archive;
mod browse;
pub use browse::{TitleCursor, TitlePage};
mod download;
mod partial;
pub use download::download;

mod catalog;
pub use catalog::{
    CatalogEntry, CatalogPage, catalog_editions, catalog_entry, catalog_languages, pack_examples,
    search_catalog, search_catalog_page, search_catalog_scope, subject_catalog,
};

mod library;
pub use library::WikiLibrary;

mod index;

mod article;
mod figure;

mod cluster;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPack {
    pub id: String,
    pub title: String,
    pub language: String,
    pub bytes: u64,
    pub articles: u64,
    #[serde(default)]
    pub search_ready: bool,
    #[serde(default)]
    pub indexed_articles: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiHit {
    pub pack_id: String,
    pub path: String,
    pub title: String,
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiReference {
    pub pack_id: String,
    pub path: String,
    pub title: String,
    pub section_id: String,
    pub quote: String,
    pub figures: Vec<FigureLabel>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiArticle {
    pub pack_id: String,
    pub path: String,
    pub title: String,
    pub sections: Vec<WikiSection>,
    pub original_url: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiSection {
    pub id: String,
    pub heading: String,
    pub paragraphs: Vec<String>,
    pub links: Vec<WikiLink>,
    pub images: Vec<WikiImage>,
    pub inline_links: Vec<WikiInlineLink>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WikiInlineLink {
    pub paragraph: usize,
    pub start: usize,
    pub end: usize,
    pub path: String,
    pub fragment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WikiLink {
    pub label: String,
    pub path: String,
    pub fragment: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiImage {
    pub caption: String,
    pub author: String,
    pub license: String,
    pub credit_url: Option<String>,
    pub after_paragraph: usize,
    pub path: String,
    pub alt: String,
}

/// A short label is enough for a model to select a figure. It never receives image bytes.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FigureLabel {
    pub number: u8,
    pub caption: String,
}

impl WikiSection {
    pub fn figure_labels(&self) -> Vec<FigureLabel> {
        self.images
            .iter()
            .enumerate()
            .filter_map(|(i, image)| {
                let label = if image.caption.is_empty() {
                    &image.alt
                } else {
                    &image.caption
                };
                (!label.trim().is_empty()).then(|| FigureLabel {
                    number: (i + 1) as u8,
                    caption: label.chars().take(180).collect(),
                })
            })
            .take(3)
            .collect()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct WikiProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub id: String,
    pub phase: String,
    pub completed: u64,
    pub total: u64,
}

pub type ProgressCallback = dyn Fn(&str, u64, u64) + Send + Sync;
pub type Progress<'a> = &'a (dyn Fn(&str, u64, u64) + Send + Sync + 'a);

#[cfg(test)]
mod tests;
