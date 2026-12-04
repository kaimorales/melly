//! Source locations used by the reading, study, and chat surfaces.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ReadingKind {
    File,
    Wiki,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
pub struct ReadingLocation {
    pub kind: ReadingKind,
    pub id: String,
    pub locator: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
pub struct ReadingSelection {
    #[serde(flatten)]
    pub location: ReadingLocation,
    pub title: String,
    pub quote: String,
}

impl ReadingSelection {
    pub fn validate(&self) -> Result<()> {
        for (value, limit) in [
            (self.location.id.as_str(), 4096),
            (&self.location.locator, 1024),
            (&self.title, 1024),
            (&self.quote, 16_384),
        ] {
            ensure!(
                !value.trim().is_empty() && value.len() <= limit && !value.contains('\0'),
                "Choose a shorter passage with a valid source location"
            );
        }
        Ok(())
    }
}

impl ReadingSelection {
    /// Short public handles keep model-generated links independent of archive path length.
    pub fn into_source(self) -> Result<crate::models::Source> {
        use sha2::{Digest, Sha256};
        self.validate()?;
        let bytes = serde_json::to_vec(&(&self.location, &self.quote))?;
        let digest = format!("{:x}", Sha256::digest(bytes));
        Ok(crate::models::Source {
            id: format!("read:{}", &digest[..24]),
            kind: "reading".into(),
            reading: Some(self.location),
            title: self.title,
            snippet: self.quote,
            ..Default::default()
        })
    }
}

/// Independently selected per-turn sources. An ordinary chat starts with all switches off.
#[derive(Clone, Debug, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct LearningScope {
    pub passage: Option<ReadingSelection>,
    /// A reader rail can send only to the conversation still bound to its source.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub in_reader: bool,
    pub files: bool,
    pub wiki: bool,
    pub notes: bool,
    pub progress: bool,
}

impl LearningScope {
    pub fn is_empty(&self) -> bool {
        self.passage.is_none() && !self.files && !self.wiki && !self.notes && !self.progress
    }

    pub fn validate(&self, project: Option<&str>) -> Result<()> {
        if let Some(selection) = &self.passage {
            selection.validate()?;
        }
        let uses_project = self.files
            || self.notes
            || self.progress
            || self
                .passage
                .as_ref()
                .is_some_and(|s| s.location.kind == ReadingKind::File);
        ensure!(
            !uses_project || project.is_some(),
            "Choose a project to use its files or notes"
        );
        Ok(())
    }
}

impl crate::storage::Store {
    pub(crate) fn initialize_learning_turns(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS learning_turns (
                message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
                project_id TEXT,
                scope TEXT NOT NULL
            );",
        )?;
        Ok(())
    }

    /// A retry uses the settings on this turn and may not search a newly assigned project.
    pub fn last_learning_scope(&self, chat_id: &str) -> Result<LearningScope> {
        use rusqlite::OptionalExtension;
        let previous: Option<(String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT t.scope, t.project_id FROM learning_turns t
             WHERE t.message_id = (SELECT id FROM messages WHERE chat_id=?1 AND role='user'
             ORDER BY created_at DESC LIMIT 1)",
                [chat_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((json, old_project)) = previous else {
            return Ok(LearningScope::default());
        };
        let scope: LearningScope = serde_json::from_str(&json)?;
        ensure!(
            old_project == self.chat(chat_id)?.folder_id,
            "This learning question belonged to a different project. Ask it again to choose new sources."
        );
        Ok(scope)
    }
}

/// Interleave source kinds so that a full archive result page cannot crowd out the
/// learner's notes. The explicitly selected passage stays intact and first.
pub(crate) fn rank_sources(
    mut library: Vec<crate::models::Source>,
    project: Vec<crate::models::Source>,
    has_selection: bool,
    local: bool,
) -> Vec<crate::models::Source> {
    let mut result = Vec::new();
    if has_selection && !library.is_empty() {
        result.push(library.remove(0));
    }
    let (notes, articles): (Vec<_>, Vec<_>) = library.into_iter().partition(|s| s.kind == "study");
    let (progress, articles): (Vec<_>, Vec<_>) =
        articles.into_iter().partition(|s| s.kind == "concept");
    let mut groups = [
        articles.into_iter(),
        project.into_iter(),
        notes.into_iter(),
        progress.into_iter(),
    ];
    let limit = if local { 5 } else { 10 };
    let snippet_limit = if local { 600 } else { 1800 };
    loop {
        let mut finished = true;
        for group in &mut groups {
            if let Some(mut source) = group.next() {
                finished = false;
                if !result.iter().any(|s| s.id == source.id) {
                    source.snippet = source.snippet.chars().take(snippet_limit).collect();
                    result.push(source);
                    if result.len() == limit {
                        return result;
                    }
                }
            }
        }
        if finished {
            return result;
        }
    }
}

/// Implemented by the desktop's local readers. Called on a blocking worker,
/// with project identity obtained from the active chat and no model-supplied path.
pub trait LearningLookup: Send + Sync {
    fn retrieve(
        &self,
        chat_id: &str,
        project_id: Option<&str>,
        scope: &LearningScope,
        query: &str,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<Vec<crate::models::Source>>;
}

#[cfg(test)]
mod ranking_tests {
    use super::rank_sources;
    use crate::models::Source;

    #[test]
    fn a_small_context_gets_an_exact_selection_and_each_requested_source_kind() {
        let make = |id: &str, kind: &str| Source {
            id: id.into(),
            kind: kind.into(),
            snippet: "évidence ".repeat(240),
            ..Default::default()
        };
        let chosen = make("chosen", "reading");
        let sources = rank_sources(
            vec![
                chosen.clone(),
                make("wiki-1", "reading"),
                make("wiki-2", "reading"),
                make("wiki-3", "reading"),
                make("note", "study"),
            ],
            vec![chosen.clone(), make("file", "file")],
            true,
            true,
        );
        assert_eq!(sources.len(), 5);
        assert_eq!(sources[0].snippet, chosen.snippet);
        assert_eq!(sources.iter().filter(|s| s.id == "chosen").count(), 1);
        assert!(
            sources.iter().any(|s| s.kind == "study") && sources.iter().any(|s| s.kind == "file")
        );
        assert!(
            sources
                .iter()
                .skip(1)
                .all(|s| s.snippet.chars().count() <= 600)
        );
    }
}
