use super::*;

fn problem(question: &str, n: Option<f64>) -> ExerciseSpec {
    ExerciseSpec {
        question: question.into(),
        rubric: "Use the stated relationship between distance, speed and duration.".into(),
        hint: "Write the quantities with their units first.".into(),
        solution: "Speed is distance divided by elapsed time.".into(),
        numeric_answer: n,
    }
}
fn plan() -> LessonPlan {
    LessonPlan {
        explanation: "Average speed describes distance per unit time.".into(),
        worked_example: "A runner covers 100 m in 20 s, so average speed is 5 m/s.".into(),
        diagnostic: problem("How is average speed defined?", None),
        practice: problem(
            "A train covers 60 km in 2 h. Enter its average speed in km/h.",
            Some(30.),
        ),
        transfer: problem(
            "A probe moves 70 km in 5 h. Enter its average speed in km/h.",
            Some(14.),
        ),
        review: problem(
            "A swimmer covers 180 metres in 90 seconds. Enter their average speed in m/s.",
            Some(2.),
        ),
    }
}
const AT: i64 = 1_800_000_000_000;
fn action(
    db: &Store,
    p: &str,
    v: &LessonView,
    a: LessonAction,
    answer: Option<&str>,
    at: i64,
) -> Result<LessonView> {
    db.course_action_at(p, &v.id, &v.exercise_id, a, answer, at)
}
#[test]
fn learner_resumes_immutable_response_and_due_application_with_remapped_export() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("profile.sqlite");
    let db = Store::open(&path)?;
    let project = db.create_folder("Physics")?.id;
    let other = db.create_folder("Biology")?.id;
    let start =
        db.course_install_plan(&project, "Average speed", &plan(), &[], "mock", "fixture")?;
    let retry =
        db.course_install_plan(&project, "Average speed", &plan(), &[], "mock", "fixture")?;
    assert_eq!(
        (start.id.as_str(), start.exercise_id.as_str()),
        (retry.id.as_str(), retry.exercise_id.as_str())
    );
    assert!(db.course_lesson_by_id(&other, &start.id).is_err());
    assert!(start.solution.is_none() && start.worked_example.is_none() && start.hint.is_none());
    let hint = action(
        &db,
        &project,
        &start,
        LessonAction::Hint,
        Some("  elapsed time  "),
        AT,
    )?;
    assert!(hint.assisted && hint.needs_grade && hint.hint.is_some());
    assert_eq!(hint.first_answer.as_deref(), Some("  elapsed time  "));
    assert!(
        action(
            &db,
            &project,
            &hint,
            LessonAction::Answer,
            Some("changed"),
            AT
        )
        .is_err()
    );
    let frozen = db.course_grade_input(&project, &start.id, &start.exercise_id)?;
    assert_eq!(frozen.answer, "  elapsed time  ");
    let graded = db.course_apply_grade(
        &project,
        &hint.id,
        &hint.exercise_id,
        Verdict::Partial,
        "You identified time. Include distance as the numerator.",
    )?;
    let changed = action(
        &db,
        &project,
        &graded,
        LessonAction::Revise,
        Some("distance divided by time"),
        AT + 1,
    )?;
    assert_eq!(changed.first_answer, hint.first_answer);
    let teach = action(
        &db,
        &project,
        &changed,
        LessonAction::Continue,
        None,
        AT + 2,
    )?;
    assert_eq!(teach.stage, Stage::Teach);
    assert!(teach.worked_example.is_some());
    assert!(
        db.course_apply_grade(
            &project,
            &hint.id,
            &hint.exercise_id,
            Verdict::Correct,
            "late grade"
        )
        .is_err()
    );
    db.course_append_followup(
        &project,
        &teach.id,
        &teach.exercise_id,
        "Why divide?",
        "The quotient expresses distance per unit time.",
        &[],
    )?;
    drop(db);
    let db = Store::open(&path)?;
    let restored = db
        .course_existing_lesson(&project, "Average speed")?
        .unwrap();
    assert_eq!(restored.stage, Stage::Teach);
    assert_eq!(restored.followups.len(), 1);
    let practice = action(
        &db,
        &project,
        &restored,
        LessonAction::Continue,
        None,
        AT + 3,
    )?;
    assert!(practice.followups.is_empty());
    let help = action(&db, &project, &practice, LessonAction::Reveal, None, AT + 4)?;
    let assisted = action(
        &db,
        &project,
        &help,
        LessonAction::Answer,
        Some("30"),
        AT + 5,
    )?;
    assert_eq!(assisted.verdict, Some(Verdict::Correct));
    assert_ne!(
        db.knowledge_detail(&project, "Average speed")?
            .concept
            .state,
        knowledge::LearningState::Demonstrated
    );
    let transfer = action(
        &db,
        &project,
        &assisted,
        LessonAction::Continue,
        None,
        AT + 6,
    )?;
    assert_ne!(transfer.question, practice.question);
    let checked = action(
        &db,
        &project,
        &transfer,
        LessonAction::Answer,
        Some("14"),
        AT + 7,
    )?;
    let done = action(
        &db,
        &project,
        &checked,
        LessonAction::Continue,
        None,
        AT + 8,
    )?;
    assert_eq!(done.stage, Stage::Complete);
    let due = done.due_at.unwrap();
    assert!(due >= AT + schedule::DAY);
    assert!(action(&db, &project, &done, LessonAction::Review, None, due - 1).is_err());
    assert_eq!(db.course_progress_at(&project, due)?.due_count, 1);
    let review = action(&db, &project, &done, LessonAction::Review, None, due)?;
    assert_eq!(review.stage, Stage::Review);
    assert_ne!(review.question, checked.question);
    let checked = action(
        &db,
        &project,
        &review,
        LessonAction::Answer,
        Some("2"),
        due + 1,
    )?;
    let target = Store::memory()?;
    target.restore_backup(db.backup(Some(&project), |_| unreachable!())?)?;
    let p = target.folders()?[0].id.clone();
    let imported = target.course_existing_lesson(&p, "Average speed")?.unwrap();
    assert_ne!(imported.id, checked.id);
    assert_ne!(imported.exercise_id, checked.exercise_id);
    assert_eq!(imported.first_answer.as_deref(), Some("2"));
    let complete = action(
        &target,
        &p,
        &imported,
        LessonAction::Continue,
        None,
        due + 2,
    )?;
    assert!(complete.needs_fresh_review);
    assert_eq!(
        target.knowledge_detail(&p, "Average speed")?.concept.state,
        knowledge::LearningState::Retained
    );
    Ok(())
}
#[test]
fn uncertain_model_and_repeated_prompts_cannot_award_progress() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Semantics")?.id;
    let mut spec = plan();
    spec.transfer = spec.practice.clone();
    assert!(
        db.course_install_plan(&p, "Test", &spec, &[], "mock", "fixture")
            .is_err()
    );
    assert!(db.course_existing_lesson(&p, "Test")?.is_none());
    let v = db.course_install_plan(&p, "Test", &plan(), &[], "mock", "fixture")?;
    assert!(db.course_grade_input(&p, &v.id, &v.exercise_id).is_err());
    assert!(
        db.course_append_followup(&p, &v.id, &v.exercise_id, "Answer?", "Hidden", &[])
            .is_err()
    );
    let submitted = action(&db, &p, &v, LessonAction::Answer, Some("It depends"), AT)?;
    let abstained = db.course_apply_grade(
        &p,
        &v.id,
        &submitted.exercise_id,
        Verdict::Uncertain,
        "The response does not establish a specific relationship.",
    )?;
    assert_eq!(abstained.verdict, Some(Verdict::Uncertain));
    assert!(!abstained.needs_grade);
    assert_ne!(
        db.knowledge_detail(&p, "Test")?.concept.state,
        knowledge::LearningState::Demonstrated
    );
    Ok(())
}

