//! Native ownership of installed Wikipedia archives, user-initiated transfers and progress events.
use crate::Reply;
use melly_core::wiki::{
    self as archives, CatalogEntry, CatalogPage, WikiArticle, WikiHit, WikiLibrary, WikiPack,
    WikiProgress,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, State};
use tokio_util::sync::CancellationToken;

struct Job {
    token: CancellationToken,
    progress: WikiProgress,
    last_emit: Instant,
}

type ExampleTitles = Arc<tokio::sync::OnceCell<Vec<String>>>;

#[derive(Clone)]
pub struct WikiState {
    pub library: Arc<WikiLibrary>,
    catalog: Arc<Mutex<HashMap<String, CatalogEntry>>>,
    examples: Arc<Mutex<HashMap<String, ExampleTitles>>>,
    jobs: Arc<Mutex<HashMap<String, Job>>>,
}

impl WikiState {
    pub fn new(root: PathBuf) -> Self {
        Self {
            library: Arc::new(WikiLibrary::new(root)),
            catalog: Default::default(),
            examples: Default::default(),
            jobs: Default::default(),
        }
    }
    pub fn references(
        &self,
        query: &str,
        pack_id: Option<&str>,
        limit: usize,
    ) -> anyhow::Result<Vec<archives::WikiReference>> {
        self.library.references(query, pack_id, limit)
    }
    fn remember_editions(&self, entries: &[CatalogEntry]) -> Reply<()> {
        let mut cache = self
            .catalog
            .lock()
            .map_err(|_| "Pack catalog unavailable")?;
        if cache.len() > 500 {
            cache.clear();
        }
        for entry in entries {
            cache.insert(entry.id.clone(), entry.clone());
        }
        Ok(())
    }
    async fn edition(&self, id: &str) -> Reply<CatalogEntry> {
        let cached = self
            .catalog
            .lock()
            .map_err(|_| "Pack catalog unavailable")?
            .get(id)
            .cloned();
        match cached {
            Some(entry) => Ok(entry),
            None => archives::catalog_entry(id).await.map_err(|e| e.to_string()),
        }
    }
    fn start(&self, id: &str, app: &tauri::AppHandle) -> Reply<Task> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "Pack operations unavailable")?;
        if jobs.contains_key(id) {
            return Err("This pack operation is already running".into());
        }
        if jobs.len() >= 2 {
            return Err("Wait for a pack operation to finish".into());
        }
        let token = CancellationToken::new();
        let progress = WikiProgress {
            title: None,
            id: id.into(),
            phase: "starting".into(),
            completed: 0,
            total: 0,
        };
        jobs.insert(
            id.into(),
            Job {
                token: token.clone(),
                progress: progress.clone(),
                last_emit: Instant::now(),
            },
        );
        let _ = app.emit("wiki-progress", progress);
        Ok(Task {
            id: id.into(),
            token,
            jobs: self.jobs.clone(),
            app: app.clone(),
        })
    }
}
struct Task {
    id: String,
    token: CancellationToken,
    jobs: Arc<Mutex<HashMap<String, Job>>>,
    app: tauri::AppHandle,
}
impl Task {
    fn reporter(&self) -> Arc<archives::ProgressCallback> {
        let jobs = self.jobs.clone();
        let id = self.id.clone();
        let app = self.app.clone();
        Arc::new(move |phase, completed, total| {
            let Ok(mut jobs) = jobs.lock() else { return };
            let Some(job) = jobs.get_mut(&id) else { return };
            let emit = job.progress.phase != phase
                || job.last_emit.elapsed() >= Duration::from_millis(200)
                || completed == total;
            job.progress = WikiProgress {
                title: None,
                id: id.clone(),
                phase: phase.into(),
                completed,
                total,
            };
            if emit {
                job.last_emit = Instant::now();
                let _ = app.emit("wiki-progress", &job.progress);
            }
        })
    }
}
impl Drop for Task {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(&self.id);
        }
        let _ = self.app.emit(
            "wiki-progress",
            WikiProgress {
                title: None,
                id: self.id.clone(),
                phase: "finished".into(),
                completed: 0,
                total: 0,
            },
        );
    }
}
async fn blocking<T: Send + 'static>(
    op: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> Reply<T> {
    tokio::task::spawn_blocking(op)
        .await
        .map_err(|_| "Could not complete the archive operation".to_owned())?
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn wiki_packs(s: State<'_, WikiState>) -> Reply<Vec<WikiPack>> {
    let lib = s.library.clone();
    blocking(move || lib.packs()).await
}
#[tauri::command]
pub async fn wiki_progress(s: State<'_, WikiState>) -> Reply<Vec<WikiProgress>> {
    let library = s.library.clone();
    let paused = blocking(move || library.paused_downloads()).await?;
    let jobs = s.jobs.lock().map_err(|_| "Pack operations unavailable")?;
    let mut combined: Vec<_> = jobs.values().map(|j| j.progress.clone()).collect();
    combined.extend(paused.into_iter().filter(|j| !jobs.contains_key(&j.id)));
    Ok(combined)
}
#[tauri::command]
pub async fn wiki_discard_download(s: State<'_, WikiState>, id: String) -> Reply<()> {
    let library = s.library.clone();
    blocking(move || library.discard_download(&id)).await
}
#[tauri::command]
pub async fn wiki_catalog(
    s: State<'_, WikiState>,
    query: String,
    language: Option<String>,
    start: Option<u32>,
    complete: Option<bool>,
) -> Reply<CatalogPage> {
    let page = archives::search_catalog_scope(
        &query,
        language.as_deref().unwrap_or_default(),
        start.unwrap_or_default(),
        complete.unwrap_or_default(),
    )
    .await
    .map_err(|e| e.to_string())?;
    s.remember_editions(&page.entries)?;
    Ok(page)
}
#[tauri::command]
pub async fn wiki_subject_catalog(s: State<'_, WikiState>) -> Reply<Vec<CatalogEntry>> {
    let editions = archives::subject_catalog()
        .await
        .map_err(|e| e.to_string())?;
    s.remember_editions(&editions)?;
    Ok(editions)
}
#[tauri::command]
pub async fn wiki_pack_examples(s: State<'_, WikiState>, id: String) -> Reply<Vec<String>> {
    let entry = s.edition(&id).await?;
    let slot = {
        let mut cache = s.examples.lock().map_err(|_| "Pack preview unavailable")?;
        if cache.len() >= 128 && !cache.contains_key(&id) {
            cache.clear();
        }
        cache.entry(id.clone()).or_default().clone()
    };
    let titles = slot
        .get_or_try_init(|| archives::pack_examples(&entry))
        .await
        .cloned()
        .map_err(|e| e.to_string())?;
    if titles.is_empty() {
        let mut cache = s.examples.lock().map_err(|_| "Pack preview unavailable")?;
        if cache
            .get(&id)
            .is_some_and(|current| Arc::ptr_eq(current, &slot))
        {
            cache.remove(&id);
        }
    }
    Ok(titles)
}
#[tauri::command]
pub async fn wiki_catalog_languages() -> Reply<Vec<String>> {
    archives::catalog_languages()
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn wiki_catalog_editions(
    s: State<'_, WikiState>,
    collection: String,
    language: String,
) -> Reply<Vec<CatalogEntry>> {
    let entries = archives::catalog_editions(&collection, &language)
        .await
        .map_err(|e| e.to_string())?;
    s.remember_editions(&entries)?;
    Ok(entries)
}
#[tauri::command]
pub async fn wiki_download(
    app: tauri::AppHandle,
    s: State<'_, WikiState>,
    id: String,
) -> Reply<WikiPack> {
    let task = s.start(&id, &app)?;
    let entry = tokio::select! {
        _=task.token.cancelled() => return Err("Pack operation cancelled".into()),
        result=s.edition(&id) => result?,
    };
    archives::download(
        s.library.clone(),
        entry,
        task.token.clone(),
        task.reporter(),
    )
    .await
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn wiki_cancel(s: State<'_, WikiState>, id: String) -> Reply<()> {
    if let Some(job) = s
        .jobs
        .lock()
        .map_err(|_| "Pack operations unavailable")?
        .get(&id)
    {
        job.token.cancel();
    }
    Ok(())
}
#[tauri::command]
pub async fn wiki_find_articles(query: String) -> Reply<Vec<archives::ArticleMatch>> {
    archives::find_articles(&query)
        .await
        .map_err(|err| err.to_string())
}
#[tauri::command]
pub async fn wiki_save_articles(
    app: tauri::AppHandle,
    s: State<'_, WikiState>,
    name: String,
    ids: Vec<u64>,
    job_id: String,
) -> Reply<WikiPack> {
    let id = uuid::Uuid::parse_str(&job_id).map_err(|_| "Invalid selection identity")?;
    if id.to_string() != job_id {
        return Err("Invalid selection identity".into());
    }
    let task = s.start(&job_id, &app)?;
    archives::save_articles(
        s.library.clone(),
        id,
        name,
        ids,
        task.token.clone(),
        task.reporter(),
    )
    .await
    .map_err(|err| err.to_string())
}
#[tauri::command]
pub async fn wiki_import(
    app: tauri::AppHandle,
    s: State<'_, WikiState>,
) -> Reply<Option<WikiPack>> {
    let Some(path) = crate::attachments::pick_path(&app, false).await? else {
        return Ok(None);
    };
    let task = s.start("import", &app)?;
    let library = s.library.clone();
    let token = task.token.clone();
    let progress = task.reporter();
    blocking(move || library.import(&path, &token, &*progress).map(Some)).await
}
#[tauri::command]
pub async fn wiki_remove(s: State<'_, WikiState>, pack_id: String) -> Reply<()> {
    let library = s.library.clone();
    blocking(move || library.remove(&pack_id)).await
}
#[tauri::command]
pub async fn wiki_browse(
    s: State<'_, WikiState>,
    pack_id: String,
    after: Option<archives::TitleCursor>,
) -> Reply<archives::TitlePage> {
    let library = s.library.clone();
    blocking(move || library.browse(&pack_id, after.as_ref(), 32)).await
}
#[tauri::command]
pub async fn wiki_search(
    s: State<'_, WikiState>,
    query: String,
    pack_id: Option<String>,
    limit: Option<usize>,
) -> Reply<Vec<WikiHit>> {
    let library = s.library.clone();
    blocking(move || library.search(&query, pack_id.as_deref(), limit.unwrap_or(18))).await
}
#[tauri::command]
pub async fn wiki_article(
    s: State<'_, WikiState>,
    pack_id: String,
    path: String,
) -> Reply<WikiArticle> {
    let library = s.library.clone();
    blocking(move || library.article(&pack_id, &path)).await
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CitedFigure {
    image: archives::WikiImage,
    original_url: Option<String>,
}
#[tauri::command]
pub async fn wiki_figure(
    s: State<'_, WikiState>,
    pack_id: String,
    path: String,
    section: String,
    number: usize,
) -> Reply<CitedFigure> {
    if !(1..=12).contains(&number) {
        return Err("Invalid archive figure number".into());
    }
    let library = s.library.clone();
    blocking(move || {
        let article = library.article(&pack_id, &path)?;
        let image = article
            .sections
            .into_iter()
            .find(|item| item.id == section)
            .and_then(|item| item.images.into_iter().nth(number - 1))
            .ok_or_else(|| anyhow::anyhow!("This figure is unavailable in the cited edition"))?;
        Ok(CitedFigure {
            image,
            original_url: article.original_url,
        })
    })
    .await
}
#[tauri::command]
pub async fn wiki_image(s: State<'_, WikiState>, pack_id: String, path: String) -> Reply<String> {
    let library = s.library.clone();
    blocking(move || library.image(&pack_id, &path)).await
}

#[tauri::command]
pub async fn wiki_index(
    app: tauri::AppHandle,
    s: State<'_, WikiState>,
    pack_id: String,
) -> Reply<WikiPack> {
    let task = s.start(&pack_id, &app)?;
    let library = s.library.clone();
    let token = task.token.clone();
    let progress = task.reporter();
    blocking(move || library.index(&pack_id, &token, &*progress)).await
}
