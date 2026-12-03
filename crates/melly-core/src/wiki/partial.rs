use super::{WikiLibrary, WikiProgress};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Description {
    id: String,
    title: String,
    bytes: u64,
    sha256: String,
}

/// The stable companion lock also protects a transfer while its bytes are being installed.
pub(super) struct Partial {
    _lease: File,
    info: PathBuf,
    pub archive: PathBuf,
}

impl Partial {
    fn lease(folder: &Path, id: &str) -> Result<Self> {
        ensure!(
            Uuid::parse_str(id)?.to_string() == id,
            "Invalid catalog identity"
        );
        fs::create_dir_all(folder)?;
        let lease = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(folder.join(format!("{id}.lock")))?;
        lease
            .try_lock()
            .context("This pack transfer is already active")?;
        Ok(Self {
            _lease: lease,
            info: folder.join(format!("{id}.json")),
            archive: folder.join(format!("{id}.part")),
        })
    }

    pub fn prepare(
        library: &WikiLibrary,
        id: &str,
        title: String,
        bytes: u64,
        sha256: &str,
    ) -> Result<Self> {
        let folder = library.transfers_dir();
        let part = Self::lease(&folder, id)?;
        if part.info.try_exists()? {
            let old: Description =
                serde_json::from_reader(File::open(&part.info)?.take(64 * 1024))?;
            ensure!(
                old.id == id && old.bytes == bytes && old.sha256 == sha256,
                "Kiwix changed this edition. Discard the paused download before starting again."
            );
        } else {
            // A crash after removing its description can leave unlabelled bytes.
            part.clear()?;
            File::options()
                .create_new(true)
                .write(true)
                .open(&part.archive)?;
            let mut tmp = tempfile::NamedTempFile::new_in(&folder)?;
            serde_json::to_writer(
                &mut tmp,
                &Description {
                    id: id.to_owned(),
                    title,
                    bytes,
                    sha256: sha256.to_owned(),
                },
            )?;
            tmp.as_file().sync_all()?;
            tmp.persist(&part.info)?;
        }
        Ok(part)
    }
    pub fn clear(&self) -> Result<()> {
        for path in [&self.archive, &self.info] {
            match fs::remove_file(path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                result => result?,
            }
        }
        Ok(())
    }
}

impl WikiLibrary {
    pub fn paused_downloads(&self) -> Result<Vec<WikiProgress>> {
        let folder = self.transfers_dir();
        if !folder.try_exists()? {
            return Ok(Vec::new());
        }
        let mut jobs = Vec::new();
        for file in fs::read_dir(&folder)? {
            let path = file?.path();
            if path.extension().is_none_or(|s| s != "json") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|id| Uuid::parse_str(id).ok())
            else {
                continue;
            };
            let description = match File::open(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                r => r?,
            };
            let info: Description = serde_json::from_reader(description.take(64 * 1024))?;
            if info.id != id.to_string() {
                continue;
            }
            let completed = match fs::metadata(folder.join(format!("{id}.part"))) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                r => r?.len(),
            };
            jobs.push(WikiProgress {
                id: info.id,
                title: Some(info.title),
                phase: "paused".into(),
                completed,
                total: info.bytes,
            });
        }
        Ok(jobs)
    }
    pub fn discard_download(&self, id: &str) -> Result<()> {
        Partial::lease(&self.transfers_dir(), id)?.clear()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retained_bytes_survive_restart_and_cannot_be_discarded_while_active() {
        let root = tempfile::tempdir().unwrap();
        let library = WikiLibrary::new(root.path().to_owned());
        let id = "fbd2eee1-73e5-49e1-ad88-7529a2339194";
        let part = Partial::prepare(&library, id, "Wikipedia".into(), 2000, "a").unwrap();
        fs::write(&part.archive, [5; 143]).unwrap();
        assert!(library.discard_download(id).is_err());
        drop(part);
        let reopened = WikiLibrary::new(root.path().to_owned());
        let jobs = reopened.paused_downloads().unwrap();
        assert_eq!(
            (jobs[0].id.as_str(), jobs[0].completed, jobs[0].total),
            (id, 143, 2000)
        );
        assert!(Partial::prepare(&reopened, id, "Wikipedia".into(), 2001, "b").is_err());
        let resumed = Partial::prepare(&reopened, id, "Wikipedia".into(), 2000, "a").unwrap();
        assert_eq!(fs::read(&resumed.archive).unwrap(), vec![5; 143]);
        drop(resumed);
        reopened.discard_download(id).unwrap();
        assert!(reopened.paused_downloads().unwrap().is_empty());
        assert!(reopened.discard_download("../escape").is_err());
    }
}
