use super::*;
use crate::study::{NoteInput, SourceKind};

fn wiki() -> StudySource {
    StudySource {
        kind: SourceKind::Wiki,
        id: "pack/article".into(),
        locator: "Calculation".into(),
        title: "Attention".into(),
        quote: "Multiply each value by its weight.".into(),
    }
}
fn assessment(variant: &str) -> Assessment {
    Assessment {
        id: uuid::Uuid::new_v4().to_string(),
        concept: "Weighted sum".into(),
        source: Some(wiki()),
        question: "What is the weighted result?".into(),
        criterion: "Scale each value before adding.".into(),
        first_answer: "Four".into(),
        used_hint: false,
        variant: variant.into(),
        outcome: Outcome::Correct,
        basis: Basis::Worked,
        reason: "Matches the computed value.".into(),
    }
}
#[test]
fn goal_paths_find_confirmed_prerequisites_outside_the_displayed_neighborhood() -> Result<()> {
    let db = Store::memory()?;
    let project = db.create_folder("Study")?.id;
    let connect = |parent: String, relation, suggested| {
        db.knowledge_connect(
            &project,
            &ConceptEdge {
                from: parent,
                to: "Learning goal".into(),
                relation,
                reason: "Connected to the goal".into(),
                suggested,
            },
        )
    };
    for i in 0..60 {
        connect(format!("Neighbor {i:02}"), Relation::Related, false)?;
    }
    connect("Suggested step".into(), Relation::Prerequisite, true)?;
    connect("Z prerequisite".into(), Relation::Prerequisite, false)?;
    let area = db.knowledge_map(&project, "Learning goal", "")?;
    assert_eq!(area.concepts.len(), 60);
    assert!(!area.edges.iter().any(|edge| edge.from == "Z prerequisite"));
    assert_eq!(area.prerequisites, ["Z prerequisite"]);
    Ok(())
}
#[test]
fn independent_delayed_transfer_is_reversible_and_scoped() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Study")?.id;
    let other = db.create_folder("Elsewhere")?.id;
    let state =
        || -> Result<LearningState> { Ok(db.knowledge_detail(&p, "Weighted sum")?.concept.state) };
    db.knowledge_encounter(&p, "Weighted sum", Some(&wiki()), None)?;
    assert_eq!(state()?, LearningState::Encountered);
    let graph = db.knowledge_map(&p, "Weighted sum", "")?;
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.from == "Value vectors" && e.suggested)
    );
    let first = assessment("a");
    db.record_at(&p, &first, 100)?;
    db.record_at(&p, &first, 200)?;
    assert_eq!(state()?, LearningState::Demonstrated);
    let mut duplicate = first.clone();
    duplicate.first_answer = "altered".into();
    assert!(db.record_at(&p, &duplicate, 100).is_err());
    let repeated = assessment("a");
    db.record_at(&p, &repeated, 86_400_101)?;
    assert_eq!(state()?, LearningState::Demonstrated);
    let mut helped = assessment("b");
    helped.used_hint = true;
    db.record_at(&p, &helped, 86_400_102)?;
    assert_eq!(state()?, LearningState::Demonstrated);
    let transfer = assessment("c");
    db.record_at(&p, &transfer, 86_400_103)?;
    assert_eq!(state()?, LearningState::Retained);
    let correction = AssessmentUpdate {
        challenge: None,
        revision: Some("Actually, five".into()),
        outcome: Some(Outcome::Incorrect),
        reason: Some("I added the quantities before scaling them.".into()),
        proposal: None,
    };
    assert!(
        db.knowledge_update(&other, &transfer.id, &correction)
            .is_err()
    );
    db.knowledge_update(&p, &transfer.id, &correction)?;
    assert_eq!(state()?, LearningState::Learning);
    let view = db.knowledge_detail(&p, "weighted SUM")?;
    assert_eq!(view.evidence.len(), 4);
    assert_eq!(view.evidence[0].input.first_answer, "Four");
    assert_eq!(view.evidence[0].revision.as_deref(), Some("Actually, five"));
    assert!(db.knowledge_map(&other, "", "")?.concepts.is_empty());
    Ok(())
}
#[test]
fn proposals_corrections_goals_and_original_sources_roundtrip() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("profile.db");
    let db = Store::open(&path)?;
    let p = db.create_folder("Learning")?.id;
    let n = NoteInput {
        id: uuid::Uuid::new_v4().to_string(),
        source: Some(wiki()),
        expected_version: None,
        body: "My experiment".into(),
        question: "Why?".into(),
    };
    db.study_save_note(&p, &n)?;
    db.knowledge_encounter(&p, "Weighted sum", Some(&wiki()), Some(&n.id))?;
    db.knowledge_set_goal(&p, Some("Self-attention"))?;
    let mut a = assessment("open");
    a.basis = Basis::SelfRated;
    a.outcome = Outcome::Ungraded;
    db.knowledge_record(&p, &a)?;
    db.knowledge_update(
        &p,
        &a.id,
        &AssessmentUpdate {
            challenge: None,
            revision: None,
            outcome: None,
            reason: None,
            proposal: Some(Correction {
                outcome: Outcome::Partial,
                reason: "The answer omits scaling.".into(),
            }),
        },
    )?;
    assert_eq!(
        db.knowledge_detail(&p, &a.concept)?.concept.state,
        LearningState::Learning
    );
    let edge = ConceptEdge {
        from: "Weighted sum".into(),
        to: "Self-attention".into(),
        relation: Relation::Prerequisite,
        reason: "Uses weighted averages of values.".into(),
        suggested: false,
    };
    db.knowledge_connect(&p, &edge)?;
    let reverse = ConceptEdge {
        from: edge.to,
        to: edge.from,
        ..edge
    };
    assert!(db.knowledge_connect(&p, &reverse).is_err());
    let backup = db.backup(Some(&p), |path| Ok(std::fs::read(path)?))?;
    let target = Store::memory()?;
    target.restore_backup(backup)?;
    let project = target.folders()?[0].id.clone();
    let d = target.knowledge_detail(&project, "Weighted sum")?;
    assert_eq!(d.evidence[0].input.source, Some(wiki()));
    assert_eq!(d.notes.len(), 1);
    assert_ne!(d.notes[0].id, n.id);
    assert_ne!(d.evidence[0].input.id, a.id);
    assert_eq!(d.concept.state, LearningState::Learning);
    assert_eq!(
        target.knowledge_goal(&project)?.as_deref(),
        Some("Self-attention")
    );
    drop(db);
    assert_eq!(
        Store::open(&path)?.knowledge_goal(&p)?.as_deref(),
        Some("Self-attention")
    );
    Ok(())
}

