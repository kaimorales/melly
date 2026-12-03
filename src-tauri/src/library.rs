//! User-initiated searches in one project. The model receives no filesystem paths.
use crate::{AppState, Reply, error};
use melly_core::learning::{ReadingLocation, ReadingSelection};
use tauri::State;

#[tauri::command]
pub async fn library_find_files(
    s: State<'_, AppState>,
    project_id: String,
    query: String,
) -> Reply<Vec<ReadingSelection>> {
    if query.trim().is_empty() || query.len() > 1000 {
        return Ok(Vec::new());
    }
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || store.lock().unwrap().library_passages(&project_id, &query))
        .await
        .map_err(|_| "Library search interrupted")?
        .map_err(error)
}

#[tauri::command]
pub async fn library_recent(
    s: State<'_, AppState>,
    project_id: Option<String>,
) -> Reply<Vec<melly_core::reading_history::RecentReading>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .recent_reading(project_id.as_deref())
        .map_err(error)
}

#[tauri::command]
pub async fn library_remember(
    s: State<'_, AppState>,
    project_id: Option<String>,
    location: ReadingLocation,
    title: String,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .remember_reading(project_id.as_deref(), &location, &title)
        .map_err(error)
}
