// Project scope comes from the active native UI and is checked in the store.
use crate::{AppState, Reply, error};
use melly_core::{storage::Store, study::*};
use tauri::State;

async fn query<T: Send + 'static>(
    s: State<'_, AppState>,
    op: impl FnOnce(&Store) -> anyhow::Result<T> + Send + 'static,
) -> Reply<T> {
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || {
        let db = store
            .lock()
            .map_err(|_| "Study store unavailable".to_string())?;
        op(&db).map_err(error)
    })
    .await
    .map_err(|_| "Study operation interrupted".to_string())?
}

#[tauri::command]
pub async fn study_notes(
    s: State<'_, AppState>,
    project_id: String,
    query_text: String,
    before: Option<NoteCursor>,
) -> Reply<NotePage> {
    query(s, move |db| {
        db.study_notes(&project_id, &query_text, before.as_ref())
    })
    .await
}
#[tauri::command]
pub async fn study_note(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
) -> Reply<StudyNote> {
    query(s, move |db| db.study_note(&project_id, &note_id)).await
}
#[tauri::command]
pub async fn study_save_note(
    s: State<'_, AppState>,
    project_id: String,
    input: NoteInput,
) -> Reply<StudyNote> {
    query(s, move |db| db.study_save_note(&project_id, &input)).await
}
#[tauri::command]
pub async fn study_delete_note(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    version: i64,
) -> Reply<()> {
    query(s, move |db| {
        db.study_delete_note(&project_id, &note_id, version)
    })
    .await
}
#[tauri::command]
pub async fn study_suggestions(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    query_text: String,
) -> Reply<Vec<StudySource>> {
    query(s, move |db| {
        db.study_suggestions(&project_id, &note_id, &query_text)
    })
    .await
}
#[tauri::command]
pub async fn study_link(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    target: StudySource,
) -> Reply<()> {
    query(s, move |db| db.study_link(&project_id, &note_id, &target)).await
}
#[tauri::command]
pub async fn study_unlink(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    target: StudySource,
) -> Reply<()> {
    query(s, move |db| db.study_unlink(&project_id, &note_id, &target)).await
}
#[tauri::command]
pub async fn study_backlinks(
    s: State<'_, AppState>,
    project_id: String,
    source: StudySource,
) -> Reply<Vec<NoteSummary>> {
    query(s, move |db| db.study_backlinks(&project_id, &source)).await
}
#[tauri::command]
pub async fn study_due(s: State<'_, AppState>, project_id: String) -> Reply<Vec<DueQuestion>> {
    query(s, move |db| db.study_due(&project_id)).await
}
#[tauri::command]
pub async fn study_review(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    input: ReviewInput,
) -> Reply<StudyNote> {
    query(s, move |db| db.study_review(&project_id, &note_id, &input)).await
}
#[tauri::command]
pub async fn study_history(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
) -> Reply<Vec<Review>> {
    query(s, move |db| db.study_history(&project_id, &note_id)).await
}
#[tauri::command]
pub async fn study_attempt_draft(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
) -> Reply<Option<AttemptDraft>> {
    query(s, move |db| db.study_attempt_draft(&project_id, &note_id)).await
}
#[tauri::command]
pub async fn study_save_draft(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
    version: i64,
    draft: AttemptDraft,
) -> Reply<()> {
    query(s, move |db| {
        db.study_save_draft(&project_id, &note_id, version, &draft)
    })
    .await
}
