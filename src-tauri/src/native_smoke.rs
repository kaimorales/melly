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
                    });
                })
                .is_ok()
            {
                return;
            }
        }
        println!("MELLY_SMOKE {}", event.payload());
        handle.exit(0);
    });
    window.eval(include_str!("../../tests/native/library-smoke.js"))?;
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
