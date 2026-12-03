//! User-initiated searches in one project. The model receives no filesystem paths.
use crate::{AppState, Reply, error};
use melly_core::learning::{ReadingKind, ReadingLocation, ReadingSelection};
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
    tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let store = store.lock().unwrap();
        store
            .search_library_files(&project_id, &query)?
            .iter()
            .map(|hit| {
                let passage = store.file_source(&hit.id)?;
                let locator = passage.page.map_or_else(
                    || format!("lines:{}-{}", passage.first_line, passage.last_line),
                    |n| format!("page:{n}"),
                );
                Ok(ReadingSelection {
                    location: ReadingLocation {
                        kind: ReadingKind::File,
                        id: passage.file_id,
                        locator,
                    },
                    title: passage.title,
                    quote: passage.text.chars().take(400).collect(),
                })
            })
            .collect::<anyhow::Result<Vec<_>>>()
    })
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
