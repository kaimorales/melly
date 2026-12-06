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

fn ensure_current_materials(store: &Store, course: &str, refs: &[Source]) -> Result<()> {
    if refs.is_empty() {
        ensure!(
            !store
                .course_materials(course)?
                .iter()
                .any(|m| m.indexed_passages > 0 && m.details.allowed()),
            "New course material finished importing. Try again to study it."
        );
    }
    Ok(())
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
        let mut outline: Outline = op.propose(OUTLINE, input).await?;
        ensure!(
            (1..=8).contains(&outline.concepts.len()),
            "The tutor returned an invalid number of concepts"
        );
        op.with_store(|s| {
            ensure_current_materials(s, course, &refs)?;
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
            for item in &mut outline.concepts {
                if let Some(label) = &item.source_id {
                    item.source_id = Some(source_for_label(&refs, label)?.id.clone());
                }
            }
            crate::course_materials::validate_outline(&outline.concepts)?;
            Ok(outline.concepts)
        })
    }

    pub async fn tutor_generate_lesson(
        &self,
        course: &str,
        concept: &str,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        self.tutor_generate_from_source(course, concept, None, None, route)
            .await
    }

    pub async fn tutor_generate_from_source(
        &self,
        course: &str,
        concept: &str,
        file_id: Option<&str>,
        page: Option<u32>,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        ensure!(
            plain(concept, 1, 180) && concept == concept.trim(),
            "Choose a concept in this course"
        );
        ensure!(
            page.is_none() || file_id.is_some(),
            "Choose a file for this page."
        );
        let scope = file_id.map(|id| crate::study::lesson::SourceScope {
            file_id: id.into(),
            page,
        });
        let op = self.course_operation(course, route)?;
        let existing =
            op.with_store(|s| s.course_lookup_lesson(course, concept, scope.as_ref(), true))?;
        if let Some(existing) = existing {
            return Ok(existing);
        }
        let (metadata, refs, concept, display_label, skill) = op.with_store(|s| {
            let metadata = s.course(course)?;
            if let Some(selection) = &scope {
                let refs =
                    s.course_file_references(course, &selection.file_id, selection.page, "")?;
                let mut title = concept.to_owned();
                for n in 2..=1002 {
                    if s.course_existing_lesson(course, &title)?.is_none() {
                        let display_label = crate::course_plan::historical_label(&title);
                        return Ok((metadata, refs, title, display_label, None));
                    }
                    let suffix = format!(" ({n})");
                    title = format!(
                        "{}{}",
                        clipped(concept, 180 - suffix.len()).trim_end(),
                        suffix
                    );
                }
                bail!("Choose another title for this lesson.");
            }
            let plan = s.course_study_plan(course)?;
            let selected = plan
                .nodes
                .iter()
                .find(|n| n.concept.eq_ignore_ascii_case(concept));
            let display_label = selected.map_or_else(
                || crate::course_plan::historical_label(concept),
                |node| node.label.clone(),
            );
            let mut refs = selected
                .map(|node| s.course_plan_references(course, node))
                .transpose()?
                .unwrap_or_default();
            if let Some(file) = refs
                .first()
                .and_then(|source| source.reading.as_ref())
                .map(|r| r.id.clone())
            {
                let query = format!("{display_label} {concept}");
                for extra in s.course_file_references(course, &file, None, &query)? {
                    if !refs.iter().any(|source| source.id == extra.id) {
                        refs.push(extra);
                    }
                }
                refs.truncate(3);
            } else {
                refs = course_sources(s, course, &display_label)?;
            }
            let skill = super::plan::skill_context(s, course, concept)?;
            Ok((metadata, refs, concept.to_owned(), display_label, skill))
        })?;
        let input = json!({"task":"lesson","course":course_context(&metadata),"concept":display_label,"skill":skill,"sourceStudy":scope.is_some(),"excerpts":excerpt_data(&refs)});
        let proposal: PlanProposal = op.propose(LESSON, input).await?;
        proposal.validate()?;
        op.with_store(|s| {
            ensure_current_materials(s, course, &refs)?;
            let sources = checked_sources(s, course, &refs, &proposal.source_ids)?;
            s.course_install_plan_for(
                course,
                &concept,
                (&proposal.plan, proposal.example_help),
                &sources,
                (&op.connection.provider_id, &op.connection.model_id),
                scope,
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
            let ids = (0..refs.len()).map(source_label).collect::<Vec<_>>();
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
        let (lesson, refs, skill) = op.with_store(|s| {
            let lesson = s.course_lesson_by_id(course, session)?;
            ensure!(
                matches!(lesson.stage, Stage::Teach | Stage::Complete)
                    || lesson.first_answer.is_some() || lesson.solution.is_some(),
                "Save your first response before discussing this question. You can ask for a hint or a different worked example first."
            );
            let skill = super::plan::skill_context(s, course, &lesson.concept)?;
            let label = skill.as_ref().and_then(|value| value["title"].as_str()).unwrap_or(&lesson.concept);
            let query = format!("{label} {question}");
            let refs = if let Some(scope) = s.course_lesson_scope(course, session)? {
                s.course_file_references(course, &scope.file_id, scope.page, &query)?
            } else {
                course_sources(s, course, &query)?
            };
            Ok((lesson, refs, skill))
        })?;
        let previous = lesson.followups.iter().rev().find(|turn| turn.sources.iter().all(|saved| refs.iter().any(|r| matches_snapshot(r, saved)))).map(|last|
            json!({"question":clipped(&last.question,220),"text":clipped(&last.text,350)}));
        let input = json!({"task":"followup","concept":lesson.concept,"skill":skill,"stage":lesson.stage,
            "lesson":lesson.explanation.as_deref().map(|v|clipped(v,450)), "example":lesson.worked_example.as_deref().map(|v|clipped(v,450)),
            "exercise":lesson.question.as_deref().map(|v|clipped(v,300)), "feedback":lesson.feedback.as_deref().map(|v|clipped(v,250)),
            "firstAnswer":lesson.first_answer.as_deref().map(|v|clipped(v,520)),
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
        self.tutor_review_session(course, session, false, route)
            .await
    }

    pub async fn tutor_review_session(
        &self,
        course: &str,
        session: &str,
        exam_practice: bool,
        route: &TutorRoute,
    ) -> Result<LessonView> {
        let op = self.course_operation(course, route)?;
        let (lesson, refs, previous, skill) = op.with_store(|s| {
            s.course_check_new_review(course, session, exam_practice)?;
            let lesson = s.course_lesson_by_id(course, session)?;
            let refs = saved_sources(s, course, &lesson.sources)?;
            ensure!(
                lesson.sources.is_empty() || !refs.is_empty(),
                "The review source has changed. Check the course materials."
            );
            let previous = s.course_previous_questions(course, session)?;
            let skill = super::plan::skill_context(s, course, &lesson.concept)?;
            Ok((lesson, refs, previous, skill))
        })?;
        let avoid: Vec<_> = previous.iter().map(|s| clipped(s, 170)).collect();
        let input = json!({"task":"review","concept":lesson.concept,"skill":skill,"examPractice":exam_practice,"previousQuestions":avoid,"excerpts":excerpt_data(&refs)});
        let proposal: ReviewProposal = op.propose(REVIEW, input).await?;
        validate_exercise(&proposal.exercise)?;
        op.with_store(|s| {
            checked_sources(s, course, &refs, &proposal.source_ids)?;
            s.course_refresh_or_rehearse(course, session, &proposal.exercise, exam_practice)
        })
    }
}
