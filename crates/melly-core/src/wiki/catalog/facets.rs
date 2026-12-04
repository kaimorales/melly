use super::{CatalogEntry, CatalogPage, PAGE_SIZE, fetch_page, language_code};
use anyhow::Result;
use std::collections::BTreeSet;
use tokio::sync::OnceCell;

pub(super) const FACET_PAGE_SIZE: u32 = 1500;

struct CatalogFacets {
    languages: Vec<String>,
    full: Vec<CatalogEntry>,
}

pub(super) fn collect_languages(languages: &mut BTreeSet<String>, entries: &[CatalogEntry]) {
    for entry in entries {
        languages.extend(
            entry
                .language
                .split(',')
                .map(str::trim)
                .filter(|code| language_code(code))
                .map(str::to_owned),
        );
    }
}

fn whole_language(collection: &str) -> bool {
    collection
        .strip_prefix("wikipedia_")
        .and_then(|key| key.strip_suffix("_all"))
        .is_some_and(|language| !language.is_empty() && !language.contains('_'))
}

async fn facets() -> Result<&'static CatalogFacets> {
    // OPDS offers neither a whole-language collection filter nor Wikipedia-only language facets.
    // Share the metadata scan between the two explicit actions. Ordinary browsing just reads a page.
    static FACETS: OnceCell<CatalogFacets> = OnceCell::const_new();
    FACETS
        .get_or_try_init(|| async {
            let mut languages = BTreeSet::new();
            let mut full = Vec::new();
            let mut start = 0;
            loop {
                let page = fetch_page("", "", start, FACET_PAGE_SIZE, None).await?;
                collect_languages(&mut languages, &page.entries);
                full.extend(
                    page.entries
                        .into_iter()
                        .filter(|entry| whole_language(&entry.collection)),
                );
                let Some(next) = page.next else { break };
                start = next;
            }
            full.sort_by(|a, b| {
                (&a.language, &a.collection, a.bytes).cmp(&(&b.language, &b.collection, b.bytes))
            });
            Ok(CatalogFacets {
                languages: languages.into_iter().collect(),
                full,
            })
        })
        .await
}

pub async fn catalog_languages() -> Result<Vec<String>> {
    Ok(facets().await?.languages.clone())
}

pub(super) async fn full_wikipedias(
    query: &str,
    language: &str,
    start: u32,
) -> Result<CatalogPage> {
    let words: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut entries = Vec::new();
    let mut total = 0;
    for entry in &facets().await?.full {
        if !language.is_empty() && !entry.language.split(',').any(|l| l.trim() == language) {
            continue;
        }
        if !words.is_empty() {
            let text = format!(
                "{} {} {} {}",
                entry.title, entry.description, entry.collection, entry.language
            )
            .to_lowercase();
            if !words.iter().all(|word| text.contains(word)) {
                continue;
            }
        }
        if total >= start && entries.len() < PAGE_SIZE as usize {
            entries.push(entry.clone());
        }
        total += 1;
    }
    let next = start.checked_add(PAGE_SIZE).filter(|end| *end < total);
    Ok(CatalogPage {
        entries,
        next,
        total,
    })
}

#[cfg(test)]
mod tests {
    use super::whole_language;
    #[test]
    fn distinguishes_whole_language_collections_from_thematic_selections() {
        assert!(whole_language("wikipedia_en_all"));
        assert!(whole_language("wikipedia_zh-yue_all"));
        assert!(whole_language("wikipedia_simple_all"));
        for name in [
            "wikipedia_en_ray-charles",
            "wikipedia_ja_100",
            "wikipedia_en_baseball_all",
            "wikipedia__all",
            "wikibooks_en_all",
        ] {
            assert!(!whole_language(name));
        }
    }
}
