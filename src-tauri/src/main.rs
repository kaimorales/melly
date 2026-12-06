#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod attachments;
mod chat_files;
mod cli;
mod coding_tests;
mod coding_tools;
mod compaction;
mod course_lectures;
mod course_lesson;
mod course_materials;
mod course_notes;
mod course_plan;
mod course_tutor;
mod course_workspace;
mod courses;
mod drafts;
mod file_edits;
mod file_history;
mod inline_secret;
mod knowledge;
mod learning_chat;
mod lecture;
mod library;
mod linked_projects;
mod login_state;
#[cfg(feature = "native-smoke")]
mod native_smoke;
mod ocr;
mod pdf;
mod portable;
mod project_files;
mod reader;
mod secure_input;
mod study;
mod usage;
mod wiki;
use melly_core::{
    auth,
    auth_namespace::AuthNamespaces,
    credentials::SecretStore,
    engine::{Engine, SEARCH_KEY_ID},
    models::*,
    providers,
    storage::Store,
};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};
use tokio_util::sync::CancellationToken;
struct AppState {
    engine: Arc<Engine>,
    file_edits: Mutex<file_edits::FileEdits>,
    coding_approvals: Mutex<coding_tools::Approvals>,
    project_operations: Arc<Mutex<()>>,
    lecture_capture: Arc<tokio::sync::Mutex<()>>,
    project_scans: Mutex<std::collections::HashMap<String, CancellationToken>>,
    login: Mutex<login_state::LoginState>,
    plan_namespaces: Mutex<AuthNamespaces>,
    muse_attachment: Mutex<attachments::DraftAttachment>,
    file_drop: Mutex<chat_files::PendingDrop>,
    pending_restore: Mutex<Option<(String, melly_core::portable::Backup)>>,
    profile_dir: std::path::PathBuf,
    started: std::time::Instant,
    startup_recorded: std::sync::atomic::AtomicBool,
    shutdown_requested: std::sync::atomic::AtomicBool,
    shutdown_complete: std::sync::atomic::AtomicBool,
}
type Reply<T> = Result<T, String>;
#[tauri::command]
async fn frontend_ready(_app: tauri::AppHandle, s: State<'_, AppState>) -> Reply<()> {
    if !s
        .startup_recorded
        .swap(true, std::sync::atomic::Ordering::Relaxed)
    {
        let elapsed = s.started.elapsed().as_millis();
        eprintln!(
            "Melly startup: {} ms from process entry to rendered UI",
            elapsed
        );
        let metric = serde_json::json!({"processToRenderedUiMs":elapsed,"debugBuild":cfg!(debug_assertions)});
        let _ = std::fs::write(
            s.profile_dir.join("startup-metric.json"),
            metric.to_string(),
        );
        #[cfg(feature = "native-smoke")]
        native_smoke::run(&_app).map_err(error)?;
    }
    Ok(())
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[tauri::command]
async fn bootstrap(s: State<'_, AppState>) -> Reply<Bootstrap> {
    let mut bootstrap = s.engine.bootstrap().map_err(error)?;
    update_plan_status(&s, &mut bootstrap.providers);
    Ok(bootstrap)
}
#[tauri::command]
async fn course_bootstrap(s: State<'_, AppState>) -> Reply<CourseBootstrap> {
    let mut metadata = s.engine.course_bootstrap().map_err(error)?;
    update_plan_status(&s, &mut metadata.providers);
    Ok(metadata)
}
fn update_plan_status(s: &AppState, providers: &mut [ProviderView]) {
    let login = s.login.lock().unwrap();
    if let Some(provider) = providers.iter_mut().find(|p| p.spec.id == "chatgpt") {
        if login.is_pending() {
            provider.status = "Sign-in pending".into();
        } else if let Some(reason) = s.plan_namespaces.lock().unwrap().startup_error() {
            provider.configured = false;
            provider.status = reason.into();
        }
    }
}
#[tauri::command]
async fn create_chat(
    s: State<'_, AppState>,
    folder_id: Option<String>,
    preferred_id: Option<String>,
) -> Reply<Chat> {
    s.engine
        .store
        .lock()
        .unwrap()
        .open_new_chat(folder_id.as_deref(), preferred_id.as_deref())
        .map_err(error)
}
#[tauri::command]
async fn chat(s: State<'_, AppState>, chat_id: String) -> Reply<Chat> {
    s.engine.store.lock().unwrap().chat(&chat_id).map_err(error)
}
#[tauri::command]
async fn rename_chat(s: State<'_, AppState>, chat_id: String, title: String) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .rename_chat(&chat_id, &title)
        .map_err(error)
}
#[tauri::command]
async fn delete_chat(s: State<'_, AppState>, chat_id: String) -> Reply<()> {
    s.engine.delete_chat(&chat_id).map_err(error)
}
#[tauri::command]
async fn branch_chat(
    s: State<'_, AppState>,
    chat_id: String,
    message_id: String,
    include_message: bool,
) -> Reply<Chat> {
    s.engine
        .branch_chat(&chat_id, &message_id, include_message)
        .map_err(error)
}
#[tauri::command]
async fn move_chat(
    s: State<'_, AppState>,
    chat_id: String,
    folder_id: Option<String>,
) -> Reply<()> {
    s.engine
        .move_chat(&chat_id, folder_id.as_deref())
        .map_err(error)?;
    s.file_edits.lock().unwrap().revoke_chat(&chat_id);
    Ok(())
}
#[tauri::command]
async fn create_folder(s: State<'_, AppState>, title: String) -> Reply<Folder> {
    s.engine
        .store
        .lock()
        .unwrap()
        .create_project(&title)
        .map_err(error)
}
#[tauri::command]
async fn rename_folder(s: State<'_, AppState>, folder_id: String, title: String) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .rename_folder(&folder_id, &title)
        .map_err(error)
}
#[tauri::command]
async fn messages(
    s: State<'_, AppState>,
    chat_id: String,
    before: Option<i64>,
) -> Reply<Vec<Message>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .messages(&chat_id, before)
        .map_err(error)
}
#[tauri::command]
async fn search_chats(s: State<'_, AppState>, query: String) -> Reply<Vec<Chat>> {
    s.engine
        .store
        .lock()
        .unwrap()
        .search_chats(&query)
        .map_err(error)
}
#[tauri::command]
async fn save_settings(s: State<'_, AppState>, settings: Settings) -> Reply<()> {
    if providers::compatible::is_custom(&settings.default_provider) {
        s.engine
            .model_connection(&settings.default_provider, &settings.default_model)
            .map_err(error)?;
    } else if !settings.default_provider.is_empty()
        && !providers::catalog()
            .iter()
            .any(|p| p.id == settings.default_provider && p.disabled_reason.is_none())
    {
        return Err("Choose an available default provider".into());
    }
    s.engine
        .store
        .lock()
        .unwrap()
        .save_settings(&settings)
        .map_err(error)
}
#[tauri::command]
async fn save_connection(s: State<'_, AppState>, connection: Connection) -> Reply<()> {
    if providers::compatible::is_custom(&connection.provider_id) {
        return Err("Edit the named connection in Settings".into());
    }
    providers::validate_connection(&connection).map_err(error)?;
    s.engine
        .store
        .lock()
        .unwrap()
        .save_connection(&connection)
        .map_err(error)
}
#[tauri::command]
async fn save_compatible_connection(
    s: State<'_, AppState>,
    id: Option<String>,
    name: String,
    base_url: String,
    models: Vec<ModelInfo>,
    text_tool_calls: Option<bool>,
) -> Reply<String> {
    let id = id.unwrap_or_else(|| format!("compatible:{}", uuid::Uuid::new_v4()));
    let store = s.engine.store.lock().unwrap();
    let text_tool_calls = text_tool_calls.unwrap_or(
        store
            .compatible_connection(&id)
            .map_err(error)?
            .is_some_and(|c| c.text_tool_calls),
    );
    store
        .save_compatible_connection(providers::compatible::CompatibleConnection {
            id: id.clone(),
            name,
            base_url,
            models,
            text_tool_calls,
        })
        .map_err(error)?;
    Ok(id)
}

