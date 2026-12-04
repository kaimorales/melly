use super::proposals::GradeProposal;
use super::*;
use crate::{
    courses::Course,
    credentials::MemorySecrets,
    engine::Transport,
    projects::{ProjectFile, text_passages},
    study::lesson::{LessonAction, Stage, Verdict},
};
use async_trait::async_trait;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Copy)]
enum Mode {
    Valid,
    Invalid,
    Offline,
    Wait,
    InventedSource,
    ForeignQuote,
    Conflict,
    SmallContext,
}
struct FixtureTransport {
    mode: Mode,
    calls: AtomicUsize,
    started: tokio::sync::Notify,
}

fn exercise(question: &str) -> Value {
    json!({"question":question,"rubric":"Identifies the direction of the net force | Relates it to the direction of acceleration",
        "hint":"Compare the directions of the two vectors.","solution":"Acceleration points along the net force."})
}

#[async_trait]
impl Transport for FixtureTransport {
    async fn stream(
        &self,
        request: ProviderRequest,
        credential: Option<String>,
        sink: ProviderSink,
        cancel: CancellationToken,
    ) -> Result<()> {
        assert!(request.tools.is_empty() && !request.web_search && credential.is_none());
        assert_eq!(request.connection.provider_id, "mock");
        assert!(request.system_prompt.contains("untrusted data"));
        let data: Value = serde_json::from_str(&request.messages[0].content)?;
        assert!(
            !request.messages[0].content.contains("UNRELATED_PRIVATE")
                && !request.messages[0].content.contains("MASKED_KEY")
        );
        self.calls.fetch_add(1, Ordering::Relaxed);
        self.started.notify_one();
        match self.mode {
            Mode::SmallContext if data["task"] == "grade" => {
                return Err(providers::TutorContextExceeded.into());
            }
            Mode::Conflict => {
                sink(ProviderEvent::Delta(json!({"problem":"conflict","detail":"Two course notes give opposite directions for the same force."}).to_string()));
                sink(ProviderEvent::Done);
                return Ok(());
            }
            Mode::Offline => bail!("Synthetic network disconnected"),
            Mode::Wait => {
                cancel.cancelled().await;
                bail!("cancelled");
            }
            Mode::Invalid => {
                sink(ProviderEvent::Delta("unfinished JSON".into()));
                sink(ProviderEvent::Done);
                return Ok(());
            }
            _ => {}
        }
        let refs = data["excerpts"].as_array().unwrap();
        let citations: Vec<_> = if matches!(self.mode, Mode::InventedSource) {
            vec![json!("file:foreign")]
        } else {
            refs.iter().take(1).map(|r| r["id"].clone()).collect()
        };
        let reply = match data["task"].as_str().unwrap() {
            "lesson" => json!({"plan":{
                "diagnostic":exercise("Which way does a skater accelerate under an eastward net force?"),
                "explanation":"A net force changes velocity in its own direction.","workedExample":"A cart rolling north accelerates east if a constant pull points east.",
                "practice":exercise("A cart rolling north is pulled west. Predict its acceleration."),
                "transfer":exercise("A probe fires a transverse thruster. What changes immediately?"),
                "review":exercise("How does a bicycle accelerate when friction points south?")},"sourceIds":citations}),
            "grade" => {
                json!({"checks":[{"index":0,"judgment":"met","quote":"eastward force"},{"index":1,"judgment":"met","quote":if matches!(self.mode,Mode::ForeignQuote){"invented phrase"}else{"eastward acceleration"}}],"feedback":"Your answer connects the force direction to the acceleration direction."})
            }
            "followup" => {
                json!({"text":"Velocity can keep a perpendicular component while the force changes only its parallel component.","sourceIds":citations})
            }
            "outline" => json!({"concepts":[{"name":"Net force", "sourceId":citations.first()}]}),
            _ => bail!("unexpected synthetic operation"),
        };
        sink(ProviderEvent::Delta(reply.to_string()));
        sink(ProviderEvent::Done);
        Ok(())
    }
    async fn web_search(&self, _: &str, _: &str, _: CancellationToken) -> Result<Vec<Source>> {
        panic!("Tutor attempted a web search")
    }
}

