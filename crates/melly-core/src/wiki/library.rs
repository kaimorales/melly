use super::{Progress, WikiArticle, WikiHit, WikiPack, WikiReference, archive, index};
use anyhow::{Context, Result, ensure};
use md5::{Digest, Md5};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, RwLock},
};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zim::Zim;

pub struct WikiLibrary {
    root: PathBuf,
    installed: RwLock<()>,
    recovered: Mutex<bool>,
}

pub(super) struct Stage {
    temp: TempDir,
    _lease: File,
}
impl Stage {
    pub fn path(&self) -> &Path {
        self.temp.path()
    }
}
impl WikiLibrary {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            installed: RwLock::new(()),
            recovered: Mutex::new(false),
        }
    }
    pub(super) fn transfers_dir(&self) -> PathBuf {
        self.root.join(".transfers")
    }
    fn pack_path(&self, id: &str) -> Result<PathBuf> {
        let uuid = Uuid::parse_str(id).context("Invalid pack identity")?;
        ensure!(uuid.to_string() == id, "Invalid pack identity");
        Ok(self.root.join(id))
    }
    fn recover_stages(&self) -> Result<()> {
        let mut recovered = self
            .recovered
            .lock()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        if *recovered || !self.root.try_exists()? {
            return Ok(());
        }
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir()
                || !entry.file_name().to_string_lossy().starts_with(".staging-")
            {
                continue;
            }
            let path = entry.path();
            let lease = match File::open(path.join("stage.lock")) {
                Ok(lease) => lease,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            // A crashed process releases its file lock. Ongoing imports in other windows keep theirs.
            if lease.try_lock().is_ok()
                && let Err(e) = fs::remove_dir_all(path)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                return Err(e.into());
            }
        }
        *recovered = true;
        Ok(())
    }
    pub(super) fn stage(&self) -> Result<Stage> {
        fs::create_dir_all(&self.root)?;
        self.recover_stages()?;
        let temp = tempfile::Builder::new()
            .prefix(".staging-")
            .tempdir_in(&self.root)?;
        let guard = tempfile::NamedTempFile::new_in(&self.root)?;
        guard.as_file().lock()?;
        // Publish the marker after locking it, so a concurrent startup cannot collect this stage.
        let lease = guard.persist(temp.path().join("stage.lock"))?;
        Ok(Stage {
            temp,
            _lease: lease,
        })
    }
    pub fn packs(&self) -> Result<Vec<WikiPack>> {
        self.recover_stages()?;
        let _guard = self
            .installed
            .read()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        self.list()
    }
    fn list(&self) -> Result<Vec<WikiPack>> {
        if !self.root.try_exists()? {
            return Ok(Vec::new());
        }
        let mut packs = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if self.pack_path(&name).is_ok() {
                let mut pack: WikiPack = serde_json::from_reader(
                    File::open(entry.path().join("pack.json"))?.take(32 * 1024),
                )?;
                ensure!(pack.id == name, "Pack metadata is inconsistent");
                let (indexed, ready) = index::status(&entry.path().join("index.sqlite3"))?;
                pack.search_ready = ready;
                pack.indexed_articles = if ready { pack.articles } else { indexed };
                packs.push(pack);
            }
        }
        packs.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.id.cmp(&b.id)));
        Ok(packs)
    }
    pub fn import(
        &self,
        path: &Path,
        token: &CancellationToken,
        progress: Progress<'_>,
    ) -> Result<WikiPack> {
        ensure!(
            fs::symlink_metadata(path)?.file_type().is_file(),
            "Select a regular .zim file"
        );
        let mut input = File::open(path)?;
        let total = input.metadata()?.len();
        ensure!(total >= 96, "The selected file is not a ZIM archive");
        let stage = self.stage()?;
        let mut output = File::create(stage.path().join("archive.zim"))?;
        let mut buf = vec![0u8; 1024 * 1024];
        let mut done = 0;
        loop {
            index::cancelled(token)?;
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            done += n as u64;
            ensure!(done <= total, "The selected file changed while importing");
            output.write_all(&buf[..n])?;
            progress("copying", done, total);
        }
        ensure!(done == total, "The selected file changed while importing");
        output.sync_all()?;
        drop(output);
        self.install(stage, token, progress)
    }
    fn install(
        &self,
        stage: Stage,
        token: &CancellationToken,
        progress: Progress<'_>,
    ) -> Result<WikiPack> {
        let id = self.publish(stage, token, progress)?;
        self.index(&id, token, progress)
    }
    pub(super) fn publish(
        &self,
        stage: Stage,
        token: &CancellationToken,
        progress: Progress<'_>,
    ) -> Result<String> {
        self.publish_staged(stage, token, progress, false)
    }
    pub(super) fn publish_selection(
        &self,
        stage: Stage,
        token: &CancellationToken,
        progress: Progress<'_>,
    ) -> Result<WikiPack> {
        let id = self.publish_staged(stage, token, progress, true)?;
        self.index(&id, token, progress)
    }
    fn publish_staged(
        &self,
        stage: Stage,
        token: &CancellationToken,
        progress: Progress<'_>,
        index_before_publish: bool,
    ) -> Result<String> {
        let archive = Zim::new(stage.path().join("archive.zim"))
            .context("Could not open this ZIM archive")?;
        let id = archive.header.uuid.to_string();
        let destination = self.pack_path(&id)?;
        let end = archive.header.checksum_pos;
        let mut hash = Md5::new();
        let mut pos = 0;
        while pos < end {
            index::cancelled(token)?;
            let n = (end - pos).min(4 * 1024 * 1024);
            hash.update(&archive.store.slice(pos, n)?);
            pos += n;
            progress("verifying", pos, end);
        }
        ensure!(
            hash.finalize()[..] == archive.checksum[..],
            "The ZIM archive checksum did not match"
        );
        if destination.try_exists()? {
            let existing = Zim::new(destination.join("archive.zim"))?;
            ensure!(
                existing.checksum == archive.checksum,
                "Another edition uses this pack identity"
            );
            return Ok(id);
        }
        let title = archive::metadata(&archive, "Title")?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Offline archive".to_owned());
        let language = archive::metadata(&archive, "Language")?.unwrap_or_default();
        let articles = index::titles(
            &archive,
            &stage.path().join("index.sqlite3"),
            token,
            progress,
        )?;
        if index_before_publish {
            index::index_sections(
                &archive,
                &stage.path().join("index.sqlite3"),
                articles,
                token,
                progress,
            )?;
        }
        let pack = WikiPack {
            id,
            title,
            language,
            articles,
            search_ready: index_before_publish,
            indexed_articles: if index_before_publish { articles } else { 0 },
            bytes: archive.store.len(),
        };
        let mut manifest = File::create(stage.path().join("pack.json"))?;
        serde_json::to_writer(&mut manifest, &pack)?;
        manifest.sync_all()?;
        drop(manifest);
        drop(archive);
        {
            let _guard = self
                .installed
                .write()
                .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
            index::cancelled(token)?;
            if destination.try_exists()? {
                let raced = Zim::new(destination.join("archive.zim"))?;
                let staged = Zim::new(stage.path().join("archive.zim"))?;
                ensure!(
                    raced.checksum == staged.checksum,
                    "Another edition uses this pack identity"
                );
            } else {
                fs::rename(stage.path(), &destination)?;
            }
        }
        Ok(pack.id)
    }
    pub fn index(
        &self,
        id: &str,
        token: &CancellationToken,
        progress: Progress<'_>,
    ) -> Result<WikiPack> {
        let folder = self.pack_path(id)?;
        let (mut pack, _lease, archive) = {
            let _guard = self
                .installed
                .read()
                .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
            let lease = Self::index_lease(&folder)?;
            let pack: WikiPack = serde_json::from_reader(File::open(folder.join("pack.json"))?)?;
            let archive = Zim::new(folder.join("archive.zim"))?;
            (pack, lease, archive)
        };
        if !index::status(&folder.join("index.sqlite3"))?.1 {
            index::index_sections(
                &archive,
                &folder.join("index.sqlite3"),
                pack.articles,
                token,
                progress,
            )?;
        }
        pack.search_ready = true;
        pack.indexed_articles = pack.articles;
        Ok(pack)
    }
    fn index_lease(folder: &Path) -> Result<File> {
        let lease = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(folder.join("index.lock"))?;
        lease
            .try_lock()
            .context("Full-text indexing is already running for this pack")?;
        Ok(lease)
    }
    pub fn remove(&self, id: &str) -> Result<()> {
        let folder = self.pack_path(id)?;
        let quarantine = self.stage()?;
        {
            let _guard = self
                .installed
                .write()
                .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
            let _lease = Self::index_lease(&folder)?;
            fs::rename(folder, quarantine.path().join("removed"))
                .context("Pack is no longer installed")?;
        }
        quarantine.temp.close()?;
        Ok(())
    }
    pub fn article(&self, pack_id: &str, path: &str) -> Result<WikiArticle> {
        let _guard = self
            .installed
            .read()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        let a = Zim::new(self.pack_path(pack_id)?.join("archive.zim"))
            .context("Pack is unavailable")?;
        archive::article(&a, pack_id, path)
    }
    pub fn image(&self, pack_id: &str, path: &str) -> Result<String> {
        let _guard = self
            .installed
            .read()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        let a = Zim::new(self.pack_path(pack_id)?.join("archive.zim"))
            .context("Pack is unavailable")?;
        archive::image(&a, path)
    }
    pub fn browse(
        &self,
        pack_id: &str,
        after: Option<&super::TitleCursor>,
        limit: usize,
    ) -> Result<super::TitlePage> {
        let _guard = self
            .installed
            .read()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        super::browse::titles(
            &self.pack_path(pack_id)?.join("index.sqlite3"),
            pack_id,
            after,
            limit,
        )
    }
    pub fn references(
        &self,
        query: &str,
        pack_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<WikiReference>> {
        ensure!(query.len() <= 2048, "Search query is too long");
        let limit = limit.clamp(1, 40);
        let _guard = self
            .installed
            .read()
            .map_err(|_| anyhow::anyhow!("Pack library unavailable"))?;
        let packs = match pack_id {
            Some(id) => vec![(id.to_string(), self.pack_path(id)?)],
            None => self
                .list()?
                .into_iter()
                .map(|p| (p.id.clone(), self.root.join(p.id)))
                .collect(),
        };
        let mut hits = Vec::new();
        for (id, dir) in packs {
            for found in index::matches(&dir.join("index.sqlite3"), query, limit * 6)? {
                hits.push((id.clone(), found));
            }
        }
        hits.sort_by(|(a, x), (b, y)| {
            x.score
                .total_cmp(&y.score)
                .then_with(|| x.title.cmp(&y.title))
                .then_with(|| a.cmp(b))
        });
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        let words = index::tokens(query);
        for (id, found) in hits {
            if !seen.insert((id.clone(), found.path.clone())) {
                continue;
            }
            let a = Zim::new(self.pack_path(&id)?.join("archive.zim"))?;
            let article = archive::article(&a, &id, &found.path)?;
            let Some(section) = article
                .sections
                .iter()
                .find(|s| s.id == found.anchor && !s.paragraphs.is_empty())
                .or_else(|| article.sections.iter().find(|s| !s.paragraphs.is_empty()))
            else {
                continue;
            };
            let (i, _) = section
                .paragraphs
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    let lower = p.to_lowercase();
                    let matches = words.iter().filter(|w| lower.contains(w.as_str())).count();
                    (i, matches)
                })
                .max_by_key(|(i, n)| (*n, std::cmp::Reverse(*i)))
                .unwrap_or((0, 0));
            out.push(WikiReference {
                pack_id: id,
                path: found.path,
                title: found.title,
                section_id: section.id.clone(),
                figures: section.figure_labels(),
                quote: section.paragraphs[i].chars().take(1400).collect(),
            });
            if out.len() == limit {
                break;
            }
        }
        Ok(out)
    }
    pub fn search(&self, query: &str, pack_id: Option<&str>, limit: usize) -> Result<Vec<WikiHit>> {
        Ok(self
            .references(query, pack_id, limit)?
            .into_iter()
            .map(|r| WikiHit {
                pack_id: r.pack_id,
                path: r.path,
                title: r.title,
                snippet: r.quote.chars().take(180).collect(),
            })
            .collect())
    }
}
