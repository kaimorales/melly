use super::*;

fn save_round(db: &Connection, s: &Session, r: &Round) -> Result<()> {
    db.execute(
        "UPDATE course_lesson_rounds SET progress=?3 WHERE lesson=?1 AND id=?2",
        params![s.id, s.state.cursor, serde_json::to_string(r)?],
    )?;
    Ok(())
}
fn write_answer(
    store: &Store,
    p: &str,
    s: &Session,
    r: &mut Round,
    answer: &str,
    now: i64,
) -> Result<()> {
    let db = &store.conn;
    field(answer, 16384, "First answer")?;
    if let Some(saved) = answered(db, &s.state.cursor)? {
        ensure!(
            saved.answer == answer,
            "A first response is already saved. Add a revision instead."
        );
        return Ok(());
    }
    // A numeric check only admits an unambiguous finite number. Units or prose
    // need feedback against the rubric; a parse failure is never a wrong answer.
    let check = r.exercise.numeric_answer.and_then(|expected| {
        let value = answer.trim().parse::<f64>().ok().filter(|n| n.is_finite())?;
        let current = s.content.sources.iter().all(|source| {
            store.course_snapshot_reference(p, source).is_ok_and(|verified| verified.is_some())
        });
        if !current {
            Some((Verdict::Uncertain,"The source for this numerical check is unavailable or disputed. This response cannot demonstrate independent understanding."))
        } else if (value - expected).abs() <= 1e-9 * expected.abs().max(1.) {
            Some((Verdict::Correct, "Your value matches the numerical check."))
        } else {
            Some((Verdict::Incorrect, "Your value differs from the numerical check. Revisit the quantities and operations in your reasoning."))
        }
    });
    if check.is_none() && s.content.provider_id == "ollama-local" {
        crate::engine::course_tutor::check_local_grade_draft(
            store,
            &s.content.model_id,
            &s.concept,
            &r.exercise,
            answer,
            &s.content.sources,
        )?;
    }
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(normalized(&r.exercise.question).as_bytes())
    );
    let input = knowledge::Assessment {
        id: s.state.cursor.clone(),
        concept: s.concept.clone(),
        source: s.content.sources.first().cloned(),
        question: r.exercise.question.clone(),
        criterion: r.exercise.rubric.clone(),
        first_answer: answer.into(),
        used_hint: r.helped(),
        variant: format!(
            "course:{}:{fingerprint}",
            if s.state.exam_practice {
                "exam-practice"
            } else {
                r.stage.key()
            },
        ),
        outcome: check.map_or(knowledge::Outcome::Ungraded, |(v, _)| v.outcome()),
        basis: if check.is_some() {
            knowledge::Basis::Worked
        } else {
            knowledge::Basis::Tutor
        },
        reason: check
            .map_or("Response saved before feedback.", |(_, reason)| reason)
            .into(),
    };
    Store::record_assessment(db, p, &input, now, || Ok(()))?;
    if let Some((v, reason)) = check {
        r.verdict = Some(v);
        r.feedback = Some(reason.into());
        r.graded_at = Some(now);
    }
    save_round(db, s, r)
}
fn schedule_review(s: &mut Session, r: &Round, first: Option<&Attempt>, now: i64) -> Result<()> {
    let rating = match r.verdict {
        Some(Verdict::Correct) if first.is_some_and(|a| !a.used_hint) => Rating::Good,
        Some(Verdict::Correct | Verdict::Partial) => Rating::Hard,
        _ => Rating::Again,
    };
    let (memory, interval) =
        schedule::advance(&fsrs::FSRS::default(), s.state.memory, rating, now)?;
    // Factual recall and transfer share the scheduler. A single complex answer
    // gets an earlier second sample until evidence supports a longer interval.
    let interval = if r.exercise.numeric_answer.is_none() && s.state.memory.is_none() {
        interval.min(3 * schedule::DAY)
    } else {
        interval
    };
    s.state.memory = Some(memory);
    s.state.due_at = Some(now + interval);
    Ok(())
}
fn advance(db: &Connection, s: &mut Session, now: i64) -> Result<()> {
    if s.state.stage == Stage::Teach {
        return new_stage(db, s, Stage::Practice, None);
    }
    let r = round(db, s)?;
    let first = answered(db, &s.state.cursor)?;
    let disputed = feedback::challenge(db, &s.state.cursor)?.is_some();
    ensure!(
        first.is_some() || r.reveal_at.is_some(),
        "Answer the question or reveal the worked answer before continuing"
    );
    let next = match r.stage {
        Stage::Diagnostic
            if !disputed
                && r.verdict == Some(Verdict::Correct)
                && first.as_ref().is_some_and(|a| !a.used_hint) =>
        {
            Stage::Transfer
        }
        Stage::Diagnostic => Stage::Teach,
        Stage::Practice => Stage::Transfer,
        Stage::Review if s.state.exam_practice => {
            s.state.exam_practice = false;
            s.state.last_exam_practice_at = Some(now);
            Stage::Complete
        }
        Stage::Transfer | Stage::Review => {
            if disputed {
                s.state.due_at = Some(now);
                s.state.memory = None;
            } else {
                schedule_review(s, &r, first.as_ref(), now)?;
            }
            Stage::Complete
        }
        _ => anyhow::bail!("This step has no following exercise"),
    };
    new_stage(db, s, next, None)
}
impl Store {
    pub fn course_lesson_action(
        &self,
        p: &str,
        id: &str,
        cursor: &str,
        action: LessonAction,
        answer: Option<&str>,
    ) -> Result<LessonView> {
        self.course_action_at(p, id, cursor, action, answer, current_time())
    }
    pub(super) fn course_action_at(
        &self,
        p: &str,
        id: &str,
        cursor: &str,
        action: LessonAction,
        answer: Option<&str>,
        now: i64,
    ) -> Result<LessonView> {
        self.ensure_active_project(p)?;
        let tx = self.conn.unchecked_transaction()?;
        let mut s = session(&tx, p, id)?;
        ensure!(
            s.state.cursor == cursor,
            "This lesson moved to another step. Resume the current question."
        );
        s.state.last_selected_at = Some(now);
        match action {
            LessonAction::Continue => advance(&tx, &mut s, now)?,
            LessonAction::Skip => {
                ensure!(
                    s.state.stage == Stage::Diagnostic,
                    "Only the starting question can be skipped."
                );
                ensure!(
                    answered(&tx, cursor)?.is_none(),
                    "You already answered this question."
                );
                new_stage(&tx, &mut s, Stage::Teach, None)?;
            }
            LessonAction::Review => {
                ensure!(
                    s.state.stage == Stage::Complete && s.state.due_at.is_some_and(|at| at <= now),
                    "This review is not due"
                );
                ensure!(!s.state.used_review, "Prepare a fresh review question.");
                s.state.used_review = true;
                new_stage(&tx, &mut s, Stage::Review, None)?;
            }
            _ => {
                let mut r = round(&tx, &s)?;
                match action {
                    LessonAction::Answer => write_answer(
                        self,
                        p,
                        &s,
                        &mut r,
                        answer.context("Write an answer first")?,
                        now,
                    )?,
                    LessonAction::Hint | LessonAction::Example | LessonAction::Reveal => {
                        if let Some(text) = answer.filter(|v| !v.trim().is_empty())
                            && answered(&tx, cursor)?.is_none()
                        {
                            write_answer(self, p, &s, &mut r, text, now)?;
                        }
                        match action {
                            LessonAction::Hint => r.hinted_at.get_or_insert(now),
                            LessonAction::Example => r.example_at.get_or_insert(now),
                            LessonAction::Reveal => r.reveal_at.get_or_insert(now),
                            _ => unreachable!(),
                        };
                        save_round(&tx, &s, &r)?;
                    }
                    LessonAction::Consult => {
                        if answered(&tx, cursor)?.is_none() {
                            r.consulted_at.get_or_insert(now);
                            save_round(&tx, &s, &r)?;
                        }
                    }
                    LessonAction::Revise => {
                        let prior = answered(&tx, cursor)?
                            .context("Save your first answer before revising it")?;
                        let text = answer.context("Write a revision first")?;
                        field(text, 16384, "Revision")?;
                        if prior.revision.as_deref() != Some(text) {
                            let change = knowledge::AssessmentUpdate {
                                challenge: None,
                                revision: Some(text.into()),
                                outcome: None,
                                reason: None,
                                proposal: None,
                            };
                            tx.execute("INSERT INTO concept_amendments(attempt,at,change) VALUES(?1,?2,?3)",params![cursor,now,serde_json::to_string(&change)?])?;
                        }
                    }
                    _ => unreachable!(),
                }
                save_state(&tx, &s)?;
            }
        }
        let result = view(&tx, s)?;
        tx.commit()?;
        Ok(result)
    }
    pub fn course_grade_input(&self, p: &str, id: &str, cursor: &str) -> Result<GradeInput> {
        self.ensure_active_project(p)?;
        let s = session(&self.conn, p, id)?;
        ensure!(s.state.cursor == cursor, "Question changed before feedback");
        let r = round(&self.conn, &s)?;
        let first = answered(&self.conn, cursor)?.context("Save your answer before feedback")?;
        ensure!(r.verdict.is_none(), "Feedback is already saved");
        Ok(GradeInput {
            question: r.exercise.question,
            rubric: r.exercise.rubric,
            answer: first.answer,
            concept: s.concept,
            sources: s.content.sources,
        })
    }
    pub fn course_apply_grade(
        &self,
        p: &str,
        id: &str,
        cursor: &str,
        verdict: Verdict,
        feedback: &str,
    ) -> Result<LessonView> {
        self.ensure_active_project(p)?;
        field(feedback, 4096, "Feedback")?;
        let tx = self.conn.unchecked_transaction()?;
        let s = session(&tx, p, id)?;
        ensure!(
            s.state.cursor == cursor,
            "This question changed while feedback was running"
        );
        let mut r = round(&tx, &s)?;
        ensure!(
            answered(&tx, cursor)?.is_some(),
            "Save your answer before feedback"
        );
        if r.verdict.is_none() {
            let at = current_time();
            let change = knowledge::AssessmentUpdate {
                challenge: None,
                revision: None,
                outcome: None,
                reason: None,
                proposal: Some(knowledge::Correction {
                    outcome: verdict.outcome(),
                    reason: feedback.into(),
                }),
            };
            tx.execute(
                "INSERT INTO concept_amendments(attempt,at,change) VALUES(?1,?2,?3)",
                params![cursor, at, serde_json::to_string(&change)?],
            )?;
            knowledge::map::recompute(&tx, p, &s.concept)?;
            r.verdict = Some(verdict);
            r.feedback = Some(feedback.into());
            r.graded_at = Some(at);
            save_round(&tx, &s, &r)?;
        }
        let result = view(&tx, s)?;
        tx.commit()?;
        Ok(result)
    }
    pub fn course_refresh_review(
        &self,
        p: &str,
        id: &str,
        exercise: &ExerciseSpec,
    ) -> Result<LessonView> {
        self.course_refresh_or_rehearse(p, id, exercise, false)
    }
    pub(crate) fn course_refresh_or_rehearse(
        &self,
        p: &str,
        id: &str,
        exercise: &ExerciseSpec,
        exam_practice: bool,
    ) -> Result<LessonView> {
        self.ensure_active_project(p)?;
        exercise.validate()?;
        let tx = self.conn.unchecked_transaction()?;
        let mut s = session(&tx, p, id)?;
        check_review(&s, exam_practice)?;
        let mut stmt=tx.prepare("SELECT json_extract(progress,'$.exercise.question') FROM course_lesson_rounds WHERE lesson=?1")?;
        let requested = normalized(&exercise.question);
        ensure!(
            requested != normalized(&s.content.plan.review.question),
            "This question is reserved for scheduled review. Request a new scenario."
        );
        for old in stmt.query_map([id], |r| r.get::<_, String>(0))? {
            ensure!(
                normalized(&old?) != requested,
                "This question was already used. Request a new scenario."
            );
        }
        drop(stmt);
        s.state.exam_practice = exam_practice;
        s.state.last_selected_at = Some(current_time());
        new_stage(&tx, &mut s, Stage::Review, Some(exercise.clone()))?;
        let result = view(&tx, s)?;
        tx.commit()?;
        Ok(result)
    }
    pub(crate) fn course_check_new_review(
        &self,
        p: &str,
        id: &str,
        exam_practice: bool,
    ) -> Result<()> {
        self.ensure_active_project(p)?;
        check_review(&session(&self.conn, p, id)?, exam_practice)
    }
}

