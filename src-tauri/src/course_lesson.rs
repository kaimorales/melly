use crate::{AppState, Reply, study::query};
use melly_core::study::lesson::{CourseProgress, LessonAction, LessonView};
use tauri::State;

#[tauri::command]
pub async fn course_progress(s: State<'_, AppState>, project_id: String) -> Reply<CourseProgress> {
    query(s, move |db| db.course_progress(&project_id)).await
}
#[tauri::command]
pub async fn course_lesson(
    s: State<'_, AppState>,
    project_id: String,
    concept: String,
) -> Reply<Option<LessonView>> {
    query(s, move |db| {
        db.course_existing_lesson(&project_id, &concept)
    })
    .await
}
#[tauri::command]
pub async fn course_lesson_action(
    s: State<'_, AppState>,
    project_id: String,
    session_id: String,
    exercise_id: String,
    action: LessonAction,
    answer: Option<String>,
) -> Reply<LessonView> {
    query(s, move |db| {
        db.course_lesson_action(
            &project_id,
            &session_id,
            &exercise_id,
            action,
            answer.as_deref(),
        )
    })
    .await
}