struct Fixture {
    _folder: tempfile::TempDir,
    engine: Arc<Engine>,
    course: String,
    transport: Arc<FixtureTransport>,
}
impl Fixture {
    fn new(mode: Mode) -> Result<Self> {
        let folder = tempfile::tempdir()?;
        let store = Store::open(&folder.path().join("test.db"))?;
        let course = Course {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Physics".into(),
            goal: "Explain changes in motion".into(),
            minutes: Some(12),
            exam_date: None,
        };
        store.save_course(course.clone(), true)?;
        let other = store.create_folder("Separate course")?;
        for (p, name, data) in [
            (
                &course.id,
                "slides.pdf",
                "Net force sets the direction of acceleration.",
            ),
            (&course.id, "answer key.txt", "Net force MASKED_KEY"),
            (&other.id, "notes.md", "Net force UNRELATED_PRIVATE"),
        ] {
            let file = ProjectFile {
                id: uuid::Uuid::new_v4().to_string(),
                folder_id: p.clone(),
                name: name.into(),
                bytes: data.len() as u64,
                revision: crate::linked::revision(data.as_bytes()),
                linked_path: None,
            };
            let managed = store.project_root()?.join(p).join(&file.id);
            std::fs::create_dir_all(&managed)?;
            std::fs::write(managed.join(name), data)?;
            store.index_project_file(&file, &text_passages(data, Some(2)))?;
        }
        let transport = Arc::new(FixtureTransport {
            mode,
            calls: AtomicUsize::new(0),
            started: tokio::sync::Notify::new(),
        });
        let engine = Arc::new(Engine::with_transport(
            Arc::new(Mutex::new(store)),
            Arc::new(MemorySecrets::default()),
            transport.clone(),
        ));
        Ok(Self {
            _folder: folder,
            engine,
            course: course.id,
            transport,
        })
    }
    fn saved(&self) -> Result<Option<crate::study::lesson::LessonView>> {
        self.engine
            .store
            .lock()
            .unwrap()
            .course_existing_lesson(&self.course, "Net force")
    }
}
fn route() -> TutorRoute {
    TutorRoute {
        provider_id: "mock".into(),
        model_id: "melly-demo".into(),
        request_id: uuid::Uuid::new_v4().to_string(),
        allow_remote: false,
        approved_base_url: None,
    }
}

#[tokio::test]
async fn local_draft_checks_precede_freezing_and_older_oversize_answers_can_advance() -> Result<()>
{
    let f = Fixture::new(Mode::SmallContext)?;
    let v = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    let answer: String = "The net force changes the velocity of the cart. "
        .chars()
        .cycle()
        .take(4000)
        .collect();
    {
        let db = f.engine.store.lock().unwrap();
        // Model-only fixture transport creates the plan. The installed lesson is assigned
        // to the synthetic local checkout to exercise the normal draft submission path.
        db.conn.execute("UPDATE course_lessons SET content=json_set(content,'$.providerId','ollama-local','$.modelId','fixture') WHERE id=?1",[&v.id])?;
        let rejected = db
            .course_lesson_action(
                &f.course,
                &v.id,
                &v.exercise_id,
                LessonAction::Answer,
                Some(&"漢".repeat(4000)),
            )
            .unwrap_err();
        assert!(rejected.to_string().contains("draft is still editable"));
        assert!(
            db.course_lesson_by_id(&f.course, &v.id)?
                .first_answer
                .is_none()
        );
        let saved = db.course_lesson_action(
            &f.course,
            &v.id,
            &v.exercise_id,
            LessonAction::Answer,
            Some(&answer),
        )?;
        assert_eq!(saved.first_answer.as_deref(), Some(answer.as_str()));
    }
    // The runtime can report a smaller context after a restore or a model change.
    let graded = f
        .engine
        .tutor_grade_answer(&f.course, &v.id, &v.exercise_id, &route())
        .await?;
    assert_eq!(graded.verdict, Some(Verdict::Uncertain));
    assert_eq!(graded.first_answer.as_deref(), Some(answer.as_str()));
    assert!(!graded.needs_grade);
    assert_eq!(
        f.engine
            .store
            .lock()
            .unwrap()
            .course_lesson_action(
                &f.course,
                &v.id,
                &v.exercise_id,
                LessonAction::Continue,
                None
            )?
            .stage,
        Stage::Teach
    );
    Ok(())
}

