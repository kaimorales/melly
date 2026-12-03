use melly_core::learning::{LearningScope, ReadingKind, ReadingLocation, ReadingSelection};
use melly_core::models::Source;

fn passage() -> ReadingSelection {
    ReadingSelection {
        location: ReadingLocation {
            kind: ReadingKind::Wiki,
            id: r#"["pack","Moon"]"#.into(),
            locator: "Rotation".into(),
        },
        title: "Moon".into(),
        quote: "One orbit per rotation.".into(),
    }
}

#[test]
fn recent_reading_keeps_project_order_and_reopens_the_latest_position() -> anyhow::Result<()> {
    use melly_core::storage::Store;
    let directory = tempfile::tempdir()?;
    let db = directory.path().join("recent.sqlite");
    let store = Store::open(&db)?;
    let project = store.create_folder("Reading")?;
    let mut source = passage().location;
    for number in 0..14 {
        source.id = format!("article-{number}");
        store.remember_reading(Some(&project.id), &source, &format!("Article {number}"))?;
    }
    source.id = "article-3".into();
    store.remember_reading(Some(&project.id), &source, "Third article")?;
    store.save_reader_position(&project.id, "wiki", &source.id, 1, "Another_section")?;
    drop(store);
    let store = Store::open(&db)?;
    let recent = serde_json::to_value(store.recent_reading(Some(&project.id))?)?;
    let items = recent.as_array().unwrap();
    assert_eq!(items.len(), 12);
    assert_eq!(items[0]["title"], "Third article");
    assert_eq!(items[0]["locator"], "Another_section");
    assert_eq!(items[1]["id"], "article-13");
    assert!(store.recent_reading(None)?.is_empty());
    Ok(())
}

#[test]
fn old_citations_load_without_a_reader_location() {
    let value =
        serde_json::json!({"id":"old","kind":"chat","title":"Past work","snippet":"evidence"});
    let source: Source = serde_json::from_value(value).unwrap();
    assert!(source.reading.is_none());
    assert!(
        serde_json::to_value(source)
            .unwrap()
            .get("reading")
            .is_none()
    );
}

#[test]
fn independently_selected_passages_get_stable_distinct_citations() {
    let a = passage();
    let mut b = a.clone();
    b.quote.push_str(" More evidence.");
    let source = a.clone().into_source().unwrap();
    assert_eq!(source.id, a.clone().into_source().unwrap().id);
    assert_ne!(source.id, b.into_source().unwrap().id);
    assert_eq!(source.snippet, a.quote);
    assert_eq!(source.reading.as_ref(), Some(&a.location));
    assert!(source.url.is_none());
}

#[test]
fn blank_or_oversized_selected_text_cannot_be_grounding() {
    let mut selection = passage();
    selection.quote = " ".into();
    assert!(selection.validate().is_err());
    selection.quote = "字".repeat(5500);
    assert!(selection.validate().is_err());
}

#[test]
fn wiki_is_available_outside_projects_while_files_and_notes_require_one() {
    let scope = LearningScope {
        wiki: true,
        ..Default::default()
    };
    assert!(scope.validate(None).is_ok());
    for scope in [
        LearningScope {
            files: true,
            ..scope.clone()
        },
        LearningScope {
            notes: true,
            ..scope
        },
    ] {
        assert!(scope.validate(None).is_err());
        assert!(scope.validate(Some("selected")).is_ok());
    }
    assert!(
        serde_json::from_str::<LearningScope>("{}")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn retry_cannot_transfer_the_original_project_permission() -> anyhow::Result<()> {
    use melly_core::storage::Store;
    let store = Store::memory()?;
    let a = store.create_folder("First project")?;
    let b = store.create_folder("Other project")?;
    let chat = store.create_chat(Some(&a.id))?;
    let scope = LearningScope {
        notes: true,
        ..Default::default()
    };
    let user = store.insert_learning_question(&chat.id, "Compare my field observations", &scope)?;
    assert_eq!(store.last_learning_scope(&chat.id)?, scope);
    let branch = store.branch_chat(&chat.id, &user.id, true)?;
    assert_eq!(store.last_learning_scope(&branch.id)?, scope);
    store.move_chat(&chat.id, Some(&b.id))?;
    assert!(store.last_learning_scope(&chat.id).is_err());
    store.insert_message(
        &chat.id,
        "user",
        "A fresh subject",
        "complete",
        None,
        None,
        None,
    )?;
    assert!(store.last_learning_scope(&chat.id)?.is_empty());
    Ok(())
}

#[test]
fn rejected_learning_scope_rolls_back_the_question() -> anyhow::Result<()> {
    let store = melly_core::storage::Store::memory()?;
    let chat = store.create_chat(None)?;
    let scope = LearningScope {
        files: true,
        ..Default::default()
    };
    assert!(
        store
            .insert_learning_question(&chat.id, "Project question", &scope)
            .is_err()
    );
    assert!(store.messages(&chat.id, None)?.is_empty());
    Ok(())
}

#[test]
fn a_passage_only_draft_survives_restart_and_clears_when_moved() -> anyhow::Result<()> {
    use melly_core::{drafts::Draft, storage::Store};
    let root = tempfile::tempdir()?;
    let path = root.path().join("profile.sqlite");
    let store = Store::open(&path)?;
    let project = store.create_folder("Observations")?;
    let chat = store.create_chat(Some(&project.id))?;
    let scope = LearningScope {
        passage: Some(passage()),
        ..Default::default()
    };
    store.save_composer_draft(
        Some(&chat.id),
        &Draft {
            learning: scope.clone(),
            ..Default::default()
        },
    )?;
    drop(store);
    let store = Store::open(&path)?;
    assert_eq!(store.composer_draft(Some(&chat.id))?.learning, scope);
    store.move_chat(&chat.id, None)?;
    assert!(store.composer_draft(Some(&chat.id))?.learning.is_empty());
    Ok(())
}
