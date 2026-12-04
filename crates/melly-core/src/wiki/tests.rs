//! A tiny standards-format ZIM with a compressed cluster. Every byte of its content is synthetic.
use super::*;
use std::{fs, path::Path};
use tempfile::tempdir;
use tokio_util::sync::CancellationToken;

#[path = "../../tests/fixtures/night_sky.rs"]
mod night_sky;
use night_sky::fixture;

#[test]
fn installed_archive_can_answer_a_question_without_the_title() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("fixture.zim");
    fixture(&source);
    let root = temp.path().join("library");
    let lib = WikiLibrary::new(root.clone());
    let token = CancellationToken::new();
    let pack = lib.import(&source, &token, &|_, _, _| {}).unwrap();
    assert_eq!(pack.title, "Night sky");
    assert_eq!(pack.articles, 2);
    let fresh = WikiLibrary::new(root);
    let citations = fresh
        .references("Why did Tycho stay visible?", None, 3)
        .unwrap();
    assert_eq!(citations[0].title, "Moon");
    assert_eq!(citations[0].section_id, "Motion");
    assert!(citations[0].quote.contains("Tycho"));
    let article = fresh.article(&pack.id, &citations[0].path).unwrap();
    let section = article.sections.last().unwrap();
    let figure = &section.images[0];
    assert_eq!(figure.caption, "Two viewpoints of the same hemisphere.");
    assert_eq!(figure.after_paragraph, 2);
    assert_eq!(
        (&figure.author, &figure.license),
        (&"Test observatory".to_owned(), &"CC0".to_owned())
    );
    assert_eq!(citations[0].figures[0].number, 1);
    assert!(
        fresh
            .image(&pack.id, &figure.path)
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR")
    );
    let link = &section.links[0];
    assert_eq!(link.fragment.as_deref(), Some("Geometry"));
    assert_eq!(
        fresh.article(&pack.id, &link.path).unwrap().sections[0].id,
        "Geometry"
    );
    assert!(fresh.search("", Some(&pack.id), 1).unwrap().len() == 1);
    assert_eq!(
        fresh.import(&source, &token, &|_, _, _| {}).unwrap().id,
        pack.id
    );
    assert_eq!(fresh.packs().unwrap().len(), 1);
    fresh.remove(&pack.id).unwrap();
    assert!(fresh.packs().unwrap().is_empty());
    assert!(fresh.article(&pack.id, "Moon").is_err());
    assert!(source.is_file());
}
#[test]
fn corruption_and_cancellation_publish_no_partial_pack() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("fixture.zim");
    fixture(&source);
    let root = temp.path().join("library");
    let lib = WikiLibrary::new(root.clone());
    let token = CancellationToken::new();
    let cancel = token.clone();
    assert!(
        lib.import(&source, &token, &|phase, _, _| {
            if phase == "titles" {
                cancel.cancel();
            }
        })
        .is_err()
    );
    assert!(fs::read_dir(&root).unwrap().next().is_none());
    let mut bytes = fs::read(&source).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&source, bytes).unwrap();
    assert!(
        lib.import(&source, &CancellationToken::new(), &|_, _, _| {})
            .is_err()
    );
    assert!(fs::read_dir(&root).unwrap().next().is_none());
    assert!(lib.remove("../unrelated").is_err());
}

#[test]
#[ignore = "uses a separately supplied libzim-produced fixture"]
fn reads_external_zim_fixture() {
    let archive =
        std::env::var("MELLY_TEST_ZIM").expect("Set MELLY_TEST_ZIM to an external ZIM archive");
    let temp = tempdir().unwrap();
    let library = WikiLibrary::new(temp.path().join("packs"));
    let pack = library
        .import(
            Path::new(&archive),
            &CancellationToken::new(),
            &|_, _, _| {},
        )
        .unwrap();
    assert!(pack.articles > 0);
    let sample = library.search("", Some(&pack.id), 3).unwrap();
    assert!(!sample.is_empty());
    assert!(
        !library
            .article(&pack.id, &sample[0].path)
            .unwrap()
            .sections
            .is_empty()
    );
}

