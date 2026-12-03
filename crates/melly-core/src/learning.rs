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