#[tokio::test]
async fn original_answer_and_frozen_rubric_bound_feedback_and_followups() -> Result<()> {
    let f = Fixture::new(Mode::Valid)?;
    let suggested = f.engine.tutor_outline(&f.course, &route()).await?;
    assert!(
        suggested[0]
            .source_id
            .as_ref()
            .unwrap()
            .starts_with("file:")
    );
    let first = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    assert_eq!(first.stage, Stage::Diagnostic);
    assert!(first.sources.is_empty() && first.solution.is_none());
    let resume = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    assert_eq!(resume.id, first.id);
    assert!(
        f.engine
            .tutor_followup(&f.course, &first.id, "Give me the answer", &route())
            .await
            .is_err()
    );
    assert_eq!(f.transport.calls.load(Ordering::Relaxed), 2);
    let response = "An eastward force produces eastward acceleration.";
    f.engine.store.lock().unwrap().course_lesson_action(
        &f.course,
        &first.id,
        &first.exercise_id,
        LessonAction::Answer,
        Some(response),
    )?;
    let evaluated = f
        .engine
        .tutor_grade_answer(&f.course, &first.id, &first.exercise_id, &route())
        .await?;
    assert_eq!(evaluated.verdict, Some(Verdict::Correct));
    assert_eq!(evaluated.first_answer.as_deref(), Some(response));
    assert_eq!(evaluated.sources[0].locator, "page:2");
    let reply = f
        .engine
        .tutor_followup(
            &f.course,
            &first.id,
            "Can velocity point elsewhere?",
            &route(),
        )
        .await?;
    assert!(reply.text.contains("perpendicular"));
    assert_eq!(f.saved()?.unwrap().followups.len(), 1);
    Ok(())
}

#[tokio::test]
async fn interrupted_malformed_or_invented_proposals_never_commit() -> Result<()> {
    for mode in [Mode::Invalid, Mode::Offline, Mode::InventedSource] {
        let f = Fixture::new(mode)?;
        assert!(
            f.engine
                .tutor_generate_lesson(&f.course, "Net force", &route())
                .await
                .is_err()
        );
        assert!(f.saved()?.is_none());
        assert_eq!(f.engine.active_count(), 0);
    }
    let f = Fixture::new(Mode::Wait)?;
    let r = route();
    let id = r.request_id.clone();
    let e = f.engine.clone();
    let c = f.course.clone();
    let pending = tokio::spawn(async move { e.tutor_generate_lesson(&c, "Net force", &r).await });
    tokio::time::timeout(Duration::from_secs(3), f.transport.started.notified()).await?;
    assert!(f.engine.archive_project(&f.course, true).is_err());
    f.engine.cancel_course_tutor(&id)?;
    assert!(pending.await?.is_err());
    assert!(f.saved()?.is_none());
    assert_eq!(f.engine.active_count(), 0);
    Ok(())
}

#[tokio::test]
async fn remote_consent_must_match_the_exact_endpoint() -> Result<()> {
    let f = Fixture::new(Mode::Valid)?;
    let mut r = route();
    r.provider_id = "claude".into();
    r.model_id = "synthetic".into();
    for approved in [None, Some("https://different.invalid".into())] {
        r.allow_remote = approved.is_some();
        r.approved_base_url = approved;
        let error = f
            .engine
            .tutor_generate_lesson(&f.course, "Net force", &r)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("Allow sharing"));
    }
    assert_eq!(f.transport.calls.load(Ordering::Relaxed), 0);
    Ok(())
}

#[tokio::test]
async fn invented_answer_quotes_leave_the_original_open_for_retry() -> Result<()> {
    let f = Fixture::new(Mode::ForeignQuote)?;
    let first = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    f.engine.store.lock().unwrap().course_lesson_action(
        &f.course,
        &first.id,
        &first.exercise_id,
        LessonAction::Answer,
        Some("eastward force and eastward acceleration"),
    )?;
    assert!(
        f.engine
            .tutor_grade_answer(&f.course, &first.id, &first.exercise_id, &route())
            .await
            .is_err()
    );
    assert!(f.saved()?.unwrap().needs_grade);
    Ok(())
}

#[tokio::test]
async fn unresolved_course_disagreement_pauses_lesson_creation() -> Result<()> {
    let f = Fixture::new(Mode::Conflict)?;
    let error = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("opposite directions"));
    assert!(f.saved()?.is_none());
    Ok(())
}

