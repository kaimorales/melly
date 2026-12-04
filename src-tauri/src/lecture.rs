use crate::{AppState, Reply, error};
use melly_core::projects::{ProjectFile, valid_name};
use std::path::Path;
use std::sync::atomic::Ordering;
use tauri::State;

fn transcript_name(title: &str, fallback: &str) -> Reply<String> {
    let stem = if title.trim().is_empty() {
        fallback
    } else {
        title.trim()
    };
    let name = format!("{}.txt", stem.trim_end_matches(".txt"));
    valid_name(&name).map_err(error)?;
    Ok(name)
}

async fn save(s: &AppState, project_id: String, name: String, text: String) -> Reply<ProjectFile> {
    if text.trim().is_empty() || text.len() > 2 * 1024 * 1024 {
        return Err("Choose a nonempty transcript up to 2 MiB.".into());
    }
    let engine = s.engine.clone();
    let operations = s.project_operations.clone();
    tokio::task::spawn_blocking(move || {
        let _guard = operations.lock().unwrap();
        crate::project_files::import_managed_file(&engine, project_id, name, text.as_bytes(), None)
    })
    .await
    .map_err(|_| "Transcript import interrupted")?
}

#[tauri::command]
pub async fn lecture_save_text(
    s: State<'_, AppState>,
    project_id: String,
    title: String,
    text: String,
) -> Reply<ProjectFile> {
    save(
        &s,
        project_id,
        transcript_name(&title, "Lecture transcript")?,
        text,
    )
    .await
}

#[tauri::command]
pub async fn lecture_capture_audio(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    project_id: String,
    title: String,
    language: String,
    consent: bool,
    record: bool,
) -> Reply<Option<ProjectFile>> {
    if !consent {
        return Err("Confirm that you have permission to use the audio.".into());
    }
    if language.is_empty()
        || language.len() > 35
        || !language
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Enter a language code such as en-US.".into());
    }
    let requested = transcript_name(&title, "Lecture")?;
    s.engine
        .store
        .lock()
        .unwrap()
        .ensure_active_project(&project_id)
        .map_err(error)?;
    let audio = if record {
        let suggested = format!("{}.m4a", requested.trim_end_matches(".txt"));
        let Some(dest) = crate::attachments::save_path(&app, &suggested).await? else {
            return Ok(None);
        };
        if !dest
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("m4a"))
        {
            return Err("Choose an .m4a filename for the recording.".into());
        }
        dest
    } else {
        let Some(path) = crate::attachments::pick_path(&app, false).await? else {
            return Ok(None);
        };
        path
    };
    // Native pickers are cancellable and do not own audio. From this point Quit
    // stops the native session and waits for its recording or finished transcript to save.
    let _capture = s
        .lecture_capture
        .try_lock()
        .map_err(|_| "Finish the current lecture capture first.")?;
    if s.shutdown_requested.load(Ordering::Acquire) {
        return Ok(None);
    }
    if record
        && !record_to(&audio, async |staging| {
            native_session(&app, staging, &language, true).await
        })
        .await?
    {
        return Ok(None);
    }
    let stem = audio
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Lecture");
    let name = transcript_name(&title, stem)?;
    let Some(text) = native_session(&app, &audio, &language, false).await? else {
        return Ok(None);
    };
    save(&s, project_id, name, text).await.map(Some)
}

async fn record_to(
    dest: &Path,
    record: impl AsyncFnOnce(&Path) -> Reply<Option<String>>,
) -> Reply<bool> {
    let parent = dest.parent().ok_or("Choose a recording destination")?;
    let staging = tempfile::Builder::new()
        .prefix(".melly-recording-")
        .suffix(".m4a")
        .tempfile_in(parent)
        .map_err(|_| "Cannot write a recording in that folder.")?
        .into_temp_path();
    if record(&staging).await?.is_none() {
        return Ok(false);
    }
    staging
        .persist(dest)
        .map_err(|failure| match failure.path.keep() {
            Ok(path) => format!(
                "Could not move the recording. Your audio is at {}.",
                path.display()
            ),
            Err(_) => "Could not save the recording. Check available storage.".to_owned(),
        })?;
    Ok(true)
}

