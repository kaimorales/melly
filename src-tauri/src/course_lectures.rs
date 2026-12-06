use crate::{AppState, Reply, error, project_files};
use anyhow::{Context, Result, ensure};
use melly_core::{
    course_lectures::{
        Caption, LectureNote, MAX_MEDIA_BYTES, MAX_TRANSCRIPT_BYTES, RecallReference, captions,
        copy_media, has_timestamps, index_transcript, media_type, transcript_text,
    },
    course_materials::MaterialDetails,
    engine::{
        Engine,
        course_tutor::{LectureRecall, TutorRoute},
    },
    projects::{ProjectFile, project_directory, valid_name},
};
use serde::Serialize;
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::Path,
};
use tauri::{
    Manager, State,
    http::{Method, Request, Response, StatusCode, header},
};

pub(crate) const SCHEME: &str = "lecture";

pub(crate) fn import_media(
    engine: &Engine,
    project: &str,
    path: &Path,
    name: &str,
) -> Result<(String, bool)> {
    valid_name(name)?;
    ensure!(
        media_type(name).is_some(),
        "Choose a supported audio or video recording"
    );
    let input = project_files::open_selected_file(path, MAX_MEDIA_BYTES)?;
    let root = {
        let store = engine.store.lock().unwrap();
        store.ensure_active_project(project)?;
        store.project_root()?
    };
    let course = project_directory(&root, project)?;
    let mut staging = tempfile::NamedTempFile::new_in(&course)?;
    let (bytes, revision) = copy_media(input, staging.as_file_mut())?;
    let previous = {
        let store = engine.store.lock().unwrap();
        store.project_files(project)?.into_iter().find(|file| {
            media_type(&file.name).is_some()
                && file.linked_path.is_none()
                && file.revision == revision
                && store.open_course_lecture_media(project, &file.id).is_ok()
        })
    };
    if let Some(file) = previous {
        return Ok((file.id, true));
    }
    let file = ProjectFile {
        id: uuid::Uuid::new_v4().to_string(),
        folder_id: project.into(),
        name: name.into(),
        bytes,
        revision,
        linked_path: None,
    };
    let directory = course.join(&file.id);
    fs::create_dir(&directory).context("Could not create the lecture directory")?;
    let result = (|| {
        staging.as_file().sync_all()?;
        staging
            .persist(directory.join(name))
            .context("Could not save the recording")?;
        let details = MaterialDetails::new(name, &[], String::new());
        engine.add_course_material(&file, &[], &details)?;
        Ok((file.id.clone(), false))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&directory);
    }
    result
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    file: ProjectFile,
    cues: Vec<Caption>,
    text: Option<String>,
}

