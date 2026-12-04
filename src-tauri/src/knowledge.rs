use crate::{AppState, Reply, study::query};
use melly_core::study::{StudySource, knowledge::*};
use tauri::State;

#[tauri::command]
pub async fn knowledge_map(
    s: State<'_, AppState>,
    project_id: String,
    focus: String,
    query: String,
) -> Reply<Neighborhood> {
    crate::study::query(s, move |db| db.knowledge_map(&project_id, &focus, &query)).await
}
#[tauri::command]
pub async fn knowledge_detail(
    s: State<'_, AppState>,
    project_id: String,
    name: String,
) -> Reply<ConceptDetail> {
    query(s, move |db| db.knowledge_detail(&project_id, &name)).await
}
#[tauri::command]
pub async fn knowledge_evidence(
    s: State<'_, AppState>,
    project_id: String,
    name: String,
    before: Option<String>,
) -> Reply<EvidencePage> {
    query(s, move |db| {
        db.knowledge_evidence(&project_id, &name, before.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn knowledge_encounter(
    s: State<'_, AppState>,
    project_id: String,
    name: String,
    source: Option<StudySource>,
    note_id: Option<String>,
) -> Reply<()> {
    query(s, move |db| {
        db.knowledge_encounter(&project_id, &name, source.as_ref(), note_id.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn knowledge_record(
    s: State<'_, AppState>,
    project_id: String,
    input: Assessment,
) -> Reply<()> {
    query(s, move |db| db.knowledge_record(&project_id, &input)).await
}
#[tauri::command]
pub async fn knowledge_update(
    s: State<'_, AppState>,
    project_id: String,
    id: String,
    change: AssessmentUpdate,
) -> Reply<()> {
    query(s, move |db| db.knowledge_update(&project_id, &id, &change)).await
}
#[tauri::command]
pub async fn knowledge_connect(
    s: State<'_, AppState>,
    project_id: String,
    edge: ConceptEdge,
) -> Reply<()> {
    query(s, move |db| db.knowledge_connect(&project_id, &edge)).await
}
#[tauri::command]
pub async fn knowledge_disconnect(
    s: State<'_, AppState>,
    project_id: String,
    edge: ConceptEdge,
) -> Reply<()> {
    query(s, move |db| db.knowledge_disconnect(&project_id, &edge)).await
}
#[tauri::command]
pub async fn knowledge_goal(s: State<'_, AppState>, project_id: String) -> Reply<Option<String>> {
    query(s, move |db| db.knowledge_goal(&project_id)).await
}
#[tauri::command]
pub async fn knowledge_set_goal(
    s: State<'_, AppState>,
    project_id: String,
    name: Option<String>,
) -> Reply<()> {
    query(s, move |db| {
        db.knowledge_set_goal(&project_id, name.as_deref())
    })
    .await
}
