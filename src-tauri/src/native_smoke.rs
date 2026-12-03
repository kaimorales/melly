//! Available only in the separate native smoke-test build.
use anyhow::{Context, Result, ensure};
use std::path::PathBuf;
use tauri::{Listener, Manager};

pub fn profile(app: &tauri::App) -> Result<PathBuf> {
    ensure!(
        app.config().identifier == "com.melly.desktop.smoke",
        "A smoke build requires its separate bundle identity"
    );
    let path = PathBuf::from(
        std::env::var_os("MELLY_SMOKE_PROFILE").context("Missing disposable profile")?,
    )
    .canonicalize()?;
    ensure!(
        path.parent() == Some(std::env::temp_dir().canonicalize()?.as_path())
            && path
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("melly-smoke-"))
            && path.read_dir()?.next().is_none(),
        "A smoke build requires an empty Melly temporary directory"
    );
    Ok(path)
}

pub fn run(app: &tauri::AppHandle) -> Result<()> {
    let window = app
        .get_webview_window("main")
        .context("Missing Melly window")?;
    let handle = app.clone();
    window.once("melly-smoke-finished", move |event| {
        println!("MELLY_SMOKE {}", event.payload());
        handle.exit(0);
    });
    window.eval(include_str!("../../tests/native/library-smoke.js"))?;
    Ok(())
}
