//! Human-readable, project-scoped export. File handles, paths and model metadata stay in the profile.
use super::{SourceKind, StudySource};
use crate::storage::Store;
use anyhow::{Result, ensure};
use std::fmt::Write;

const MAX_NOTES: usize = 5_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;

fn label(text: &str) -> String {
    let mut label = String::new();
    for c in text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
    {
        if "\\`*_{}[]()#+!<>|".contains(c) {
            label.push('\\');
        }
        label.push(c);
    }
    label
}

fn passage(out: &mut String, relation: &str, source: &StudySource) -> Result<()> {
    let name = match source.kind {
        SourceKind::File => source
            .title
            .rsplit(['/', '\\'])
            .find(|path| !path.is_empty())
            .unwrap_or("Project file"),
        SourceKind::Wiki => &source.title,
    };
    let locator = match source.kind {
        SourceKind::Wiki => label(
            source
                .locator
                .trim_start_matches('#')
                .replace('_', " ")
                .as_str(),
        ),
        SourceKind::File => {
            if let Some(n) = source
                .locator
                .strip_prefix("page:")
                .and_then(|n| n.parse::<u32>().ok())
            {
                format!("Page {n}")
            } else if let Some((first, last)) = source
                .locator
                .strip_prefix("lines:")
                .and_then(|range| range.split_once('-'))
                .and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.parse::<u32>().ok()?)))
            {
                if first == last {
                    format!("Line {first}")
                } else {
                    format!("Lines {first}–{last}")
                }
            } else {
                String::new()
            }
        }
    };
    write!(out, "**{relation}** · {}", label(name))?;
    if !locator.is_empty() {
        write!(out, " · {locator}")?;
    }
    out.push_str("\n\n");
    for line in source.quote.lines() {
        writeln!(out, "> {line}")?;
    }
    out.push('\n');
    Ok(())
}

impl Store {
    pub fn study_markdown(&self, project_id: &str) -> Result<String> {
        self.ensure_active_project(project_id)?;
        let tx = self.conn.unchecked_transaction()?;
        let title: String =
            tx.query_row("SELECT title FROM folders WHERE id=?1", [project_id], |r| {
                r.get(0)
            })?;
        let mut output = format!("# {} — Notes\n\n", label(&title));
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                "SELECT id FROM study_notes WHERE project_id=?1 ORDER BY created_at,id LIMIT 5001",
            )?;
            for id in stmt.query_map([project_id], |row| row.get::<_, String>(0))? {
                ensure!(
                    count < MAX_NOTES,
                    "This project exceeds the Markdown export limit of 5,000 notes"
                );
                let note = self.study_note(project_id, &id?)?;
                if count > 0 {
                    output.push_str("---\n\n");
                }
                if !note.summary.body.is_empty() {
                    writeln!(output, "{}\n", note.summary.body)?;
                }
                if !note.summary.question.is_empty() {
                    writeln!(
                        output,
                        "**Practice question**\n\n{}\n",
                        note.summary.question
                    )?;
                }
                if let Some(source) = note.source {
                    passage(&mut output, "Original passage", &source)?;
                }
                for source in note.links {
                    passage(&mut output, "Connected passage", &source)?;
                }
                ensure!(
                    output.len() <= MAX_BYTES,
                    "This project exceeds the 16 MiB Markdown export limit"
                );
                count += 1;
            }
        }
        if count == 0 {
            output.push_str("No notes in this project.\n");
        }
        tx.commit()?;
        Ok(output)
    }
}