fn check_review(s: &Session, exam_practice: bool) -> Result<()> {
    let now = current_time();
    ensure!(
        s.state.stage == Stage::Complete,
        "Finish or resume the current lesson first"
    );
    if exam_practice {
        ensure!(
            s.state.due_at.is_some_and(|at| at > now),
            "A scheduled review is ready. Open Review to start it."
        );
    } else {
        ensure!(
            s.state.used_review && s.state.due_at.is_some_and(|at| at <= now),
            "A new review is not due"
        );
    }
    Ok(())
}

impl Store {
    pub(crate) fn course_check_tutor_discussion(&self, project: &str) -> Result<()> {
        ensure!(
            !self.course_protected_question(project)?,
            "Save your first response, or open course material from the lesson to mark source help before asking Melly."
        );
        Ok(())
    }

    pub(crate) fn course_protected_question(&self, project: &str) -> Result<bool> {
        self.ensure_active_project(project)?;
        let latest: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM course_lessons WHERE project=?1
             ORDER BY json_extract(state,'$.lastSelectedAt') DESC,rowid DESC LIMIT 1",
                [project],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = latest {
            let lesson = session(&self.conn, project, &id)?;
            if lesson.state.stage.exercise()
                && answered(&self.conn, &lesson.state.cursor)?.is_none()
            {
                let round = round(&self.conn, &lesson)?;
                return Ok(round.consulted_at.is_none() && round.reveal_at.is_none());
            }
        }
        Ok(false)
    }

