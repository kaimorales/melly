use super::*;
use crate::{
    projects::{ProjectFile, text_passages},
    storage::Store,
};
use uuid::Uuid;

fn wiki() -> StudySource {
    StudySource {
        kind: SourceKind::Wiki,
        id: "[\"pack\",\"A/Moon\"]".into(),
        locator: "Orbit".into(),
        title: "Moon".into(),
        quote: "The Moon rotates once in each orbit.".into(),
    }
}
fn input() -> NoteInput {
    NoteInput {
        id: Uuid::new_v4().to_string(),
        expected_version: None,
        source: Some(wiki()),
        body: "I recognized Tycho's rim.".into(),
        question: "Why was the rim always visible?".into(),
    }
}
fn indexed(store: &Store, project: &str, name: &str, words: &str) -> StudySource {
    let id = Uuid::new_v4().to_string();
    let file = ProjectFile {
        id: id.clone(),
        folder_id: project.into(),
        name: name.into(),
        bytes: words.len() as u64,
        revision: "1".into(),
        linked_path: None,
    };
    store
        .index_project_file(&file, &text_passages(words, Some(2)))
        .unwrap();
    StudySource {
        kind: SourceKind::File,
        id,
        locator: "page:2".into(),
        title: name.into(),
        quote: words.into(),
    }
}

#[test]
fn notes_survive_restart_and_report_stale_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profile.sqlite");
    let (mut n, p) = {
        let db = Store::open(&path).unwrap();
        let p = db.create_folder("Astronomy").unwrap().id;
        let n = input();
        db.study_save_note(&p, &n).unwrap();
        (n, p)
    };
    let db = Store::open(&path).unwrap();
    assert_eq!(db.study_note(&p, &n.id).unwrap().source, Some(wiki()));
    assert_eq!(db.study_save_note(&p, &n).unwrap().summary.version, 1);
    n.expected_version = Some(1);
    n.body = "Revised explanation".into();
    assert_eq!(db.study_save_note(&p, &n).unwrap().summary.version, 2);
    n.body = "Stale changes".into();
    assert!(db.study_save_note(&p, &n).is_err());
    assert!(db.study_delete_note(&p, &n.id, 1).is_err());
    db.study_delete_note(&p, &n.id, 2).unwrap();
    assert!(db.study_save_note(&p, &n).is_err());
    n.expected_version = None;
    assert!(db.study_save_note(&p, &n).is_err());
}

#[test]
fn source_scope_and_removed_file_snapshot_are_preserved() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let other = db.create_folder("Other").unwrap().id;
    let mut n = input();
    n.source = Some(indexed(&db, &other, "other.md", "Private in that project"));
    assert!(db.study_save_note(&p, &n).is_err());
    n.source = Some(indexed(&db, &p, "orbit.pdf", "The orbit was elliptical."));
    db.study_save_note(&p, &n).unwrap();
    db.conn
        .execute(
            "DELETE FROM project_files WHERE id=?1",
            [&n.source.as_ref().unwrap().id],
        )
        .unwrap();
    assert_eq!(
        db.study_note(&p, &n.id).unwrap().source.unwrap().quote,
        n.source.as_ref().unwrap().quote
    );
    n.expected_version = Some(1);
    n.body = "Retained after removal".into();
    db.study_save_note(&p, &n).unwrap();
    assert!(db.study_note(&other, &n.id).is_err());
    db.set_project_archived(&p, true).unwrap();
    assert!(db.study_notes(&p, "", None).is_err());
}

