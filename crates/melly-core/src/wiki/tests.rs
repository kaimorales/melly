//! A tiny standards-format ZIM with a compressed cluster. Every byte of its content is synthetic.
use super::*;
use md5::{Digest, Md5};
use std::{fs, path::Path};
use tempfile::tempdir;
use tokio_util::sync::CancellationToken;

fn fixture(path: &Path) {
    let articles = [
        (
            b'C',
            0,
            "Libration",
            "Libration",
            "<h2 id='Geometry'>Geometry</h2><p>The angle of view shifts slightly.</p>",
        ),
        (
            b'C',
            0,
            "Moon",
            "Moon",
            "<p>Earth has a natural satellite.</p><h2 id='Motion'>Motion</h2><p>Tycho stays visible because the same lunar face points toward Earth.</p><p>See <a href='./Libration#Geometry'>libration</a>.</p>",
        ),
        (b'M', 1, "Language", "Language", "eng"),
        (b'M', 1, "Title", "Title", "Night sky"),
    ];
    let mut data = vec![0u8; 80];
    data.extend_from_slice(b"text/html\0text/plain\0\0");
    let mut offsets = Vec::new();
    let mut blobs = Vec::new();
    for (i, (ns, mime, url, title, content)) in articles.iter().enumerate() {
        offsets.push(data.len() as u64);
        data.extend_from_slice(&(*mime as u16).to_le_bytes());
        data.push(0);
        data.push(*ns);
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&(i as u32).to_le_bytes());
        data.extend_from_slice(url.as_bytes());
        data.push(0);
        data.extend_from_slice(title.as_bytes());
        data.push(0);
        blobs.push(content.as_bytes());
    }
    let dir = data.len() as u64;
    for off in &offsets {
        data.extend_from_slice(&off.to_le_bytes());
    }
    let cluster_ptr = data.len() as u64;
    data.extend_from_slice(&(cluster_ptr + 8).to_le_bytes());
    let mut cluster = Vec::new();
    let mut at = ((blobs.len() + 1) * 4) as u32;
    cluster.extend_from_slice(&at.to_le_bytes());
    for b in &blobs {
        at += b.len() as u32;
        cluster.extend_from_slice(&at.to_le_bytes());
    }
    for b in blobs {
        cluster.extend_from_slice(b);
    }
    data.push(5);
    data.extend(zstd::encode_all(cluster.as_slice(), 1).unwrap());
    let end = data.len() as u64;
    data[..4].copy_from_slice(&72173914u32.to_le_bytes());
    data[4..6].copy_from_slice(&6u16.to_le_bytes());
    data[6..8].copy_from_slice(&3u16.to_le_bytes());
    data[8..24].copy_from_slice(&[0x41; 16]);
    data[24..28].copy_from_slice(&(articles.len() as u32).to_le_bytes());
    data[28..32].copy_from_slice(&1u32.to_le_bytes());
    data[32..40].copy_from_slice(&dir.to_le_bytes());
    data[40..48].copy_from_slice(&u64::MAX.to_le_bytes());
    data[48..56].copy_from_slice(&cluster_ptr.to_le_bytes());
    data[56..64].copy_from_slice(&80u64.to_le_bytes());
    data[64..72].fill(0xff);
    data[72..80].copy_from_slice(&end.to_le_bytes());
    let checksum = Md5::digest(&data);
    data.extend_from_slice(&checksum);
    fs::write(path, data).unwrap();
}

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
    let link = &article.sections.last().unwrap().links[0];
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
    eprintln!("Testing {} ({})", entry.title, entry.edition);
    let tmp = tempdir().unwrap();
    let library = std::sync::Arc::new(WikiLibrary::new(tmp.path().join("packs")));
    let pack = download(
        library.clone(),
        entry,
        CancellationToken::new(),
        std::sync::Arc::new(|_, _, _| {}),
    )
    .await
    .unwrap();
    assert!(pack.articles > 0);
    let results = library.references(&term, Some(&pack.id), 3).unwrap();
    assert!(!results.is_empty());
    let hit = &results[0];
    let article = library.article(&hit.pack_id, &hit.path).unwrap();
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
