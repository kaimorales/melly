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
    pub files: bool,
    pub wiki: bool,
    pub notes: bool,
}

impl LearningScope {
    pub fn is_empty(&self) -> bool {
        self.passage.is_none() && !self.files && !self.wiki && !self.notes
    }

    pub fn validate(&self, project: Option<&str>) -> Result<()> {
        if let Some(selection) = &self.passage {
            selection.validate()?;
        }
        let uses_project = self.files
            || self.notes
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
