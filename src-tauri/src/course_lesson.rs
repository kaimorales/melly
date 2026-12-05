use crate::{AppState, Reply, study::query};
use melly_core::study::lesson::{CourseProgress, LessonAction, LessonView, SourceScope};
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
    scope: Option<SourceScope>,
    remember: Option<bool>,
) -> Reply<Option<LessonView>> {
    query(s, move |db| {
        db.course_lookup_lesson(
            &project_id,
            &concept,
            scope.as_ref(),
            remember.unwrap_or(false),
        )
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
