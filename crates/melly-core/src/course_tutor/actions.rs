use super::{proposals::*, *};
use crate::{
    courses::Course,
    study::lesson::{LessonView, Stage, Verdict},
};

fn course_context(course: &Course) -> Value {
    json!({"title":course.title,"goal":clipped(&course.goal,450),"minutes":course.minutes,"examDate":course.exam_date})
}

fn course_sources(store: &Store, course: &str, query: &str) -> Result<Vec<Source>> {
    let mut sources = bounded_sources(store, course, query)?;
    if sources.is_empty() && !query.is_empty() {
        sources = bounded_sources(store, course, "")?;
    }
    ensure!(
        !sources.is_empty() || store.course_materials(course)?.is_empty(),
        "No readable learning source is available. Check the course materials or add a relevant excerpt."
    );
    Ok(sources)
}

fn matches_snapshot(source: &Source, snapshot: &StudySource) -> bool {
    source
        .reading
        .as_ref()
        .is_some_and(|r| r.id == snapshot.id && r.locator == snapshot.locator)
        && source.snippet.starts_with(&snapshot.quote)
}

fn saved_sources(store: &Store, course: &str, saved: &[StudySource]) -> Result<Vec<Source>> {
    let mut refs = Vec::new();
    for snapshot in saved {
        if let Some(current) = store.course_snapshot_reference(course, snapshot)? {
            refs.push(current);
        }
    }
    Ok(refs)
}

impl Engine {
    pub async fn tutor_outline(
        &self,
        course: &str,
        route: &TutorRoute,
    ) -> Result<Vec<OutlineCandidate>> {
        let op = self.course_operation(course, route)?;
        let (metadata, refs) =
            op.with_store(|s| Ok((s.course(course)?, course_sources(s, course, "")?)))?;
        let input = json!({"task":"outline","course":course_context(&metadata),"excerpts":excerpt_data(&refs)});
        let outline: Outline = op.propose(OUTLINE, input).await?;
        ensure!(
            (1..=8).contains(&outline.concepts.len()),
            "The tutor returned an invalid number of concepts"
        );
        crate::course_materials::validate_outline(&outline.concepts)?;
        op.with_store(|s| {
            let mut ids = Vec::new();
            for candidate in &outline.concepts {
                ensure!(
                    plain(&candidate.name, 2, 120)
                        && (refs.is_empty() == candidate.source_id.is_none()),
                    "Each proposed topic needs a valid name and source"
                );
                if let Some(id) = &candidate.source_id
                    && !ids.contains(id)
                {
                    ids.push(id.clone());
                }
            }
            checked_sources(s, course, &refs, &ids)?;
            Ok(outline.concepts)
        })
    }

    pub async fn tutor_generate_lesson(
        &self,
        course: &str,
        concept: &str,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        ensure!(
            plain(concept, 1, 180) && concept == concept.trim(),
            "Choose a concept in this course"
        );
        let op = self.course_operation(course, route)?;
        if let Some(existing) = op.with_store(|s| s.course_existing_lesson(course, concept))? {
            return Ok(existing);
        }
        let (metadata, refs) = op.with_store(|s| {
            let metadata = s.course(course)?;
            let outline = s.course_outline(course)?;
            let selected = outline
                .iter()
                .find(|item| item.name.eq_ignore_ascii_case(concept));
            let mut refs = course_sources(s, course, concept)?;
            if let Some(id) = selected.and_then(|item| item.source_id.as_deref()) {
                let cited = s.course_reference(course, id)?;
                refs.retain(|r| r.id != cited.id);
                refs.insert(0, cited);
                refs.truncate(3);
            }
            Ok((metadata, refs))
        })?;
        let input = json!({"task":"lesson","course":course_context(&metadata),"concept":concept,"excerpts":excerpt_data(&refs)});
        let proposal: PlanProposal = op.propose(LESSON, input).await?;
        proposal.validate()?;
        op.with_store(|s| {
            let sources = checked_sources(s, course, &refs, &proposal.source_ids)?;
            s.course_install_plan(
                course,
                concept,
                &proposal.plan,
                &sources,
                &op.connection.provider_id,
                &op.connection.model_id,
            )
        })
    }