    pub fn course_append_followup(
        &self,
        project: &str,
        id: &str,
        cursor: &str,
        question: &str,
        text: &str,
        sources: &[StudySource],
    ) -> Result<()> {
        self.ensure_active_project(project)?;
        field(question, 2048, "Follow-up question")?;
        field(text, 6000, "Tutor reply")?;
        ensure!(sources.len() <= 6, "Too many follow-up sources");
        for source in sources {
            super::super::notes::check_source(self, project, source)?;
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut s = session(&tx, project, id)?;
        ensure!(
            s.state.cursor == cursor,
            "The lesson moved while the tutor was replying"
        );
        if s.state.stage.exercise() {
            let r = round(&tx, &s)?;
            ensure!(
                r.reveal_at.is_some() || answered(&tx, cursor)?.is_some(),
                "Save your first response before discussing this question. You can ask for a hint or a different worked example first."
            );
        }
        let item = LessonFollowup {
            question: question.into(),
            text: text.into(),
            sources: sources.to_vec(),
        };
        if !s
            .state
            .followups
            .last()
            .is_some_and(|last| last.question == item.question && last.text == item.text)
        {
            if s.state.followups.len() >= 8 {
                s.state.followups.remove(0);
            }
            s.state.followups.push(item);
            save_state(&tx, &s)?;
        }
        tx.commit()?;
        Ok(())
    }
}
impl Store {
    pub fn course_previous_questions(&self, project: &str, id: &str) -> Result<Vec<String>> {
        self.ensure_active_project(project)?;
        let lesson = session(&self.conn, project, id)?;
        let mut questions = self.conn.prepare("SELECT json_extract(progress,'$.exercise.question') FROM course_lesson_rounds WHERE lesson=?1 ORDER BY rowid DESC LIMIT 6")?.query_map([id],|r|r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        if !lesson.state.used_review {
            questions.push(lesson.content.plan.review.question);
        }
        Ok(questions)
    }
}
