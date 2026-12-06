//! The OS picker and a single-use native drop ticket are the only file import authorities.
use crate::{AppState, Reply, error, project_files};
use melly_core::{
    course_lectures::{has_timestamps, index_transcript, media_type},
    course_materials::{Material, MaterialDetails, MaterialRole, OutlineItem, default_warning},
    projects::FilePassage,
    study::{SourceKind, StudySource},
};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Emitter, State};

#[derive(Serialize)]
pub struct MaterialSelection {
    ticket: String,
    names: Vec<String>,
}

#[tauri::command]
pub async fn course_choose_materials(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    ticket: Option<String>,
) -> Reply<Option<MaterialSelection>> {
    let ticket = if let Some(ticket) = ticket {
        ticket
    } else {
        let paths = crate::attachments::pick_paths(&app, false, true).await?;
        if paths.is_empty() {
            return Ok(None);
        }
        s.file_drop.lock().unwrap().issue(&paths)
    };
    let names = s.file_drop.lock().unwrap().filenames(&ticket)?;
    if names.is_empty() || names.len() > 32 {
        return Err("Choose between 1 and 32 course files.".into());
    }
    if !names.iter().any(|name| supported(name)) {
        return Err("Choose a document, caption file, image or lecture recording.".into());
    }
    Ok(Some(MaterialSelection { ticket, names }))
}

#[tauri::command]
pub fn course_materials(s: State<'_, AppState>, project_id: String) -> Reply<Vec<Material>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_materials(&project_id)
        .map_err(error)
}
#[tauri::command]
pub fn course_import_pending(s: State<'_, AppState>, project_id: String) -> Reply<Option<i32>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_import_pending(&project_id)
        .map_err(error)
}

#[tauri::command]
pub async fn course_guidance(
    s: State<'_, AppState>,
    project_id: String,
) -> Reply<Vec<melly_core::course_materials::CourseGuidance>> {
    let store = s.engine.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.lock().unwrap().course_guidance(&project_id))
        .await
        .map_err(|_| "Could not inspect course guidance")?
        .map_err(error)
}
#[tauri::command]
pub fn course_outline(s: State<'_, AppState>, project_id: String) -> Reply<Vec<OutlineItem>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_outline(&project_id)
        .map_err(error)
}
#[tauri::command]
pub fn course_set_outline(
    s: State<'_, AppState>,
    project_id: String,
    items: Vec<OutlineItem>,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_set_outline(&project_id, &items)
        .map_err(error)
}
#[tauri::command]
pub fn course_material_role(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    role: MaterialRole,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .course_set_role(&project_id, &file_id, role)
        .map_err(error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    name: String,
    file_id: Option<String>,
    status: &'static str,
    detail: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    project_id: &'a str,
    name: &'a str,
    index: usize,
    total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pages: Option<usize>,
}

fn supported(name: &str) -> bool {
    let extension = std::path::Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(
        extension.as_str(),
        "pdf" | "pptx" | "md" | "markdown" | "txt" | "text" | "tex" | "rst" | "csv"
    ) || crate::ocr::is_image(name)
        || has_timestamps(name)
        || media_type(name).is_some()
}

#[tauri::command]
pub async fn course_open_original(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
) -> Reply<()> {
    let store = s.engine.store.clone();
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<()> {
        let (file, path, read) = {
            let db = store.lock().unwrap();
            db.ensure_active_project(&project_id)?;
            let file = db.project_file(&file_id)?;
            anyhow::ensure!(
                file.folder_id == project_id && file.linked_path.is_none(),
                "This file is outside the course"
            );
            (
                file.clone(),
                db.managed_file_path(&file.id)?,
                db.project_read(&file)?,
            )
        };
        anyhow::ensure!(
            supported(&file.name) && media_type(&file.name).is_none(),
            "This original type cannot be opened from a lesson"
        );
        read.read()?;
        open::that(path)?;
        Ok(())
    })
    .await
    .map_err(|_| "Could not open the original document")?
    .map_err(error)
}