#[test]
fn freezing_a_review_keeps_the_first_answer_and_exact_variant_through_restore() -> Result<()> {
    use crate::study::{AttemptDraft, Rating, RecallContext, ReviewInput};
    let db = Store::memory()?;
    let project = db.create_folder("Recall")?.id;
    let note = NoteInput {
        id: uuid::Uuid::new_v4().to_string(),
        expected_version: None,
        body: "One approach".into(),
        source: Some(wiki()),
        question: "First numerical example".into(),
    };
    db.study_save_note(&project, &note)?;
    let a = assessment("fresh numbers");
    let context = RecallContext {
        id: a.id.clone(),
        question: a.question.clone(),
        first_answer: Some(a.first_answer.clone()),
        used_hint: false,
    };
    let mut draft = AttemptDraft {
        context: Some(context.clone()),
        answer: a.first_answer.clone(),
        used_hint: false,
    };
    let mut mismatch = a.clone();
    mismatch.first_answer = "A different first answer".into();
    assert!(
        db.study_checkpoint(&project, &note.id, 1, &draft, Some(&mismatch))
            .is_err()
    );
    assert!(db.study_attempt_draft(&project, &note.id)?.is_none());
    db.study_checkpoint(&project, &note.id, 1, &draft, Some(&a))?;
    let mut changed = context.clone();
    changed.first_answer = Some("Overwritten".into());
    draft.context = Some(changed);
    assert!(db.study_save_draft(&project, &note.id, 1, &draft).is_err());
    let target = Store::memory()?;
    target.restore_backup(db.backup(Some(&project), |_| unreachable!())?)?;
    let p = target.folders()?[0].id.clone();
    let n = target.study_notes(&p, "", None)?.items.remove(0);
    let restored = target
        .study_attempt_draft(&p, &n.id)?
        .unwrap()
        .context
        .unwrap();
    let evidence = target.knowledge_detail(&p, &a.concept)?.evidence.remove(0);
    assert_eq!(restored.id, evidence.input.id);
    assert_ne!(restored.id, a.id);
    let grade = ReviewInput {
        id: restored.id,
        answer: "After comparing, I can show both contributions.".into(),
        rating: Rating::Good,
        expected_version: n.version,
        used_hint: false,
    };
    target.study_review(&p, &n.id, &grade)?;
    let history = target.study_history(&p, &n.id)?.remove(0);
    assert_eq!(
        history.context.unwrap().first_answer.as_ref(),
        Some(&a.first_answer)
    );
    assert_eq!(history.answer, grade.answer);
    assert_eq!(
        target.knowledge_detail(&p, &a.concept)?.evidence[0]
            .revision
            .as_ref(),
        Some(&grade.answer)
    );
    Ok(())
}