#[test]
fn adding_lesson_tables_preserves_pre_course_profile_and_authored_notes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("old-profile.sqlite");
    let db = Store::open(&path)?;
    let project = db.create_folder("Existing materials")?.id;
    let note = Uuid::new_v4().to_string();
    db.study_save_note(
        &project,
        &crate::study::NoteInput {
            id: note.clone(),
            expected_version: None,
            source: None,
            body: "Original personal summary.".into(),
            question: "How does timing affect this result?".into(),
        },
    )?;
    let old_due = db.study_note(&project, &note)?.summary.due_at;
    db.conn
        .execute_batch("DROP TABLE course_lesson_rounds; DROP TABLE course_lessons;")?;
    drop(db);
    let db = Store::open(&path)?;
    assert_eq!(
        db.study_note(&project, &note)?.summary.body,
        "Original personal summary."
    );
    assert_eq!(db.study_note(&project, &note)?.summary.due_at, old_due);
    let v = db.course_install_plan(&project, "Timing", &plan(), &[], "mock", "fixture")?;
    assert_eq!(v.stage, Stage::Diagnostic);
    assert!(db.course_existing_lesson(&project, "Timing")?.is_some());
    Ok(())
}

#[test]
fn unaided_open_response_needs_specific_corroborating_evidence() -> Result<()> {
    let db = Store::memory()?;
    let p = db.create_folder("Thermodynamics")?.id;
    let mut spec = plan();
    spec.transfer.numeric_answer = None;
    let v = db.course_install_plan(&p, "Heat transfer", &spec, &[], "mock", "fixture")?;
    let skip = action(&db, &p, &v, LessonAction::Reveal, None, AT)?;
    let teach = action(&db, &p, &skip, LessonAction::Continue, None, AT)?;
    let practice = action(&db, &p, &teach, LessonAction::Continue, None, AT)?;
    let skip = action(&db, &p, &practice, LessonAction::Reveal, None, AT)?;
    let transfer = action(&db, &p, &skip, LessonAction::Continue, None, AT)?;
    let answer = action(
        &db,
        &p,
        &transfer,
        LessonAction::Answer,
        Some("My reasoned application."),
        AT,
    )?;
    db.course_apply_grade(
        &p,
        &v.id,
        &answer.exercise_id,
        Verdict::Correct,
        "Application addresses the frozen criterion.",
    )?;
    assert_eq!(
        db.knowledge_detail(&p, "Heat transfer")?.concept.state,
        knowledge::LearningState::Learning
    );
    Ok(())
}

