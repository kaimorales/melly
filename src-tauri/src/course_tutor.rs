use crate::{AppState, Reply, error};
use melly_core::{
    engine::course_tutor::{Followup, OutlineCandidate, TutorRoute},
    study::lesson::LessonView,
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
    route: TutorRoute,
) -> Reply<LessonView> {
    native_route(&route)?;
    s.engine
        .tutor_generate_lesson(&course_id, &concept, &route)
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
pub async fn course_new_review(
    s: State<'_, AppState>,
    course_id: String,
    session_id: String,
    route: TutorRoute,
) -> Reply<LessonView> {
    native_route(&route)?;
    s.engine
        .tutor_new_review(&course_id, &session_id, &route)
        .await
        .map_err(error)
}

#[tauri::command]
pub fn course_cancel_tutor(s: State<'_, AppState>, request_id: String) -> Reply<()> {
    s.engine.cancel_course_tutor(&request_id).map_err(error)
}