#[test]
fn an_attempted_exercise_is_due_tomorrow_and_retries_keep_its_date() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Recall")?.id;
    let other = db.create_folder("Other")?.id;
    let a = assessment("1/3");
    let at = current_time();
    db.record_at(&p, &a, at)?;
    let mut n = NoteInput {
        id: uuid::Uuid::new_v4().to_string(),
        source: a.source.clone(),
        body: "My explanation".into(),
        question: a.question.clone(),
        expected_version: None,
    };
    assert!(db.study_save_after(&other, &n, Some(&a.id)).is_err());
    let saved = db.study_save_after(&p, &n, Some(&a.id))?;
    assert_eq!(saved.summary.due_at, Some(at + super::super::schedule::DAY));
    assert!(db.study_due(&p)?.is_empty());
    let exercise = db.study_practice_material(&p, &n.id)?.exercise.unwrap();
    assert_eq!(exercise.criterion, a.criterion);
    assert_eq!(exercise.variant, a.variant);
    let detail = db.knowledge_detail(&p, &a.concept)?;
    assert_eq!(detail.notes[0].id, n.id);
    assert_eq!(detail.notes[0].title, n.question);
    assert_eq!(detail.concept.due_at, saved.summary.due_at);
    assert_eq!(db.study_save_after(&p, &n, Some(&a.id))?.summary.version, 1);
    n.question = "Another question".into();
    assert!(db.study_save_after(&p, &n, Some(&a.id)).is_err());
    Ok(())
}