#[test]
fn suggestions_require_confirmation_and_stay_in_their_project() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let other = db.create_folder("Other").unwrap().id;
    let local = indexed(&db, &p, "sketch.pdf", "Tycho has a recognizable rim.");
    let foreign = indexed(&db, &other, "foreign.pdf", "Tycho has a recognizable rim.");
    let n = input();
    db.study_save_note(&p, &n).unwrap();
    assert_eq!(
        db.study_suggestions(&p, &n.id, "Tycho").unwrap(),
        vec![local.clone()]
    );
    assert!(db.study_backlinks(&p, &local).unwrap().is_empty());
    assert!(db.study_link(&p, &n.id, &foreign).is_err());
    db.study_link(&p, &n.id, &local).unwrap();
    db.study_link(&p, &n.id, &local).unwrap();
    assert_eq!(db.study_note(&p, &n.id).unwrap().links.len(), 1);
    assert_eq!(db.study_backlinks(&p, &local).unwrap()[0].id, n.id);
    assert!(db.study_backlinks(&other, &local).unwrap().is_empty());
    db.study_unlink(&p, &n.id, &local).unwrap();
    assert!(db.study_backlinks(&p, &local).unwrap().is_empty());
}

#[test]
fn local_search_and_citations_respect_scope_and_stable_pagination() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let other = db.create_folder("Other").unwrap().id;
    for _ in 0..44 {
        db.study_save_note(&p, &input()).unwrap();
    }
    let page = db.study_notes(&p, "Tycho", None).unwrap();
    assert_eq!(page.items.len(), 40);
    let next = db.study_notes(&p, "Tycho", page.next.as_ref()).unwrap();
    assert_eq!(next.items.len(), 4);
    assert!(next.next.is_none());
    assert!(
        next.items
            .iter()
            .all(|n| !page.items.iter().any(|o| o.id == n.id))
    );
    let chat = db.create_chat(Some(&other)).unwrap();
    assert!(db.study_references(&chat.id, "Tycho").unwrap().is_empty());
    let chat = db.create_chat(Some(&p)).unwrap();
    let refs = db.study_references(&chat.id, "Tycho").unwrap();
    assert_eq!(refs.len(), 5);
    assert!(
        refs.iter()
            .all(|s| s.kind == "study" && db.study_note(&p, &s.id).is_ok())
    );
}

#[test]
fn recall_uses_self_rating_and_retries_do_not_advance_schedule_twice() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let n = input();
    db.study_save_note(&p, &n).unwrap();
    assert_eq!(db.study_due(&p).unwrap()[0].id, n.id);
    let draft = AttemptDraft {
        context: None,
        answer: "One spin per orbit".into(),
        used_hint: true,
    };
    db.study_save_draft(&p, &n.id, 1, &draft).unwrap();
    assert!(
        db.study_attempt_draft(&p, &n.id)
            .unwrap()
            .unwrap()
            .used_hint
    );
    let mut attempt = ReviewInput {
        id: Uuid::new_v4().to_string(),
        expected_version: 1,
        answer: draft.answer,
        rating: Rating::Good,
        used_hint: true,
    };
    let now = current_time();
    let saved = db.study_review_at(&p, &n.id, &attempt, now).unwrap();
    assert_eq!(saved.summary.due_at, Some(now + 2 * 86_400_000));
    assert_eq!(saved.summary.version, 2);
    assert_eq!(
        db.study_review_at(&p, &n.id, &attempt, now + 10)
            .unwrap()
            .summary
            .version,
        2
    );
    assert!(db.study_due(&p).unwrap().is_empty());
    assert!(db.study_attempt_draft(&p, &n.id).unwrap().is_none());
    attempt.id = Uuid::new_v4().to_string();
    assert!(db.study_review_at(&p, &n.id, &attempt, now).is_err());
    attempt.expected_version = 2;
    attempt.rating = Rating::Again;
    assert_eq!(
        db.study_review_at(&p, &n.id, &attempt, now)
            .unwrap()
            .summary
            .due_at,
        Some(now + 600_000)
    );
    assert_eq!(db.study_history(&p, &n.id).unwrap().len(), 2);
}

