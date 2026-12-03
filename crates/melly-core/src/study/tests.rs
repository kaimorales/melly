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
        source: wiki(),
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
    assert_eq!(db.study_note(&p, &n.id).unwrap().source, wiki());
    assert_eq!(db.study_save_note(&p, &n).unwrap().summary.version, 1);
    n.expected_version = Some(1);
    n.body = "Revised explanation".into();
    assert_eq!(db.study_save_note(&p, &n).unwrap().summary.version, 2);
    n.body = "Stale changes".into();
    assert!(db.study_save_note(&p, &n).is_err());
    assert!(db.study_delete_note(&p, &n.id, 1).is_err());
    db.study_delete_note(&p, &n.id, 2).unwrap();
    assert!(db.study_save_note(&p, &n).is_err());
}

#[test]
fn source_scope_and_removed_file_snapshot_are_preserved() {
    let db = Store::memory().unwrap();
    let p = db.create_folder("Here").unwrap().id;
    let other = db.create_folder("Other").unwrap().id;
    let mut n = input();
    n.source = indexed(&db, &other, "other.md", "Private in that project");
    assert!(db.study_save_note(&p, &n).is_err());
    n.source = indexed(&db, &p, "orbit.pdf", "The orbit was elliptical.");
    db.study_save_note(&p, &n).unwrap();
    db.conn
        .execute("DELETE FROM project_files WHERE id=?1", [&n.source.id])
        .unwrap();
    assert_eq!(
        db.study_note(&p, &n.id).unwrap().source.quote,
        n.source.quote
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