#[test]
fn pages_keep_equal_timestamp_attempts_and_self_corrections_report_explicit_gaps() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Practice")?.id;
    let mut ids = Vec::new();
    for i in 0..65 {
        let mut a = assessment(&format!("example-{i}"));
        a.basis = Basis::SelfRated;
        a.outcome = Outcome::Ungraded;
        db.record_at(&p, &a, 100)?;
        ids.push(a.id);
    }
    let detail = db.knowledge_detail(&p, "Weighted sum")?;
    assert_eq!(detail.concept.state, LearningState::Encountered);
    let mut seen: Vec<_> = detail.evidence.into_iter().map(|e| e.input.id).collect();
    let mut before = detail.next_evidence;
    while let Some(id) = before {
        let page = db.knowledge_evidence(&p, "Weighted sum", Some(&id))?;
        seen.extend(page.items.into_iter().map(|e| e.input.id));
        before = page.next;
    }
    ids.reverse();
    assert_eq!(seen, ids);
    let correction = |outcome| AssessmentUpdate {
        challenge: None,
        revision: None,
        proposal: None,
        outcome: Some(outcome),
        reason: Some("I confused the coefficients.".into()),
    };
    db.knowledge_update(&p, &ids[0], &correction(Outcome::Incorrect))?;
    assert_eq!(
        db.knowledge_detail(&p, "Weighted sum")?.concept.state,
        LearningState::Learning
    );
    db.knowledge_update(&p, &ids[0], &correction(Outcome::Correct))?;
    assert_eq!(
        db.knowledge_detail(&p, "Weighted sum")?.concept.state,
        LearningState::Encountered
    );
    assert!(
        db.knowledge_evidence(&p, "Dot product", Some(&ids[0]))
            .is_err()
    );
    Ok(())
}

#[test]
fn archived_learning_evidence_restores_scoped_files_and_external_snapshots_on_restart() -> Result<()>
{
    use crate::{
        linked,
        portable::Backup,
        projects::{ProjectFile, project_directory, text_passages},
    };
    let dir = tempfile::tempdir()?;
    let original = dir.path().join("original");
    std::fs::create_dir(&original)?;
    let path = original.join("profile.sqlite");
    let db = Store::open(&path)?;
    let p = db.create_project("Example")?.id;
    let source_text = "A pair of lenses forms this synthetic optical system.";
    let managed = ProjectFile {
        id: uuid::Uuid::new_v4().to_string(),
        folder_id: p.clone(),
        name: "paper.md".into(),
        revision: linked::revision(source_text.as_bytes()),
        bytes: source_text.len() as u64,
        linked_path: None,
    };
    let folder = project_directory(&db.project_root()?, &p)?.join(&managed.id);
    std::fs::create_dir(&folder)?;
    std::fs::write(folder.join(&managed.name), source_text)?;
    db.index_project_file(&managed, &text_passages(source_text, None))?;
    let external = dir.path().join("lectures");
    std::fs::create_dir(&external)?;
    std::fs::write(external.join("lesson.md"), source_text)?;
    let linked_file = ProjectFile {
        id: uuid::Uuid::new_v4().to_string(),
        name: "lesson.md".into(),
        linked_path: Some("lesson.md".into()),
        ..managed.clone()
    };
    let link = db.set_project_link(&p, &external)?;
    db.replace_linked_index(
        &link,
        &[(linked_file.clone(), text_passages(source_text, None))],
        "ready",
    )?;
    let passage = |f: &ProjectFile| StudySource {
        kind: SourceKind::File,
        id: f.id.clone(),
        title: f.name.clone(),
        locator: "lines:1-1".into(),
        quote: source_text.into(),
    };
    let saved = NoteInput {
        id: uuid::Uuid::new_v4().to_string(),
        expected_version: None,
        source: Some(passage(&linked_file)),
        body: "From my lecture".into(),
        question: "Describe the effect.".into(),
    };
    db.study_save_note(&p, &saved)?;
    db.study_link(&p, &saved.id, &passage(&managed))?;
    let mut work = assessment("lecture");
    work.source = Some(passage(&linked_file));
    db.knowledge_record(&p, &work)?;
    db.knowledge_encounter(&p, &work.concept, Some(&passage(&managed)), Some(&saved.id))?;
    db.set_project_archived(&p, true)?;
    assert!(db.knowledge_detail(&p, &work.concept).is_err());
    let bytes = db
        .backup(Some(&p), |path| Ok(std::fs::read(path)?))?
        .bytes()?;
    drop(db);
    let db = Store::open(&path)?;
    assert!(db.folder(&p)?.archived);
    let restored = dir.path().join("restored");
    std::fs::create_dir(&restored)?;
    let target_path = restored.join("profile.sqlite");
    let target = Store::open(&target_path)?;
    target.restore_backup(Backup::from_bytes(&bytes)?)?;
    drop(target);
    let target = Store::open(&target_path)?;
    let new_project = target.archived_projects()?[0].id.clone();
    assert_ne!(p, new_project);
    target.set_project_archived(&new_project, false)?;
    let record = target.knowledge_detail(&new_project, &work.concept)?;
    let note = target.study_note(&new_project, &record.notes[0].id)?;
    let original = note.source.unwrap();
    assert_eq!(record.evidence[0].input.source.as_ref(), Some(&original));
    assert!(record.sources.contains(&original));
    assert_ne!(original.id, linked_file.id);
    assert!(target.project_file(&original.id).is_err());
    assert!(target.project_link(&new_project)?.is_none());
    let file = &note.links[0];
    assert!(record.sources.contains(file));
    assert_ne!(file.id, managed.id);
    assert_eq!(target.project_file(&file.id)?.folder_id, new_project);
    assert_eq!(
        std::fs::read_to_string(target.managed_file_path(&file.id)?)?,
        source_text
    );
    db.set_project_archived(&p, false)?;
    db.unlink_project(&p)?;
    db.knowledge_record(&p, &work)?;
    work.id = uuid::Uuid::new_v4().to_string();
    assert!(db.knowledge_record(&p, &work).is_err());
    Ok(())
}