#[test]
fn archives_and_deletions_leave_no_orphaned_learning_data() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let n = input();
    db.study_save_note(&p, &n).unwrap();
    let file = indexed(&db, &p, "paper.pdf", "Tycho is a crater.");
    db.study_link(&p, &n.id, &file).unwrap();
    let attempt = ReviewInput {
        id: Uuid::new_v4().to_string(),
        expected_version: 1,
        answer: "Orbit.".into(),
        rating: Rating::Easy,
        used_hint: false,
    };
    db.study_review(&p, &n.id, &attempt).unwrap();
    db.conn
        .execute("DELETE FROM folders WHERE id=?1", [&p])
        .unwrap();
    for table in [
        "study_notes",
        "study_links",
        "study_attempts",
        "study_notes_fts",
    ] {
        let count: i64 = db
            .conn
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}

#[test]
fn backup_restores_original_passages_reviews_and_drafts_under_fresh_scoped_ids() {
    use crate::{
        learning::{ReadingKind, ReadingLocation, ReadingSelection},
        portable::Backup,
    };
    let directory = tempfile::tempdir().unwrap();
    let db = Store::open(&directory.path().join("source.sqlite")).unwrap();
    let p = db.create_project("Observations").unwrap().id;
    let chat = db.create_chat(Some(&p)).unwrap();
    let mut n = input();
    // A removed external file keeps the note's original excerpt without granting a future filesystem path.
    n.source = Some(indexed(
        &db,
        &p,
        "external.md",
        "Tycho’s crater rim was still visible.",
    ));
    let external_id = n.source.as_ref().unwrap().id.clone();
    db.study_save_note(&p, &n).unwrap();
    db.conn
        .execute("DELETE FROM project_files WHERE id=?1", [&external_id])
        .unwrap();
    let bytes = b"Tycho appears in the sketches.";
    let managed = ProjectFile {
        id: Uuid::new_v4().to_string(),
        folder_id: p.clone(),
        name: "paper.md".into(),
        bytes: bytes.len() as u64,
        revision: crate::linked::revision(bytes),
        linked_path: None,
    };
    let file_dir = crate::projects::project_directory(&db.project_root().unwrap(), &p)
        .unwrap()
        .join(&managed.id);
    std::fs::create_dir(&file_dir).unwrap();
    std::fs::write(file_dir.join(&managed.name), bytes).unwrap();
    db.index_project_file(
        &managed,
        &text_passages(std::str::from_utf8(bytes).unwrap(), None),
    )
    .unwrap();
    let dest = StudySource {
        kind: SourceKind::File,
        id: managed.id.clone(),
        locator: "lines:1-1".into(),
        title: managed.name.clone(),
        quote: "Tycho appears".into(),
    };
    db.study_link(&p, &n.id, &dest).unwrap();
    let attempt = ReviewInput {
        id: Uuid::new_v4().to_string(),
        expected_version: 1,
        answer: "The viewing orientation stays similar.".into(),
        rating: Rating::Good,
        used_hint: false,
    };
    let reviewed = db.study_review(&p, &n.id, &attempt).unwrap();
    db.study_save_draft(
        &p,
        &n.id,
        reviewed.summary.version,
        &AttemptDraft {
            context: None,
            answer: "I wonder whether phases affect this.".into(),
            used_hint: true,
        },
    )
    .unwrap();
    let own_note = db.study_references(&chat.id, "Tycho").unwrap().remove(0);
    let selection = |s: &StudySource| {
        ReadingSelection {
            location: ReadingLocation {
                kind: ReadingKind::File,
                id: s.id.clone(),
                locator: s.locator.clone(),
            },
            quote: s.quote.clone(),
            title: s.title.clone(),
        }
        .into_source()
        .unwrap()
    };
    let citations = [
        own_note,
        selection(&dest),
        selection(n.source.as_ref().unwrap()),
    ];
    let msg = db
        .insert_message(&chat.id, "assistant", "", "streaming", None, None, None)
        .unwrap();
    db.finish_message(
        &msg.id,
        &format!("See [my note](melly-source:{})", n.id),
        "complete",
        &citations,
    )
    .unwrap();
    let backup = db
        .backup(Some(&p), |p| Ok(std::fs::read(p)?))
        .unwrap()
        .bytes()
        .unwrap();
    let other = tempfile::tempdir().unwrap();
    let target = Store::open(&other.path().join("target.sqlite")).unwrap();
    let result = target
        .restore_backup(Backup::from_bytes(&backup).unwrap())
        .unwrap();
    assert_eq!(result.study_notes, 1);
    let project = target.folders().unwrap()[0].id.clone();
    let note_id = target
        .study_notes(&project, "", None)
        .unwrap()
        .items
        .remove(0)
        .id;
    let note = target.study_note(&project, &note_id).unwrap();
    assert_ne!(note_id, n.id);
    assert_ne!(note.source.as_ref().unwrap().id, external_id);
    assert_eq!(
        note.source.as_ref().unwrap().quote,
        n.source.as_ref().unwrap().quote
    );
    let new_file = &target.project_files(&project).unwrap()[0];
    assert_eq!(note.links[0].id, new_file.id);
    assert_eq!(note.summary.due_at, reviewed.summary.due_at);
    assert_eq!(
        target.study_history(&project, &note_id).unwrap()[0].answer,
        attempt.answer
    );
    assert!(
        target
            .study_attempt_draft(&project, &note_id)
            .unwrap()
            .unwrap()
            .used_hint
    );
    let messages = target
        .messages(&target.chats().unwrap()[0].id, None)
        .unwrap();
    let m = &messages[0];
    assert_eq!(m.sources[0].id, note_id);
    assert!(m.content.contains(&format!("melly-source:{note_id}")));
    assert_eq!(m.sources[1].reading.as_ref().unwrap().id, new_file.id);
    assert!(m.sources[2].reading.is_none());
    assert_eq!(m.sources[2].kind, "unavailable");
    assert_eq!(m.sources[2].snippet, n.source.as_ref().unwrap().quote);
    let mut legacy: serde_json::Value = serde_json::from_slice(&backup).unwrap();
    legacy.as_object_mut().unwrap().remove("study");
    assert_eq!(
        Backup::from_bytes(&serde_json::to_vec(&legacy).unwrap())
            .unwrap()
            .summary()
            .study_notes,
        0
    );
}