    pub async fn tutor_grade_answer(
        &self,
        course: &str,
        session: &str,
        exercise: &str,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        let op = self.course_operation(course, route)?;
        let existing = op.with_store(|s| s.course_lesson_by_id(course, session))?;
        if existing.exercise_id == exercise && existing.verdict.is_some() {
            return Ok(existing);
        }
        let (frozen, refs) = op.with_store(|s| {
            let frozen = s.course_grade_input(course, session, exercise)?;
            let refs = saved_sources(s, course, &frozen.sources)?;
            Ok((frozen, refs))
        })?;
        if refs.len() != frozen.sources.len() {
            return op.with_store(|s| s.course_apply_grade(course, session, exercise, Verdict::Uncertain,
                "The passage used to set this rubric is unavailable or has changed. This response cannot establish independent understanding."));
        }
        let rubric = criteria(&frozen.rubric)?;
        let input = grade_task(
            &frozen.concept,
            &frozen.question,
            &rubric,
            &frozen.answer,
            &frozen.sources,
        );
        let proposal: GradeProposal = match op.propose(GRADE, input).await {
            Err(err) if err.is::<providers::TutorContextExceeded>() => return op.with_store(|s|
                s.course_apply_grade(course, session, exercise, Verdict::Uncertain,
                "Your complete saved response and rubric exceed the selected local model’s context. Your answer is preserved; this attempt earns no independent credit.")),
            result => result?,
        };
        let verdict = proposal.verdict(&rubric, &frozen.answer)?;
        op.with_store(|s| {
            let ids = refs.iter().map(|r| r.id.clone()).collect::<Vec<_>>();
            checked_sources(s, course, &refs, &ids)?;
            s.course_apply_grade(course, session, exercise, verdict, &proposal.feedback)
        })
    }

    pub async fn tutor_followup(
        &self,
        course: &str,
        session: &str,
        question: &str,
        route: &TutorRoute,
    ) -> Result<Followup> {
        ensure!(
            !question.trim().is_empty() && question.len() <= 1500 && !question.contains('\0'),
            "Write a follow-up of up to 1,500 bytes"
        );
        let op = self.course_operation(course, route)?;
        let (lesson, refs) = op.with_store(|s| {
            let lesson = s.course_lesson_by_id(course, session)?;
            ensure!(
                !lesson.needs_grade
                    && (matches!(lesson.stage, Stage::Teach | Stage::Complete)
                        || lesson.assisted
                        || lesson.verdict.is_some()),
                "Answer independently or ask for a hint before discussing this exercise"
            );
            let refs = course_sources(s, course, &format!("{} {}", lesson.concept, question))?;
            Ok((lesson, refs))
        })?;
        let previous = lesson.followups.iter().rev().find(|turn| turn.sources.iter().all(|saved| refs.iter().any(|r| matches_snapshot(r, saved)))).map(|last|
            json!({"question":clipped(&last.question,220),"text":clipped(&last.text,350)}));
        let input = json!({"task":"followup","concept":lesson.concept,"stage":lesson.stage,
            "lesson":lesson.explanation.as_deref().map(|v|clipped(v,450)), "example":lesson.worked_example.as_deref().map(|v|clipped(v,450)),
            "exercise":lesson.question.as_deref().map(|v|clipped(v,300)), "feedback":lesson.feedback.as_deref().map(|v|clipped(v,250)),
            "previous":previous,"question":question,"excerpts":excerpt_data(&refs)});
        let reply: ExplanationProposal = op.propose(FOLLOWUP, input).await?;
        ensure!(
            plain(&reply.text, 5, 2200),
            "The tutor returned an invalid explanation"
        );
        op.with_store(|s| {
            let sources = checked_sources(s, course, &refs, &reply.source_ids)?;
            s.course_append_followup(
                course,
                session,
                &lesson.exercise_id,
                question,
                &reply.text,
                &sources,
            )?;
            Ok(Followup {
                text: reply.text,
                sources,
            })
        })
    }

    pub async fn tutor_new_review(
        &self,
        course: &str,
        session: &str,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        let op = self.course_operation(course, route)?;
        let (lesson, refs, previous) = op.with_store(|s| {
            let lesson = s.course_lesson_by_id(course, session)?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_millis() as i64;
            ensure!(
                lesson.stage == Stage::Complete
                    && lesson.needs_fresh_review
                    && lesson.due_at.is_some_and(|at| at <= now),
                "A new review is not due"
            );
            let refs = saved_sources(s, course, &lesson.sources)?;
            ensure!(
                lesson.sources.is_empty() || !refs.is_empty(),
                "The review source has changed. Check the course materials."
            );
            let previous = s.course_previous_questions(course, session)?;
            Ok((lesson, refs, previous))
        })?;
        let avoid: Vec<_> = previous.iter().map(|s| clipped(s, 170)).collect();
        let input = json!({"task":"review","concept":lesson.concept,"previousQuestions":avoid,"excerpts":excerpt_data(&refs)});
        let proposal: ReviewProposal = op.propose(REVIEW, input).await?;
        validate_exercise(&proposal.exercise)?;
        op.with_store(|s| {
            checked_sources(s, course, &refs, &proposal.source_ids)?;
            s.course_refresh_review(course, session, &proposal.exercise)
        })
    }
}