fn extract(
    name: &str,
    bytes: &[u8],
    progress: &mut dyn FnMut(usize, usize),
) -> Reply<(Vec<FilePassage>, MaterialDetails)> {
    if has_timestamps(name) {
        return index_transcript(name, bytes).map_err(error);
    }
    if !supported(name) {
        return Err(
            "Choose a PDF, PowerPoint (.pptx), text, Markdown or supported image file.".into(),
        );
    }
    let lower = name.to_lowercase();
    let mut warning = default_warning(name).to_string();
    let mut pdf_answers = false;
    let (passages, empty) = if lower.ends_with(".pdf") {
        let index = crate::pdf::pdf_passages(bytes, true, progress)?;
        pdf_answers = index.answer_content;
        if let Some(coverage) = index.coverage {
            warning.push(' ');
            warning.push_str(&coverage);
        }
        (index.passages, index.empty_pages)
    } else if lower.ends_with(".pptx") {
        melly_core::course_materials::slides::extract(bytes).map_err(error)?
    } else if crate::ocr::is_image(name) {
        match crate::ocr::text(bytes) {
            Ok(text) => (melly_core::projects::text_passages(&text, None), vec![]),
            Err(reason) if reason.starts_with("No readable text found") => {
                warning = format!("No readable text was found. {warning}");
                (vec![], vec![])
            }
            Err(reason) => return Err(reason),
        }
    } else {
        (crate::pdf::extract(name, bytes)?, vec![])
    };
    if !empty.is_empty() {
        let label = if lower.ends_with(".pptx") {
            "slides"
        } else {
            "pages"
        };
        if lower.ends_with(".pdf") {
            warning.push_str(" On-device OCR checks up to 20 scanned pages per document.");
        }
        warning = format!(
            "No indexed text on {label} {}{}. {warning}",
            empty
                .iter()
                .take(10)
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(", "),
            if empty.len() > 10 {
                format!(" and {} more", empty.len() - 10)
            } else {
                String::new()
            }
        );
    }
    let mut details = MaterialDetails::new(name, &passages, warning);
    if pdf_answers {
        details.answer_content = true;
        details.role = MaterialRole::AnswerKey;
    }
    Ok((passages, details))
}
fn import_one(
    engine: &melly_core::engine::Engine,
    project: &str,
    path: &std::path::Path,
    name: &str,
    progress: &mut dyn FnMut(usize, usize),
) -> Reply<(String, bool)> {
    if media_type(name).is_some() {
        return crate::course_lectures::import_media(engine, project, path, name).map_err(error);
    }
    let bytes = project_files::read_course_file(path).map_err(error)?;
    let revision = melly_core::linked::revision(&bytes);
    let existing = {
        let store = engine.store.lock().unwrap();
        store
            .project_files(project)
            .map_err(error)?
            .into_iter()
            .find(|f| {
                f.linked_path.is_none()
                    && has_timestamps(name) == has_timestamps(&f.name)
                    && media_type(&f.name).is_none()
                    && f.revision == revision
                    && store.verify_project_file(f).is_ok()
            })
    };
    if let Some(existing) = existing {
        // A duplicate explicitly labelled as an answer key also protects its earlier copy.
        if MaterialDetails::new(name, &[], String::new()).role == MaterialRole::AnswerKey {
            engine
                .store
                .lock()
                .unwrap()
                .course_set_role(project, &existing.id, MaterialRole::AnswerKey)
                .map_err(error)?;
        }
        return Ok((existing.id, true));
    }
    let (passages, details) = extract(name, &bytes, progress)?;
    let file = project_files::publish_managed_file(
        engine,
        project.to_owned(),
        name.to_owned(),
        &bytes,
        None,
        &passages,
        Some(&details),
    )?;
    Ok((file.id, false))
}
fn import_batch(
    engine: &melly_core::engine::Engine,
    project: &str,
    paths: Vec<PathBuf>,
    mut progress: impl FnMut(Progress<'_>),
) -> Reply<Vec<ImportResult>> {
    if paths.len() > 32 {
        return Err("Choose up to 32 files at a time.".into());
    }
    engine
        .store
        .lock()
        .unwrap()
        .ensure_active_project(project)
        .map_err(error)?;
    let total = paths.len();
    if total == 0 {
        return Ok(Vec::new());
    }
    engine
        .store
        .lock()
        .unwrap()
        .set_course_import_pending(project, -1)
        .map_err(error)?;
    let mut result = Vec::new();
    for (index, path) in paths.into_iter().enumerate() {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Unnamed source")
            .to_owned();
        let file_progress = Progress {
            project_id: project,
            name: &name,
            index: index + 1,
            total,
            page: None,
            pages: None,
        };
        progress(file_progress.clone());
        let item = match import_one(engine, project, &path, &name, &mut |page, pages| {
            progress(Progress {
                page: Some(page),
                pages: Some(pages),
                ..file_progress.clone()
            });
        }) {
            Ok((id, duplicate)) => ImportResult {
                name,
                file_id: Some(id),
                status: if duplicate { "duplicate" } else { "added" },
                detail: String::new(),
            },
            Err(detail) => ImportResult {
                name,
                file_id: None,
                status: "failed",
                detail,
            },
        };
        result.push(item);
    }
    // A same-name sidecar in the course belongs to an unambiguous recording.
    // Attaching through the player also supports different names and plain text.
    {
        let store = engine.store.lock().unwrap();
        let files = store.project_files(project).map_err(error)?;
        let stem_matches = |a: &str, b: &str| {
            let stem = |name: &str| {
                std::path::Path::new(name)
                    .file_stem()
                    .and_then(|v| v.to_str())
                    .map(str::to_lowercase)
            };
            stem(a) == stem(b)
        };
        for file in files
            .iter()
            .filter(|f| f.linked_path.is_none() && has_timestamps(&f.name))
        {
            if store
                .lecture_for_transcript(project, &file.id)
                .map_err(error)?
                .is_some()
            {
                continue;
            }
            let mut lecture = files.iter().filter(|media| {
                media.linked_path.is_none()
                    && media_type(&media.name).is_some()
                    && stem_matches(&media.name, &file.name)
            });
            if let (Some(media), None) = (lecture.next(), lecture.next()) {
                store
                    .attach_lecture_transcript(project, &media.id, &file.id)
                    .map_err(error)?;
            }
        }
    }
    let failed = result.iter().filter(|item| item.status == "failed").count() as i32;
    engine
        .store
        .lock()
        .unwrap()
        .set_course_import_pending(project, failed)
        .map_err(error)?;
    Ok(result)
}
#[tauri::command]
pub async fn course_import_materials(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    project_id: String,
    ticket: Option<String>,
) -> Reply<Vec<ImportResult>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .ensure_active_project(&project_id)
        .map_err(error)?;
    let paths = if let Some(ticket) = ticket {
        s.file_drop.lock().unwrap().take(&ticket)?
    } else {
        crate::attachments::pick_paths(&app, false, true).await?
    };
    let engine = s.engine.clone();
    let operations = s.project_operations.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = operations.lock().unwrap();
        import_batch(&engine, &project_id, paths, |progress| {
            let _ = app.emit("course-import-progress", progress);
        })
    })
    .await
    .map_err(|_| "Import interrupted. Select your files to retry.")?
}
#[tauri::command]
pub async fn course_remove_material(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
) -> Reply<()> {
    {
        let store = s.engine.store.lock().unwrap();
        let file = store.project_file(&file_id).map_err(error)?;
        if file.folder_id != project_id || file.linked_path.is_some() {
            return Err("This material is outside the course.".into());
        }
    }
    project_files::remove_project_file(s, file_id).await
}
#[tauri::command]
pub async fn course_open_source(
    s: State<'_, AppState>,
    project_id: String,
    source_id: Option<String>,
    source: Option<StudySource>,
) -> Reply<StudySource> {
    let store = s.engine.store.clone();
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<StudySource> {
        let snippet = match (source_id, source) {
            (Some(id), None) => store
                .lock()
                .unwrap()
                .course_study_source(&project_id, &id)?,
            (None, Some(s)) if s.kind == SourceKind::File => s,
            _ => anyhow::bail!("Choose a course document reference"),
        };
        if snippet.locator.starts_with("time:") {
            let db = store.lock().unwrap();
            let reference = db
                .course_snapshot_reference(&project_id, &snippet)?
                .ok_or_else(|| anyhow::anyhow!("The cited transcript excerpt is unavailable"))?;
            return Ok(StudySource {
                title: reference.title,
                ..snippet
            });
        }
        let (title, quote) = crate::reader::resolve_passage(
            &store,
            &project_id,
            &snippet.id,
            &snippet.locator,
            &snippet.quote,
        )?;
        Ok(StudySource {
            title,
            quote,
            ..snippet
        })
    })
    .await
    .map_err(|_| "Could not open source")?
    .map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use melly_core::{credentials::MemorySecrets, engine::Engine, storage::Store};
    use std::sync::{Arc, Mutex};

    #[test]
    fn course_batch_roots_citations_dedupes_reports_failures_and_restores_materials()
    -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let store = Store::open(&temp.path().join("study.db"))?;
        let course = store.create_project("Intro Physics")?;
        let other = store.create_project("Other course")?;
        let engine = Engine::new(
            Arc::new(Mutex::new(store)),
            Arc::new(MemorySecrets::default()),
        );
        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/intro-physics");
        let names = [
            "Syllabus.md",
            "Lecture-slides.pdf",
            "Lecture-notes.md",
            "Practice-set.txt",
            "Answer-key.txt",
        ];
        let mut paths = names.iter().map(|n| fixtures.join(n)).collect::<Vec<_>>();
        paths.push(fixtures.join("Missing.txt"));
        let mut progress = Vec::new();
        let batch = import_batch(&engine, &course.id, paths, |p| {
            if p.page.is_none() {
                progress.push((p.name.to_owned(), p.index, p.total));
            }
        })
        .map_err(anyhow::Error::msg)?;
        assert_eq!(progress.len(), 6);
        assert_eq!(progress[0].1, 1);
        assert!(batch[..5].iter().all(|r| r.status == "added"));
        assert_eq!(batch[5].status, "failed");
        let second = import_batch(
            &engine,
            &course.id,
            vec![fixtures.join("Syllabus.md")],
            |_| {},
        )
        .map_err(anyhow::Error::msg)?;
        assert_eq!(second[0].status, "duplicate");
        assert_eq!(second[0].file_id, batch[0].file_id);
        let store = engine.store.lock().unwrap();
        let materials = store.course_materials(&course.id)?;
        assert_eq!(materials.len(), 5);
        let key = materials
            .iter()
            .find(|m| m.file.name == "Answer-key.txt")
            .unwrap();
        assert_eq!(key.details.role, MaterialRole::AnswerKey);
        assert!(
            store
                .course_references(&course.id, "6 N east")?
                .iter()
                .all(|r| r.reading.as_ref().unwrap().id != key.file.id)
        );
        let outline = store.course_outline(&course.id)?;
        assert_eq!(outline[0].name, "Explain net force");
        let slides = store
            .course_references(&course.id, "Acceleration")
            .unwrap()
            .into_iter()
            .find(|src| {
                src.title.contains("slides.pdf")
                    && src.reading.as_ref().unwrap().locator == "page:2"
            })
            .unwrap();
        let mut snapshot = store.course_study_source(&course.id, &slides.id)?;
        snapshot.quote = "Acceleration points in the direction".into();
        assert!(
            store
                .course_snapshot_reference(&course.id, &snapshot)?
                .is_some()
        );
        assert!(
            store
                .course_snapshot_reference(&other.id, &snapshot)?
                .is_none()
        );
        assert!(store.course_reference(&other.id, &slides.id).is_err());
        let slides_id = snapshot.id.clone();
        store.course_set_role(&course.id, &slides_id, MaterialRole::Disputed)?;
        assert!(store.course_reference(&course.id, &slides.id).is_err());
        assert!(
            store
                .course_snapshot_reference(&course.id, &snapshot)?
                .is_none()
        );
        store.course_set_role(&course.id, &slides_id, MaterialRole::Slides)?;
        let guidance = store.course_guidance(&course.id)?;
        assert_eq!(guidance.len(), 2);
        assert_eq!(guidance[0].kind, "assessment");
        assert_eq!(guidance[0].source.locator, "lines:6-6");
        assert_eq!(guidance[1].kind, "prerequisite");
        assert!(store.course_guidance(&other.id)?.is_empty());
        let mut edited = outline[..3].to_vec();
        edited.swap(0, 1);
        store.course_set_outline(&course.id, &edited)?;
        assert_eq!(store.course_outline(&course.id)?, edited);
        let backup = store
            .backup(Some(&course.id), |p| Ok(std::fs::read(p)?))?
            .bytes()?;
        let clean = tempfile::tempdir()?;
        let restored = Store::open(&clean.path().join("restored.db"))?;
        restored.restore_backup(melly_core::portable::Backup::from_bytes(&backup)?)?;
        let recovered = restored
            .folders()?
            .into_iter()
            .find(|f| f.title == course.title)
            .unwrap();
        let recovered_outline = restored.course_outline(&recovered.id)?;
        assert_eq!(recovered_outline[0].name, edited[0].name);
        let old = edited[0].source_id.as_deref().unwrap();
        let new = recovered_outline[0].source_id.as_deref().unwrap();
        assert_ne!(old, new);
        assert!(restored.course_reference(&recovered.id, new).is_ok());
        assert!(
            restored
                .course_materials(&recovered.id)?
                .iter()
                .any(|m| m.details.role == MaterialRole::AnswerKey)
        );
        drop(store);
        assert!(
            crate::reader::resolve_passage(
                &engine.store,
                &course.id,
                &slides_id,
                "page:2",
                &snapshot.quote
            )
            .is_ok()
        );
        let db = engine.store.lock().unwrap();
        let path = db.managed_file_path(&slides_id)?;
        std::fs::write(path, "Changed")?;
        assert!(
            db.course_snapshot_reference(&course.id, &snapshot)?
                .is_none()
        );
        Ok(())
    }
}