#[test]
fn a_standalone_question_can_be_found_linked_reviewed_and_restored_without_an_origin()
-> anyhow::Result<()> {
    use crate::portable::Backup;
    let root = tempfile::tempdir()?;
    let db = Store::open(&root.path().join("source.sqlite"))?;
    let project = db.create_project("Spring ideas")?;
    let chat = db.create_chat(Some(&project.id))?;
    let mut note = input();
    note.source = None;
    note.body = "The spring oscillates about equilibrium.".into();
    note.question = "What is the equilibrium point?".into();
    assert!(db.study_save_note(&project.id, &note)?.source.is_none());
    let references = db.study_references(&chat.id, "oscillates")?;
    assert_eq!(references[0].title, "Project note");
    assert_eq!(references[0].id, note.id);
    let quote = wiki();
    db.study_link(&project.id, &note.id, &quote)?;
    assert_eq!(db.study_backlinks(&project.id, &quote)?[0].id, note.id);
    let attempt = ReviewInput {
        id: Uuid::new_v4().to_string(),
        expected_version: 1,
        answer: "Where net restoring force is zero.".into(),
        rating: Rating::Good,
        used_hint: false,
    };
    db.study_review(&project.id, &note.id, &attempt)?;
    note.expected_version = Some(2);
    note.body.push_str(" I used a diagram.");
    db.study_save_note(&project.id, &note)?;
    let bytes = db
        .backup(Some(&project.id), |p| Ok(std::fs::read(p)?))?
        .bytes()?;
    let imported = db.restore_backup(Backup::from_bytes(&bytes)?)?;
    assert_eq!(imported.study_notes, 1);
    let restored_project = db
        .folders()?
        .into_iter()
        .find(|p| p.id != project.id)
        .unwrap()
        .id;
    let result = db
        .study_notes(&restored_project, "diagram", None)?
        .items
        .remove(0);
    let restored = db.study_note(&restored_project, &result.id)?;
    assert!(restored.source.is_none());
    assert_eq!(restored.links, vec![quote]);
    assert_eq!(restored.summary.body, note.body);
    assert_eq!(
        db.study_history(&restored_project, &result.id)?[0].answer,
        attempt.answer
    );
    Ok(())
}

