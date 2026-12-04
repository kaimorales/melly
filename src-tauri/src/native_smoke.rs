//! Available only in the separate native smoke-test build.
use anyhow::{Context, Result, ensure};
use melly_core::{models::ModelInfo, providers::compatible::CompatibleConnection, storage::Store};
use std::{fs, io::Write, path::PathBuf};
use tauri::{Emitter, Listener, Manager};

const FIXTURE_PROVIDER: &str = "compatible:936c999d-c897-45a8-adf3-78b196fb5354";
const FIXTURE_MODEL: &str = "synthetic-course-tutor";

pub fn profile(app: &tauri::App) -> Result<PathBuf> {
    ensure!(
        app.config().identifier == "com.melly.desktop.smoke",
        "A smoke build requires its separate bundle identity"
    );
    let path = PathBuf::from(
        std::env::var_os("MELLY_SMOKE_PROFILE").context("Missing disposable profile")?,
    )
    .canonicalize()?;
    let token = std::env::var("MELLY_SMOKE_TOKEN")?;
    ensure!(
        token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()),
        "Missing private smoke run token"
    );
    ensure!(
        path.parent() == Some(std::env::temp_dir().canonicalize()?.as_path())
            && path
                .file_name()
                .is_some_and(|s| s.to_string_lossy().starts_with("melly-smoke-")),
        "Use a disposable smoke profile"
    );
    let marker = path.join(".course-smoke-owner");
    match std::env::var("MELLY_SMOKE_PHASE")?.as_str() {
        "first" => {
            ensure!(
                path.read_dir()?.next().is_none(),
                "The first smoke launch requires an empty directory"
            );
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&marker)?;
            file.write_all(token.as_bytes())?;
            file.sync_all()?;
            let port = std::env::var("MELLY_SMOKE_PORT")?.parse::<u16>()?;
            ensure!(port >= 1024, "Invalid ephemeral fixture endpoint");
            let db = Store::open(&path.join("melly.sqlite3"))?;
            db.save_compatible_connection(CompatibleConnection {
                id: FIXTURE_PROVIDER.into(),
                name: "Local HTTP test fixture".into(),
                base_url: format!("http://127.0.0.1:{port}/v1"),
                models: vec![ModelInfo {
                    id: FIXTURE_MODEL.into(),
                    name: FIXTURE_MODEL.into(),
                    context_window: Some(8192),
                    default_context_window: None,
                }],
                text_tool_calls: false,
            })?;
            let mut settings = db.settings()?;
            settings.default_model = FIXTURE_MODEL.into();
            settings.default_provider = FIXTURE_PROVIDER.into();
            db.save_settings(&settings)?;
        }
        "resume" => {
            ensure!(
                marker.symlink_metadata()?.is_file() && fs::read_to_string(marker)? == token,
                "This is not the profile from the first launch"
            );
            ensure!(
                path.join("melly.sqlite3").symlink_metadata()?.is_file(),
                "Missing regular smoke database"
            );
        }
        _ => anyhow::bail!("Unknown native smoke phase"),
    }
    Ok(path)
}

pub fn run(app: &tauri::AppHandle) -> Result<()> {
    let window = app
        .get_webview_window("main")
        .context("Missing Melly window")?;
    let owner = app.clone();
    let handle = app.clone();
    let phase = std::env::var("MELLY_SMOKE_PHASE")?;
    if phase == "first" {
        let root = app
            .state::<crate::AppState>()
            .profile_dir
            .join("fixture-inputs");
        fs::create_dir(&root)?;
        let mut paths = Vec::new();
        macro_rules! fixture {
            ($name:literal) => {{
                let path = root.join($name);
                fs::write(
                    &path,
                    include_bytes!(concat!("../../tests/fixtures/intro-physics/", $name)),
                )?;
                paths.push(path);
            }};
        }
        fixture!("Syllabus.md");
        fixture!("Lecture-slides.pdf");
        fixture!("Lecture-notes.md");
        fixture!("Practice-set.txt");
        fixture!("Answer-key.txt");
        window.listen("course-smoke-drop", move |_| {
            let state = owner.state::<crate::AppState>();
            let ticket = state.file_drop.lock().unwrap().issue(&paths);
            let _ = owner.emit("file-drop", ticket);
        });
    }
    #[cfg(target_os = "macos")]
    let capture = window.clone();
    window.once("melly-smoke-finished", move |event| {
        #[cfg(target_os = "macos")]
        if std::env::var_os("MELLY_SMOKE_WANT_SNAPSHOT").is_some() {
            let path = handle
                .state::<crate::AppState>()
                .profile_dir
                .join("library.png");
            let payload = event.payload().to_owned();
            let owner = handle.clone();
            if capture
                .with_webview(move |view| {
                    snapshot::write(view.inner().cast(), path, move || {
                        println!("MELLY_SMOKE {}", payload);
                        owner.exit(0);
                    })
                })
                .is_ok()
            {
                return;
            }
        }
        println!("MELLY_SMOKE {}", event.payload());
        handle.exit(0);
    });
    window.eval(format!(
        "window.__MELLY_SMOKE_PHASE__={};\n{}",
        serde_json::to_string(&phase)?,
        include_str!("../../tests/native/course-smoke.js")
    ))?;
    Ok(())
}

#[cfg(target_os = "macos")]
#[allow(deprecated, unexpected_cfgs)]
mod snapshot {
    use cocoa::base::{id, nil};
    use objc::{class, msg_send, sel, sel_impl};
    use std::path::PathBuf;

    pub fn write(webview: id, path: PathBuf, finished: impl Fn() + 'static) {
        // WKWebView snapshots its own layer and never captures surrounding windows.
        unsafe {
            let save = block::ConcreteBlock::new(move |image: id, error: id| {
                if error == nil && image != nil {
                    let tiff: id = msg_send![image, TIFFRepresentation];
                    let bitmap: id = msg_send![class!(NSBitmapImageRep), imageRepWithData:tiff];
                    let properties: id = msg_send![class!(NSDictionary), dictionary];
                    let png: id =
                        msg_send![bitmap, representationUsingType:4usize properties:properties];
                    let length: usize = msg_send![png, length];
                    let bytes: *const u8 = msg_send![png, bytes];
                    if !bytes.is_null() && (1..=32_000_000).contains(&length) {
                        let _ = std::fs::write(&path, std::slice::from_raw_parts(bytes, length));
                    }
                }
                finished();
            })
            .copy();
            let _: () =
                msg_send![webview, takeSnapshotWithConfiguration:nil completionHandler:&*save];
        }
    }
}
