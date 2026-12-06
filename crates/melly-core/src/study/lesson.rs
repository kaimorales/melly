//! Course lessons persist a precommitted exercise, then disclose help and grade
//! only the immutable first response. The model cannot choose the next stage.
use super::{Rating, StudySource, current_time, knowledge, schedule};
use crate::storage::Store;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use uuid::Uuid;

mod actions;
mod agenda;
pub use agenda::ExamAgenda;
mod feedback;
pub(crate) mod portable;
#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExerciseSpec {
    pub question: String,
    pub rubric: String,
    pub hint: String,
    pub solution: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numeric_answer: Option<f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LessonPlan {
    pub diagnostic: ExerciseSpec,
    pub explanation: String,
    pub worked_example: String,
    pub practice: ExerciseSpec,
    pub transfer: ExerciseSpec,
    pub review: ExerciseSpec,
}
fn field(s: &str, limit: usize, label: &str) -> Result<()> {
    super::bounded(s, limit, label)?;
    ensure!(!s.trim().is_empty(), "{label} is blank");
    Ok(())
}
fn normalized(question: &str) -> String {
    question
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
impl ExerciseSpec {
    pub fn validate(&self) -> Result<()> {
        field(&self.question, 2048, "Question")?;
        field(&self.rubric, 4096, "Rubric")?;
        field(&self.hint, 2048, "Hint")?;
        field(&self.solution, 4096, "Worked answer")?;
        ensure!(
            self.numeric_answer.is_none_or(f64::is_finite),
            "Invalid expected number"
        );
        Ok(())
    }
}
impl LessonPlan {
    pub fn validate(&self) -> Result<()> {
        field(&self.explanation, 6000, "Explanation")?;
        field(&self.worked_example, 6000, "Worked example")?;
        let mut questions = std::collections::HashSet::new();
        for spec in [
            &self.diagnostic,
            &self.practice,
            &self.transfer,
            &self.review,
        ] {
            spec.validate()?;
            ensure!(
                questions.insert(normalized(&spec.question)),
                "Every exercise needs a different question"
            );
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Diagnostic,
    Teach,
    Practice,
    Transfer,
    Complete,
    Review,
}
impl Stage {
    fn exercise(self) -> bool {
        !matches!(self, Self::Teach | Self::Complete)
    }
    fn key(self) -> &'static str {
        match self {
            Self::Diagnostic => "diagnostic",
            Self::Teach => "teach",
            Self::Practice => "practice",
            Self::Transfer => "transfer",
            Self::Complete => "complete",
            Self::Review => "review",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Correct,
    Partial,
    Incorrect,
    Uncertain,
}
impl Verdict {
    fn outcome(self) -> knowledge::Outcome {
        match self {
            Self::Correct => knowledge::Outcome::Correct,
            Self::Partial => knowledge::Outcome::Partial,
            Self::Incorrect => knowledge::Outcome::Incorrect,
            Self::Uncertain => knowledge::Outcome::Ungraded,
        }
    }
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LessonAction {
    Answer,
    Hint,
    Example,
    Consult,
    Reveal,
    Continue,
    Skip,
    Review,
    Revise,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceScope {
    pub file_id: String,
    pub page: Option<u32>,
}
impl SourceScope {
    fn check(&self, sources: &[StudySource]) -> Result<()> {
        crate::projects::valid_id(&self.file_id)?;
        ensure!(
            self.page != Some(0)
                && !sources.is_empty()
                && sources.iter().all(|s| s.kind == super::SourceKind::File
                    && s.id == self.file_id
                    && self.page.is_none_or(|p| s.locator == format!("page:{p}"))),
            "The lesson must cite the selected material."
        );
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Content {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_scope: Option<SourceScope>,
    plan: LessonPlan,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    example_help: Option<String>,
    sources: Vec<StudySource>,
    provider_id: String,
    model_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    stage: Stage,
    cursor: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_selected_at: Option<i64>,
    due_at: Option<i64>,
    memory: Option<schedule::Memory>,
    used_review: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    exam_practice: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_exam_practice_at: Option<i64>,
    #[serde(default)]
    followups: Vec<LessonFollowup>,
}

fn is_false(value: &bool) -> bool {
    !*value
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Round {
    stage: Stage,
    exercise: ExerciseSpec,
    hinted_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    example_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    consulted_at: Option<i64>,
    reveal_at: Option<i64>,
    verdict: Option<Verdict>,
    feedback: Option<String>,
    graded_at: Option<i64>,
}
impl Round {
    fn new(stage: Stage, exercise: ExerciseSpec) -> Self {
        Self {
            stage,
            exercise,
            hinted_at: None,
            example_at: None,
            consulted_at: None,
            reveal_at: None,
            verdict: None,
            feedback: None,
            graded_at: None,
        }
    }
    fn helped(&self) -> bool {
        self.hinted_at.is_some()
            || self.example_at.is_some()
            || self.consulted_at.is_some()
            || self.reveal_at.is_some()
    }
}
struct Session {
    id: String,
    project: String,
    concept: String,
    content: Content,
    state: State,
}
struct Attempt {
    answer: String,
    revision: Option<String>,
    used_hint: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonView {
    pub followups: Vec<LessonFollowup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_scope: Option<SourceScope>,
    pub id: String,
    pub concept: String,
    pub label: String,
    pub stage: Stage,
    pub exercise_id: String,
    pub example_help: Option<String>,
    pub exam_practice: bool,
    pub question: Option<String>,
    pub explanation: Option<String>,
    pub worked_example: Option<String>,
    pub hint: Option<String>,
    pub solution: Option<String>,
    pub first_answer: Option<String>,
    pub revision: Option<String>,
    pub assisted: bool,
    pub feedback: Option<String>,
    pub verdict: Option<Verdict>,
    pub needs_grade: bool,
    pub needs_fresh_review: bool,
    pub sources: Vec<StudySource>,
    pub due_at: Option<i64>,
    pub provider_id: String,
    pub model_id: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LessonFollowup {
    pub question: String,
    pub text: String,
    pub sources: Vec<StudySource>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GradeInput {
    pub question: String,
    pub rubric: String,
    pub answer: String,
    pub concept: String,
    pub sources: Vec<StudySource>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathConcept {
    pub name: String,
    pub label: String,
    pub demonstrated: bool,
    pub mastered: bool,
    pub state: String,
    pub due_at: Option<i64>,
    pub attempts: usize,
    pub session_id: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseProgress {
    pub concepts: Vec<PathConcept>,
    pub next_concept: Option<String>,
    pub due_count: usize,
}
fn decode<T: DeserializeOwned>(v: String) -> rusqlite::Result<T> {
    serde_json::from_str(&v).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}
fn session(db: &Connection, p: &str, id: &str) -> Result<Session> {
    db.query_row(
        "SELECT id,concept,content,state FROM course_lessons WHERE project=?1 AND id=?2",
        [p, id],
        |r| {
            Ok(Session {
                id: r.get(0)?,
                project: p.into(),
                concept: r.get(1)?,
                content: decode(r.get(2)?)?,
                state: decode(r.get(3)?)?,
            })
        },
    )
    .optional()?
    .context("Lesson unavailable in this course")
}
fn round(db: &Connection, s: &Session) -> Result<Round> {
    db.query_row(
        "SELECT progress FROM course_lesson_rounds WHERE lesson=?1 AND id=?2",
        [&s.id, &s.state.cursor],
        |r| decode(r.get(0)?),
    )
    .optional()?
    .context("This lesson has no active question")
}
fn answered(db: &Connection, id: &str) -> Result<Option<Attempt>> {
    Ok(db.query_row("SELECT json_extract(input,'$.firstAnswer'), json_extract(input,'$.usedHint'),
            (SELECT json_extract(change,'$.revision') FROM concept_amendments WHERE attempt=a.id AND json_type(change,'$.revision')='text' ORDER BY rowid DESC LIMIT 1)
          FROM concept_attempts a WHERE id=?1",[id],|r|Ok(Attempt{answer:r.get(0)?,used_hint:r.get(1)?,revision:r.get(2)?})).optional()?)
}
fn view(db: &Connection, s: Session) -> Result<LessonView> {
    let stage = s.state.stage;
    let r = if stage.exercise() {
        Some(round(db, &s)?)
    } else {
        None
    };
    let a = answered(db, &s.state.cursor)?;
    let assisted = r.as_ref().is_some_and(Round::helped);
    let show_sources = !stage.exercise() || a.is_some() || assisted;
    let challenge = feedback::challenge(db, &s.state.cursor)?;
    let verdict = if challenge.is_some() {
        Some(Verdict::Uncertain)
    } else {
        r.as_ref().and_then(|v| v.verdict)
    };
    Ok(LessonView {
        id: s.id,
        label: crate::course_plan::concept_label(db, &s.project, &s.concept)?,
        concept: s.concept,
        source_scope: s.content.source_scope,
        stage,
        exercise_id: s.state.cursor,
        followups: if show_sources {
            s.state.followups
        } else {
            Vec::new()
        },
        question: r.as_ref().map(|r| r.exercise.question.clone()),
        example_help: r.as_ref().filter(|r| r.example_at.is_some()).map(|_| {
            s.content
                .example_help
                .unwrap_or_else(|| s.content.plan.worked_example.clone())
        }),
        exam_practice: s.state.exam_practice,
        explanation: (stage == Stage::Teach).then_some(s.content.plan.explanation),
        worked_example: (stage == Stage::Teach).then_some(s.content.plan.worked_example),
        hint: r
            .as_ref()
            .filter(|r| r.hinted_at.is_some())
            .map(|r| r.exercise.hint.clone()),
        solution: r
            .as_ref()
            .filter(|r| r.reveal_at.is_some())
            .map(|r| r.exercise.solution.clone()),
        verdict,
        feedback: challenge
            .map(|reason| format!("Feedback flagged for review. {reason}"))
            .or_else(|| r.as_ref().and_then(|r| r.feedback.clone())),
        needs_grade: a.is_some() && verdict.is_none(),
        assisted,
        revision: a.as_ref().and_then(|a| a.revision.clone()),
        first_answer: a.map(|a| a.answer),
        sources: if show_sources {
            s.content.sources
        } else {
            Vec::new()
        },
        due_at: s.state.due_at,
        provider_id: s.content.provider_id,
        model_id: s.content.model_id,
        needs_fresh_review: stage == Stage::Complete && s.state.used_review,
    })
}
fn save_state(db: &Connection, s: &Session) -> Result<()> {
    db.execute(
        "UPDATE course_lessons SET state=?2 WHERE id=?1",
        params![s.id, serde_json::to_string(&s.state)?],
    )?;
    Ok(())
}
fn new_stage(
    db: &Connection,
    s: &mut Session,
    stage: Stage,
    fresh: Option<ExerciseSpec>,
) -> Result<()> {
    s.state.stage = stage;
    s.state.cursor = Uuid::new_v4().to_string();
    if stage.exercise() {
        let spec = match stage {
            Stage::Diagnostic => s.content.plan.diagnostic.clone(),
            Stage::Practice => s.content.plan.practice.clone(),
            Stage::Transfer => s.content.plan.transfer.clone(),
            Stage::Review => fresh.unwrap_or_else(|| s.content.plan.review.clone()),
            _ => unreachable!(),
        };
        db.execute(
            "INSERT INTO course_lesson_rounds(id,lesson,progress) VALUES(?1,?2,?3)",
            params![
                s.state.cursor,
                s.id,
                serde_json::to_string(&Round::new(stage, spec))?
            ],
        )?;
    }
    save_state(db, s)
}
impl Store {
    pub fn course_existing_lesson(&self, p: &str, concept: &str) -> Result<Option<LessonView>> {
        self.ensure_active_project(p)?;
        let id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM course_lessons WHERE project=?1 AND concept=?2",
                [p, concept],
                |r| r.get(0),
            )
            .optional()?;
        id.map(|id| self.course_lesson_by_id(p, &id)).transpose()
    }
    pub(crate) fn course_scoped_lesson(
        &self,
        p: &str,
        scope: &SourceScope,
    ) -> Result<Option<LessonView>> {
        self.ensure_active_project(p)?;
        let found: Option<String> = self.conn.query_row(
            "SELECT id FROM course_lessons WHERE project=?1 AND json_extract(content,'$.sourceScope.fileId')=?2 AND json_extract(content,'$.sourceScope.page') IS ?3 ORDER BY rowid LIMIT 1",
            params![p,scope.file_id,scope.page], |r|r.get(0)).optional()?;
        found.map(|id| self.course_lesson_by_id(p, &id)).transpose()
    }
    pub(crate) fn course_lesson_scope(&self, p: &str, id: &str) -> Result<Option<SourceScope>> {
        Ok(session(&self.conn, p, id)?.content.source_scope)
    }
    pub fn course_lookup_lesson(
        &self,
        project: &str,
        concept: &str,
        scope: Option<&SourceScope>,
        remember: bool,
    ) -> Result<Option<LessonView>> {
        let found = if let Some(scope) = scope {
            ensure!(scope.page != Some(0), "Choose a valid page.");
            let saved = self.course_scoped_lesson(project, scope)?;
            if saved.is_some() {
                self.course_file_access(project, &scope.file_id)?;
            }
            saved
        } else {
            self.course_existing_lesson(project, concept)?
        };
        if let Some(lesson) = found.as_ref().filter(|_| remember) {
            self.conn.execute(
                "UPDATE course_lessons SET state=json_set(state,'$.lastSelectedAt',?1) WHERE project=?2 AND id=?3",
                params![current_time(), project, lesson.id],
            )?;
        }
        Ok(found)
    }
    pub fn course_lesson_by_id(&self, p: &str, id: &str) -> Result<LessonView> {
        self.ensure_active_project(p)?;
        view(&self.conn, session(&self.conn, p, id)?)
    }
    pub fn course_install_plan(
        &self,
        p: &str,
        concept: &str,
        plan: &LessonPlan,
        sources: &[StudySource],
        provider_id: &str,
        model_id: &str,
    ) -> Result<LessonView> {
        self.course_install_plan_for(
            p,
            concept,
            (plan, None),
            sources,
            (provider_id, model_id),
            None,
        )
    }

    pub(crate) fn course_install_plan_for(
        &self,
        p: &str,
        concept: &str,
        lesson: (&LessonPlan, Option<String>),
        sources: &[StudySource],
        route: (&str, &str),
        source_scope: Option<SourceScope>,
    ) -> Result<LessonView> {
        let (plan, example_help) = lesson;
        let (provider_id, model_id) = route;
        if let Some(scope) = &source_scope {
            scope.check(sources)?;
        }
        self.ensure_active_project(p)?;
        field(concept, 180, "Concept")?;
        ensure!(
            concept.trim() == concept && !concept.chars().any(char::is_control),
            "Invalid concept"
        );
        plan.validate()?;
        if let Some(example) = &example_help {
            field(example, 2300, "Additional worked example")?;
        }
        field(provider_id, 200, "Provider")?;
        field(model_id, 240, "Model")?;
        ensure!(sources.len() <= 6, "Too many lesson sources");
        for source in sources {
            super::notes::check_source(self, p, source)?;
        }
        let tx = self.conn.unchecked_transaction()?;
        if let Some(existing) = self.course_existing_lesson(p, concept)? {
            ensure!(
                source_scope.is_none()
                    || self.course_lesson_scope(p, &existing.id)? == source_scope,
                "This lesson title is already in use. Open the material again."
            );
            return Ok(existing);
        }
        knowledge::ensure_concept(&tx, p, concept, true)?;
        for src in sources {
            knowledge::attach(&tx, p, concept, src)?;
        }
        let mut s = Session {
            id: Uuid::new_v4().to_string(),
            project: p.into(),
            concept: concept.to_owned(),
            content: Content {
                source_scope,
                plan: plan.clone(),
                example_help,
                sources: sources.to_vec(),
                provider_id: provider_id.into(),
                model_id: model_id.into(),
            },
            state: State {
                stage: Stage::Diagnostic,
                cursor: String::new(),
                last_selected_at: Some(current_time()),
                due_at: None,
                memory: None,
                used_review: false,
                exam_practice: false,
                last_exam_practice_at: None,
                followups: Vec::new(),
            },
        };
        tx.execute(
            "INSERT INTO course_lessons(id,project,concept,content,state) VALUES(?1,?2,?3,?4,?5)",
            params![
                s.id,
                p,
                concept,
                serde_json::to_string(&s.content)?,
                serde_json::to_string(&s.state)?
            ],
        )?;
        new_stage(&tx, &mut s, Stage::Diagnostic, None)?;
        let result = view(&tx, s)?;
        tx.commit()?;
        Ok(result)
    }
    pub fn course_progress(&self, p: &str) -> Result<CourseProgress> {
        self.course_progress_at(p, current_time())
    }
    fn course_progress_at(&self, p: &str, now: i64) -> Result<CourseProgress> {
        self.ensure_active_project(p)?;
        let has_profile: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM course_profiles WHERE project_id=?1)",
            [p],
            |row| row.get(0),
        )?;
        let entries = if has_profile {
            self.course_study_plan(p)?
                .nodes
                .into_iter()
                .map(|node| (node.concept, node.label))
                .collect::<Vec<_>>()
        } else {
            self.course_outline(p)?
                .into_iter()
                .map(|e| (e.name.clone(), e.name))
                .collect()
        };
        let labels: std::collections::HashMap<_, _> = entries
            .iter()
            .map(|(key, label)| (key.to_lowercase(), label.clone()))
            .collect();
        let mut names: Vec<_> = entries.into_iter().map(|(key, _)| key).collect();
        // Merge outline order, every ongoing lesson and the most recent legacy
        // concepts with evidence. Reading a seeded graph never creates a course objective.
        let mut statement = self.conn.prepare(
            "WITH recent AS (
                SELECT name FROM concepts WHERE project=?1 AND last_attempt IS NOT NULL
                ORDER BY last_attempt DESC,name LIMIT 160
            )
            SELECT c.name,l.id,json_extract(l.state,'$.dueAt'),c.state,
                   (SELECT count(*) FROM concept_attempts a WHERE a.project=c.project AND a.name=c.name),
                   json_extract(l.state,'$.lastSelectedAt')
            FROM concepts c LEFT JOIN course_lessons l ON l.project=c.project AND l.concept=c.name
            WHERE c.project=?1 AND (l.id IS NOT NULL OR c.name IN recent)
            ORDER BY c.last_attempt DESC,c.name")?;
        let mut known = std::collections::HashMap::new();
        let mut last_open: Option<(i64, String)> = None;
        let mut listed: std::collections::HashSet<_> =
            names.iter().map(|n| n.to_lowercase()).collect();
        let mut rows = statement.query([p])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(0)?;
            let key = name.to_lowercase();
            if listed.insert(key.clone()) {
                names.push(name.clone());
            }
            let id: Option<String> = row.get(1)?;
            let due: Option<i64> = row.get(2)?;
            let status: String = row.get(3)?;
            let attempts: usize = row.get(4)?;
            let selected: Option<i64> = row.get(5)?;
            if let Some(at) =
                selected.filter(|_| due.is_none() && !crate::course_plan::is_artifact(&name))
                && last_open.as_ref().is_none_or(|(prior, _)| at > *prior)
            {
                last_open = Some((at, name.clone()));
            }
            let state = if due.is_some_and(|at| at <= now) {
                "review-due"
            } else if status == "retained" {
                "retained"
            } else if status == "demonstrated" {
                "demonstrated"
            } else {
                "learning"
            };
            let label = labels
                .get(&key)
                .cloned()
                .unwrap_or_else(|| crate::course_plan::historical_label(&name));
            known.insert(
                key,
                PathConcept {
                    name,
                    label,
                    demonstrated: matches!(status.as_str(), "demonstrated" | "retained"),
                    mastered: status == "retained",
                    state: state.into(),
                    due_at: due,
                    attempts,
                    session_id: id,
                },
            );
        }
        let concepts: Vec<_> = names
            .into_iter()
            .map(|name| {
                known
                    .remove(&name.to_lowercase())
                    .unwrap_or_else(|| PathConcept {
                        label: labels
                            .get(&name.to_lowercase())
                            .cloned()
                            .unwrap_or_else(|| crate::course_plan::historical_label(&name)),
                        name,
                        demonstrated: false,
                        mastered: false,
                        state: "upcoming".into(),
                        due_at: None,
                        attempts: 0,
                        session_id: None,
                    })
            })
            .collect();
        let due_count = concepts.iter().filter(|c| c.state == "review-due").count();
        let next = concepts
            .iter()
            .filter(|c| c.state == "review-due")
            .min_by_key(|c| c.due_at)
            .or_else(|| {
                let (_, name) = last_open.as_ref()?;
                concepts.iter().find(|c| c.name == *name)
            })
            .or_else(|| {
                concepts.iter().find(|c| {
                    c.session_id.is_some()
                        && c.due_at.is_none()
                        && !crate::course_plan::is_artifact(&c.name)
                })
            })
            .or_else(|| {
                concepts.iter().find(|c| {
                    c.state == "learning"
                        && c.session_id.is_none()
                        && !crate::course_plan::is_artifact(&c.name)
                })
            })
            .or_else(|| concepts.iter().find(|c| c.state == "upcoming"))
            .or_else(|| {
                concepts
                    .iter()
                    .filter(|c| c.due_at.is_some())
                    .min_by_key(|c| c.due_at)
            });
        Ok(CourseProgress {
            next_concept: next.map(|c| c.name.clone()),
            concepts,
            due_count,
        })
    }
}
