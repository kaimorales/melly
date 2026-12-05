use super::*;
use crate::study::lesson::{ExerciseSpec, LessonPlan, Verdict};

pub(super) const LESSON: &str = r#"Plan a short learn-by-doing lesson. When sourceStudy is true, the concept identifies a file or page. Choose one substantive idea the excerpts teach and build the lesson around it. A broad course title can also be narrowed to a supported idea. If the learner names a specific topic, stay on that topic. Distinguish original teaching examples from claims about the source. Respect the learner goal and time. Never predict exam coverage without explicit syllabus evidence. Return one object with a single "result" property. Its value is either the source warning described above or {"plan":{"diagnostic":EXERCISE,"explanation":"one or two brief paragraphs","workedExample":"a concrete example with steps and why they work","practice":EXERCISE,"transfer":EXERCISE,"review":EXERCISE},"sourceIds":["excerpt IDs actually used, such as S1"]}. Each EXERCISE is {"question":"standalone prompt","rubric":"specific observable criterion | optional second criterion","hint":"one small cue","solution":"brief reasoned answer","numericAnswer":null}. Supply a finite number only for an exact calculation asking for a number alone in stated units. For other answers use null. Use 1–3 short criteria, allowing valid alternative methods. Diagnostic probes a prerequisite. Practice fades one worked step; transfer and delayed review use different previously unseen contexts. Never give away answers in the questions. Explanations should teach, not test. Keep the four exercises concise (around 50 words each)."#;
pub(super) const GRADE: &str = r#"Assess only the frozen first answer against the supplied, previously fixed criteria. Equivalent arguments and alternate valid terminology earn credit. Each quoted phrase must occur verbatim in the student's answer, never in the references. Report {"checks":[{"index":0,"judgment":"met|missing|contradicted|uncertain","quote":"exact excerpt, or empty if missing or uncertain"}],"feedback":"one specific observation and the next actionable step"}. Return one check per zero-based criterion, in order. If sources are ambiguous or you cannot establish correctness, mark uncertain. Do not award credit for mere related words. Do not reveal the solution or hidden reasoning."#;
pub(super) const FOLLOWUP: &str = r#"Answer the student's follow-up about the current lesson in a few sentences. Use a short worked analogy if helpful. Refer to supplied course excerpts where they establish the claim. Avoid inventing assessment coverage. Return {"text":"your explanation","sourceIds":["IDs actually used"]}."#;
pub(super) const REVIEW: &str = r#"Design one short independent retrieval or application exercise, using a different scenario and a new question. Adapt the activity to what must be recalled versus applied. Return {"exercise":{"question":"a new standalone question","rubric":"specific criterion | optional second criterion","hint":"one small cue","solution":"short explanation","numericAnswer":null},"sourceIds":["IDs actually used"]}. Use a number only for an exact number-only calculation. Do not include the answer in the question."#;
pub(super) const OUTLINE: &str = r#"Propose two to six ordered concepts that advance the learner's stated goal. Look for actual learning objectives and explicitly scheduled assessments, without guessing exam coverage. Favor precise topic names and prerequisites, no administrative tasks. Return {"concepts":[{"name":"concept name","sourceId":"the excerpt ID supporting this concept"}]}. For a topic-only course use null source IDs."#;

