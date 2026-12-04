// Project scope comes from the active native UI and is checked in the store.
use crate::{AppState, Reply, error};
use melly_core::{storage::Store, study::*};
use tauri::State;

pub(crate) async fn query<T: Send + 'static>(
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
    after_attempt: Option<String>,
) -> Reply<StudyNote> {
    query(s, move |db| {
        db.study_save_after(&project_id, &input, after_attempt.as_deref())
    })
    .await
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
pub async fn study_practice_material(
    s: State<'_, AppState>,
    project_id: String,
    note_id: String,
) -> Reply<PracticeMaterial> {
    query(s, move |db| {
        db.study_practice_material(&project_id, &note_id)
    })
    .await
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
    evidence: Option<knowledge::Assessment>,
) -> Reply<()> {
    query(s, move |db| {
        db.study_checkpoint(&project_id, &note_id, version, &draft, evidence.as_ref())
    })
    .await
}

fn write_selected_export(
    path: Option<std::path::PathBuf>,
    render: impl FnOnce() -> Reply<String>,
) -> Reply<bool> {
    let Some(path) = path else {
        return Ok(false);
    };
    crate::portable::write_atomic(&path, render()?.as_bytes())?;
    Ok(true)
}

#[tauri::command]
pub async fn study_export_markdown(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    project_id: String,
) -> Reply<bool> {
    let path = crate::attachments::save_path(&app, "Melly study notes.md").await?;
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || {
        write_selected_export(path, || {
            let db = store
                .lock()
                .map_err(|_| "Study store unavailable".to_owned())?;
            db.study_markdown(&project_id).map_err(error)
        })
    })
    .await
    .map_err(|_| "Export interrupted".to_owned())?
}

#[cfg(test)]
mod export_tests {
    use super::*;
    #[test]
    fn cancellation_skips_render_and_selected_saves_are_atomic() {
        assert!(!write_selected_export(None, || panic!("Canceled save loaded notes")).unwrap());
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("学習.md");
        std::fs::write(&path, "Previous notes").unwrap();
        assert!(write_selected_export(Some(path.clone()), || Err("Render failed".into())).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Previous notes");
        assert!(write_selected_export(Some(path.clone()), || Ok("星と月".into())).unwrap());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "星と月");
    }
}

#[tauri::command]
pub async fn study_annotations(
    s: State<'_, AppState>,
    project_id: String,
    kind: SourceKind,
    source_id: String,
    region: AnnotationRegion,
    offset: u32,
) -> Reply<NoteMarks> {
    query(s, move |store| {
        store.study_annotations(&project_id, kind, &source_id, region, offset)
    })
    .await
}