#[test]
fn restoring_a_real_pre_evidence_backup_keeps_ratings_separate() -> Result<()> {
    use crate::portable::Backup;
    let backup = Backup::from_bytes(include_bytes!(
        "../../../tests/fixtures/learning-522e154.json"
    ))?;
    let db = Store::memory()?;
    let summary = db.restore_backup(backup)?;
    assert_eq!(summary.study_notes, 1);
    let project = db.folders()?[0].id.clone();
    let note = db.study_notes(&project, "Legacy", None)?.items.remove(0);
    assert_eq!(note.due_at, Some(1_796_544_138_276));
    let history = db.study_history(&project, &note.id)?;
    assert_eq!(history[0].rating, super::super::Rating::Good);
    assert_eq!(history[0].answer, "It bends.");
    assert!(history[0].context.is_none());
    let draft = db.study_attempt_draft(&project, &note.id)?.unwrap();
    assert!(draft.context.is_none());
    assert_eq!(draft.answer, "A second attempt");
    assert!(db.knowledge_map(&project, "", "")?.concepts.is_empty());
    assert_eq!(
        db.study_note(&project, &note.id)?.source.unwrap().locator,
        "Refraction"
    );
    Ok(())
}

#[test]
fn restored_prerequisites_have_the_same_cycle_guard_as_interactive_edits() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Course")?.id;
    let edge = ConceptEdge {
        from: "Light".into(),
        to: "Refraction".into(),
        relation: Relation::Prerequisite,
        reason: "Refraction changes the direction of a ray of light.".into(),
        suggested: false,
    };
    db.knowledge_connect(&p, &edge)?;
    let raw = db.backup(Some(&p), |_| unreachable!())?.bytes()?;
    let mut edited: serde_json::Value = serde_json::from_slice(&raw)?;
    let edges = edited["knowledge"][0]["edges"].as_array_mut().unwrap();
    edges.push(serde_json::json!({"from":"Refraction","to":"LIGHT","relation":"prerequisite","reason":"Proposed in reverse","suggested":false}));
    assert!(crate::portable::Backup::from_bytes(&serde_json::to_vec(&edited)?).is_err());
    edited["knowledge"][0]["edges"][1]["suggested"] = true.into();
    crate::portable::Backup::from_bytes(&serde_json::to_vec(&edited)?)?;
    Ok(())
}
