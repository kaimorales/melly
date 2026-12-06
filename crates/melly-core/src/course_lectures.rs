use crate::{
    course_materials::{MaterialDetails, MaterialRole},
    linked,
    projects::{FilePassage, ProjectFile, valid_id, valid_name},
    storage::Store,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

pub const MAX_MEDIA_BYTES: u64 = 1024 * 1024 * 1024;
pub const MAX_TRANSCRIPT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LECTURE_MS: u32 = 48 * 60 * 60 * 1000;
pub const CHAPTER_MS: u32 = 5 * 60 * 1000;
const MAX_CUES: usize = 12_000;

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS course_lecture_progress(
        file TEXT PRIMARY KEY REFERENCES project_files(id) ON DELETE CASCADE,
        position INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS course_lecture_notes(
        id TEXT PRIMARY KEY,
        file TEXT NOT NULL REFERENCES project_files(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS course_lecture_notes_file ON course_lecture_notes(file,position);
    CREATE TABLE IF NOT EXISTS course_lecture_transcripts(
        transcript TEXT PRIMARY KEY REFERENCES project_files(id) ON DELETE CASCADE,
        lecture TEXT NOT NULL REFERENCES project_files(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS course_lecture_transcripts_lecture ON course_lecture_transcripts(lecture);
";

fn extension(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub fn media_type(name: &str) -> Option<&'static str> {
    match extension(name).as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mp3" => Some("audio/mpeg"),
        "m4a" | "aac" => Some("audio/mp4"),
        "wav" => Some("audio/wav"),
        "aif" | "aiff" => Some("audio/aiff"),
        _ => None,
    }
}

pub fn has_timestamps(name: &str) -> bool {
    matches!(extension(name).as_str(), "vtt" | "srt")
}

pub fn is_transcript(name: &str) -> bool {
    has_timestamps(name) || extension(name) == "txt"
}

/// Copy and fingerprint in one bounded-memory pass before publishing the managed file.
pub fn copy_media(mut input: File, mut output: impl Write) -> Result<(u64, String)> {
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut buffer = vec![0; 256 * 1024];
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        bytes += read as u64;
        ensure!(bytes <= MAX_MEDIA_BYTES, "Choose a recording up to 1 GiB");
        output.write_all(&buffer[..read])?;
        hash.update(&buffer[..read]);
    }
    ensure!(bytes > 0, "Choose a nonempty recording");
    output.flush()?;
    Ok((bytes, format!("{:x}", hash.finalize())))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

pub fn transcript_text(bytes: &[u8]) -> Result<&str> {
    ensure!(
        !bytes.is_empty() && bytes.len() as u64 <= MAX_TRANSCRIPT_BYTES,
        "Choose a transcript up to 2 MiB"
    );
    let text = std::str::from_utf8(bytes)
        .context("Choose a UTF-8 caption or transcript file")?
        .trim_start_matches('\u{feff}');
    ensure!(
        !text.trim().is_empty() && !text.contains('\0'),
        "Choose a readable caption or transcript file"
    );
    Ok(text)
}

fn time_ms(value: &str) -> Option<u32> {
    let parts = value.split(':').collect::<Vec<_>>();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [hours, minutes, seconds] => (hours.parse::<u32>().ok()?, *minutes, *seconds),
        [minutes, seconds] => (0, *minutes, *seconds),
        _ => return None,
    };
    if hours > 48 {
        return None;
    }
    let (whole, fractional) = seconds.split_once(['.', ','])?;
    if fractional.len() != 3 || !fractional.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let minutes = minutes.parse::<u32>().ok().filter(|n| *n < 60)?;
    let whole = whole.parse::<u32>().ok().filter(|n| *n < 60)?;
    let fractional = fractional.parse::<u32>().ok()?;
    let total = hours.checked_mul(3_600_000)? + minutes * 60_000 + whole * 1000 + fractional;
    (total <= MAX_LECTURE_MS).then_some(total)
}

fn cue_text(body: &str) -> String {
    let mut text = String::new();
    let mut rest = body;
    while let Some((before, tag)) = rest.split_once('<') {
        text.push_str(before);
        let Some((inside, after)) = tag.split_once('>') else {
            text.push('<');
            rest = tag;
            break;
        };
        let marker = inside.trim_start_matches('/');
        let recognized = matches!(
            marker.split([' ', '.']).next().unwrap_or(""),
            "b" | "br" | "c" | "i" | "u" | "v" | "lang" | "ruby" | "rt" | "font"
        ) || time_ms(marker).is_some();
        if marker == "br" {
            text.push(' ');
        } else if !recognized {
            text.push('<');
            text.push_str(inside);
            text.push('>');
        }
        rest = after;
    }
    text.push_str(rest);
    text.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn captions(bytes: &[u8]) -> Result<Vec<Caption>> {
    let normalized = transcript_text(bytes)?
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut captions = Vec::new();
    let mut lines = normalized.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((start, end)) = line.split_once("-->") else {
            continue;
        };
        let start = time_ms(start.trim()).context("Invalid caption start time")?;
        let end = time_ms(end.split_whitespace().next().unwrap_or_default())
            .context("Invalid caption end time")?;
        ensure!(end > start, "Caption end must follow its start");
        let mut body = String::new();
        while lines.peek().is_some_and(|line| !line.trim().is_empty()) {
            let line = lines.next().unwrap_or_default();
            if !body.is_empty() {
                body.push(' ');
            }
            body.push_str(line.trim());
        }
        let text = cue_text(&body);
        if !text.is_empty() {
            ensure!(text.len() <= 2400, "Use shorter caption cues");
            captions.push(Caption {
                start_ms: start,
                end_ms: end,
                text,
            });
        }
        ensure!(
            captions.len() <= MAX_CUES,
            "Choose a caption file with up to 12,000 cues"
        );
    }
    ensure!(
        !captions.is_empty(),
        "No timed text was found. Choose a WebVTT or SRT caption file."
    );
    captions.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    Ok(captions)
}

pub fn index_transcript(name: &str, bytes: &[u8]) -> Result<(Vec<FilePassage>, MaterialDetails)> {
    let passages = if has_timestamps(name) {
        let mut passages: Vec<FilePassage> = Vec::new();
        for cue in captions(bytes)? {
            if let Some(chunk) = passages.last_mut().filter(|chunk| {
                (chunk.first_line - 1) / 60_000 == cue.start_ms / 60_000
                    && chunk.text.len() + cue.text.len() < 2400
            }) {
                chunk.last_line = chunk.last_line.max(cue.end_ms + 1);
                chunk.text.push('\n');
                chunk.text.push_str(&cue.text);
            } else {
                passages.push(FilePassage {
                    page: None,
                    first_line: cue.start_ms + 1,
                    last_line: cue.end_ms + 1,
                    text: cue.text,
                });
            }
        }
        passages
    } else {
        crate::projects::text_passages(transcript_text(bytes)?, None)
    };
    let mut details = MaterialDetails::new(name, &passages, String::new());
    if !details.role.excluded() {
        details.role = MaterialRole::Notes;
    }
    Ok((passages, details))
}

pub(crate) fn timestamp_locator(first: u32, last: u32) -> Option<String> {
    (first > 0 && last > first && last <= MAX_LECTURE_MS + 1)
        .then(|| format!("time:{}-{}", first - 1, last - 1))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LectureNote {
    pub id: String,
    pub position_ms: u32,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecallReference {
    pub kind: &'static str,
    pub start_ms: Option<u32>,
    pub end_ms: Option<u32>,
    pub text: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BackupLecture {
    position: u32,
    notes: Vec<BackupLectureNote>,
    transcripts: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct BackupLectureNote {
    position: u32,
    body: String,
}

impl BackupLecture {
    pub(crate) fn transcripts(&self) -> impl Iterator<Item = &str> {
        self.transcripts.iter().map(String::as_str)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            self.position <= MAX_LECTURE_MS
                && self.notes.len() <= 1000
                && self.transcripts.len() <= 500
                && self
                    .notes
                    .iter()
                    .all(|note| { note.position <= MAX_LECTURE_MS && valid_note_body(&note.body) }),
            "Invalid lecture state in backup"
        );
        Ok(())
    }

    pub(crate) fn restore(
        &self,
        tx: &rusqlite::Transaction<'_>,
        file: &str,
        ids: &std::collections::HashMap<String, String>,
    ) -> Result<()> {
        if self.position > 0 {
            tx.execute(
                "INSERT INTO course_lecture_progress(file,position) VALUES(?1,?2)",
                params![file, self.position],
            )?;
        }
        for note in &self.notes {
            tx.execute(
                "INSERT INTO course_lecture_notes(id,file,position,body) VALUES(?1,?2,?3,?4)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    file,
                    note.position,
                    note.body
                ],
            )?;
        }
        for transcript in &self.transcripts {
            let transcript = ids.get(transcript).context("Missing lecture transcript")?;
            tx.execute(
                "INSERT INTO course_lecture_transcripts(transcript,lecture) VALUES(?1,?2)",
                params![transcript, file],
            )?;
        }
        Ok(())
    }
}

fn valid_note_body(body: &str) -> bool {
    !body.trim().is_empty() && body.len() <= 4000 && !body.contains('\0')
}

impl Store {
    pub fn course_lecture_file(&self, project: &str, id: &str) -> Result<ProjectFile> {
        self.ensure_active_project(project)?;
        valid_id(id)?;
        let file = self.project_file(id)?;
        ensure!(
            file.folder_id == project
                && file.linked_path.is_none()
                && media_type(&file.name).is_some(),
            "Choose an imported lecture from this course"
        );
        Ok(file)
    }

    pub fn open_course_lecture_media(
        &self,
        project: &str,
        id: &str,
    ) -> Result<(File, u64, &'static str)> {
        let file = self.course_lecture_file(project, id)?;
        valid_id(project)?;
        valid_name(&file.name)?;
        let relative = Path::new(project).join(id).join(&file.name);
        let (stream, length) =
            linked::open_scoped(&self.project_root()?, None, &relative, MAX_MEDIA_BYTES)?;
        ensure!(
            length == file.bytes && length > 0,
            "Lecture recording changed"
        );
        Ok((
            stream,
            length,
            media_type(&file.name).context("Unsupported lecture format")?,
        ))
    }

    pub fn lecture_position(&self, lecture: &str) -> Result<u32> {
        Ok(self
            .conn
            .query_row(
                "SELECT position FROM course_lecture_progress WHERE file=?1",
                [lecture],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0))
    }

    pub fn save_lecture_position(&self, project: &str, file: &str, position: u32) -> Result<()> {
        self.course_lecture_file(project, file)?;
        ensure!(position <= MAX_LECTURE_MS, "Invalid lecture time");
        self.conn.execute(
            "INSERT INTO course_lecture_progress(file,position) VALUES(?1,?2)
             ON CONFLICT(file) DO UPDATE SET position=excluded.position",
            params![file, position],
        )?;
        Ok(())
    }

    pub fn lecture_notes(&self, lecture: &str) -> Result<Vec<LectureNote>> {
        let mut statement = self.conn.prepare(
            "SELECT id,position,body FROM course_lecture_notes WHERE file=?1 ORDER BY position,rowid LIMIT 1000"
        )?;
        Ok(statement
            .query_map([lecture], |r| {
                Ok(LectureNote {
                    id: r.get(0)?,
                    position_ms: r.get(1)?,
                    body: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn backup_lecture(&self, lecture: &str) -> Result<Option<BackupLecture>> {
        let position = self.lecture_position(lecture)?;
        let notes = self
            .lecture_notes(lecture)?
            .into_iter()
            .map(|note| BackupLectureNote {
                position: note.position_ms,
                body: note.body,
            })
            .collect::<Vec<_>>();
        let transcripts = self
            .conn
            .prepare(
                "SELECT transcript FROM course_lecture_transcripts WHERE lecture=?1 ORDER BY rowid",
            )?
            .query_map([lecture], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(
            (position > 0 || !notes.is_empty() || !transcripts.is_empty()).then_some(
                BackupLecture {
                    position,
                    notes,
                    transcripts,
                },
            ),
        )
    }

    pub fn add_lecture_note(
        &self,
        project: &str,
        lecture: &str,
        position_ms: u32,
        body: &str,
    ) -> Result<LectureNote> {
        self.course_lecture_file(project, lecture)?;
        let body = body.trim();
        ensure!(
            position_ms <= MAX_LECTURE_MS && valid_note_body(body),
            "Write a note of up to 4,000 bytes"
        );
        let count: u32 = self.conn.query_row(
            "SELECT count(*) FROM course_lecture_notes WHERE file=?1",
            [lecture],
            |r| r.get(0),
        )?;
        ensure!(count < 1000, "A lecture can have up to 1,000 notes");
        let id = uuid::Uuid::new_v4().to_string();
        self.conn.execute(
            "INSERT INTO course_lecture_notes(id,file,position,body) VALUES(?1,?2,?3,?4)",
            params![id, lecture, position_ms, body],
        )?;
        Ok(LectureNote {
            id,
            position_ms,
            body: body.to_owned(),
        })
    }

    pub fn remove_lecture_note(&self, project: &str, lecture: &str, note: &str) -> Result<()> {
        self.course_lecture_file(project, lecture)?;
        self.conn.execute(
            "DELETE FROM course_lecture_notes WHERE file=?1 AND id=?2",
            params![lecture, note],
        )?;
        Ok(())
    }

    pub fn lecture_transcript(&self, lecture: &str) -> Result<Option<ProjectFile>> {
        self.conn.query_row(
            "SELECT transcript FROM course_lecture_transcripts WHERE lecture=?1 ORDER BY rowid DESC LIMIT 1",
            [lecture],
            |r| r.get::<_, String>(0),
        ).optional()?.map(|id| self.project_file(&id)).transpose()
    }

    pub fn lecture_for_transcript(
        &self,
        project: &str,
        transcript: &str,
    ) -> Result<Option<ProjectFile>> {
        self.ensure_active_project(project)?;
        valid_id(transcript)?;
        self.conn.query_row(
            "SELECT lecture FROM course_lecture_transcripts JOIN project_files f ON f.id=lecture
             WHERE transcript=?1 AND f.folder_id=?2 AND f.folder_id=(SELECT folder_id FROM project_files WHERE id=transcript)",
            params![transcript, project],
            |r| r.get::<_, String>(0),
        ).optional()?.map(|id| self.course_lecture_file(project, &id)).transpose()
    }

    pub fn attach_lecture_transcript(
        &self,
        project: &str,
        lecture: &str,
        transcript: &str,
    ) -> Result<()> {
        self.course_lecture_file(project, lecture)?;
        let file = self.project_file(transcript)?;
        ensure!(
            file.folder_id == project && file.linked_path.is_none() && is_transcript(&file.name),
            "Choose a transcript from this course"
        );
        let existing = self.lecture_for_transcript(project, transcript)?;
        ensure!(
            existing.is_none_or(|file| file.id == lecture),
            "This transcript is attached to another lecture"
        );
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM course_lecture_transcripts WHERE transcript=?1",
            [transcript],
        )?;
        tx.execute(
            "INSERT INTO course_lecture_transcripts(transcript,lecture) VALUES(?1,?2)",
            params![transcript, lecture],
        )?;
        tx.execute(
            "DELETE FROM course_outline_cache WHERE project=?1",
            [project],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn lecture_recall_references(
        &self,
        project: &str,
        lecture: &str,
        position_ms: u32,
    ) -> Result<Vec<RecallReference>> {
        let media = self.course_lecture_file(project, lecture)?;
        ensure!(position_ms <= MAX_LECTURE_MS, "Invalid lecture time");
        // Apply the media role as well as the transcript role. An excluded recording
        // stays playable but its associated material cannot supply a recall question.
        self.course_lecture_transcript_access(project, &media.id)?;
        let start = position_ms / CHAPTER_MS * CHAPTER_MS;
        let end = start + CHAPTER_MS;
        if let Some(track) = self.lecture_transcript(lecture)?
            && self.course_file_access(project, &track.id).is_ok()
        {
            let parts = if has_timestamps(&track.name) {
                let mut statement = self.conn.prepare(
                    "SELECT first_line,last_line,content FROM project_chunks WHERE file_id=?1
                     AND first_line<=?2 AND last_line>?3 ORDER BY first_line,rowid LIMIT 5",
                )?;
                statement
                    .query_map(params![track.id, end, start + 1], |r| {
                        Ok(RecallReference {
                            kind: "transcript",
                            start_ms: Some(r.get::<_, u32>(0)?.saturating_sub(1)),
                            end_ms: Some(r.get::<_, u32>(1)?.saturating_sub(1)),
                            text: r.get::<_, String>(2)?.chars().take(600).collect(),
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            } else {
                self.course_file_references(project, &track.id, None, "")?
                    .into_iter()
                    .map(|r| RecallReference {
                        kind: "transcript",
                        start_ms: None,
                        end_ms: None,
                        text: r.snippet,
                    })
                    .collect()
            };
            if !parts.is_empty() {
                return Ok(parts);
            }
        }
        Ok(self
            .lecture_notes(lecture)?
            .into_iter()
            .filter(|note| start <= note.position_ms && note.position_ms < end)
            .filter(|note| !crate::course_materials::contains_key(&note.body))
            .take(5)
            .map(|note| RecallReference {
                kind: "note",
                start_ms: Some(note.position_ms),
                end_ms: None,
                text: note.body.chars().take(600).collect(),
            })
            .collect())
    }
}
