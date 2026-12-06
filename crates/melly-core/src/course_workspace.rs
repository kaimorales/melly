//! Course workspace state: overview activity, course-scoped chats, and practice quizzes.
use crate::{
    courses::Course,
    projects::valid_id,
    storage::Store,
    study::{StudySource, knowledge},
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS course_chats(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        concept TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS course_chats_project ON course_chats(project_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS course_chat_messages(
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES course_chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        sources TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS course_chat_messages_chat ON course_chat_messages(chat_id, created_at ASC);
    CREATE TABLE IF NOT EXISTS course_quizzes(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES course_chats(id) ON DELETE SET NULL,
        concept TEXT,
        title TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        graded_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS course_quizzes_project ON course_quizzes(project_id, created_at DESC);
";

const ACTIVITY_DAYS: usize = 112;
const DAY_SECS: i64 = 86_400;
const DAY_MS: i64 = 86_400_000;
const MAX_CHAT_TITLE: usize = 120;
const MAX_QUIZ_TITLE: usize = 160;
const MAX_CONCEPT_LEN: usize = 180;
const MAX_MESSAGE_BYTES: usize = 512_000;
const MAX_ANSWER_BYTES: usize = 16_384;
const MAX_FEEDBACK_BYTES: usize = 16_384;
const MAX_QUIZ_QUESTIONS: usize = 50;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityDay {
    pub date: String,
    pub count: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassSummary {
    pub course: Course,
    pub total_topics: usize,
    pub mastered_topics: usize,
    pub practiced_topics: usize,
    pub due_count: usize,
    pub days_until_exam: Option<i64>,
    pub next_topic_concept: Option<String>,
    pub next_topic_label: Option<String>,
    pub file_count: usize,
    pub chat_count: usize,
    pub quiz_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseOverview {
    pub activity: Vec<ActivityDay>,
    pub active_days: u32,
    pub streak_days: u32,
    pub classes: Vec<ClassSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseChatSummary {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub concept: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub preview: String,
    pub message_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseChatMessage {
    pub id: String,
    pub chat_id: String,
    pub role: String,
    pub content: String,
    pub sources: Vec<StudySource>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseChatDetail {
    pub chat: CourseChatSummary,
    pub messages: Vec<CourseChatMessage>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseChatTurn {
    pub chat: CourseChatSummary,
    pub user_message: CourseChatMessage,
    pub assistant_message: CourseChatMessage,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizQuestionData {
    pub id: String,
    pub prompt: String,
    pub kind: String,
    pub rubric: String,
    pub hint: String,
    pub solution: String,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub correct_choice: Option<usize>,
    #[serde(default)]
    pub answer: String,
    #[serde(default)]
    pub used_hint: bool,
    #[serde(default)]
    pub verdict: Option<String>,
    #[serde(default)]
    pub feedback: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizData {
    pub questions: Vec<QuizQuestionData>,
    #[serde(default)]
    pub sources: Vec<StudySource>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizQuestionView {
    pub id: String,
    pub prompt: String,
    pub kind: String,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub correct_choice: Option<usize>,
    pub hint: Option<String>,
    pub answer: String,
    pub used_hint: bool,
    pub verdict: Option<String>,
    pub feedback: Option<String>,
    pub solution: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseQuizSummary {
    pub id: String,
    pub project_id: String,
    pub chat_id: Option<String>,
    pub concept: Option<String>,
    pub title: String,
    pub question_count: usize,
    pub correct_count: Option<usize>,
    pub created_at: i64,
    pub graded_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseQuizView {
    pub id: String,
    pub project_id: String,
    pub chat_id: Option<String>,
    pub concept: Option<String>,
    pub title: String,
    pub created_at: i64,
    pub graded_at: Option<i64>,
    pub questions: Vec<QuizQuestionView>,
    pub sources: Vec<StudySource>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuizAnswerInput {
    pub question_id: String,
    pub answer: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizGradeResult {
    pub question_id: String,
    pub verdict: String,
    pub feedback: String,
}

struct QuizRow {
    id: String,
    project_id: String,
    chat_id: Option<String>,
    concept: Option<String>,
    title: String,
    data: QuizData,
    created_at: i64,
    graded_at: Option<i64>,
}

fn current_time() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn clean_title(value: &str, max_chars: usize, fallback: Option<&str>) -> Result<String> {
    let trimmed = value.trim();
    ensure!(
        !trimmed.contains('\0') && !trimmed.chars().any(char::is_control),
        "Title contains invalid characters"
    );
    if trimmed.is_empty() {
        if let Some(default_title) = fallback {
            return Ok(default_title.into());
        }
        anyhow::bail!("Enter a title");
    }
    ensure!(trimmed.chars().count() <= max_chars, "Title is too long");
    Ok(trimmed.into())
}

fn clean_concept(concept: Option<&str>) -> Result<Option<String>> {
    let Some(raw) = concept else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    ensure!(
        trimmed.len() <= MAX_CONCEPT_LEN && !trimmed.chars().any(char::is_control),
        "Invalid concept name"
    );
    Ok(Some(trimmed.into()))
}

fn preview_text(text: &str) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = compact.chars().take(160).collect();
    if compact.chars().count() > 160 {
        out.push('…');
    }
    out
}

fn row_chat_summary(row: &Row<'_>) -> rusqlite::Result<CourseChatSummary> {
    let raw_preview: String = row.get(6)?;
    Ok(CourseChatSummary {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        concept: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        preview: preview_text(&raw_preview),
        message_count: row.get(7)?,
    })
}

fn row_chat_message(row: &Row<'_>) -> rusqlite::Result<CourseChatMessage> {
    let raw_sources: String = row.get(4)?;
    Ok(CourseChatMessage {
        id: row.get(0)?,
        chat_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        sources: serde_json::from_str(&raw_sources).unwrap_or_default(),
        created_at: row.get(5)?,
    })
}

fn decode_quiz_row(row: &Row<'_>) -> rusqlite::Result<QuizRow> {
    let raw_data: String = row.get(5)?;
    let data = serde_json::from_str(&raw_data).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(QuizRow {
        id: row.get(0)?,
        project_id: row.get(1)?,
        chat_id: row.get(2)?,
        concept: row.get(3)?,
        title: row.get(4)?,
        data,
        created_at: row.get(6)?,
        graded_at: row.get(7)?,
    })
}

fn quiz_summary(row: &QuizRow) -> CourseQuizSummary {
    let correct_count = row.graded_at.map(|_| {
        row.data
            .questions
            .iter()
            .filter(|q| q.verdict.as_deref() == Some("correct"))
            .count()
    });
    CourseQuizSummary {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        chat_id: row.chat_id.clone(),
        concept: row.concept.clone(),
        title: row.title.clone(),
        question_count: row.data.questions.len(),
        correct_count,
        created_at: row.created_at,
        graded_at: row.graded_at,
    }
}

fn quiz_view(row: QuizRow) -> CourseQuizView {
    let graded = row.graded_at.is_some();
    let questions = row
        .data
        .questions
        .into_iter()
        .map(|q| QuizQuestionView {
            id: q.id,
            prompt: q.prompt,
            kind: q.kind,
            choices: q.choices,
            correct_choice: if graded { q.correct_choice } else { None },
            hint: q.used_hint.then_some(q.hint),
            answer: q.answer,
            used_hint: q.used_hint,
            verdict: q.verdict,
            feedback: q.feedback,
            solution: graded.then_some(q.solution),
        })
        .collect();
    CourseQuizView {
        id: row.id,
        project_id: row.project_id,
        chat_id: row.chat_id,
        concept: row.concept,
        title: row.title,
        created_at: row.created_at,
        graded_at: row.graded_at,
        questions,
        sources: row.data.sources,
    }
}

fn load_chat_summary(db: &Connection, project: &str, chat_id: &str) -> Result<CourseChatSummary> {
    db.query_row(
        "SELECT c.id, c.project_id, c.title, c.concept, c.created_at, c.updated_at,
                coalesce((SELECT m.content FROM course_chat_messages m WHERE m.chat_id=c.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1), ''),
                (SELECT count(*) FROM course_chat_messages m WHERE m.chat_id=c.id)
         FROM course_chats c
         WHERE c.project_id=?1 AND c.id=?2",
        [project, chat_id],
        row_chat_summary,
    )
    .optional()?
    .context("Chat not found")
}

fn load_quiz_row(db: &Connection, project: &str, quiz_id: &str) -> Result<QuizRow> {
    db.query_row(
        "SELECT id, project_id, chat_id, concept, title, data, created_at, graded_at
         FROM course_quizzes
         WHERE project_id=?1 AND id=?2",
        [project, quiz_id],
        decode_quiz_row,
    )
    .optional()?
    .context("Quiz not found")
}

fn normalize_verdict(verdict: &str) -> String {
    match verdict.trim().to_ascii_lowercase().as_str() {
        "correct" => "correct".into(),
        "partial" => "partial".into(),
        "incorrect" => "incorrect".into(),
        _ => "uncertain".into(),
    }
}

fn clip_assessment_field(text: &str, max_bytes: usize) -> String {
    let clean = text.replace('\0', "");
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return "Practice test item".into();
    }
    if trimmed.len() <= max_bytes {
        return trimmed.into();
    }
    let mut end = max_bytes;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    let clipped = trimmed[..end].trim();
    if clipped.is_empty() {
        "Practice test item".into()
    } else {
        clipped.into()
    }
}

fn record_activity_timestamps(
    db: &Connection,
    sql: &str,
    start_ms: i64,
    end_ms: i64,
    offset_ms: i64,
    start_day: i64,
    counts: &mut [u32; ACTIVITY_DAYS],
) -> Result<()> {
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query(params![start_ms, end_ms])?;
    while let Some(row) = rows.next()? {
        let at: i64 = row.get(0)?;
        let day = (at - offset_ms).div_euclid(DAY_MS);
        if let Ok(idx) = usize::try_from(day - start_day)
            && let Some(slot) = counts.get_mut(idx)
        {
            *slot = slot.saturating_add(1);
        }
    }
    Ok(())
}

impl Store {
    pub fn course_overview(&self, timezone_offset: Option<i16>) -> Result<CourseOverview> {
        let offset = i64::from(timezone_offset.unwrap_or(0)).clamp(-840, 840);
        let now = current_time();
        let today_day = (now / 1000 - offset * 60).div_euclid(DAY_SECS);
        let start_day = today_day - (ACTIVITY_DAYS as i64 - 1);
        let offset_ms = offset * 60_000;
        let start_ms = start_day * DAY_MS + offset_ms;
        let end_ms = (today_day + 1) * DAY_MS + offset_ms;

        let mut counts = [0u32; ACTIVITY_DAYS];
        let activity_queries = [
            "SELECT m.created_at
             FROM course_chat_messages m
             JOIN course_chats c ON c.id=m.chat_id
             JOIN folders f ON f.id=c.project_id
             LEFT JOIN project_state p ON p.folder_id=f.id
             WHERE m.role='user' AND coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0
               AND m.created_at>=?1 AND m.created_at<?2",
            "SELECT q.graded_at
             FROM course_quizzes q
             JOIN folders f ON f.id=q.project_id
             LEFT JOIN project_state p ON p.folder_id=f.id
             WHERE q.graded_at IS NOT NULL AND coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0
               AND q.graded_at>=?1 AND q.graded_at<?2",
            "SELECT a.at
             FROM concept_attempts a
             JOIN folders f ON f.id=a.project
             LEFT JOIN project_state p ON p.folder_id=f.id
             WHERE coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0
               AND a.at>=?1 AND a.at<?2",
            "SELECT n.updated_at
             FROM study_notes n
             JOIN folders f ON f.id=n.project_id
             LEFT JOIN project_state p ON p.folder_id=f.id
             WHERE coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0
               AND n.updated_at>=?1 AND n.updated_at<?2",
        ];
        for sql in activity_queries {
            record_activity_timestamps(
                &self.conn,
                sql,
                start_ms,
                end_ms,
                offset_ms,
                start_day,
                &mut counts,
            )?;
        }

        let has_lecture_note_created_at: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('course_lecture_notes') WHERE name='created_at')",
            [],
            |row| row.get(0),
        )?;
        if has_lecture_note_created_at {
            record_activity_timestamps(
                &self.conn,
                "SELECT ln.created_at
                 FROM course_lecture_notes ln
                 JOIN project_files pf ON pf.id=ln.file
                 JOIN folders f ON f.id=pf.folder_id
                 LEFT JOIN project_state p ON p.folder_id=f.id
                 WHERE ln.created_at IS NOT NULL AND coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0
                   AND ln.created_at>=?1 AND ln.created_at<?2",
                start_ms,
                end_ms,
                offset_ms,
                start_day,
                &mut counts,
            )?;
        }

        let mut date_stmt = self.conn.prepare("SELECT date(?1 * 86400, 'unixepoch')")?;
        let mut activity = Vec::with_capacity(ACTIVITY_DAYS);
        for (idx, count) in counts.into_iter().enumerate() {
            let day = start_day + idx as i64;
            let date: String = date_stmt.query_row([day], |row| row.get(0))?;
            activity.push(ActivityDay { date, count });
        }

        let active_days = activity.iter().filter(|d| d.count > 0).count() as u32;
        let streak_days = if activity.last().is_some_and(|d| d.count > 0) {
            activity.iter().rev().take_while(|d| d.count > 0).count() as u32
        } else {
            activity
                .iter()
                .rev()
                .skip(1)
                .take_while(|d| d.count > 0)
                .count() as u32
        };

        let courses = self.courses()?;
        let mut classes = Vec::with_capacity(courses.len());
        let clamped_offset = Some(offset as i16);
        for course in courses {
            let plan = self.course_study_plan(&course.id)?;
            let progress = self.course_progress(&course.id)?;
            let agenda = self.course_exam_agenda(&course.id, None, clamped_offset)?;

            let parent_ids: HashSet<&str> = plan
                .nodes
                .iter()
                .filter_map(|n| n.parent_id.as_deref())
                .collect();
            let leaves: Vec<_> = plan
                .nodes
                .iter()
                .filter(|n| !parent_ids.contains(n.id.as_str()))
                .collect();
            let progress_by_concept: HashMap<String, _> = progress
                .concepts
                .iter()
                .map(|c| (c.name.to_lowercase(), c))
                .collect();

            let total_topics = leaves.len();
            let mastered_topics = leaves
                .iter()
                .filter(|n| {
                    progress_by_concept
                        .get(&n.concept.to_lowercase())
                        .is_some_and(|c| c.mastered)
                })
                .count();
            let practiced_topics = leaves
                .iter()
                .filter(|n| {
                    progress_by_concept
                        .get(&n.concept.to_lowercase())
                        .is_some_and(|c| c.demonstrated && !c.mastered)
                })
                .count();

            let next_topic_concept = agenda.items.first().map(|item| item.concept.clone());
            let next_topic_label = next_topic_concept.as_deref().map(|concept| {
                let key = concept.to_lowercase();
                plan.nodes
                    .iter()
                    .find(|n| n.concept.to_lowercase() == key)
                    .map(|n| n.label.clone())
                    .or_else(|| progress_by_concept.get(&key).map(|c| c.label.clone()))
                    .unwrap_or_else(|| crate::course_plan::historical_label(concept))
            });

            let file_count: usize = self.conn.query_row(
                "SELECT count(*) FROM project_files WHERE folder_id=?1",
                [&course.id],
                |row| row.get(0),
            )?;
            let chat_count: usize = self.conn.query_row(
                "SELECT count(*) FROM course_chats WHERE project_id=?1",
                [&course.id],
                |row| row.get(0),
            )?;
            let quiz_count: usize = self.conn.query_row(
                "SELECT count(*) FROM course_quizzes WHERE project_id=?1",
                [&course.id],
                |row| row.get(0),
            )?;

            classes.push(ClassSummary {
                course,
                total_topics,
                mastered_topics,
                practiced_topics,
                due_count: progress.due_count,
                days_until_exam: agenda.days_until_exam,
                next_topic_concept,
                next_topic_label,
                file_count,
                chat_count,
                quiz_count,
            });
        }

        Ok(CourseOverview {
            activity,
            active_days,
            streak_days,
            classes,
        })
    }

    pub fn course_chats(&self, project: &str) -> Result<Vec<CourseChatSummary>> {
        self.ensure_active_project(project)?;
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.project_id, c.title, c.concept, c.created_at, c.updated_at,
                    coalesce((SELECT m.content FROM course_chat_messages m WHERE m.chat_id=c.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1), ''),
                    (SELECT count(*) FROM course_chat_messages m WHERE m.chat_id=c.id)
             FROM course_chats c
             WHERE c.project_id=?1
             ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC
             LIMIT 500",
        )?;
        let chats = stmt
            .query_map([project], row_chat_summary)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(chats)
    }

    pub fn course_chat_detail(&self, project: &str, chat_id: &str) -> Result<CourseChatDetail> {
        self.ensure_active_project(project)?;
        valid_id(chat_id)?;
        let chat = load_chat_summary(&self.conn, project, chat_id)?;
        let mut stmt = self.conn.prepare(
            "SELECT id, chat_id, role, content, sources, created_at
             FROM course_chat_messages
             WHERE chat_id=?1
             ORDER BY created_at ASC, rowid ASC",
        )?;
        let messages = stmt
            .query_map([chat_id], row_chat_message)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(CourseChatDetail { chat, messages })
    }

    pub fn course_create_chat(
        &self,
        project: &str,
        title: &str,
        concept: Option<&str>,
    ) -> Result<CourseChatSummary> {
        self.ensure_active_project(project)?;
        let title = clean_title(title, MAX_CHAT_TITLE, Some("New chat"))?;
        let concept = clean_concept(concept)?;
        let id = Uuid::new_v4().to_string();
        let now = current_time();
        self.conn.execute(
            "INSERT INTO course_chats(id, project_id, title, concept, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, project, title, concept, now, now],
        )?;
        load_chat_summary(&self.conn, project, &id)
    }

    pub fn course_rename_chat(
        &self,
        project: &str,
        chat_id: &str,
        title: &str,
    ) -> Result<CourseChatSummary> {
        self.ensure_active_project(project)?;
        valid_id(chat_id)?;
        let title = clean_title(title, MAX_CHAT_TITLE, None)?;
        let now = current_time();
        let changed = self.conn.execute(
            "UPDATE course_chats SET title=?1, updated_at=?2 WHERE id=?3 AND project_id=?4",
            params![title, now, chat_id, project],
        )?;
        ensure!(changed == 1, "Chat not found");
        load_chat_summary(&self.conn, project, chat_id)
    }

    pub fn course_delete_chat(&self, project: &str, chat_id: &str) -> Result<()> {
        self.ensure_active_project(project)?;
        valid_id(chat_id)?;
        let changed = self.conn.execute(
            "DELETE FROM course_chats WHERE id=?1 AND project_id=?2",
            params![chat_id, project],
        )?;
        ensure!(changed == 1, "Chat not found");
        Ok(())
    }

    pub fn course_append_chat_message(
        &self,
        project: &str,
        chat_id: &str,
        role: &str,
        content: &str,
        sources: &[StudySource],
    ) -> Result<CourseChatMessage> {
        self.ensure_active_project(project)?;
        valid_id(chat_id)?;
        ensure!(
            matches!(role, "user" | "assistant" | "system"),
            "Invalid message role"
        );
        ensure!(
            content.len() <= MAX_MESSAGE_BYTES && !content.contains('\0'),
            "Message content is too long or contains invalid characters"
        );

        let tx = self.conn.unchecked_transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM course_chats WHERE id=?1 AND project_id=?2)",
            [chat_id, project],
            |row| row.get(0),
        )?;
        ensure!(exists, "Chat not found");

        let last_created: i64 = tx.query_row(
            "SELECT coalesce(max(created_at), 0) FROM course_chat_messages WHERE chat_id=?1",
            [chat_id],
            |row| row.get(0),
        )?;
        let created_at = current_time().max(last_created + 1);
        let id = Uuid::new_v4().to_string();
        let sources_json = serde_json::to_string(sources)?;
        tx.execute(
            "INSERT INTO course_chat_messages(id, chat_id, role, content, sources, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, chat_id, role, content, sources_json, created_at],
        )?;
        tx.execute(
            "UPDATE course_chats SET updated_at=?1 WHERE id=?2 AND project_id=?3",
            params![created_at, chat_id, project],
        )?;
        tx.commit()?;

        Ok(CourseChatMessage {
            id,
            chat_id: chat_id.into(),
            role: role.into(),
            content: content.into(),
            sources: sources.to_vec(),
            created_at,
        })
    }

    pub fn course_quizzes(&self, project: &str) -> Result<Vec<CourseQuizSummary>> {
        self.ensure_active_project(project)?;
        let mut stmt = self.conn.prepare(
            "SELECT id, project_id, chat_id, concept, title, data, created_at, graded_at
             FROM course_quizzes
             WHERE project_id=?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT 500",
        )?;
        let rows = stmt
            .query_map([project], decode_quiz_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.iter().map(quiz_summary).collect())
    }

    pub fn course_quiz_detail(&self, project: &str, quiz_id: &str) -> Result<CourseQuizView> {
        self.ensure_active_project(project)?;
        valid_id(quiz_id)?;
        let row = load_quiz_row(&self.conn, project, quiz_id)?;
        Ok(quiz_view(row))
    }

    pub fn course_quiz_raw(
        &self,
        project: &str,
        quiz_id: &str,
    ) -> Result<(CourseQuizSummary, QuizData)> {
        self.ensure_active_project(project)?;
        valid_id(quiz_id)?;
        let row = load_quiz_row(&self.conn, project, quiz_id)?;
        let summary = quiz_summary(&row);
        Ok((summary, row.data))
    }

    pub fn course_create_quiz(
        &self,
        project: &str,
        chat_id: Option<&str>,
        concept: Option<&str>,
        title: &str,
        data: &QuizData,
    ) -> Result<CourseQuizView> {
        self.ensure_active_project(project)?;
        if let Some(cid) = chat_id {
            valid_id(cid)?;
            let exists: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM course_chats WHERE id=?1 AND project_id=?2)",
                [cid, project],
                |row| row.get(0),
            )?;
            ensure!(exists, "Chat not found");
        }
        let concept = clean_concept(concept)?;
        let title = clean_title(title, MAX_QUIZ_TITLE, Some("Practice test"))?;
        ensure!(
            !data.questions.is_empty() && data.questions.len() <= MAX_QUIZ_QUESTIONS,
            "A practice test needs between 1 and 50 questions"
        );
        let mut seen_ids = HashSet::with_capacity(data.questions.len());
        for q in &data.questions {
            ensure!(
                !q.id.trim().is_empty() && !q.id.contains('\0') && seen_ids.insert(q.id.as_str()),
                "Each question needs a unique identifier"
            );
            ensure!(
                !q.prompt.trim().is_empty() && !q.prompt.contains('\0'),
                "Each question needs a prompt"
            );
        }

        let id = Uuid::new_v4().to_string();
        let created_at = current_time();
        let data_json = serde_json::to_string(data)?;
        self.conn.execute(
            "INSERT INTO course_quizzes(id, project_id, chat_id, concept, title, data, created_at, graded_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
            params![id, project, chat_id, concept, title, data_json, created_at],
        )?;
        Ok(quiz_view(QuizRow {
            id,
            project_id: project.into(),
            chat_id: chat_id.map(str::to_string),
            concept,
            title,
            data: data.clone(),
            created_at,
            graded_at: None,
        }))
    }

    pub fn course_quiz_save_draft(
        &self,
        project: &str,
        quiz_id: &str,
        answers: &[QuizAnswerInput],
    ) -> Result<()> {
        self.ensure_active_project(project)?;
        valid_id(quiz_id)?;
        for answer in answers {
            ensure!(
                answer.answer.len() <= MAX_ANSWER_BYTES && !answer.answer.contains('\0'),
                "Answer is too long or contains invalid characters"
            );
        }

        let tx = self.conn.unchecked_transaction()?;
        let mut row = load_quiz_row(&tx, project, quiz_id)?;
        ensure!(row.graded_at.is_none(), "This quiz has already been graded");

        let by_id: HashMap<&str, &str> = answers
            .iter()
            .map(|a| (a.question_id.as_str(), a.answer.as_str()))
            .collect();
        for question in &mut row.data.questions {
            if let Some(answer) = by_id.get(question.id.as_str()) {
                question.answer = (*answer).into();
            }
        }
        let data_json = serde_json::to_string(&row.data)?;
        tx.execute(
            "UPDATE course_quizzes SET data=?1 WHERE id=?2 AND project_id=?3",
            params![data_json, quiz_id, project],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn course_quiz_reveal_hint(
        &self,
        project: &str,
        quiz_id: &str,
        question_id: &str,
    ) -> Result<CourseQuizView> {
        self.ensure_active_project(project)?;
        valid_id(quiz_id)?;
        let tx = self.conn.unchecked_transaction()?;
        let mut row = load_quiz_row(&tx, project, quiz_id)?;
        let question = row
            .data
            .questions
            .iter_mut()
            .find(|q| q.id == question_id)
            .context("Question not found")?;
        if !question.used_hint {
            question.used_hint = true;
            let data_json = serde_json::to_string(&row.data)?;
            tx.execute(
                "UPDATE course_quizzes SET data=?1 WHERE id=?2 AND project_id=?3",
                params![data_json, quiz_id, project],
            )?;
        }
        tx.commit()?;
        Ok(quiz_view(row))
    }

    pub fn course_quiz_apply_grades(
        &self,
        project: &str,
        quiz_id: &str,
        answers: &[QuizAnswerInput],
        grades: &[QuizGradeResult],
    ) -> Result<CourseQuizView> {
        self.ensure_active_project(project)?;
        valid_id(quiz_id)?;
        for answer in answers {
            ensure!(
                answer.answer.len() <= MAX_ANSWER_BYTES && !answer.answer.contains('\0'),
                "Answer is too long or contains invalid characters"
            );
        }
        for grade in grades {
            ensure!(
                grade.feedback.len() <= MAX_FEEDBACK_BYTES && !grade.feedback.contains('\0'),
                "Feedback is too long or contains invalid characters"
            );
        }

        let tx = self.conn.unchecked_transaction()?;
        let mut row = load_quiz_row(&tx, project, quiz_id)?;
        ensure!(row.graded_at.is_none(), "This quiz has already been graded");

        let answers_by_id: HashMap<&str, &str> = answers
            .iter()
            .map(|a| (a.question_id.as_str(), a.answer.as_str()))
            .collect();
        let grades_by_id: HashMap<&str, &QuizGradeResult> =
            grades.iter().map(|g| (g.question_id.as_str(), g)).collect();

        for question in &mut row.data.questions {
            if let Some(answer) = answers_by_id.get(question.id.as_str()) {
                question.answer = (*answer).into();
            }
            if let Some(grade) = grades_by_id.get(question.id.as_str()) {
                question.verdict = Some(normalize_verdict(&grade.verdict));
                question.feedback = Some(grade.feedback.clone());
            }
        }

        let graded_at = current_time();
        let data_json = serde_json::to_string(&row.data)?;
        let changed = tx.execute(
            "UPDATE course_quizzes SET data=?1, graded_at=?2
             WHERE id=?3 AND project_id=?4 AND graded_at IS NULL",
            params![data_json, graded_at, quiz_id, project],
        )?;
        ensure!(changed == 1, "This quiz has already been graded");
        row.graded_at = Some(graded_at);
        tx.commit()?;

        if let Some(concept) = row
            .concept
            .as_deref()
            .filter(|c| !crate::course_plan::is_artifact(c))
        {
            for question in &row.data.questions {
                if question.answer.trim().is_empty() {
                    continue;
                }
                let outcome = match question.verdict.as_deref() {
                    Some("correct") => knowledge::Outcome::Correct,
                    Some("partial") => knowledge::Outcome::Partial,
                    Some("incorrect") => knowledge::Outcome::Incorrect,
                    _ => knowledge::Outcome::Ungraded,
                };
                let first_answer = if question.kind == "mc" {
                    question
                        .answer
                        .trim()
                        .parse::<usize>()
                        .ok()
                        .and_then(|idx| {
                            let letter =
                                char::from(b'A' + u8::try_from(idx).ok().filter(|&i| i < 26)?);
                            let choice = question.choices.get(idx)?;
                            Some(format!("{letter}. {choice}"))
                        })
                        .unwrap_or_else(|| question.answer.clone())
                } else {
                    question.answer.clone()
                };
                let assessment = knowledge::Assessment {
                    id: Uuid::new_v4().to_string(),
                    concept: concept.into(),
                    source: None,
                    question: clip_assessment_field(&question.prompt, 2000),
                    criterion: clip_assessment_field(&question.rubric, 4000),
                    first_answer: clip_assessment_field(&first_answer, 16000),
                    used_hint: question.used_hint,
                    variant: clip_assessment_field(&format!("quiz:{quiz_id}:{}", question.id), 512),
                    outcome,
                    basis: knowledge::Basis::Tutor,
                    reason: clip_assessment_field(question.feedback.as_deref().unwrap_or(""), 4000),
                };
                self.knowledge_record(project, &assessment).ok();
            }
        }

        Ok(quiz_view(row))
    }
}
