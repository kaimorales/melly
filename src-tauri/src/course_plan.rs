use crate::{AppState, Reply, study::query};
use melly_core::course_plan::{CoursePlan, PlanEdit};
use tauri::State;

#[tauri::command]
pub async fn course_study_plan(s: State<'_, AppState>, project_id: String) -> Reply<CoursePlan> {
    query(s, move |db| db.course_study_plan(&project_id)).await
}

#[tauri::command]
pub async fn course_apply_plan(
    s: State<'_, AppState>,
    project_id: String,
    expected_revision: String,
    edits: Vec<PlanEdit>,
) -> Reply<CoursePlan> {
    query(s, move |db| {
        db.course_apply_plan(&project_id, &expected_revision, &edits)
    })
    .await
}

#[tauri::command]
pub async fn course_undo_plan(
    s: State<'_, AppState>,
    project_id: String,
    expected_revision: String,
) -> Reply<CoursePlan> {
    query(s, move |db| {
        db.course_undo_plan(&project_id, &expected_revision)
    })
    .await
}
