//! Keep sessions across an export without allowing restored exercise IDs or file
//! snapshots to resolve into the original course.
use super::*;
use crate::projects::valid_id;
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BackupLesson {
    id: String,
    concept: String,
    content: Content,
    state: State,
    rounds: Vec<BackupRound>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BackupRound {
    id: String,
    progress: Round,
}

pub(crate) fn collect(
    db: &Connection,
    project: &str,
    left: &mut usize,
    count: &mut usize,
) -> Result<Vec<BackupLesson>> {
    let mut lessons = Vec::new();
    let mut statement = db.prepare(
        "SELECT id,concept,content,state FROM course_lessons WHERE project=?1 ORDER BY rowid",
    )?;
    let mut history =
        db.prepare("SELECT id,progress FROM course_lesson_rounds WHERE lesson=?1 ORDER BY rowid")?;
    let mut rows = statement.query([project])?;
    while let Some(r) = rows.next()? {
        let mut item = BackupLesson {
            id: r.get(0)?,
            concept: r.get(1)?,
            content: decode(r.get(2)?)?,
            state: decode(r.get(3)?)?,
            rounds: Vec::new(),
        };
        *left = left
            .checked_sub(serde_json::to_vec(&item)?.len())
            .context("Lesson data exceeds backup size")?;
        *count += 1;
        for round in history.query_map([&item.id], |r| {
            Ok(BackupRound {
                id: r.get(0)?,
                progress: decode(r.get(1)?)?,
            })
        })? {
            let round = round?;
            *left = left
                .checked_sub(serde_json::to_vec(&round)?.len())
                .context("Lesson history exceeds backup size")?;
            *count += 1;
            ensure!(*count <= 50_000, "Too many lesson records");
            item.rounds.push(round);
        }
        lessons.push(item);
    }
    Ok(lessons)
}

pub(crate) fn validate(
    lessons: &[BackupLesson],
    concepts: &HashSet<String>,
    attempts: &HashMap<&str, &knowledge::Assessment>,
    source: impl Fn(&StudySource) -> Result<()>,
    ids: &mut HashSet<String>,
) -> Result<usize> {
    let mut names = HashSet::new();
    let mut count = 0;
    for lesson in lessons {
        valid_id(&lesson.id)?;
        valid_id(&lesson.state.cursor)?;
        ensure!(
            names.insert(lesson.concept.to_ascii_lowercase())
                && concepts.contains(&lesson.concept.to_ascii_lowercase())
                && ids.insert(lesson.id.clone()),
            "Invalid lesson owner or duplicate lesson"
        );
        lesson.content.plan.validate()?;
        if let Some(example) = &lesson.content.example_help {
            field(example, 2300, "Additional worked example")?;
        }
        field(&lesson.content.provider_id, 200, "Provider")?;
        field(&lesson.content.model_id, 240, "Model")?;
        ensure!(
            lesson.content.sources.len() <= 6 && lesson.state.followups.len() <= 8,
            "Too many source references or tutor replies"
        );
        if let Some(scope) = &lesson.content.source_scope {
            scope.check(&lesson.content.sources)?;
        }
        for s in &lesson.content.sources {
            source(s)?;
        }
        for item in &lesson.state.followups {
            field(&item.question, 2048, "Follow-up question")?;
            field(&item.text, 6000, "Tutor reply")?;
            ensure!(item.sources.len() <= 6, "Too many follow-up sources");
            for s in &item.sources {
                source(s)?;
            }
        }
        if let Some(m) = lesson.state.memory {
            m.validate()?;
        }
        ensure!(
            lesson
                .state
                .last_selected_at
                .is_none_or(|t| (0..=4_134_000_000_000).contains(&t))
                && lesson
                    .state
                    .last_exam_practice_at
                    .is_none_or(|t| (0..=4_134_000_000_000).contains(&t)),
            "Invalid lesson selection date"
        );
        ensure!(
            lesson
                .state
                .due_at
                .is_none_or(|t| (0..=4_134_000_000_000).contains(&t))
                && (lesson.state.stage != Stage::Complete || lesson.state.due_at.is_some())
                && (!lesson.state.exam_practice
                    || (lesson.state.stage == Stage::Review && lesson.state.due_at.is_some())),
            "Invalid lesson review date"
        );
        let mut found_cursor = false;
        for r in &lesson.rounds {
            valid_id(&r.id)?;
            ensure!(
                ids.insert(r.id.clone()) && r.progress.stage.exercise(),
                "Duplicate or invalid exercise"
            );
            let v = &r.progress;
            v.exercise.validate()?;
            if let Some(feedback) = &v.feedback {
                field(feedback, 4096, "Feedback")?;
            }
            ensure!(
                v.verdict.is_some() == v.feedback.is_some()
                    && v.verdict.is_some() == v.graded_at.is_some(),
                "Incomplete exercise feedback"
            );
            for t in [
                v.hinted_at,
                v.example_at,
                v.consulted_at,
                v.reveal_at,
                v.graded_at,
            ]
            .into_iter()
            .flatten()
            {
                ensure!(
                    (0..=4_102_444_800_000).contains(&t),
                    "Invalid exercise timestamp"
                );
            }
            if let Some(a) = attempts.get(r.id.as_str()) {
                ensure!(
                    a.concept.eq_ignore_ascii_case(&lesson.concept)
                        && a.question == v.exercise.question
                        && a.criterion == v.exercise.rubric,
                    "Exercise and evidence disagree"
                );
            } else {
                ensure!(v.verdict.is_none(), "Feedback without a saved answer");
            }
            if r.id == lesson.state.cursor {
                ensure!(v.stage == lesson.state.stage, "Incorrect current phase");
                found_cursor = true;
            }
        }
        ensure!(
            found_cursor == lesson.state.stage.exercise(),
            "Unknown current lesson step"
        );
        count += 1 + lesson.rounds.len();
    }
    Ok(count)
}
pub(crate) fn restore(
    db: &Connection,
    p: &str,
    lessons: &[BackupLesson],
    attempts: &HashMap<String, String>,
    mut remap: impl FnMut(&StudySource) -> StudySource,
) -> Result<()> {
    for lesson in lessons {
        let id = Uuid::new_v4().to_string();
        let mut content = lesson.content.clone();
        content.sources = content.sources.iter().map(&mut remap).collect();
        if let Some(scope) = &mut content.source_scope {
            scope.file_id = content
                .sources
                .first()
                .context("Missing lesson source")?
                .id
                .clone();
        }
        let mut state = lesson.state.clone();
        for item in &mut state.followups {
            item.sources = item.sources.iter().map(&mut remap).collect();
        }
        state.cursor = Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO course_lessons VALUES(?1,?2,?3,?4,?5)",
            params![
                id,
                p,
                lesson.concept,
                serde_json::to_string(&content)?,
                serde_json::to_string(&state)?
            ],
        )?;
        for r in &lesson.rounds {
            let new_id = attempts
                .get(&r.id)
                .cloned()
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            db.execute(
                "INSERT INTO course_lesson_rounds VALUES(?1,?2,?3)",
                params![new_id, id, serde_json::to_string(&r.progress)?],
            )?;
            if lesson.state.cursor == r.id {
                state.cursor = new_id;
            }
        }
        db.execute(
            "UPDATE course_lessons SET state=?2 WHERE id=?1",
            params![id, serde_json::to_string(&state)?],
        )?;
    }
    Ok(())
}