/// The native course controller still validates the content and reopens every cited passage.
pub(super) fn lesson_schema(source_count: usize) -> Value {
    let text = json!({"type":"string"});
    let exercise = json!({
        "type":"object", "additionalProperties":false,
        "properties":{
            "question":text, "rubric":text, "hint":text, "solution":text,
            "numericAnswer":{"type":["number","null"]}
        },
        "required":["question","rubric","hint","solution","numericAnswer"]
    });
    let exercise_ref = json!({"$ref":"#/$defs/exercise"});
    let plan = json!({
        "type":"object", "additionalProperties":false,
        "properties":{
            "diagnostic":exercise_ref, "explanation":text, "workedExample":text,
            "practice":exercise_ref, "transfer":exercise_ref, "review":exercise_ref
        },
        "required":["diagnostic","explanation","workedExample","practice","transfer","review"]
    });
    let labels = (0..source_count).map(source_label).collect::<Vec<_>>();
    let ids = if labels.is_empty() {
        json!({"type":"array","items":{"type":"string"},"maxItems":0})
    } else {
        json!({"type":"array","items":{"type":"string","enum":labels}, "minItems":1,"maxItems":source_count})
    };
    let lesson = json!({
        "type":"object","additionalProperties":false,
        "properties":{"plan":plan,"sourceIds":ids},"required":["plan","sourceIds"]
    });
    let warning = json!({
        "type":"object","additionalProperties":false,
        "properties":{"problem":{"type":"string","enum":["conflict","insufficient"]},"detail":text},
        "required":["problem","detail"]
    });
    json!({"type":"object","additionalProperties":false,"$defs":{"exercise":exercise},
        "properties":{"result":{"anyOf":[lesson,warning]}},"required":["result"]})
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PlanProposal {
    pub plan: LessonPlan,
    pub source_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReviewProposal {
    pub exercise: ExerciseSpec,
    pub source_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ExplanationProposal {
    pub text: String,
    pub source_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Followup {
    pub text: String,
    pub sources: Vec<StudySource>,
}

pub use crate::course_materials::OutlineItem as OutlineCandidate;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Outline {
    pub concepts: Vec<OutlineCandidate>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Judgment {
    Met,
    Missing,
    Contradicted,
    Uncertain,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CriterionCheck {
    index: usize,
    judgment: Judgment,
    quote: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct GradeProposal {
    checks: Vec<CriterionCheck>,
    pub feedback: String,
}

pub(super) fn criteria(rubric: &str) -> Result<Vec<&str>> {
    let criteria: Vec<_> = rubric.split('|').map(str::trim).collect();
    ensure!(
        (1..=3).contains(&criteria.len()) && criteria.iter().all(|c| plain(c, 6, 460)),
        "The tutor needs to provide specific grading criteria"
    );
    ensure!(
        criteria.iter().collect::<HashSet<_>>().len() == criteria.len(),
        "The tutor repeated a grading criterion"
    );
    Ok(criteria)
}

pub(super) fn validate_exercise(spec: &ExerciseSpec) -> Result<()> {
    spec.validate()?;
    criteria(&spec.rubric)?;
    ensure!(
        plain(&spec.question, 8, 1200)
            && plain(&spec.hint, 3, 650)
            && plain(&spec.solution, 3, 1200),
        "The tutor returned an unusable exercise. Retry for a fresh proposal."
    );
    Ok(())
}

impl PlanProposal {
    pub(super) fn validate(&self) -> Result<()> {
        self.plan.validate()?;
        ensure!(
            plain(&self.plan.explanation, 10, 2300) && plain(&self.plan.worked_example, 10, 2300),
            "The tutor returned an incomplete explanation or example"
        );
        for spec in [
            &self.plan.diagnostic,
            &self.plan.practice,
            &self.plan.transfer,
            &self.plan.review,
        ] {
            validate_exercise(spec)?;
        }
        Ok(())
    }
}

impl GradeProposal {
    pub(super) fn verdict(&self, rubric: &[&str], answer: &str) -> Result<Verdict> {
        ensure!(
            self.checks.len() == rubric.len() && plain(&self.feedback, 5, 900),
            "The tutor did not address the saved rubric"
        );
        let mut met = 0;
        let mut uncertain = false;
        for (index, check) in self.checks.iter().enumerate() {
            ensure!(
                check.index == index && check.quote.len() <= 600,
                "The tutor referred to an unknown rubric item"
            );
            let cited = !check.quote.trim().is_empty() && answer.contains(check.quote.trim());
            ensure!(
                check.quote.is_empty() || cited,
                "The tutor quoted text absent from the saved answer"
            );
            ensure!(
                !matches!(check.judgment, Judgment::Met | Judgment::Contradicted) || cited,
                "The tutor did not identify evidence in the saved answer"
            );
            if check.judgment == Judgment::Met {
                met += 1;
            }
            uncertain |= check.judgment == Judgment::Uncertain;
        }
        Ok(if uncertain {
            Verdict::Uncertain
        } else if met == rubric.len() {
            Verdict::Correct
        } else if met > 0 {
            Verdict::Partial
        } else {
            Verdict::Incorrect
        })
    }
}