#[tauri::command]
async fn set_chat_context_limit(
    s: State<'_, AppState>,
    chat_id: String,
    limit: Option<melly_core::context::ContextLimit>,
) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .set_chat_context_limit(&chat_id, limit)
        .map_err(error)
}

#[tauri::command]
async fn save_chat_model(
    s: State<'_, AppState>,
    chat_id: String,
    provider_id: String,
    model_id: String,
) -> Reply<()> {
    s.engine
        .model_connection(&provider_id, &model_id)
        .map_err(error)?;
    s.engine
        .store
        .lock()
        .unwrap()
        .save_chat_model(
            &chat_id,
            &ChatModel {
                provider_id,
                model_id,
            },
        )
        .map_err(error)
}

#[tauri::command]
async fn has_compatible_key(s: State<'_, AppState>, provider_id: String) -> Reply<bool> {
    if !providers::compatible::is_custom(&provider_id) {
        return Err("Choose a compatible connection".into());
    }
    let connection = s.engine.connection(&provider_id).map_err(error)?;
    s.engine
        .vault
        .contains(&providers::credential_id(&connection))
        .map_err(error)
}

#[tauri::command]
async fn enter_compatible_key(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    provider_id: String,
) -> Reply<bool> {
    if !providers::compatible::is_custom(&provider_id) {
        return Err("Choose a custom connection".into());
    }
    let saved = s
        .engine
        .store
        .lock()
        .unwrap()
        .compatible_connection(&provider_id)
        .map_err(error)?
        .ok_or("Unknown custom connection")?;
    let credential = providers::credential_id(&saved.connection());
    let Some(key) = secure_input::prompt_secret(app, format!("{} API", saved.name)).await? else {
        return Ok(false);
    };
    s.engine.vault.set(&credential, &key).map_err(error)?;
    Ok(true)
}
#[cfg(target_os = "macos")]
#[tauri::command]
async fn open_provider_key_field(
    window: tauri::WebviewWindow,
    generation: u64,
    provider_id: String,
    rect: inline_secret::FieldRect,
    theme: String,
    configured: bool,
) -> Reply<()> {
    if generation == 0 || !matches!(theme.as_str(), "light" | "dark") {
        return Err("Invalid API key field".into());
    }
    let provider = providers::catalog()
        .into_iter()
        .find(|provider| provider.id == provider_id)
        .ok_or("Unknown provider")?;
    if matches!(provider.id.as_str(), "mock" | "chatgpt" | "ollama-local")
        || provider.disabled_reason.is_some()
    {
        return Err("This connection does not accept an API key".into());
    }
    inline_secret::open(window, generation, provider_id, rect, theme, configured).await
}
#[cfg(target_os = "macos")]
#[tauri::command]
async fn update_provider_key_field(
    window: tauri::WebviewWindow,
    generation: u64,
    rect: inline_secret::FieldRect,
    theme: String,
) -> Reply<()> {
    if !matches!(theme.as_str(), "light" | "dark") {
        return Err("Invalid appearance".into());
    }
    inline_secret::update(window, generation, rect, theme).await
}
#[cfg(target_os = "macos")]
#[tauri::command]
async fn focus_provider_key_field(window: tauri::WebviewWindow, generation: u64) -> Reply<()> {
    inline_secret::focus(window, generation).await
}
#[cfg(target_os = "macos")]
#[tauri::command]
async fn save_provider_key_field(
    window: tauri::WebviewWindow,
    s: State<'_, AppState>,
    generation: u64,
    provider_id: String,
) -> Reply<bool> {
    let connection = s.engine.connection(&provider_id).map_err(error)?;
    providers::validate_connection(&connection).map_err(error)?;
    let credential_id = providers::credential_id(&connection);
    inline_secret::save(
        window,
        generation,
        provider_id,
        credential_id,
        s.engine.vault.clone(),
    )
    .await
}
#[cfg(target_os = "macos")]
#[tauri::command]
async fn close_provider_key_field(window: tauri::WebviewWindow, generation: u64) -> Reply<()> {
    inline_secret::close(window, generation).await
}
#[tauri::command]
async fn remove_provider_key(s: State<'_, AppState>, provider_id: String) -> Reply<()> {
    let c = s.engine.connection(&provider_id).map_err(error)?;
    s.engine
        .vault
        .delete(&providers::credential_id(&c))
        .map_err(error)
}
#[tauri::command]
async fn enter_search_key(app: tauri::AppHandle, s: State<'_, AppState>) -> Reply<bool> {
    if let Some(key) =
        secure_input::prompt_secret(app, "Tavily search · separate billing".into()).await?
    {
        s.engine.vault.set(SEARCH_KEY_ID, &key).map_err(error)?;
        Ok(true)
    } else {
        Ok(false)
    }
}
#[tauri::command]
async fn remove_search_key(s: State<'_, AppState>) -> Reply<()> {
    s.engine.vault.delete(SEARCH_KEY_ID).map_err(error)
}
#[tauri::command]
async fn connect_chatgpt(app: tauri::AppHandle, s: State<'_, AppState>) -> Reply<()> {
    let (generation, cancel, attempt) = {
        let mut login = s.login.lock().unwrap();
        if s.shutdown_requested
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err("Melly is closing".into());
        }
        let (generation, cancel) = login.begin()?;
        let attempt = match s.plan_namespaces.lock().unwrap().begin() {
            Ok(attempt) => attempt,
            Err(error) => {
                cancel.cancel();
                return Err(error.to_string());
            }
        };
        (generation, cancel, attempt)
    };
    let failure = Arc::new(Mutex::new(None::<String>));
    let callback_failure = failure.clone();
    let callback_cancel = cancel.clone();
    let on_url = Arc::new(move |url: String| {
        if let Err(reason) = login_state::open_authorization(&url, &callback_cancel, |url| {
            open::that(url).map_err(|_| ())
        }) {
            *callback_failure.lock().unwrap() = Some(reason.into());
        }
    });
    tauri::async_runtime::spawn(async move {
        if !login_state::publish_if_current(&app.state::<AppState>().login, generation, || {
            let _ = app.emit(
                "connection-update",
                serde_json::json!({"status":"signing-in","message":"Finish ChatGPT sign-in and plan authorization in your browser"}),
            );
        }) {
            return;
        }
        let result = attempt.sign_in(on_url, cancel.clone()).await;
        cancel.cancel();
        let result = if let Some(reason) = failure.lock().unwrap().take() {
            Err(anyhow::anyhow!(reason))
        } else {
            result
        };
        let state = app.state::<AppState>();
        login_state::publish_if_current(&state.login, generation, || {
            let result = result.and_then(|authorized| {
                let vault = state.plan_namespaces.lock().unwrap().activate(authorized)?;
                state.engine.select_plan_vault(vault);
                Ok(())
            });
            let status = match result {
                Ok(()) => {
                    serde_json::json!({"status":"connected","message":"ChatGPT plan authorized. Live chat can now be tested."})
                }
                Err(error) => serde_json::json!({"status":"error","message":error.to_string()}),
            };
            let _ = app.emit("connection-update", status);
        });
    });
    Ok(())
}
#[tauri::command]
async fn disconnect_chatgpt(s: State<'_, AppState>) -> Reply<()> {
    let mut login = s.login.lock().unwrap();
    if s.shutdown_requested
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err("Melly is closing".into());
    }
    login.cancel();
    let mut namespaces = s.plan_namespaces.lock().unwrap();
    let result = namespaces.detach();
    // Detach in this process even if public metadata could not be persisted.
    // Old protected credentials are never opened or deleted by this command.
    s.engine.select_plan_vault(namespaces.selected_vault());
    result.map_err(error)
}
#[tauri::command]
async fn disconnect_local(s: State<'_, AppState>) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .clear_connection("ollama-local")
        .map_err(error)
}
#[tauri::command]
async fn models(s: State<'_, AppState>, provider_id: String) -> Reply<Vec<ModelInfo>> {
    let c = s.engine.connection(&provider_id).map_err(error)?;
    let key = s.engine.credential(&c).await.map_err(error)?;
    let models = providers::list_models(&c, key.as_deref(), CancellationToken::new())
        .await
        .map_err(error)?;
    let store = s.engine.store.lock().unwrap();
    for model in &models {
        if let Some(capacity) = model.context_window {
            let mut connection = c.clone();
            connection.model_id = model.id.clone();
            store
                .save_model_limit(&connection, capacity)
                .map_err(error)?;
        }
    }
    Ok(models)
}
#[tauri::command]
async fn start_chat(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    input: SendInput,
    attachment_id: Option<String>,
    attachment_ids: Option<Vec<String>>,
    draft_key: Option<String>,
    learning: Option<melly_core::learning::LearningScope>,
) -> Reply<Message> {
    let mut draft = s.muse_attachment.lock().unwrap();
    let attachment = attachment_id
        .as_deref()
        .map(|id| draft.get(id))
        .transpose()?;
    let auto_edit = s.file_edits.lock().unwrap().grant(&input.chat_id);
    let coding = if input.folder_context {
        file_edits::workspace_for_chat(&s.engine.store.lock().unwrap(), &input.chat_id)?.map(
            |workspace| {
                Arc::new(coding_tools::ProjectTools {
                    app: app.clone(),
                    workspace,
                    grant: auto_edit.clone(),
                    reads: Mutex::new(Default::default()),
                }) as Arc<dyn melly_core::coding::CodingTools>
            },
        )
    } else {
        None
    };
    let sent_content = input.content.clone();
    let consume = !input.retry;
    let result = s
        .engine
        .start_with_learning(
            input,
            attachment,
            &attachment_ids.unwrap_or_default(),
            Arc::new(move |update| {
                if update.kind == "done"
                    && let Some(grant) = &auto_edit
                {
                    file_edits::finish(app.clone(), update, grant.clone());
                } else {
                    let _ = app.emit("chat-stream", update);
                }
            }),
            coding,
            learning.unwrap_or_default(),
        )
        .map_err(error)?;
    if let Some(id) = attachment_id {
        draft.remove(&id);
    }
    if consume && let Some(key) = draft_key {
        // Admission succeeded. A newer draft with different text remains intact.
        let store = s.engine.store.lock().unwrap();
        let _ = store.consume_composer_draft(&key, &sent_content);
        let _ = store.consume_composer_draft(&result.chat_id, &sent_content);
    }
    Ok(result)
}
#[tauri::command]
async fn stop_chat(s: State<'_, AppState>, chat_id: String) -> Reply<()> {
    s.engine.stop(&chat_id);
    Ok(())
}
#[tauri::command]
async fn demo_seed(s: State<'_, AppState>) -> Reply<Bootstrap> {
    s.engine.store.lock().unwrap().seed_demo().map_err(error)?;
    s.engine.bootstrap().map_err(error)
}
#[tauri::command]
async fn open_source(source: Source) -> Reply<()> {
    if source.kind != "web" {
        return Err("Open chat sources inside Melly".into());
    }
    let u = providers::public_url(source.url.as_deref().ok_or("Source URL is missing")?)
        .map_err(error)?;
    open::that(u.as_str()).map_err(|_| "Could not open the source in your browser".into())
}
fn main() {
    if let Some(code) = cli::run() {
        std::process::exit(code);
    }
    let started = std::time::Instant::now();
    let builder = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(
            course_lectures::SCHEME,
            course_lectures::serve_media,
        )
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(move |app| {
            #[cfg(feature = "native-smoke")]
            let dir = native_smoke::profile(app)?;
            #[cfg(not(feature = "native-smoke"))]
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
            }
            let store = Arc::new(Mutex::new(Store::open(&dir.join("melly.sqlite3"))?));
            let wiki = wiki::WikiState::new(dir.join("wikipedia"));
            app.manage(wiki.clone());
            #[cfg(not(feature = "native-smoke"))]
            let vault: Arc<dyn SecretStore> =
                Arc::new(melly_core::credentials::KeychainStore::new());
            #[cfg(feature = "native-smoke")]
            let vault: Arc<dyn SecretStore> =
                Arc::new(melly_core::credentials::MemorySecrets::default());
            let lookup = learning_chat::LocalLearning {
                store: store.clone(),
                wiki,
            };
            let engine =
                Arc::new(Engine::new(store, vault.clone()).with_learning(Arc::new(lookup)));
            let namespaces = AuthNamespaces::open(vault, dir.join("chatgpt-namespaces.json"))?;
            engine.select_plan_vault(namespaces.selected_vault());
            app.manage(AppState {
                engine,
                project_operations: Arc::new(Mutex::new(())),
                lecture_capture: Arc::default(),
                project_scans: Mutex::new(std::collections::HashMap::new()),
                login: Mutex::new(login_state::LoginState::default()),
                plan_namespaces: Mutex::new(namespaces),
                file_edits: Mutex::new(file_edits::FileEdits::default()),
                coding_approvals: Mutex::new(coding_tools::Approvals::default()),
                muse_attachment: Mutex::new(attachments::DraftAttachment::default()),
                file_drop: Mutex::new(chat_files::PendingDrop::default()),
                pending_restore: Mutex::new(None),
                profile_dir: dir,
                started,
                startup_recorded: std::sync::atomic::AtomicBool::new(false),
                shutdown_requested: std::sync::atomic::AtomicBool::new(false),
                shutdown_complete: std::sync::atomic::AtomicBool::new(false),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(event) = event {
                chat_files::handle_drop(window, event);
            }
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                window.state::<AppState>().engine.stop_all();
            }
        })
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                wiki::wiki_packs,
                wiki::wiki_catalog,
                wiki::wiki_subject_catalog,
                wiki::wiki_pack_examples,
                wiki::wiki_catalog_languages,
                wiki::wiki_catalog_editions,
                wiki::wiki_download,
                wiki::wiki_cancel,
                wiki::wiki_import,
                wiki::wiki_find_articles,
                wiki::wiki_save_articles,
                wiki::wiki_remove,
                wiki::wiki_browse,
                wiki::wiki_search,
                wiki::wiki_article,
                wiki::wiki_figure,
                wiki::wiki_image,
                wiki::wiki_progress,
                wiki::wiki_index,
                wiki::wiki_discard_download,
                knowledge::knowledge_map,
                knowledge::knowledge_detail,
                knowledge::knowledge_evidence,
                knowledge::knowledge_encounter,
                knowledge::knowledge_record,
                knowledge::knowledge_update,
                knowledge::knowledge_connect,
                knowledge::knowledge_disconnect,
                knowledge::knowledge_goal,
                knowledge::knowledge_set_goal,
                study::study_notes,
                study::study_annotations,
                study::study_export_markdown,
                study::study_note,
                study::study_save_note,
                study::study_delete_note,
                study::study_suggestions,
                study::study_link,
                study::study_unlink,
                study::study_backlinks,
                study::study_due,
                study::study_review,
                study::study_history,
                study::study_attempt_draft,
                study::study_practice_material,
                study::study_save_draft,
                library::library_find_files,
                library::library_recent,
                library::library_remember,
                portable::export_data,
                portable::prepare_restore,
                portable::finish_restore,
                usage::context_preview,
                usage::provider_usage,
                usage::account_usage,
                usage::save_usage_rates,
                coding_tools::confirm_coding_action,
                coding_tools::coding_activity,
                compaction::context_summary,
                compaction::compact_context,
                compaction::clear_context_summary,
                drafts::composer_draft,
                drafts::save_composer_draft,
                file_history::file_changes,
                file_history::undo_file_changes,
                file_edits::file_edit_mode,
                file_edits::set_file_edit_mode,
                file_edits::applied_file_edit,
                file_edits::review_file_edit,
                file_edits::apply_file_edit,
                chat_files::pick_chat_files,
                chat_files::copy_message_files,
                chat_files::accept_file_drop,
                chat_files::discard_chat_file,
                linked_projects::project_link,
                linked_projects::link_project_directory,
                linked_projects::refresh_linked_project,
                linked_projects::unlink_project,
                linked_projects::cancel_project_scan,
                project_files::set_project_context,
                project_files::archived_projects,
                project_files::archive_project,
                project_files::delete_project,
                project_files::file_source,
                reader::reader_file_page,
                reader::reader_find,
                reader::reader_chat,
                reader::reader_practice_draft,
                reader::set_reader_practice_draft,
                reader::reader_progress,
                reader::set_reader_progress,
                project_files::open_pdf_source,
                project_files::project_files,
                project_files::import_project_file,
                lecture::lecture_capture_audio,
                lecture::lecture_save_text,
                project_files::remove_project_file,
                project_files::show_project_directory,
                project_files::open_project_file,
                course_lesson::course_progress,
                course_lesson::course_exam_agenda,
                course_plan::course_study_plan,
                course_plan::course_apply_plan,
                course_plan::course_undo_plan,
                course_lesson::course_lesson,
                course_lesson::course_lesson_action,
                course_notes::course_reader_notes,
                course_notes::course_reader_note,
                course_notes::course_save_reader_note,
                course_materials::course_materials,
                course_lectures::course_lecture,
                course_lectures::course_save_lecture_position,
                course_lectures::course_add_lecture_note,
                course_lectures::course_remove_lecture_note,
                course_lectures::course_attach_lecture_transcript,
                course_lectures::course_lecture_transcript,
                course_lectures::course_lecture_recall_sources,
                course_lectures::course_tutor_lecture_recall,
                course_materials::course_import_materials,
                course_materials::course_import_pending,
                course_materials::course_choose_materials,
                course_materials::course_material_role,
                course_materials::course_remove_material,
                course_materials::course_open_source,
                course_materials::course_open_original,
                course_materials::course_guidance,
                course_materials::course_outline,
                course_materials::course_set_outline,
                course_tutor::course_generate_lesson,
                course_tutor::course_grade_answer,
                course_tutor::course_flag_feedback,
                course_tutor::course_followup,
                course_tutor::course_ask_source,
                course_tutor::course_cancel_tutor,
                course_tutor::course_new_review,
                course_tutor::course_suggest_outline,
                course_tutor::course_plan_tutor,
                course_workspace::course_overview,
                course_workspace::course_chats,
                course_workspace::course_chat_detail,
                course_workspace::course_rename_chat,
                course_workspace::course_delete_chat,
                course_workspace::course_send_chat,
                course_workspace::course_quizzes,
                course_workspace::course_quiz_detail,
                course_workspace::course_quiz_save_draft,
                course_workspace::course_quiz_hint,
                course_workspace::course_generate_quiz,
                course_workspace::course_grade_quiz,
                courses::courses,
                courses::save_course,
                courses::open_course,
                frontend_ready,
                course_bootstrap,
                bootstrap,
                create_chat,
                rename_chat,
                delete_chat,
                branch_chat,
                move_chat,
                create_folder,
                rename_folder,
                messages,
                chat,
                search_chats,
                save_settings,
                save_connection,
                save_compatible_connection,
                save_chat_model,
                set_chat_context_limit,
                has_compatible_key,
                enter_compatible_key,
                open_provider_key_field,
                update_provider_key_field,
                focus_provider_key_field,
                save_provider_key_field,
                close_provider_key_field,
                remove_provider_key,
                enter_search_key,
                remove_search_key,
                connect_chatgpt,
                disconnect_chatgpt,
                attachments::pick_muse_attachment,
                attachments::remove_muse_attachment,
                disconnect_local,
                models,
                start_chat,
                stop_chat,
                demo_seed,
                open_source
            ];
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                if courses::allows_command(invoke.message.command()) {
                    dispatch(invoke)
                } else {
                    invoke
                        .resolver
                        .reject("This action is unavailable in the learning workspace.");
                    true
                }
            }
        });
    let app = builder
        .build(tauri::generate_context!())
        .expect("Melly could not start");
    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            let state = app.state::<AppState>();
            if state
                .shutdown_complete
                .load(std::sync::atomic::Ordering::Acquire)
            {
                return;
            }
            api.prevent_exit();
            if state
                .shutdown_requested
                .swap(true, std::sync::atomic::Ordering::AcqRel)
            {
                return; // Repeated Quit must not bypass the current drain.
            }
            auth::begin_shutdown();
            state.login.lock().unwrap().cancel();
            state.engine.stop_all();
            lecture::finish_for_quit();
            let capture = state.lecture_capture.clone();
            let engine = state.engine.clone();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let persist_chat = async {
                    for _ in 0..100 {
                        if engine.active_count() == 0 {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    }
                };
                // Stop can remove the chat before a detached rotating renewal
                // finishes. Its lifetime is tracked independently of the chat.
                let _ = tokio::join!(
                    persist_chat,
                    auth::drain_pending(auth::EXIT_DRAIN_TIMEOUT),
                    async { drop(capture.lock().await) }
                );
                app.state::<AppState>()
                    .shutdown_complete
                    .store(true, std::sync::atomic::Ordering::Release);
                app.exit(0);
            });
        }
    });
}