pub(crate) fn finish_for_quit() {
    #[cfg(target_os = "macos")]
    unsafe {
        unsafe extern "C" {
            fn melly_lecture_finish_for_quit();
        }
        melly_lecture_finish_for_quit();
    }
}

#[cfg(target_os = "macos")]
async fn native_session(
    app: &tauri::AppHandle,
    path: &Path,
    language: &str,
    recording: bool,
) -> Reply<Option<String>> {
    use std::ffi::{CStr, CString, c_char, c_void};
    use std::os::unix::ffi::OsStrExt;
    use tauri::Manager;
    type Sender = tokio::sync::oneshot::Sender<Reply<Option<String>>>;
    unsafe extern "C" {
        fn melly_lecture(
            window: *mut c_void,
            path: *const c_char,
            locale: *const c_char,
            record: bool,
            context: *mut c_void,
            complete: extern "C" fn(*mut c_void, i32, *const c_char),
        );
    }
    extern "C" fn complete(context: *mut c_void, status: i32, message: *const c_char) {
        // The native session takes this sender once and completes it on the main queue.
        let sender = unsafe { Box::from_raw(context.cast::<Sender>()) };
        let message = unsafe { CStr::from_ptr(message) }
            .to_string_lossy()
            .into_owned();
        let _ = sender.send(match status {
            1 => Ok(Some(message)),
            0 => Ok(None),
            _ => Err(message),
        });
    }
    let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| "Invalid audio path")?;
    let locale = CString::new(language).map_err(|_| "Invalid language")?;
    let window = app
        .get_webview_window("main")
        .ok_or("Melly's window is unavailable")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        // A Quit can arrive between selecting a destination and opening the
        // recorder, or between promoting a recording and starting transcription.
        if window
            .state::<AppState>()
            .shutdown_requested
            .load(Ordering::Acquire)
        {
            let _ = tx.send(Ok(None));
            return;
        }
        let Ok(native) = window.ns_window() else {
            let _ = tx.send(Err("Window is unavailable".into()));
            return;
        };
        unsafe {
            melly_lecture(
                native,
                path.as_ptr(),
                locale.as_ptr(),
                recording,
                Box::into_raw(Box::new(tx)).cast(),
                complete,
            );
        }
    })
    .map_err(|_| "Could not open the audio controls")?;
    rx.await.map_err(|_| "Audio capture interrupted")?
}

#[cfg(not(target_os = "macos"))]
async fn native_session(_: &tauri::AppHandle, _: &Path, _: &str, _: bool) -> Reply<Option<String>> {
    Err("Lecture audio requires the Mac app.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transcript_titles_are_plain_project_filenames() {
        assert_eq!(transcript_name("  Modes  ", "Audio").unwrap(), "Modes.txt");
        assert_eq!(transcript_name("", "Week 2").unwrap(), "Week 2.txt");
        assert!(transcript_name("../escape", "Audio").is_err());
    }

    #[tokio::test]
    async fn stopping_saves_recorded_audio_and_discard_keeps_the_old_file() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("Lecture.m4a");
        std::fs::write(&dest, b"previous recording").unwrap();
        let cancelled = record_to(&dest, async |staging| {
            std::fs::write(staging, b"partial recording").unwrap();
            Ok(None)
        })
        .await
        .unwrap();
        assert!(!cancelled);
        assert_eq!(std::fs::read(&dest).unwrap(), b"previous recording");
        let saved = record_to(&dest, async |staging| {
            std::fs::write(staging, b"finished recording").unwrap();
            Ok(Some(String::new()))
        })
        .await
        .unwrap();
        assert!(saved);
        assert_eq!(std::fs::read(&dest).unwrap(), b"finished recording");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
