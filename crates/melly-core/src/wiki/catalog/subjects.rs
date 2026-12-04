use super::{CatalogEntry, CatalogPage, fetch_page};
use anyhow::{Result, ensure};
use std::collections::BTreeMap;
use tokio::sync::OnceCell;

// Subject search runs locally over edition metadata. The whole English feed currently fits on
// one page. Continue when Kiwix returns fewer entries or the catalog grows beyond that page.
const PAGE_SIZE: u32 = 128;
const MAX_EDITIONS: u32 = 4_096;

fn collect_page(
    entries: &mut BTreeMap<String, CatalogEntry>,
    page: CatalogPage,
) -> Result<Option<u32>> {
    ensure!(
        page.total <= MAX_EDITIONS && page.next.is_none_or(|n| n <= MAX_EDITIONS),
        "English Wikipedia catalog exceeds the supported size"
    );
    for entry in page.entries {
        if entry.language.split(',').any(|code| code.trim() == "eng") {
            entries.insert(entry.id.clone(), entry);
        }
    }
    Ok(page.next)
}

pub async fn subject_catalog() -> Result<Vec<CatalogEntry>> {
    static EDITIONS: OnceCell<Vec<CatalogEntry>> = OnceCell::const_new();
    let editions = EDITIONS
        .get_or_try_init(|| async {
            let mut entries = BTreeMap::new();
            let mut start = 0;
            loop {
                let page = fetch_page("", "eng", start, PAGE_SIZE, None).await?;
                let Some(next) = collect_page(&mut entries, page)? else {
                    break;
                };
                start = next;
            }
            Ok::<_, anyhow::Error>(entries.into_values().collect())
        })
        .await?;
    Ok(editions.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wiki::catalog::catalog_page;
    use uuid::Uuid;

    fn page(start: u32, records: &[(u128, &str)]) -> CatalogPage {
        let entries: String = records.iter().map(|(id, lang)| format!(
            "<entry><id>urn:uuid:{}</id><name>topic</name><language>{lang}</language><link type=\"application/x-zim\" href=\"https://download.kiwix.org/zim/wikipedia/test.zim.meta4\"/></entry>",
            Uuid::from_u128(*id)
        )).collect();
        let xml = format!(
            "<feed><totalResults>4</totalResults><startIndex>{start}</startIndex><itemsPerPage>{}</itemsPerPage>{entries}</feed>",
            records.len()
        );
        catalog_page(&xml, start, PAGE_SIZE).unwrap()
    }

    #[test]
    fn keeps_distinct_editions_across_pages_and_includes_bilingual_english() {
        let mut editions = BTreeMap::new();
        assert_eq!(
            collect_page(&mut editions, page(0, &[(1, "eng"), (2, "deu")])).unwrap(),
            Some(2)
        );
        assert_eq!(
            collect_page(&mut editions, page(2, &[(1, "eng"), (3, "deu,eng")])).unwrap(),
            None
        );
        assert_eq!(editions.len(), 2);
        assert!(editions.contains_key(&Uuid::from_u128(3).to_string()));
    }

    #[test]
    fn bounds_the_size_of_the_session_snapshot_before_adding_entries() {
        let mut editions = BTreeMap::new();
        let mut too_large = page(0, &[(1, "eng")]);
        too_large.total = MAX_EDITIONS + 1;
        assert!(collect_page(&mut editions, too_large).is_err());
        assert!(editions.is_empty());
    }
}