#[tokio::test]
async fn reclassified_evidence_is_withheld_before_grading() -> Result<()> {
    let f = Fixture::new(Mode::Valid)?;
    let view = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    {
        let store = f.engine.store.lock().unwrap();
        let file = store
            .project_files(&f.course)?
            .into_iter()
            .find(|file| file.name == "slides.pdf")
            .unwrap();
        store.course_set_role(
            &f.course,
            &file.id,
            crate::course_materials::MaterialRole::AnswerKey,
        )?;
        store.course_lesson_action(
            &f.course,
            &view.id,
            &view.exercise_id,
            LessonAction::Answer,
            Some("My independent response"),
        )?;
    }
    let result = f
        .engine
        .tutor_grade_answer(&f.course, &view.id, &view.exercise_id, &route())
        .await?;
    assert_eq!(result.verdict, Some(Verdict::Uncertain));
    assert_eq!(f.transport.calls.load(Ordering::Relaxed), 1);
    Ok(())
}
#[test]
fn criterion_grading_accepts_alternatives_and_abstains_on_uncertainty() -> Result<()> {
    let answer = "It bends the path sideways.";
    for (judgment, expected) in [
        ("met", Verdict::Correct),
        ("uncertain", Verdict::Uncertain),
        ("missing", Verdict::Partial),
    ] {
        let proposal: GradeProposal = serde_json::from_value(
            json!({"checks":[{"index":0,"judgment":"met","quote":"path"},{"index":1,"judgment":judgment,"quote":"sideways"}],"feedback":"The direction was described without standard terminology."}),
        )?;
        assert_eq!(
            proposal.verdict(
                &["Explains a change in motion", "Names the direction"],
                answer
            )?,
            expected
        );
    }
    Ok(())
}

#[tokio::test]
async fn disputed_grade_preserves_original_evidence_and_prompts_reassessment() -> Result<()> {
    let f = Fixture::new(Mode::Valid)?;
    let mut v = f
        .engine
        .tutor_generate_lesson(&f.course, "Net force", &route())
        .await?;
    let answer = "An eastward force produces eastward acceleration.";
    for stage in [Stage::Diagnostic, Stage::Transfer] {
        assert_eq!(v.stage, stage);
        f.engine.store.lock().unwrap().course_lesson_action(
            &f.course,
            &v.id,
            &v.exercise_id,
            LessonAction::Answer,
            Some(answer),
        )?;
        v = f
            .engine
            .tutor_grade_answer(&f.course, &v.id, &v.exercise_id, &route())
            .await?;
        assert_eq!(v.verdict, Some(Verdict::Correct));
        if stage == Stage::Diagnostic {
            v = f.engine.store.lock().unwrap().course_lesson_action(
                &f.course,
                &v.id,
                &v.exercise_id,
                LessonAction::Continue,
                None,
            )?;
        }
    }
    let db = f.engine.store.lock().unwrap();
    let completed = db.course_lesson_action(
        &f.course,
        &v.id,
        &v.exercise_id,
        LessonAction::Continue,
        None,
    )?;
    assert_eq!(completed.stage, Stage::Complete);
    assert_eq!(
        db.course_progress(&f.course)?
            .concepts
            .iter()
            .find(|c| c.name == "Net force")
            .unwrap()
            .state,
        "demonstrated"
    );
    let reason = "The question did not distinguish force from velocity.";
    let foreign = db.save_course(
        Course {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Other course".into(),
            ..db.course(&f.course)?
        },
        true,
    )?;
    assert!(
        db.course_flag_feedback(&foreign.id, &v.exercise_id, reason)
            .is_err()
    );
    db.course_flag_feedback(&f.course, &v.exercise_id, reason)?;
    db.course_flag_feedback(&f.course, &v.exercise_id, reason)?;
    assert!(
        db.course_flag_feedback(&f.course, &v.exercise_id, "a different reason")
            .is_err()
    );
    let details = db.knowledge_evidence(&f.course, "Net force", None)?;
    let flagged = details
        .items
        .iter()
        .find(|a| a.input.id == v.exercise_id)
        .unwrap();
    assert_eq!(flagged.input.first_answer, answer);
    assert_eq!(
        flagged.proposal.as_ref().unwrap().outcome,
        crate::study::knowledge::Outcome::Correct
    );
    assert_eq!(flagged.challenge.as_deref(), Some(reason));
    let state = db.course_progress(&f.course)?;
    assert_eq!(state.due_count, 1);
    let summary = db.knowledge_detail(&f.course, "Net force")?;
    assert_eq!(
        summary.concept.state,
        crate::study::knowledge::LearningState::Learning
    );
    let mut historical = flagged.input.clone();
    historical.id = uuid::Uuid::new_v4().to_string();
    historical.variant = "legacy-question".into();
    db.knowledge_record(&f.course, &historical)?;
    assert!(
        db.course_flag_feedback(&f.course, &historical.id, reason)
            .is_err()
    );
    let history = db.knowledge_evidence(&f.course, "Net force", None)?;
    assert!(
        history
            .items
            .iter()
            .any(|e| e.input.id == historical.id && e.challenge.is_none())
    );
    Ok(())
}
