use crate::{AppState, Reply, error, reader, study::query};
use anyhow::{Result, ensure};
use melly_core::{
    storage::Store,
    study::{AnnotationRegion, NoteInput, NoteMarks, SourceKind, StudyNote, StudySource},
};
use tauri::State;

#[tauri::command]
pub async fn course_reader_notes(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    region: AnnotationRegion,
    offset: u32,
) -> Reply<NoteMarks> {
    query(s, move |db| {
        db.course(&project_id)?;
        db.study_annotations(&project_id, SourceKind::File, &file_id, region, offset)
    })
    .await
}

fn file_note(db: &Store, project: &str, file: &str, id: &str) -> Result<StudyNote> {
    db.course(project)?;
    ensure!(
        db.project_file(file)?.folder_id == project,
        "This document belongs to a different course"
    );
    let note = db.study_note(project, id)?;
    ensure!(
        note.source
            .iter()
            .chain(&note.links)
            .any(|s| s.kind == SourceKind::File && s.id == file),
        "This note is not attached to the open document"
    );
    Ok(note)
}

#[tauri::command]
pub async fn course_reader_note(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    note_id: String,
) -> Reply<StudyNote> {
    query(s, move |db| file_note(db, &project_id, &file_id, &note_id)).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageNoteInput {
    id: String,
    locator: String,
    quote: String,
    body: String,
    version: Option<i64>,
}

#[tauri::command]
pub async fn course_save_reader_note(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    input: PageNoteInput,
) -> Reply<StudyNote> {
    let store = s.engine.store.clone();
    tokio::task::spawn_blocking(move || -> Result<StudyNote> {
        ensure!(!input.body.trim().is_empty(), "Write a note first");
        let previous = {
            let db = store.lock().unwrap();
            db.course(&project_id)?;
            if input.version.is_some() {
                Some(file_note(&db, &project_id, &file_id, &input.id)?)
            } else {
                None
            }
        };
        let (source, question) = if let Some(note) = previous {
            (note.source, note.summary.question)
        } else {
            let (title, quote) = if input.quote.is_empty() {
                (
                    reader::note_page_title(&store, &project_id, &file_id, &input.locator)?,
                    String::new(),
                )
            } else {
                reader::resolve_passage(
                    &store,
                    &project_id,
                    &file_id,
                    &input.locator,
                    &input.quote,
                )?
            };
            (
                Some(StudySource {
                    kind: SourceKind::File,
                    id: file_id,
                    locator: input.locator,
                    title,
                    quote,
                }),
                String::new(),
            )
        };
        store.lock().unwrap().study_save_note(
            &project_id,
            &NoteInput {
                id: input.id,
                expected_version: input.version,
                source,
                body: input.body,
                question,
            },
        )
    })
    .await
    .map_err(|_| "Could not save the note on this Mac")?
    .map_err(error)
}
