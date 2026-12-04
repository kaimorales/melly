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