#[test]
fn migrating_passage_only_profiles_preserves_questions_links_history_and_fts() -> anyhow::Result<()>
{
    let root = tempfile::tempdir()?;
    let path = root.path().join("older.sqlite");
    let db = Store::open(&path)?;
    let p = db.create_project("Migrated")?;
    // Install the prior table layout. Its mandatory source kind triggers the actual upgrade on reopen.
    db.conn.execute_batch(
        "DROP TABLE study_links; DROP TABLE study_attempts; DROP TABLE study_attempt_drafts;
        DROP TRIGGER study_notes_ai; DROP TRIGGER study_notes_au; DROP TRIGGER study_notes_ad;
        DROP TABLE study_notes_fts; DROP TABLE study_notes;",
    )?;
    let prior = include_str!("schema.sql")
        .replace("source_kind TEXT CHECK", "source_kind TEXT NOT NULL CHECK");
    db.conn.execute_batch(&prior)?;
    let n = input();
    db.study_save_note(&p.id, &n)?;
    let link = indexed(&db, &p.id, "moon.pdf", "Tidal locking is discussed here.");
    db.study_link(&p.id, &n.id, &link)?;
    let review = ReviewInput {
        id: Uuid::new_v4().to_string(),
        expected_version: 1,
        answer: "It rotated once per revolution.".into(),
        rating: Rating::Hard,
        used_hint: true,
    };
    db.study_review(&p.id, &n.id, &review)?;
    db.study_save_draft(
        &p.id,
        &n.id,
        2,
        &AttemptDraft {
            context: None,
            answer: "My next attempt".into(),
            used_hint: false,
        },
    )?;
    drop(db);
    let db = Store::open(&path)?;
    assert_eq!(db.study_notes(&p.id, "Tycho", None)?.items[0].id, n.id);
    let note = db.study_note(&p.id, &n.id)?;
    assert_eq!(note.source, n.source);
    assert_eq!(note.links, vec![link]);
    assert_eq!(db.study_history(&p.id, &n.id)?[0].id, review.id);
    assert_eq!(
        db.study_attempt_draft(&p.id, &n.id)?.unwrap().answer,
        "My next attempt"
    );
    let mut fresh = input();
    fresh.source = None;
    db.study_save_note(&p.id, &fresh)?;
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))?,
        0
    );
    Ok(())
}

#[test]
fn markdown_export_keeps_unicode_provenance_and_excludes_machine_paths_and_other_projects()
-> anyhow::Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("学習 — Lune")?;
    let other = db.create_folder("Private")?;
    assert_eq!(
        db.study_markdown(&p.id)?,
        "# 学習 — Lune — Notes\n\nNo notes in this project.\n"
    );
    let mut hidden = input();
    hidden.body = "OTHER_PROJECT_MARKER".into();
    db.study_save_note(&other.id, &hidden)?;
    let mut n = input();
    n.body = "La Lune paraît immobile. 🌙".into();
    n.question = "Pourquoi revient-elle ici ?".into();
    let mut source = wiki();
    source.quote = "Première ligne.\n月光".into();
    n.source = Some(source.clone());
    db.study_save_note(&p.id, &n)?;
    let mut local = indexed(&db, &p.id, "sketches.md", "Two sketches agree.");
    local.title = "/private/synthetic-owner/papers/sketches.md".into();
    local.locator = "lines:5-7".into();
    db.study_link(&p.id, &n.id, &local)?;
    let markdown = db.study_markdown(&p.id)?;
    for text in [
        "La Lune paraît immobile. 🌙",
        "Pourquoi revient-elle ici ?",
        "**Original passage** · Moon · Orbit",
        "> Première ligne.\n> 月光",
        "**Connected passage** · sketches.md · Lines 5–7",
        "> Two sketches agree.",
    ] {
        assert!(markdown.contains(text), "Missing {text}");
    }
    for hidden in [
        &local.id,
        &source.id,
        &n.id,
        "private/synthetic-owner",
        "OTHER_PROJECT_MARKER",
    ] {
        assert!(!markdown.contains(hidden));
    }
    Ok(())
}

