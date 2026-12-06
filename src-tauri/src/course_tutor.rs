use crate::{AppState, Reply, error};
use melly_core::{
    engine::course_tutor::{
        Followup, OutlineCandidate, PlanSuggestion, SourceQuestion, TutorRoute,
    },
    study::{SourceKind, StudySource, lesson::LessonView},
};
use tauri::State;

fn native_route(route: &TutorRoute) -> Reply<()> {
    if route.provider_id == "mock" {
        return Err("Select a configured local or cloud model in Settings.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn course_flag_feedback(
    s: State<'_, AppState>,
    course_id: String,
    attempt_id: String,
    reason: String,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_flag_feedback(&course_id, &attempt_id, &reason)
        .map_err(error)
}

#[tauri::command]
pub async fn course_suggest_outline(
    s: State<'_, AppState>,
    course_id: String,
    route: TutorRoute,
) -> Reply<Vec<OutlineCandidate>> {
    native_route(&route)?;
    s.engine
        .tutor_outline(&course_id, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_generate_lesson(
    s: State<'_, AppState>,
    course_id: String,
    concept: String,
    file_id: Option<String>,
    page: Option<u32>,
    route: TutorRoute,
) -> Reply<LessonView> {
    native_route(&route)?;
    s.engine
        .tutor_generate_from_source(&course_id, &concept, file_id.as_deref(), page, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_grade_answer(
    s: State<'_, AppState>,
    course_id: String,
    session_id: String,
    exercise_id: String,
    route: TutorRoute,
) -> Reply<LessonView> {
    native_route(&route)?;
    s.engine
        .tutor_grade_answer(&course_id, &session_id, &exercise_id, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_followup(
    s: State<'_, AppState>,
    course_id: String,
    session_id: String,
    question: String,
    route: TutorRoute,
) -> Reply<Followup> {
    native_route(&route)?;
    s.engine
        .tutor_followup(&course_id, &session_id, &question, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_ask_source(
    s: State<'_, AppState>,
    course_id: String,
    mut input: SourceQuestion,
    route: TutorRoute,
) -> Reply<Followup> {
    native_route(&route)?;
    if let Some(mut source) = input.selection.take() {
        let page = input.page;
        if source.kind != SourceKind::File
            || source.id != input.file_id
            || !page.map_or_else(
                || source.locator.starts_with("lines:"),
                |n| source.locator == format!("page:{n}"),
            )
        {
            return Err("Select a passage from this page again.".into());
        }
        let store = s.engine.store.clone();
        let course = course_id.clone();
        let file = input.file_id.clone();
        input.selection = Some(
            tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<StudySource> {
                store.lock().unwrap().course_file_access(&course, &file)?;
                let (title, quote) = crate::reader::resolve_course_passage(
                    &store,
                    &course,
                    &file,
                    &source.locator,
                    &source.quote,
                )?;
                source.title = title;
                source.quote = quote;
                Ok(source)
            })
            .await
            .map_err(error)?
            .map_err(error)?,
        );
    }
    s.engine
        .tutor_ask_source(&course_id, input, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_new_review(
    s: State<'_, AppState>,
    course_id: String,
    session_id: String,
    exam_practice: Option<bool>,
    route: TutorRoute,
) -> Reply<LessonView> {
    native_route(&route)?;
    s.engine
        .tutor_review_session(
            &course_id,
            &session_id,
            exam_practice.unwrap_or(false),
            &route,
        )
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_plan_tutor(
    s: State<'_, AppState>,
    course_id: String,
    question: String,
    route: TutorRoute,
) -> Reply<PlanSuggestion> {
    native_route(&route)?;
    s.engine
        .tutor_study_plan(&course_id, &question, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub fn course_cancel_tutor(s: State<'_, AppState>, request_id: String) -> Reply<()> {
    s.engine.cancel_course_tutor(&request_id).map_err(error)
}