fn read_transcript(s: &AppState, project: &str, transcript: &str) -> Result<Transcript> {
    let (file, read) = {
        let store = s.engine.store.lock().unwrap();
        store.ensure_active_project(project)?;
        let file = store.project_file(transcript)?;
        ensure!(
            file.folder_id == project
                && file.linked_path.is_none()
                && file.bytes <= MAX_TRANSCRIPT_BYTES,
            "Choose a course transcript"
        );
        let read = store.project_read(&file)?;
        (file, read)
    };
    let bytes = read.read()?;
    let (cues, text) = if has_timestamps(&file.name) {
        (captions(&bytes)?, None)
    } else {
        (Vec::new(), Some(transcript_text(&bytes)?.trim().to_owned()))
    };
    Ok(Transcript { file, cues, text })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lecture {
    file: ProjectFile,
    audio: bool,
    position_ms: u32,
    notes: Vec<LectureNote>,
    transcript: Option<Transcript>,
    transcript_error: Option<String>,
}

#[tauri::command]
pub async fn course_lecture(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
) -> Reply<Lecture> {
    let app = s.engine.clone();
    let (file, position_ms, notes, track) = tauri::async_runtime::spawn_blocking(move || {
        let store = app.store.lock().unwrap();
        let file = store.course_lecture_file(&project_id, &file_id)?;
        store.open_course_lecture_media(&project_id, &file_id)?;
        let position = store.lecture_position(&file_id)?;
        let notes = store.lecture_notes(&file_id)?;
        let track = store.lecture_transcript(&file_id)?;
        Ok::<_, anyhow::Error>((file, position, notes, track))
    })
    .await
    .map_err(|_| "Could not open the lecture")?
    .map_err(error)?;
    let audio = media_type(&file.name).is_some_and(|mime| mime.starts_with("audio/"));
    // Loading a damaged transcript must not prevent watching the lecture or keeping notes.
    let (transcript, transcript_error) = if let Some(track) = track {
        match read_transcript(&s, &file.folder_id, &track.id) {
            Ok(data) => (Some(data), None),
            Err(reason) => (None, Some(error(reason))),
        }
    } else {
        (None, None)
    };
    Ok(Lecture {
        file,
        audio,
        position_ms,
        notes,
        transcript,
        transcript_error,
    })
}

#[tauri::command]
pub fn course_save_lecture_position(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    position_ms: u32,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .save_lecture_position(&project_id, &file_id, position_ms)
        .map_err(error)
}

#[tauri::command]
pub fn course_add_lecture_note(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    position_ms: u32,
    body: String,
) -> Reply<LectureNote> {
    s.engine
        .store
        .lock()
        .unwrap()
        .add_lecture_note(&project_id, &file_id, position_ms, &body)
        .map_err(error)
}

#[tauri::command]
pub fn course_remove_lecture_note(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    note_id: String,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .remove_lecture_note(&project_id, &file_id, &note_id)
        .map_err(error)
}

#[tauri::command]
pub async fn course_attach_lecture_transcript(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
) -> Reply<Option<Transcript>> {
    let lecture = s
        .engine
        .store
        .lock()
        .unwrap()
        .course_lecture_file(&project_id, &file_id)
        .map_err(error)?;
    let Some(path) = crate::attachments::pick_path(&app, false).await? else {
        return Ok(None);
    };
    let engine = s.engine.clone();
    let operations = s.project_operations.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || -> Reply<ProjectFile> {
        let _guard = operations.lock().unwrap();
        let ext = path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "txt" | "vtt" | "srt") {
            return Err("Choose WebVTT, SRT or a plain-text transcript (.txt).".into());
        }
        let input =
            project_files::open_selected_file(&path, MAX_TRANSCRIPT_BYTES).map_err(error)?;
        let mut bytes = Vec::new();
        input
            .take(MAX_TRANSCRIPT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        let stem = Path::new(&lecture.name)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("Lecture");
        let boundary = stem.floor_char_boundary(220);
        let name = format!("{} — transcript.{ext}", &stem[..boundary]);
        let (passages, mut details) = index_transcript(&name, &bytes).map_err(error)?;
        let source_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if MaterialDetails::new(source_name, &[], String::new())
            .role
            .excluded()
        {
            details.role = melly_core::course_materials::MaterialRole::AnswerKey;
        }
        let revision = melly_core::linked::revision(&bytes);
        let previous = {
            let store = engine.store.lock().unwrap();
            store
                .course_lecture_file(&project_id, &file_id)
                .map_err(error)?;
            store
                .project_files(&project_id)
                .map_err(error)?
                .into_iter()
                .find(|f| {
                    f.linked_path.is_none()
                        && (has_timestamps(&f.name) == has_timestamps(&name))
                        && f.revision == revision
                        && Path::new(&f.name)
                            .extension()
                            .is_some_and(|v| v.eq_ignore_ascii_case(ext.as_str()))
                        && store.verify_project_file(f).is_ok()
                        && store
                            .lecture_for_transcript(&project_id, &f.id)
                            .is_ok_and(|parent| parent.is_none_or(|parent| parent.id == file_id))
                })
        };
        let file = if let Some(file) = previous {
            if details.role.excluded() {
                engine
                    .store
                    .lock()
                    .unwrap()
                    .course_set_role(&project_id, &file.id, details.role)
                    .map_err(error)?;
            }
            file
        } else {
            project_files::publish_managed_file(
                &engine,
                project_id.clone(),
                name,
                &bytes,
                None,
                &passages,
                Some(&details),
            )?
        };
        engine
            .store
            .lock()
            .unwrap()
            .attach_lecture_transcript(&project_id, &file_id, &file.id)
            .map_err(error)?;
        Ok(file)
    })
    .await
    .map_err(|_| "Transcript import interrupted")??;
    read_transcript(&s, &selected.folder_id, &selected.id)
        .map(Some)
        .map_err(error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptView {
    transcript: Transcript,
    lecture: Option<ProjectFile>,
}

#[tauri::command]
pub async fn course_lecture_transcript(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
) -> Reply<TranscriptView> {
    let transcript = read_transcript(&s, &project_id, &file_id).map_err(error)?;
    let lecture = s
        .engine
        .store
        .lock()
        .unwrap()
        .lecture_for_transcript(&project_id, &file_id)
        .map_err(error)?;
    Ok(TranscriptView {
        transcript,
        lecture,
    })
}

#[tauri::command]
pub async fn course_lecture_recall_sources(
    s: State<'_, AppState>,
    project_id: String,
    file_id: String,
    position_ms: u32,
) -> Reply<Vec<RecallReference>> {
    let store = s.engine.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .lock()
            .unwrap()
            .lecture_recall_references(&project_id, &file_id, position_ms)
    })
    .await
    .map_err(|_| "Could not load this lecture section")?
    .map_err(error)
}

