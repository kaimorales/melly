use crate::{reader, wiki::WikiState};
use anyhow::{Context, Result, ensure};
use melly_core::{
    learning::{LearningLookup, LearningScope, ReadingKind, ReadingLocation, ReadingSelection},
    models::Source,
    storage::Store,
};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

pub struct LocalLearning {
    pub store: Arc<Mutex<Store>>,
    pub wiki: WikiState,
}

impl LocalLearning {
    fn resolve(&self, project: Option<&str>, selection: &ReadingSelection) -> Result<Source> {
        let loc = &selection.location;
        let mut figures = Vec::new();
        let (title, quote) = match loc.kind {
            ReadingKind::File => reader::resolve_passage(
                &self.store,
                project.context("Select this file's project")?,
                &loc.id,
                &loc.locator,
                &selection.quote,
            )?,
            ReadingKind::Wiki => {
                let (pack, path): (String, String) =
                    serde_json::from_str(&loc.id).context("Invalid offline article location")?;
                let article = self.wiki.library.article(&pack, &path)?;
                let section = article
                    .sections
                    .iter()
                    .find(|s| s.id == loc.locator)
                    .context("This section is unavailable in the installed edition")?;
                figures = section.figure_labels();
                let normalized = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
                let text = normalized(&section.paragraphs.join(" "));
                let quote = normalized(&selection.quote);
                let offset = text
                    .find(&quote)
                    .context("This passage has changed. Open the article and select it again.")?;
                (article.title, text[offset..offset + quote.len()].to_owned())
            }
        };
        let mut source = ReadingSelection {
            location: loc.clone(),
            title,
            quote,
        }
        .into_source()?;
        source.figures = figures;
        Ok(source)
    }
}

impl LearningLookup for LocalLearning {
    fn retrieve(
        &self,
        chat_id: &str,
        project: Option<&str>,
        scope: &LearningScope,
        query: &str,
        cancel: &CancellationToken,
    ) -> Result<Vec<Source>> {
        let mut sources = Vec::new();
        if let Some(selection) = &scope.passage {
            sources.push(self.resolve(project, selection)?);
        }
        ensure!(!cancel.is_cancelled(), "Request cancelled");
        if scope.wiki {
            for hit in self.wiki.references(query, None, 3)? {
                let location = ReadingLocation {
                    kind: ReadingKind::Wiki,
                    id: serde_json::to_string(&(hit.pack_id, hit.path))?,
                    locator: hit.section_id,
                };
                let mut source = ReadingSelection {
                    location,
                    title: hit.title,
                    quote: hit.quote,
                }
                .into_source()?;
                source.figures = hit.figures;
                sources.push(source);
            }
        }
        ensure!(!cancel.is_cancelled(), "Request cancelled");
        if scope.notes {
            sources.extend(
                self.store
                    .lock()
                    .unwrap()
                    .study_references(chat_id, query)?,
            );
        }
        if scope.progress {
            sources.extend(
                self.store
                    .lock()
                    .unwrap()
                    .knowledge_references(chat_id, query)?,
            );
        }
        Ok(sources)
    }
}

#[cfg(test)]
#[path = "learning_chat_tests.rs"]
mod tests;