#[tokio::test]
#[ignore = "downloads a small public Wikipedia archive from Kiwix"]
async fn real_catalog_download_index_and_search() {
    let term = std::env::var("MELLY_TEST_KIWIX_TERM").unwrap_or_else(|_| "Ray Charles".into());
    let entries = search_catalog(&term).await.unwrap();
    let entry = entries
        .into_iter()
        .filter(|e| e.bytes > 0 && e.bytes <= 35 * 1024 * 1024)
        .min_by_key(|e| e.bytes)
        .expect("Select a catalog term with an edition smaller than 35 MiB");
    use std::{
        sync::{Arc, Mutex},
        time::Instant,
    };
    eprintln!("Testing {} ({})", entry.title, entry.edition);
    let tmp = tempdir().unwrap();
    let folder = tmp.path().join("packs");
    let library = Arc::new(WikiLibrary::new(folder.clone()));
    let pause = CancellationToken::new();
    let stop = pause.clone();
    let started = Instant::now();
    let err = download(
        library.clone(),
        entry.clone(),
        pause,
        Arc::new(move |phase, done, _| {
            if phase == "downloading" && done >= 2 * 1024 * 1024 {
                stop.cancel();
            }
        }),
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("cancelled"));
    drop(library);
    let library = Arc::new(WikiLibrary::new(folder.clone()));
    let paused = library.paused_downloads().unwrap().pop().unwrap();
    assert!(paused.completed >= 2 * 1024 * 1024 && paused.completed < paused.total);
    eprintln!(
        "Paused with {} of {} bytes. Restarting.",
        paused.completed, paused.total
    );
    let restored = catalog_entry(&paused.id).await.unwrap();
    let previous = Mutex::new(String::new());
    let first_offset = Arc::new(std::sync::OnceLock::new());
    let offset = first_offset.clone();
    let pack = download(
        library.clone(),
        restored,
        CancellationToken::new(),
        Arc::new(move |phase, done, total| {
            let mut prev = previous.lock().unwrap();
            if *prev != phase {
                eprintln!("{phase} at {:?} ({done}/{total})", started.elapsed());
                *prev = phase.into();
            }
            if phase == "downloading" {
                let _ = offset.set(done);
            }
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        first_offset.get(),
        Some(&paused.completed),
        "mirror must resume the retained bytes"
    );
    assert!(library.paused_downloads().unwrap().is_empty());
    assert!(pack.articles > 0);
    eprintln!(
        "Indexed in {:?}. Archive {} B, index {} B.",
        started.elapsed(),
        pack.bytes,
        std::fs::metadata(folder.join(&pack.id).join("index.sqlite3"))
            .unwrap()
            .len()
    );
    drop(library);
    let cold = Instant::now();
    let library = WikiLibrary::new(folder);
    assert!(library.packs().unwrap()[0].search_ready);
    let discovery = cold.elapsed();
    let lookup = Instant::now();
    let results = library.references(&term, Some(&pack.id), 3).unwrap();
    assert!(!results.is_empty());
    let hit = &results[0];
    let query_elapsed = lookup.elapsed();
    let open = Instant::now();
    let article = library.article(&hit.pack_id, &hit.path).unwrap();
    eprintln!(
        "New instance: list {discovery:?}, offline evidence {query_elapsed:?}, article {:?}",
        open.elapsed()
    );
    assert!(
        article
            .sections
            .iter()
            .any(|s| s.id == hit.section_id && s.paragraphs.iter().any(|p| p.contains(&hit.quote)))
    );
    eprintln!(
        "{} articles indexed; offline citation reopened in {}.",
        pack.articles, article.title
    );
}

#[test]
fn titles_open_and_indexing_resumes_after_restart() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("moon.zim");
    fixture(&source);
    let folder = temp.path().join("library");
    let lib = WikiLibrary::new(folder.clone());
    let token = CancellationToken::new();
    let err = lib
        .import(&source, &token, &|phase, current, _| {
            if phase == "indexing" && current == 0 {
                let pack = lib.packs().unwrap().pop().unwrap();
                assert!(!pack.search_ready);
                assert_eq!(
                    lib.search("Moo", Some(&pack.id), 2).unwrap()[0].title,
                    "Moon"
                );
                assert!(lib.remove(&pack.id).is_err());
                token.cancel();
            }
        })
        .unwrap_err();
    assert!(err.to_string().contains("cancelled"));
    let reopened = WikiLibrary::new(folder);
    let pack = reopened.packs().unwrap().pop().unwrap();
    assert!(!pack.search_ready);
    let indexed = reopened
        .index(&pack.id, &CancellationToken::new(), &|_, _, _| {})
        .unwrap();
    assert!(indexed.search_ready);
    assert_eq!(indexed.indexed_articles, indexed.articles);
    assert_eq!(
        reopened.references("Tycho", None, 1).unwrap()[0].section_id,
        "Motion"
    );
}

#[test]
fn startup_reclaims_abandoned_imports_but_preserves_active_stages() {
    let temp = tempdir().unwrap();
    let base = temp.path().to_owned();
    let library = WikiLibrary::new(base.clone());
    let stage = library.stage().unwrap();
    let orphan = base.join(".staging-crashed");
    fs::create_dir(&orphan).unwrap();
    fs::write(orphan.join("stage.lock"), []).unwrap();
    fs::write(orphan.join("archive.zim"), [0; 32]).unwrap();
    let reopened = WikiLibrary::new(base);
    assert!(reopened.packs().unwrap().is_empty());
    assert!(stage.path().exists());
    assert!(!orphan.exists());
}

#[tokio::test]
#[ignore = "downloads an illustrated public Kiwix archive under 35 MiB"]
async fn live_illustrated_edition_resolves_a_figure_from_its_source() {
    use std::sync::Arc;
    let entry = search_catalog("Ray Charles").await.unwrap().into_iter()
        .find(|entry| entry.pictures == Some(true) && entry.bytes > 0 && entry.bytes < 35 * 1024 * 1024)
        .expect("The illustrated Ray Charles collection is not currently available within the test size limit");
    let profile = tempdir().unwrap();
    let library = Arc::new(WikiLibrary::new(profile.path().join("packs")));
    let pack = download(
        library.clone(),
        entry,
        CancellationToken::new(),
        Arc::new(|_, _, _| {}),
    )
    .await
    .unwrap();
    let articles = library.search("Ray Charles", Some(&pack.id), 8).unwrap();
    for hit in articles {
        let article = library.article(&pack.id, &hit.path).unwrap();
        for section in &article.sections {
            for label in section.figure_labels() {
                let image = &section.images[usize::from(label.number) - 1];
                if let Ok(bytes) = library.image(&pack.id, &image.path) {
                    assert!(bytes.starts_with("data:image/"));
                    assert!(
                        article
                            .original_url
                            .as_deref()
                            .is_some_and(|url| url.starts_with("https://en.wikipedia.org/wiki/"))
                    );
                    eprintln!(
                        "Reopened archived figure from {} / {} with label {:?}",
                        article.title, section.id, label.caption
                    );
                    return;
                }
            }
        }
    }
    panic!("No labeled local raster figure could be opened from the illustrated edition");
}
