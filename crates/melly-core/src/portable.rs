//! Explicit, credential-free snapshots. Restore always creates new identities.
use crate::{models::*, storage::Store};
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
const MAX_BYTES: usize = 160 * 1024 * 1024;
pub const MAX_BACKUP_BYTES: usize = 256 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Backup {
    version: u32,
    folders: Vec<Folder>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    course_profiles: Vec<crate::courses::Course>,
    chats: Vec<Chat>,
    messages: Vec<Message>,
    files: Vec<File>,
    attachments: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    study: Vec<crate::study::portable::BackupNote>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    knowledge: Vec<crate::study::knowledge::portable::ProjectGraph>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reading_chats: Vec<ReadingChat>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    course_outlines: HashMap<String, Vec<crate::course_materials::OutlineItem>>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    course_study_plans: HashMap<String, crate::course_plan::Workspace>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadingChat {
    chat: String,
    kind: String,
    source: String,
}
#[derive(Serialize, Deserialize)]
struct File {
    id: String,
    folder: String,
    name: String,
    data: String,
    chunks: Vec<Chunk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    material: Option<crate::course_materials::MaterialDetails>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lecture: Option<crate::course_lectures::BackupLecture>,
}
#[derive(Serialize, Deserialize)]
struct Chunk {
    id: String,
    page: Option<u32>,
    first: u32,
    last: u32,
    text: String,
}
#[derive(Serialize, Deserialize)]
struct Attachment {
    id: String,
    name: String,
    kind: String,
    text: String,
    data: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub projects: usize,
    pub chats: usize,
    pub messages: usize,
    pub files: usize,
    pub attachments: usize,
    pub study_notes: usize,
}
impl Backup {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        ensure!(bytes.len() <= MAX_BACKUP_BYTES, "Backup exceeds 256 MiB");
        let backup: Self =
            serde_json::from_slice(bytes).context("Choose a Melly backup JSON file")?;
        backup.validate()?;
        Ok(backup)
    }
    pub fn summary(&self) -> BackupSummary {
        BackupSummary {
            projects: self.folders.len(),
            chats: self.chats.len(),
            messages: self.messages.len(),
            files: self.files.len(),
            attachments: self.attachments.len(),
            study_notes: self.study.len(),
        }
    }
    pub fn bytes(&self) -> Result<Vec<u8>> {
        self.validate()?;
        struct Output(Vec<u8>);
        impl std::io::Write for Output {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                if buf.len() > MAX_BACKUP_BYTES - self.0.len() {
                    return Err(std::io::Error::other(
                        "Encoded backup exceeds 256 MiB. Export a smaller project.",
                    ));
                }
                self.0.extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut output = Output(Vec::new());
        serde_json::to_writer(&mut output, self)?;
        Ok(output.0)
    }
    fn validate(&self) -> Result<()> {
        ensure!(self.version == 1, "This backup version is not supported");
        ensure!(
            self.folders.len() <= 500
                && self.chats.len() <= 5000
                && self.messages.len() <= 20000
                && self.files.len() <= 5000
                && self.attachments.len() <= 2000,
            "Backup contains too many items"
        );
        let unique = |ids: Vec<&str>| -> Result<HashSet<String>> {
            let mut set = HashSet::new();
            for id in ids {
                crate::projects::valid_id(id)?;
                ensure!(set.insert(id.to_owned()), "Duplicate identity in backup");
            }
            Ok(set)
        };
        let folders = unique(self.folders.iter().map(|f| f.id.as_str()).collect())?;
        unique(self.course_profiles.iter().map(|c| c.id.as_str()).collect())?;
        for course in &self.course_profiles {
            course.validate()?;
            ensure!(folders.contains(&course.id), "Invalid course owner");
        }
        let chats = unique(self.chats.iter().map(|c| c.id.as_str()).collect())?;
        unique(self.messages.iter().map(|m| m.id.as_str()).collect())?;
        unique(self.files.iter().map(|f| f.id.as_str()).collect())?;
        let attachments = unique(self.attachments.iter().map(|a| a.id.as_str()).collect())?;
        for folder in &self.folders {
            ensure!(
                !folder.title.trim().is_empty()
                    && folder.title.chars().count() <= 80
                    && !folder.deleting,
                "Invalid project in backup"
            );
        }
        for chat in &self.chats {
            ensure!(
                (0..=4_102_444_800_000i64).contains(&chat.updated_at),
                "Invalid chat timestamp"
            );
            ensure!(
                !chat.title.trim().is_empty()
                    && chat.title.chars().count() <= 120
                    && chat
                        .folder_id
                        .as_ref()
                        .is_none_or(|id| folders.contains(id)),
                "Invalid chat in backup"
            );
        }
        let file_owners = self
            .files
            .iter()
            .map(|f| (f.id.as_str(), f.folder.as_str()))
            .collect();
        let chunk_projects: HashMap<_, _> = self
            .files
            .iter()
            .flat_map(|f| {
                f.chunks
                    .iter()
                    .map(move |c| (c.id.as_str(), f.folder.as_str()))
            })
            .collect();
        for (project, items) in &self.course_outlines {
            ensure!(folders.contains(project), "Unknown outline course");
            crate::course_materials::validate_outline(items)?;
            for item in items {
                if let Some(id) = &item.source_id {
                    ensure!(
                        id.strip_prefix("file:")
                            .and_then(|chunk| chunk_projects.get(chunk))
                            .is_some_and(|owner| *owner == project),
                        "Outline source outside its course"
                    );
                }
            }
        }
        let course_ids: HashSet<_> = self
            .course_profiles
            .iter()
            .map(|course| course.id.as_str())
            .collect();
        for (project, plan) in &self.course_study_plans {
            ensure!(
                course_ids.contains(project.as_str()),
                "Unknown study-plan course"
            );
            plan.backup_validate(project, &file_owners)?;
        }
        for file in &self.files {
            if let Some(meta) = &file.material {
                ensure!(meta.warning.len() <= 8192, "Material warning exceeds limit");
            }
        }
        let mut total = crate::study::portable::validate(&self.study, &folders, &file_owners)?;
        total += serde_json::to_vec(&self.course_outlines)?.len();
        total += serde_json::to_vec(&self.course_study_plans)?.len();
        total += self
            .files
            .iter()
            .filter_map(|f| f.material.as_ref())
            .map(|d| d.warning.len() + 64)
            .sum::<usize>();

        total += crate::study::knowledge::portable::validate(
            &self.knowledge,
            &folders,
            &file_owners,
            &self.study,
        )?;
        ensure!(
            self.reading_chats.len() <= self.chats.len(),
            "Too many reading conversations"
        );
        let owners: HashMap<_, _> = self
            .chats
            .iter()
            .map(|chat| (chat.id.as_str(), chat.folder_id.as_deref()))
            .collect();
        let mut seen_chats = HashSet::new();
        let mut seen_sources = HashSet::new();
        for reading in &self.reading_chats {
            let scope = owners
                .get(reading.chat.as_str())
                .context("Unknown reading conversation")?;
            ensure!(
                seen_chats.insert(&reading.chat)
                    && seen_sources.insert((scope, &reading.kind, &reading.source)),
                "Duplicate reading conversation"
            );
            ensure!(
                !reading.source.is_empty()
                    && reading.source.len() <= 8192
                    && (reading.kind == "wiki"
                        || (reading.kind == "file"
                            && scope.is_some()
                            && file_owners.get(reading.source.as_str()) == scope.as_ref())),
                "Invalid reading conversation source"
            );
            total += reading.chat.len() + reading.source.len() + reading.kind.len();
        }
        for message in &self.messages {
            ensure!(
                (0..=4_102_444_800_000i64).contains(&message.created_at),
                "Invalid message timestamp"
            );
            ensure!(
                chats.contains(&message.chat_id)
                    && matches!(message.role.as_str(), "user" | "assistant")
                    && message.content.len() + message.reasoning.len() <= 2 * 1024 * 1024
                    && message.sources.len() <= 100
                    && message.attachments.len() <= 8,
                "Invalid message in backup"
            );
            ensure!(
                message
                    .attachments
                    .iter()
                    .all(|a| attachments.contains(&a.id)),
                "Missing attachment in backup"
            );
            ensure!(
                message.sources.iter().all(|s| s.snippet.len() <= 16_384
                    && s.figures.len() <= 3
                    && s.figures
                        .iter()
                        .all(|f| (1..=12).contains(&f.number) && f.caption.len() <= 720)
                    && s.title.len() <= 2_056
                    && s.id.len() <= 300
                    && s.url.as_ref().is_none_or(|u| u.len() <= 4096)
                    && s.reading.as_ref().is_none_or(|r| !r.id.is_empty()
                        && r.id.len() <= 4096
                        && !r.locator.is_empty()
                        && r.locator.len() <= 1024)),
                "Invalid reference in backup"
            );
            total += message.content.len()
                + message.reasoning.len()
                + serde_json::to_vec(&message.sources)?.len();
        }
        let mut chunk_ids = HashSet::new();
        let transcripts: HashMap<_, _> = self
            .files
            .iter()
            .filter(|file| crate::course_lectures::is_transcript(&file.name))
            .map(|file| (file.id.as_str(), file.folder.as_str()))
            .collect();
        let mut attached = HashSet::new();
        for file in &self.files {
            ensure!(
                folders.contains(&file.folder) && file.chunks.len() <= 2000,
                "Invalid file project"
            );
            crate::projects::valid_name(&file.name)?;
            let limit = (crate::projects::managed_file_limit(&file.name) as usize)
                .min(MAX_BYTES.saturating_sub(total));
            ensure!(
                file.data.len() <= limit.div_ceil(3) * 4,
                "File exceeds the backup size limit"
            );
            let bytes = STANDARD.decode(&file.data).context("Invalid file data")?;
            ensure!(
                !bytes.is_empty() && bytes.len() <= limit,
                "Invalid file size"
            );
            total += bytes.len();
            if let Some(lecture) = &file.lecture {
                ensure!(
                    crate::course_lectures::media_type(&file.name).is_some(),
                    "Invalid lecture recording in backup"
                );
                lecture.validate()?;
                for transcript in lecture.transcripts() {
                    ensure!(
                        transcripts
                            .get(transcript)
                            .is_some_and(|owner| *owner == file.folder)
                            && attached.insert(transcript),
                        "Invalid lecture transcript in backup"
                    );
                }
                total += serde_json::to_vec(lecture)?.len();
            }
            for chunk in &file.chunks {
                crate::projects::valid_id(&chunk.id)?;
                ensure!(
                    chunk_ids.insert(chunk.id.clone())
                        && chunk.text.len() <= 16000
                        && chunk.first <= chunk.last
                        && chunk.page.is_none_or(|p| p > 0
                            && (p <= 500 || file.name.to_ascii_lowercase().ends_with(".pdf"))),
                    "Invalid passage in backup"
                );
                total += chunk.text.len();
            }
        }
        for attachment in &self.attachments {
            crate::projects::valid_name(&attachment.name)?;
            ensure!(
                matches!(attachment.kind.as_str(), "text" | "pdf" | "image-text")
                    && !attachment.text.trim().is_empty()
                    && attachment.text.len() <= 2 * 1024 * 1024
                    && !attachment.text.contains('\0'),
                "Invalid attachment text"
            );
            let limit = (crate::projects::MAX_FILE_BYTES as usize)
                .min(MAX_BYTES.saturating_sub(total + attachment.text.len()));
            ensure!(
                attachment.data.len() <= limit.div_ceil(3) * 4,
                "Attachment exceeds the backup size limit"
            );
            let bytes = STANDARD
                .decode(&attachment.data)
                .context("Invalid attachment data")?;
            ensure!(
                !bytes.is_empty() && bytes.len() <= limit,
                "Invalid attachment size"
            );
            total += bytes.len() + attachment.text.len();
        }
        ensure!(
            total <= MAX_BYTES,
            "Backup content exceeds 160 MiB. Export individual projects instead."
        );
        Ok(())
    }
}
impl Store {
    pub fn export_chat_markdown(&self, id: &str) -> Result<String> {
        let chat = self.chat(id)?;
        let messages = self.portable_messages(Some(id), None)?;
        let mut output = format!("# {}\n\n", chat.title);
        for message in messages {
            output.push_str(if message.role == "user" {
                "## You\n\n"
            } else {
                "## Assistant\n\n"
            });
            output.push_str(&message.content);
            output.push_str("\n\n");
            if !message.attachments.is_empty() {
                output.push_str("Attached files: ");
                output.push_str(
                    &message
                        .attachments
                        .iter()
                        .map(|f| f.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                );
                output.push_str("\n\n");
            }
            for source in message.sources {
                output.push_str(&format!("Source: {}\n{}\n\n", source.title, source.snippet));
            }
        }
        Ok(output)
    }
    fn portable_messages(&self, chat: Option<&str>, folder: Option<&str>) -> Result<Vec<Message>> {
        let mut statement=self.conn.prepare("SELECT id FROM messages WHERE (?1 IS NULL OR chat_id=?1) AND (?2 IS NULL OR chat_id IN(SELECT id FROM chats WHERE folder_id=?2)) ORDER BY created_at LIMIT 20001")?;
        let ids = statement
            .query_map(params![chat, folder], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(
            ids.len() <= 20000,
            "Export fewer than 20,000 messages at once"
        );
        let mut size = 0;
        let mut messages = Vec::new();
        for id in ids {
            let message = self.message(&id)?;
            size += message.content.len() + message.reasoning.len();
            ensure!(
                size <= MAX_BYTES,
                "Export a smaller conversation or project"
            );
            messages.push(message);
        }
        Ok(messages)
    }
    pub fn backup(
        &self,
        folder: Option<&str>,
        read: impl Fn(&Path) -> Result<Vec<u8>>,
    ) -> Result<Backup> {
        if let Some(folder) = folder {
            self.folder(folder)?;
        }
        let folder_ids = self
            .conn
            .prepare("SELECT id FROM folders WHERE ?1 IS NULL OR id=?1 LIMIT 501")?
            .query_map([folder], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(folder_ids.len() <= 500, "Export fewer projects at once");
        let folders = folder_ids
            .iter()
            .map(|id| self.folder(id))
            .collect::<Result<Vec<_>>>()?;
        let chat_ids = self
            .conn
            .prepare("SELECT id FROM chats WHERE ?1 IS NULL OR folder_id=?1 LIMIT 5001")?
            .query_map([folder], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(chat_ids.len() <= 5000, "Export fewer chats at once");
        let chats = chat_ids
            .iter()
            .map(|id| self.chat(id))
            .collect::<Result<Vec<_>>>()?;
        let messages = self.portable_messages(None, folder)?;
        let mut size = messages
            .iter()
            .map(|m| m.content.len() + m.reasoning.len())
            .sum::<usize>();
        let mut files = Vec::new();
        let mut course_outlines = HashMap::new();
        let mut course_study_plans = HashMap::new();
        for folder in &folders {
            if let Some(items) = self.saved_course_outline(&folder.id)? {
                course_outlines.insert(folder.id.clone(), items);
            }
            if let Some(plan) = self.plan_workspace(&folder.id)? {
                course_study_plans.insert(folder.id.clone(), plan);
            }
            for file in self.project_files(&folder.id)? {
                if file.linked_path.is_some() {
                    continue;
                }
                let is_lecture = crate::course_lectures::media_type(&file.name).is_some();
                if is_lecture && size + file.bytes as usize > MAX_BYTES {
                    anyhow::bail!(
                        "This backup exceeds 160 MiB with lecture recording {}. The recording is still in your course.",
                        file.name
                    );
                }
                ensure!(
                    size + file.bytes as usize <= MAX_BYTES,
                    "Export a smaller project: backup exceeds 160 MiB"
                );
                let bytes = read(&self.managed_file_path(&file.id)?)?;
                ensure!(
                    crate::linked::revision(&bytes) == file.revision,
                    "An imported file changed. Replace it before exporting."
                );
                size += bytes.len();
                let chunks=self.conn.prepare("SELECT id,page,first_line,last_line,content FROM project_chunks WHERE file_id=?1 ORDER BY rowid")?.query_map([&file.id],|r|Ok(Chunk{id:r.get(0)?,page:r.get(1)?,first:r.get(2)?,last:r.get(3)?,text:r.get(4)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
                size += chunks.iter().map(|c| c.text.len()).sum::<usize>();
                ensure!(size <= MAX_BYTES, "Export a smaller project");
                let metadata: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT data FROM course_material_info WHERE file=?1",
                        [&file.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let material = metadata.map(|d| serde_json::from_str(&d)).transpose()?;
                let lecture = if is_lecture {
                    self.backup_lecture(&file.id)?
                } else {
                    None
                };
                if let Some(lecture) = &lecture {
                    size += serde_json::to_vec(lecture)?.len();
                    ensure!(size <= MAX_BYTES, "Export a smaller project");
                }
                files.push(File {
                    material,
                    lecture,
                    id: file.id,
                    folder: folder.id.clone(),
                    name: file.name,
                    data: STANDARD.encode(bytes),
                    chunks,
                });
            }
        }
        let ids: HashSet<_> = messages
            .iter()
            .flat_map(|m| m.attachments.iter().map(|a| a.id.clone()))
            .collect();
        let mut attachments = Vec::new();
        for id in ids {
            let length: usize = self.conn.query_row(
                "SELECT length(bytes)+length(content) FROM attachments WHERE id=?1",
                [&id],
                |r| r.get(0),
            )?;
            ensure!(size + length <= MAX_BYTES, "Export a smaller project");
            let (meta, bytes) = self.attachment_content(&id)?;
            let text: String =
                self.conn
                    .query_row("SELECT content FROM attachments WHERE id=?1", [&id], |r| {
                        r.get(0)
                    })?;
            size += bytes.len() + text.len();
            attachments.push(Attachment {
                id,
                name: meta.name,
                kind: meta.kind,
                text,
                data: STANDARD.encode(bytes),
            });
        }
        size += serde_json::to_vec(&course_outlines)?.len();
        size += serde_json::to_vec(&course_study_plans)?.len();
        size += files
            .iter()
            .filter_map(|f| f.material.as_ref())
            .map(|d| d.warning.len() + 64)
            .sum::<usize>();
        ensure!(
            size <= MAX_BYTES,
            "Export a smaller project: backup exceeds 160 MiB"
        );
        let study = self.backup_study(folder, MAX_BYTES.saturating_sub(size))?;
        let knowledge = self.backup_knowledge(
            folder,
            MAX_BYTES.saturating_sub(size + serde_json::to_vec(&study)?.len()),
        )?;
        let included_files: HashSet<_> = files.iter().map(|file| file.id.as_str()).collect();
        let reading_chats = self
            .conn
            .prepare(
                "SELECT chat_id,kind,source_id FROM reader_chats
            WHERE ?1 IS NULL OR scope=?1 LIMIT 5001",
            )?
            .query_map([folder], |row| {
                Ok(ReadingChat {
                    chat: row.get(0)?,
                    kind: row.get(1)?,
                    source: row.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .filter(|row| row.kind == "wiki" || included_files.contains(row.source.as_str()))
            .collect();
        let exported_chunks: HashSet<_> = files
            .iter()
            .flat_map(|f| f.chunks.iter().map(|c| c.id.as_str()))
            .collect();
        for items in course_outlines.values_mut() {
            for item in items {
                if item.source_id.as_ref().is_some_and(|s| {
                    !s.strip_prefix("file:")
                        .is_some_and(|id| exported_chunks.contains(id))
                }) {
                    item.source_id = None;
                }
            }
        }
        for plan in course_study_plans.values_mut() {
            plan.remove_missing_files(&included_files);
        }
        let backup = Backup {
            course_outlines,
            course_study_plans,
            version: 1,
            course_profiles: self.export_course_profiles(folder)?,
            folders,
            chats,
            messages,
            files,
            attachments,
            study,
            knowledge,
            reading_chats,
        };
        backup.validate()?;
        Ok(backup)
    }
    pub fn restore_backup(&self, mut backup: Backup) -> Result<BackupSummary> {
        backup.validate()?;
        let summary = backup.summary();
        let tx = self.conn.unchecked_transaction()?;
        let mut map = HashMap::<String, String>::new();
        for id in backup
            .folders
            .iter()
            .map(|f| &f.id)
            .chain(backup.chats.iter().map(|c| &c.id))
            .chain(backup.messages.iter().map(|m| &m.id))
            .chain(backup.files.iter().map(|f| &f.id))
            .chain(
                backup
                    .files
                    .iter()
                    .flat_map(|f| f.chunks.iter().map(|c| &c.id)),
            )
            .chain(backup.attachments.iter().map(|a| &a.id))
            .chain(backup.study.iter().map(|n| &n.id))
        {
            ensure!(
                map.insert(id.clone(), uuid::Uuid::new_v4().to_string())
                    .is_none(),
                "Conflicting backup identities"
            );
        }
        let mut attempts = HashMap::new();
        for id in backup.study.iter().flat_map(|n| n.attempt_ids()) {
            ensure!(
                attempts
                    .insert(id.to_owned(), uuid::Uuid::new_v4().to_string())
                    .is_none(),
                "Conflicting recall identities"
            );
        }
        let mut created = Vec::new();
        let result = (|| {
            for folder in &backup.folders {
                tx.execute(
                    "INSERT INTO folders VALUES(?1,?2)",
                    params![map[&folder.id], folder.title],
                )?;
                tx.execute(
                    "INSERT INTO project_state(folder_id,archived,deleting) VALUES(?1,?2,0)",
                    params![map[&folder.id], folder.archived],
                )?;
                // Restoring data never silently restores permission to send project context.
                tx.execute(
                    "INSERT INTO project_context VALUES(?1,0)",
                    [&map[&folder.id]],
                )?;
            }
            for course in &backup.course_profiles {
                course.write(&tx, &map[&course.id])?;
            }
            for chat in &backup.chats {
                tx.execute(
                    "INSERT INTO chats VALUES(?1,?2,?3,?4)",
                    params![
                        map[&chat.id],
                        chat.title,
                        chat.folder_id.as_ref().map(|id| &map[id]),
                        chat.updated_at
                    ],
                )?;
            }
            for attachment in &backup.attachments {
                tx.execute(
                    "INSERT INTO attachments VALUES(?1,?2,?3,?4,?5)",
                    params![
                        map[&attachment.id],
                        attachment.name,
                        attachment.kind,
                        attachment.text,
                        STANDARD.decode(&attachment.data)?
                    ],
                )?;
            }
            for file in &backup.files {
                let root =
                    crate::projects::project_directory(&self.project_root()?, &map[&file.folder])?;
                if !created.contains(&root) {
                    created.push(root.clone());
                }
                let directory = root.join(&map[&file.id]);
                std::fs::create_dir(&directory)?;
                let bytes = STANDARD.decode(&file.data)?;
                let path = directory.join(&file.name);
                {
                    use std::io::Write;
                    let mut options = std::fs::OpenOptions::new();
                    options.write(true).create_new(true);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::OpenOptionsExt;
                        options.mode(0o600);
                    }
                    let mut output = options.open(path)?;
                    output.write_all(&bytes)?;
                    output.sync_all()?;
                }
                tx.execute(
                    "INSERT INTO project_files VALUES(?1,?2,?3,?4,?5)",
                    params![
                        map[&file.id],
                        map[&file.folder],
                        file.name,
                        bytes.len(),
                        crate::linked::revision(&bytes)
                    ],
                )?;
                if let Some(details) = &file.material {
                    let mut material = details.clone();
                    material.answer_content |= file
                        .chunks
                        .iter()
                        .any(|c| crate::course_materials::contains_key(&c.text));
                    tx.execute(
                        "INSERT INTO course_material_info(file,data) VALUES(?1,?2)",
                        params![map[&file.id], serde_json::to_string(&material)?],
                    )?;
                }
                for chunk in &file.chunks {
                    tx.execute(
                        "INSERT INTO project_chunks VALUES(?1,?2,?3,?4,?5,?6)",
                        params![
                            map[&chunk.id],
                            map[&file.id],
                            chunk.page,
                            chunk.first,
                            chunk.last,
                            chunk.text
                        ],
                    )?;
                }
            }
            for file in &backup.files {
                if let Some(lecture) = &file.lecture {
                    lecture.restore(&tx, &map[&file.id], &map)?;
                }
            }
            for (project, items) in &backup.course_outlines {
                let mut restored = items.clone();
                for item in &mut restored {
                    if let Some(chunk) = item
                        .source_id
                        .as_deref()
                        .and_then(|s| s.strip_prefix("file:"))
                    {
                        item.source_id = Some(format!("file:{}", map[chunk]));
                    }
                }
                tx.execute(
                    "INSERT INTO course_outlines(project,items) VALUES(?1,?2)",
                    params![map[project], serde_json::to_string(&restored)?],
                )?;
            }
            for (project, plan) in &mut backup.course_study_plans {
                plan.restore(&tx, &map[project], &map)?;
            }
            let file_owners = backup
                .files
                .iter()
                .map(|f| (f.id.as_str(), f.folder.as_str()))
                .collect();
            let mut missing = HashMap::new();
            crate::study::portable::restore_study(
                &tx,
                &backup.study,
                &map,
                &file_owners,
                &mut missing,
                &attempts,
            )?;
            crate::study::knowledge::portable::restore(
                &tx,
                &backup.knowledge,
                &map,
                &file_owners,
                &mut missing,
                &attempts,
            )?;
            let note_owners: HashMap<_, _> = backup
                .study
                .iter()
                .map(|n| (n.id.as_str(), n.project_id.as_str()))
                .collect();
            let chat_projects: HashMap<_, _> = backup
                .chats
                .iter()
                .map(|c| (c.id.as_str(), c.folder_id.as_deref()))
                .collect();
            for reading in &backup.reading_chats {
                let project = chat_projects[reading.chat.as_str()].and_then(|id| map.get(id));
                let source = if reading.kind == "file" {
                    &map[&reading.source]
                } else {
                    &reading.source
                };
                // Repeated imports may already have a global discussion for an installed archive.
                tx.execute("INSERT INTO reader_chats(scope,kind,source_id,chat_id) VALUES(coalesce(?1,''),?2,?3,?4)
                    ON CONFLICT(scope,kind,source_id) DO NOTHING",params![project,reading.kind,source,map[&reading.chat]])?;
            }
            for message in &backup.messages {
                let mut sources = message.sources.clone();
                let mut content = message.content.clone();
                for source in &mut sources {
                    let old = source.id.clone();
                    let project = chat_projects
                        .get(message.chat_id.as_str())
                        .copied()
                        .flatten();
                    if source.kind == "concept" {
                        let citation = crate::study::knowledge::references::citation_id;
                        let dest = project
                            .filter(|p| old == citation(p, &source.title))
                            .and_then(|p| map.get(p));
                        if let Some(id) = dest {
                            source.id = citation(id, &source.title);
                        } else {
                            source.kind = "unavailable".into();
                            source.id = format!("unavailable:{}", uuid::Uuid::new_v4());
                        }
                    }
                    if source.kind == "study" {
                        if let Some(mapped) = map.get(&source.id).filter(|_| {
                            note_owners
                                .get(source.id.as_str())
                                .copied()
                                .is_some_and(|owner| Some(owner) == project)
                        }) {
                            source.id = mapped.clone();
                        } else {
                            source.kind = "unavailable".into();
                            source.id = format!("unavailable:{}", uuid::Uuid::new_v4());
                        }
                    }
                    if let Some(location) = source.reading.as_mut()
                        && location.kind == crate::learning::ReadingKind::File
                    {
                        if let Some(new_id) = map.get(&location.id).filter(|_| {
                            file_owners
                                .get(location.id.as_str())
                                .copied()
                                .is_some_and(|owner| Some(owner) == project)
                        }) {
                            location.id = new_id.clone();
                        } else {
                            source.reading = None;
                            source.kind = "unavailable".into();
                            source.id = format!("unavailable:{}", uuid::Uuid::new_v4());
                        }
                    }

                    if let Some(id) = source.id.strip_prefix("file:") {
                        source.id =
                            map.get(id)
                                .map(|id| format!("file:{id}"))
                                .unwrap_or_else(|| {
                                    format!("file:unavailable-{}", uuid::Uuid::new_v4())
                                });
                    }
                    if let Some(id) = &source.message_id {
                        if let Some(mapped) = map.get(id) {
                            source.id = source.id.replace(id, mapped);
                            source.message_id = Some(mapped.clone());
                        } else {
                            source.message_id = None;
                        }
                    }
                    source.chat_id = source.chat_id.as_ref().and_then(|id| map.get(id).cloned());
                    if source.id != old {
                        content = content.replace(
                            &format!("melly-source:{old}"),
                            &format!("melly-source:{}", source.id),
                        );
                    }
                }
                let attachments = message
                    .attachments
                    .iter()
                    .map(|a| AttachmentInfo {
                        id: map[&a.id].clone(),
                        ..a.clone()
                    })
                    .collect::<Vec<_>>();
                tx.execute("INSERT INTO messages(id,chat_id,role,content,status,sources,created_at,provider_id,model_id,billing_route,reasoning,attachments) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![map[&message.id],map[&message.chat_id],message.role,content,if message.status=="streaming" {"interrupted"} else {&message.status},serde_json::to_string(&sources)?,message.created_at,message.provider_id,message.model_id,message.billing_route,message.reasoning,serde_json::to_string(&attachments)?])?;
                for attachment in attachments {
                    tx.execute(
                        "INSERT INTO attachment_messages VALUES(?1,?2)",
                        params![attachment.id, map[&message.id]],
                    )?;
                }
            }
            Ok::<_, anyhow::Error>(())
        })();
        if let Err(reason) = result {
            for root in created {
                let _ = std::fs::remove_dir_all(root);
            }
            return Err(reason);
        }
        if let Err(reason) = tx.commit() {
            for root in created {
                let _ = std::fs::remove_dir_all(root);
            }
            return Err(reason.into());
        }
        Ok(summary)
    }
}