#[test]
fn reader_annotations_match_pdf_pages_overlapping_lines_and_wiki_articles_only_in_the_project()
-> anyhow::Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Local")?.id;
    let other = db.create_folder("Other")?.id;
    let pdf = indexed(&db, &p, "Sketch.pdf", "Tycho crater with shadows");
    let text = indexed(&db, &p, "Log.md", "A long night of observing");
    let mut n = input();
    n.source = Some(pdf.clone());
    db.study_save_note(&p, &n)?;
    let mut related = text.clone();
    related.locator = "lines:18-21".into();
    db.study_link(&p, &n.id, &related)?;
    let mut on_wiki = input();
    db.study_save_note(&p, &on_wiki)?;
    let article = wiki();
    on_wiki.id = Uuid::new_v4().to_string();
    on_wiki.source.as_mut().unwrap().quote = "From another paragraph.".into();
    db.study_save_note(&p, &on_wiki)?;
    let second = on_wiki.id.clone();
    on_wiki.id = Uuid::new_v4().to_string();
    db.study_save_note(&other, &on_wiki)?;
    let marks = db.study_annotations(
        &p,
        SourceKind::File,
        &pdf.id,
        AnnotationRegion::Page { page: 2 },
        0,
    )?;
    assert_eq!(marks.items.len(), 1);
    assert_eq!(marks.items[0].note_id, n.id);
    assert_eq!(marks.items[0].quote, pdf.quote);
    assert!(
        db.study_annotations(
            &p,
            SourceKind::File,
            &pdf.id,
            AnnotationRegion::Page { page: 1 },
            0
        )?
        .items
        .is_empty()
    );
    let marks = db.study_annotations(
        &p,
        SourceKind::File,
        &text.id,
        AnnotationRegion::Lines {
            first: 20,
            last: 25,
        },
        0,
    )?;
    assert_eq!(
        (marks.items[0].locator.as_str(), &marks.items[0].note_id),
        ("lines:18-21", &n.id)
    );
    assert!(
        db.study_annotations(
            &other,
            SourceKind::File,
            &text.id,
            AnnotationRegion::Lines {
                first: 20,
                last: 25
            },
            0
        )
        .is_err()
    );
    let wiki_marks = db.study_annotations(
        &p,
        SourceKind::Wiki,
        &article.id,
        AnnotationRegion::Article,
        0,
    )?;
    assert_eq!(wiki_marks.items.len(), 2);
    assert!(
        wiki_marks
            .items
            .iter()
            .any(|m| m.note_id == second && m.quote == "From another paragraph.")
    );
    assert!(wiki_marks.items.iter().all(|m| m.note_id != on_wiki.id));
    for _ in 0..20 {
        let n = input();
        db.study_save_note(&p, &n)?;
    }
    let first = db.study_annotations(
        &p,
        SourceKind::Wiki,
        &article.id,
        AnnotationRegion::Article,
        0,
    )?;
    let next = db.study_annotations(
        &p,
        SourceKind::Wiki,
        &article.id,
        AnnotationRegion::Article,
        first.next.unwrap(),
    )?;
    assert_eq!(
        (first.items.len(), next.items.len(), next.next),
        (20, 2, None)
    );
    assert!(
        next.items
            .iter()
            .all(|m| !first.items.iter().any(|f| f.note_id == m.note_id))
    );
    Ok(())
}