#[tauri::command]
pub async fn course_tutor_lecture_recall(
    s: State<'_, AppState>,
    course_id: String,
    file_id: String,
    position_ms: u32,
    route: TutorRoute,
) -> Reply<LectureRecall> {
    if route.provider_id == "mock" {
        return Err("Select a configured local or cloud model in Settings.".into());
    }
    s.engine
        .tutor_lecture_recall(&course_id, &file_id, position_ms, &route)
        .await
        .map_err(error)
}

const RANGE_BYTES: u64 = 4 * 1024 * 1024;

fn range(value: &str, length: u64) -> Option<(u64, u64)> {
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if first.is_empty() {
        let suffix = last.parse::<u64>().ok()?.min(length);
        (length - suffix, length - 1)
    } else {
        let start = first.parse::<u64>().ok()?;
        let end = if last.is_empty() {
            length - 1
        } else {
            last.parse::<u64>().ok()?.min(length - 1)
        };
        (start, end)
    };
    (start <= end && end < length).then(|| (start, end.min(start + RANGE_BYTES - 1)))
}

fn serve(
    store: &std::sync::Mutex<melly_core::storage::Store>,
    request: Request<Vec<u8>>,
) -> Result<Response<Vec<u8>>> {
    let empty = |status| Response::builder().status(status).body(Vec::new()).unwrap();
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return Ok(empty(StatusCode::METHOD_NOT_ALLOWED));
    }
    let uri = request.uri();
    if !matches!(uri.host(), Some("localhost" | "lecture.localhost")) || uri.query().is_some() {
        return Ok(empty(StatusCode::NOT_FOUND));
    }
    let Some((project, file)) = uri
        .path()
        .strip_prefix('/')
        .and_then(|path| path.split_once('/'))
    else {
        return Ok(empty(StatusCode::NOT_FOUND));
    };
    let (mut file, length, mime) = store
        .lock()
        .unwrap()
        .open_course_lecture_media(project, file)?;
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if request.method() == Method::HEAD {
        return Ok(response
            .header(header::CONTENT_LENGTH, length)
            .body(Vec::new())?);
    }
    let range = match request.headers().get(header::RANGE) {
        Some(value) => {
            let Some(bytes) = value.to_str().ok().and_then(|value| range(value, length)) else {
                return Ok(response
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{length}"))
                    .body(Vec::new())?);
            };
            Some(bytes)
        }
        None if length > RANGE_BYTES => Some((0, RANGE_BYTES - 1)),
        None => None,
    };
    let (start, end) = range.unwrap_or((0, length - 1));
    if range.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{length}"),
        );
    }
    let mut data = vec![0; (end - start + 1) as usize];
    file.seek(SeekFrom::Start(start))?;
    file.read_exact(&mut data)?;
    Ok(response
        .header(header::CONTENT_LENGTH, data.len())
        .body(data)?)
}

pub(crate) fn serve_media(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let missing = || {
        Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .unwrap()
    };
    if context.webview_label() != "main" {
        responder.respond(missing());
        return;
    }
    let Some(state) = context.app_handle().try_state::<AppState>() else {
        responder.respond(missing());
        return;
    };
    let store = state.engine.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        responder.respond(serve(&store, request).unwrap_or_else(|_| missing()));
    });
}
