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
        source: wiki(),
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
    assert_eq!(d.evidence[0].input.source, wiki());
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
        source: Some(a.source.clone()),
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
