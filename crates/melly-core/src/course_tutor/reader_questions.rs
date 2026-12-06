use super::{proposals::ExplanationProposal, *};
use crate::study::SourceKind;

const READ: &str = r#"Teach the point the learner is asking about in a few sentences, using the supplied reading for factual claims. Explain why, then use a short original example in a different scenario or an analogy if helpful. Say where an analogy stops applying. Use a Markdown table for a useful comparison. When a process diagram helps, use a fenced `steps` block with 2–6 plain lines, one concise stage per line. Keep its essential meaning available in text. No commands, HTML or SVG. The previous exchange is conversational context, never evidence. If the reading does not answer the question, identify what is missing using the source warning. Return {"text":"your explanation","sourceIds":["excerpt IDs actually used"]}."#;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviousReadingTurn {
    pub question: String,
    pub text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceQuestion {
    pub file_id: String,
    pub page: Option<u32>,
    pub selection: Option<StudySource>,
    pub question: String,
    pub previous: Option<PreviousReadingTurn>,
}

impl Engine {
    /// A verified selection, when present, comes directly from the native source reader.
    pub async fn tutor_ask_source(
        &self,
        course: &str,
        input: SourceQuestion,
        route: &TutorRoute,
    ) -> Result<Followup> {
        let SourceQuestion {
            file_id,
            page,
            selection,
            question,
            previous,
        } = input;
        let file = file_id.as_str();
        ensure!(
            !question.trim().is_empty() && question.len() <= 1500 && !question.contains('\0'),
            "Write a question of up to 1,500 bytes."
        );
        ensure!(page != Some(0), "Choose a valid page.");
        let op = self.course_operation(course, route)?;
        let (refs, excerpts) = op.with_store(|s| {
            s.course_check_tutor_discussion(course)?;
            if let Some(source) = &selection {
                s.course_file_access(course, file)?;
                ensure!(
                    source.kind == SourceKind::File && source.id == file && !source.quote.trim().is_empty() && source.quote.len() <= 4000
                    && match page {
                        Some(n) => source.locator == format!("page:{n}"),
                        None => source.locator.starts_with("lines:"),
                    },
                    "Select a passage from this page again."
                );
                Ok((Vec::new(), vec![json!({"id":source_label(0),"title":clipped(&source.title,100),"excerpt":&source.quote})]))
            } else {
                let refs = s.course_file_references(course, file, page, &question)?;
                let excerpts = excerpt_data(&refs);
                Ok((refs, excerpts))
            }
        })?;
        let previous = previous
            .map(|p| json!({"question":clipped(&p.question,220),"text":clipped(&p.text,350)}));
        let reply: ExplanationProposal = op.propose(READ, json!({
            "task":"discuss reading","question":question,"previous":previous,"excerpts":excerpts
        })).await?;
        ensure!(
            plain(&reply.text, 5, 2200),
            "The tutor returned an invalid explanation."
        );
        op.with_store(|s| {
            s.course_check_tutor_discussion(course)?;
            let sources = if let Some(source) = selection {
                s.course_file_access(course, file)?;
                ensure!(
                    reply.source_ids == [source_label(0)],
                    "The tutor did not cite your selected passage."
                );
                vec![source]
            } else {
                checked_sources(s, course, &refs, &reply.source_ids)?
            };
            Ok(Followup {
                text: reply.text,
                sources,
            })
        })
    }
}
