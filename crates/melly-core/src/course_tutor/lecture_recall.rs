use super::*;
use crate::course_lectures::RecallReference;

const RECALL: &str = r#"Write one open, answerable recall question for this lecture section. Ask about one substantive idea the learner can explain from memory. Then write a short self-check describing what a good response includes. Use only the listed excerpts or learner notes. A learner note is the learner's own account, not evidence of what the instructor said. Return {"question":"one question","check":"brief self-check","sourceIds":["the IDs that support the question and check"]}. The source IDs must come from the provided excerpts."#;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecallProposal {
    question: String,
    check: String,
    source_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LectureRecall {
    question: String,
    check: String,
    sources: Vec<RecallReference>,
}

impl Engine {
    pub async fn tutor_lecture_recall(
        &self,
        course: &str,
        file: &str,
        position_ms: u32,
        route: &TutorRoute,
    ) -> Result<LectureRecall> {
        let op = self.course_operation(course, route)?;
        let sources =
            op.with_store(|store| store.lecture_recall_references(course, file, position_ms))?;
        ensure!(
            !sources.is_empty(),
            "Add a caption file or a note in this lecture section to generate a recall question."
        );
        let excerpts: Vec<_> = sources
            .iter()
            .enumerate()
            .map(|(index, source)| {
                json!({
                    "id": source_label(index),
                    "kind": source.kind,
                    "startMs": source.start_ms,
                    "excerpt": clipped(&source.text, 560)
                })
            })
            .collect();
        let reply: RecallProposal = op
            .propose(
                RECALL,
                json!({
                    "task": "lecture section recall",
                    "excerpts": excerpts,
                }),
            )
            .await?;
        ensure!(
            plain(&reply.question, 10, 480)
                && plain(&reply.check, 10, 900)
                && !reply.source_ids.is_empty()
                && reply.source_ids.len() <= sources.len(),
            "The tutor returned an invalid recall question"
        );

        // The recording or its allowed source could have changed during the request.
        op.with_store(|store| {
            let current = store.lecture_recall_references(course, file, position_ms)?;
            ensure!(
                current == sources,
                "The lecture sources changed. Generate another question."
            );
            let mut cited = Vec::new();
            let mut seen = HashSet::new();
            for id in reply.source_ids {
                ensure!(
                    seen.insert(id.clone()),
                    "The tutor repeated a lecture reference"
                );
                let source = sources
                    .iter()
                    .enumerate()
                    .find(|(index, _)| source_label(*index) == id)
                    .map(|(_, source)| source.clone())
                    .context("The tutor cited an unavailable lecture reference")?;
                cited.push(source);
            }
            Ok(LectureRecall {
                question: reply.question,
                check: reply.check,
                sources: cited,
            })
        })
    }
}
