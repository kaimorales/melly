use super::*;
use crate::course_workspace::{
    CourseQuizView, QuizAnswerInput, QuizData, QuizGradeResult, QuizQuestionData,
};
use std::collections::HashMap;
use uuid::Uuid;

const QUIZ_GENERATE: &str = r#"Create a practice quiz of questionCount questions tailored to the student's course, concept or focusTopics, missedItems if reviewing weak spots, and recentChat if provided. Mix multiple-choice ("mc" with 4 plausible distinct choices and 0-based correctChoice 0..3) and open-ended ("short", "explain", "apply", "problem" with choices: [] and correctChoice: null). Keep worked solutions and answers out of prompts and hints. Return {"title":"concise quiz title","questions":[{"prompt":"standalone question","kind":"mc|short|explain|apply|problem","choices":["option A","option B","option C","option D"],"correctChoice":0,"rubric":"criterion 1 | optional criterion 2","hint":"short helpful nudge","solution":"clear worked answer"}],"sourceIds":["S1"]}. Cite only supplied excerpt IDs in sourceIds, or [] if excerpts is empty."#;

const QUIZ_GRADE: &str = r#"Grade each answered quiz item fairly against its rubric and reference solution. Equivalent valid reasoning and alternative correct methods earn credit. Return {"grades":[{"questionId":"exact questionId from input","verdict":"correct|partial|incorrect","feedback":"1-2 sentences explaining what is right, what is missing, and the next step"}]}. Return one grade per item in answeredItems."#;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QuizProposal {
    title: String,
    questions: Vec<ProposedQuestion>,
    #[serde(default)]
    source_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProposedQuestion {
    prompt: String,
    kind: String,
    #[serde(default)]
    choices: Vec<String>,
    #[serde(default)]
    correct_choice: Option<usize>,
    rubric: String,
    hint: String,
    solution: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GradeQuizProposal {
    grades: Vec<ProposedGrade>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProposedGrade {
    question_id: String,
    verdict: String,
    feedback: String,
}

fn sanitize_quiz_title(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let base = if collapsed.is_empty() {
        fallback.trim()
    } else {
        collapsed.as_str()
    };
    if base.is_empty() {
        return "Practice test".into();
    }
    let mut out: String = base.chars().take(150).collect();
    if base.chars().count() > 150 {
        out = out.trim_end().to_owned();
        out.push('…');
    }
    out
}

fn normalize_kind(kind: &str) -> String {
    match kind.trim().to_ascii_lowercase().as_str() {
        "mc" | "multiple_choice" | "multiple-choice" | "mcq" => "mc".into(),
        "short" => "short".into(),
        "explain" => "explain".into(),
        "apply" => "apply".into(),
        "problem" => "problem".into(),
        _ => "short".into(),
    }
}

fn normalize_verdict(verdict: &str) -> String {
    match verdict.trim().to_ascii_lowercase().as_str() {
        "correct" => "correct".into(),
        "partial" | "partially_correct" | "partially correct" => "partial".into(),
        _ => "incorrect".into(),
    }
}

fn clean_feedback(raw: &str) -> String {
    let cleaned = raw.replace('\0', "");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "Compare your answer with the worked answer below.".into();
    }
    clipped(trimmed, 2000).trim().to_owned()
}

impl Engine {
    pub async fn tutor_generate_quiz(
        &self,
        course: &str,
        chat_id: Option<&str>,
        concept: Option<&str>,
        count: Option<u8>,
        missed_from_quiz_id: Option<&str>,
        route: &TutorRoute,
    ) -> Result<CourseQuizView> {
        let op = self.course_operation(course, route)?;
        let chat_id = chat_id.map(str::trim).filter(|id| !id.is_empty());
        let missed_id = missed_from_quiz_id
            .map(str::trim)
            .filter(|id| !id.is_empty());
        let target_count = usize::from(count.unwrap_or(5).clamp(3, 10));

        let (
            metadata,
            effective_concept,
            display_concept,
            focus_topics,
            recent_chat,
            missed_items,
            refs,
        ) = op.with_store(|store| {
            let metadata = store.course(course)?;
            let clean_concept = concept.map(str::trim).filter(|c| !c.is_empty());
            let (mut effective_concept, recent_chat, chat_query) = if let Some(cid) = chat_id {
                let detail = store.course_chat_detail(course, cid)?;
                let effective = clean_concept
                    .map(str::to_owned)
                    .or_else(|| detail.chat.concept.clone());
                let start = detail.messages.len().saturating_sub(6);
                let recent: Vec<_> = detail.messages[start..]
                    .iter()
                    .map(|m| {
                        json!({
                            "role": m.role,
                            "content": clipped(&m.content, 240)
                        })
                    })
                    .collect();
                let last_user = detail
                    .messages
                    .iter()
                    .rev()
                    .find(|m| m.role == "user")
                    .map(|m| m.content.clone())
                    .unwrap_or_default();
                (effective, recent, last_user)
            } else {
                (clean_concept.map(str::to_owned), Vec::new(), String::new())
            };

            let (missed_items, missed_query) = if let Some(prev_id) = missed_id {
                let (prev_summary, prev_data) = store.course_quiz_raw(course, prev_id)?;
                let mut missed = Vec::new();
                let mut query_parts = Vec::new();
                for q in &prev_data.questions {
                    if q.verdict.as_deref() != Some("correct") {
                        missed.push(json!({
                            "prompt": clipped(&q.prompt, 240),
                            "rubric": clipped(&q.rubric, 240),
                            "studentAnswer": clipped(&q.answer, 240)
                        }));
                        query_parts.push(clipped(&q.prompt, 240));
                    }
                }
                ensure!(
                    !missed.is_empty(),
                    "Everything in that test was already marked correct."
                );
                effective_concept = effective_concept.or(prev_summary.concept);
                (missed, query_parts.join(" "))
            } else {
                (Vec::new(), String::new())
            };

            let plan = store.course_study_plan(course)?;
            let concept_label = |c: &str| {
                plan.nodes
                    .iter()
                    .find(|n| n.concept.eq_ignore_ascii_case(c))
                    .map(|n| n.label.clone())
                    .unwrap_or_else(|| crate::course_plan::historical_label(c))
            };
            let display_concept = effective_concept.as_deref().map(&concept_label);

            let (focus_topics, agenda_query) =
                if chat_id.is_none() && clean_concept.is_none() && missed_id.is_none() {
                    let agenda = store.course_exam_agenda(course, None, None)?;
                    let labels: Vec<String> = agenda
                        .items
                        .iter()
                        .take(5)
                        .map(|item| concept_label(&item.concept))
                        .collect();
                    let query_text = labels.join(" ");
                    (labels, query_text)
                } else {
                    (Vec::new(), String::new())
                };

            let mut query_parts = Vec::new();
            if let Some(label) = display_concept.as_deref() {
                query_parts.push(label.to_owned());
            }
            if !chat_query.is_empty() {
                query_parts.push(chat_query);
            }
            if !missed_query.is_empty() {
                query_parts.push(missed_query);
            }
            if !agenda_query.is_empty() {
                query_parts.push(agenda_query);
            }
            let raw_query = query_parts.join(" ");
            let query = clipped(&raw_query, 4096);
            let mut refs = store.course_references(course, query).unwrap_or_default();
            if refs.is_empty() && !query.is_empty() {
                refs = store.course_references(course, "").unwrap_or_default();
            }
            refs.truncate(4);

            Ok((
                metadata,
                effective_concept,
                display_concept,
                focus_topics,
                recent_chat,
                missed_items,
                refs,
            ))
        })?;

        let input = json!({
            "task": "generateQuiz",
            "questionCount": target_count,
            "course": {
                "title": metadata.title,
                "goal": clipped(&metadata.goal, 450),
                "examDate": metadata.exam_date
            },
            "concept": display_concept,
            "focusTopics": focus_topics,
            "recentChat": recent_chat,
            "missedItems": missed_items,
            "excerpts": excerpt_data(&refs)
        });
        let proposal: QuizProposal = op.propose(QUIZ_GENERATE, input).await?;
        ensure!(
            (3..=12).contains(&proposal.questions.len()),
            "The tutor returned an invalid number of quiz questions"
        );

        let mut questions = Vec::with_capacity(proposal.questions.len());
        for q in &proposal.questions {
            ensure!(
                plain(&q.prompt, 4, 2000),
                "Each quiz question needs a valid prompt"
            );
            ensure!(
                plain(&q.rubric, 4, 2000),
                "Each quiz question needs a valid rubric"
            );
            ensure!(
                plain(&q.hint, 2, 1500),
                "Each quiz question needs a valid hint"
            );
            ensure!(
                plain(&q.solution, 4, 4000),
                "Each quiz question needs a valid worked answer"
            );
            let normalized_kind = normalize_kind(&q.kind);
            let (kind, choices, correct_choice) = if normalized_kind == "mc"
                && q.choices.len() == 4
                && q.choices.iter().all(|c| plain(c, 1, 300))
                && q.correct_choice.is_some_and(|i| i < 4)
            {
                (
                    "mc".into(),
                    q.choices.iter().map(|c| c.trim().to_owned()).collect(),
                    q.correct_choice,
                )
            } else {
                let fallback_kind = if normalized_kind == "mc" {
                    "short".into()
                } else {
                    normalized_kind
                };
                (fallback_kind, Vec::new(), None)
            };
            questions.push(QuizQuestionData {
                id: Uuid::new_v4().to_string(),
                prompt: q.prompt.trim().to_owned(),
                kind,
                rubric: q.rubric.trim().to_owned(),
                hint: q.hint.trim().to_owned(),
                solution: q.solution.trim().to_owned(),
                choices,
                correct_choice,
                answer: String::new(),
                used_hint: false,
                verdict: None,
                feedback: None,
            });
        }

        let fallback_title = display_concept.as_deref().unwrap_or("Practice test");
        let title = sanitize_quiz_title(&proposal.title, fallback_title);

        op.with_store(|store| {
            let valid_labels: HashSet<String> = (0..refs.len()).map(source_label).collect();
            let mut filtered_ids = Vec::new();
            for id in &proposal.source_ids {
                let normalized = id.trim().to_owned();
                if valid_labels.contains(&normalized) && !filtered_ids.contains(&normalized) {
                    filtered_ids.push(normalized);
                }
            }
            let sources = if refs.is_empty() || filtered_ids.is_empty() {
                Vec::new()
            } else {
                checked_sources(store, course, &refs, &filtered_ids).unwrap_or_default()
            };
            let data = QuizData { questions, sources };
            store.course_create_quiz(course, chat_id, effective_concept.as_deref(), &title, &data)
        })
    }

    pub async fn tutor_grade_quiz(
        &self,
        course: &str,
        quiz_id: &str,
        answers: Vec<QuizAnswerInput>,
        route: &TutorRoute,
    ) -> Result<CourseQuizView> {
        ensure!(
            answers.iter().any(|a| !a.answer.trim().is_empty()),
            "Write an answer to at least one question before submitting."
        );
        for answer in &answers {
            ensure!(
                answer.answer.len() <= 16_384 && !answer.answer.contains('\0'),
                "Answer is too long or contains invalid characters"
            );
        }

        let op = self.course_operation(course, route)?;
        let (summary, raw_quiz) = op.with_store(|store| {
            let (summary, data) = store.course_quiz_raw(course, quiz_id)?;
            ensure!(
                summary.graded_at.is_none(),
                "This quiz has already been graded"
            );
            Ok((summary, data))
        })?;

        let answers_by_id: HashMap<&str, &str> = answers
            .iter()
            .map(|a| (a.question_id.as_str(), a.answer.as_str()))
            .collect();

        let mut answered_items = Vec::new();
        let mut any_answered = false;
        for question in &raw_quiz.questions {
            let submitted = answers_by_id
                .get(question.id.as_str())
                .copied()
                .unwrap_or("");
            if !submitted.trim().is_empty() {
                any_answered = true;
                let is_mc = question.kind == "mc" && question.correct_choice.is_some();
                if !is_mc {
                    answered_items.push(json!({
                        "questionId": question.id,
                        "prompt": clipped(&question.prompt, 450),
                        "kind": question.kind,
                        "rubric": clipped(&question.rubric, 450),
                        "referenceSolution": clipped(&question.solution, 450),
                        "studentAnswer": clipped(submitted.trim(), 1200)
                    }));
                }
            }
        }
        ensure!(
            any_answered,
            "Write an answer to at least one question before submitting."
        );

        let proposal = if answered_items.is_empty() {
            None
        } else {
            let excerpts: Vec<_> = raw_quiz
                .sources
                .iter()
                .take(4)
                .enumerate()
                .map(|(i, s)| {
                    json!({
                        "id": source_label(i),
                        "title": clipped(&s.title, 80),
                        "excerpt": clipped(&s.quote, 360)
                    })
                })
                .collect();

            let input = json!({
                "task": "gradeQuiz",
                "title": summary.title,
                "concept": summary.concept,
                "answeredItems": answered_items,
                "excerpts": excerpts
            });
            Some(op.propose::<GradeQuizProposal>(QUIZ_GRADE, input).await?)
        };

        let grades_by_id: HashMap<&str, &ProposedGrade> = proposal
            .as_ref()
            .map(|p| {
                p.grades
                    .iter()
                    .map(|g| (g.question_id.as_str(), g))
                    .collect()
            })
            .unwrap_or_default();

        let mut grades = Vec::with_capacity(raw_quiz.questions.len());
        for question in &raw_quiz.questions {
            let submitted = answers_by_id
                .get(question.id.as_str())
                .copied()
                .unwrap_or("");
            if let Some(correct) = question.correct_choice.filter(|_| question.kind == "mc") {
                if submitted.trim().is_empty() {
                    grades.push(QuizGradeResult {
                        question_id: question.id.clone(),
                        verdict: "incorrect".into(),
                        feedback: "Left blank — compare with the worked answer below.".into(),
                    });
                } else if submitted.trim().parse::<usize>() == Ok(correct) {
                    grades.push(QuizGradeResult {
                        question_id: question.id.clone(),
                        verdict: "correct".into(),
                        feedback: clean_feedback(&format!("Correct! {}", question.solution)),
                    });
                } else {
                    grades.push(QuizGradeResult {
                        question_id: question.id.clone(),
                        verdict: "incorrect".into(),
                        feedback: clean_feedback(&format!("Not quite — {}", question.solution)),
                    });
                }
            } else if submitted.trim().is_empty() {
                grades.push(QuizGradeResult {
                    question_id: question.id.clone(),
                    verdict: "incorrect".into(),
                    feedback: "Left blank — compare with the worked answer below.".into(),
                });
            } else if let Some(grade) = grades_by_id.get(question.id.as_str()) {
                grades.push(QuizGradeResult {
                    question_id: question.id.clone(),
                    verdict: normalize_verdict(&grade.verdict),
                    feedback: clean_feedback(&grade.feedback),
                });
            } else {
                grades.push(QuizGradeResult {
                    question_id: question.id.clone(),
                    verdict: "incorrect".into(),
                    feedback: "Compare your answer with the worked answer below.".into(),
                });
            }
        }

        op.with_store(|store| store.course_quiz_apply_grades(course, quiz_id, &answers, &grades))
    }
}