#[test]
fn withdrawn_source_cannot_award_numeric_credit_but_preserves_the_answer() -> Result<()> {
    use crate::course_materials::MaterialRole;
    use crate::projects::{ProjectFile, text_passages};
    let db = Store::memory()?;
    let p = db.create_folder("Physics")?.id;
    let file = ProjectFile {
        id: Uuid::new_v4().to_string(),
        folder_id: p.clone(),
        name: "Worksheet.md".into(),
        bytes: 35,
        revision: "fixture".into(),
        linked_path: None,
    };
    let body = "Average speed equals distance divided by time.";
    db.index_project_file(&file, &text_passages(body, None))?;
    let source = StudySource {
        kind: crate::study::SourceKind::File,
        id: file.id.clone(),
        locator: "lines:1-1".into(),
        title: file.name.clone(),
        quote: body.into(),
    };
    let v = db.course_install_plan(&p, "Average speed", &plan(), &[source], "mock", "fixture")?;
    let v = action(&db, &p, &v, LessonAction::Reveal, None, AT)?;
    let v = action(&db, &p, &v, LessonAction::Continue, None, AT)?;
    db.course_set_role(&p, &file.id, MaterialRole::Disputed)?;
    let practice = action(&db, &p, &v, LessonAction::Continue, None, AT)?;
    let submitted = action(&db, &p, &practice, LessonAction::Answer, Some("30"), AT)?;
    assert_eq!(submitted.verdict, Some(Verdict::Uncertain));
    assert_eq!(submitted.first_answer.as_deref(), Some("30"));
    Ok(())
}

#[test]
fn adopted_projects_keep_independent_legacy_evidence_outside_the_new_outline() -> Result<()> {
    let db = Store::memory()?;
    let project = db.create_folder("Existing project")?.id;
    let other = db.create_folder("Another project")?.id;
    db.knowledge_encounter(&project, "Reading only", None, None)?;
    let assessment = knowledge::Assessment {
        id: Uuid::new_v4().to_string(),
        concept: "Conservation of energy".into(),
        source: None,
        question: "Which quantity is conserved in this closed system?".into(),
        criterion: "Identify total energy.".into(),
        first_answer: "Total energy".into(),
        used_hint: false,
        variant: "original-transfer".into(),
        outcome: knowledge::Outcome::Correct,
        basis: knowledge::Basis::Worked,
        reason: "Independent exercise.".into(),
    };
    db.knowledge_record(&project, &assessment)?;
    let course = crate::courses::Course {
        id: project.clone(),
        title: "Adopted physics".into(),
        goal: String::new(),
        exam_date: None,
        minutes: None,
    };
    db.save_course(course, false)?;
    assert!(
        db.course_existing_lesson(&project, "Conservation of energy")?
            .is_none()
    );
    let progress = db.course_progress(&project)?;
    let learned = progress
        .concepts
        .iter()
        .find(|c| c.name == "Conservation of energy")
        .unwrap();
    assert_eq!(learned.attempts, 1);
    assert_eq!(learned.state, "demonstrated");
    assert!(!progress.concepts.iter().any(|c| c.name == "Reading only"));
    assert!(
        db.course_progress(&other)?
            .concepts
            .iter()
            .all(|c| c.name != "Conservation of energy")
    );
    Ok(())
}
