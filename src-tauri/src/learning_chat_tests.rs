use super::*;
use anyhow::Context;
use async_trait::async_trait;
use melly_core::{
    credentials::MemorySecrets,
    engine::{CloudTransport, Engine, Transport},
    models::{ModelInfo, ProviderEvent, ProviderRequest, ProviderSink, SendInput},
    projects::{ProjectFile, project_directory, text_passages},
    providers::compatible::{self, CompatibleConnection},
};
use std::time::Duration;
use uuid::Uuid;

const TITLE: &str = "Signal observations.txt";
const QUOTE: &str = "The signal identifier on the second observation was IBIS-417.";

struct CiteEvidence;

#[async_trait]
impl Transport for CiteEvidence {
    async fn stream(
        &self,
        request: ProviderRequest,
        key: Option<String>,
        sink: ProviderSink,
        _: CancellationToken,
    ) -> Result<()> {
        ensure!(
            key.is_none() && request.tools.is_empty() && !request.web_search,
            "Unexpected credentials or tools"
        );
        let last = &request
            .messages
            .last()
            .context("Missing user message")?
            .content;
        let raw = last.lines().last().context("No selected evidence")?;
        let evidence: Vec<serde_json::Value> = serde_json::from_str(raw)?;
        ensure!(
            evidence.len() == 1 && evidence[0]["snippet"] == QUOTE && evidence[0]["title"] == TITLE,
            "Wrong passage sent to inference"
        );
        ensure!(
            !last.contains("UNSELECTED_NEIGHBOR") && !last.contains("Invented title"),
            "Extra text leaked"
        );
        let id = evidence[0]["id"].as_str().context("Missing citation id")?;
        sink(ProviderEvent::Delta(format!(
            "IBIS-417 [observation](melly-source:{id})."
        )));
        sink(ProviderEvent::Done);
        Ok(())
    }

    async fn web_search(&self, _: &str, _: &str, _: CancellationToken) -> Result<Vec<Source>> {
        anyhow::bail!("Web search was not selected");
    }
}

async fn passage_to_answer(
    transport: Arc<dyn Transport>,
    base_url: &str,
    model: &str,
    timeout: Duration,
    guided: bool,
) -> Result<()> {
    let root = tempfile::tempdir()?;
    let db_path = root.path().join("fresh.sqlite");
    let db = Store::open(&db_path)?;
    let project = db.create_project("Signal notebook")?;
    let file_text = format!(
        "UNSELECTED_NEIGHBOR: first observation.\n{QUOTE}\nUNSELECTED_NEIGHBOR: third observation."
    );
    let file = ProjectFile {
        id: Uuid::new_v4().to_string(),
        folder_id: project.id.clone(),
        name: TITLE.into(),
        bytes: file_text.len() as u64,
        revision: melly_core::linked::revision(file_text.as_bytes()),
        linked_path: None,
    };
    let dir = project_directory(&db.project_root()?, &project.id)?.join(&file.id);
    std::fs::create_dir(&dir)?;
    std::fs::write(dir.join(TITLE), &file_text)?;
    db.index_project_file(&file, &text_passages(&file_text, None))?;
    let chat = db.reader_chat(&project.id, "file", &file.id, TITLE)?;
    ensure!(
        compatible::local(&compatible::parse_base(base_url)?),
        "The live acceptance test only supports a loopback server"
    );
    let provider_id = format!("compatible:{}", Uuid::new_v4());
    db.save_compatible_connection(CompatibleConnection {
        id: provider_id.clone(),
        name: "Local acceptance".into(),
        base_url: base_url.into(),
        text_tool_calls: true,
        models: vec![ModelInfo {
            id: model.into(),
            name: model.into(),
            context_window: Some(8192),
            default_context_window: None,
        }],
    })?;
    let location = ReadingLocation {
        kind: ReadingKind::File,
        id: file.id,
        locator: "lines:2-2".into(),
    };
    let scope = LearningScope {
        in_reader: true,
        passage: Some(ReadingSelection {
            location: location.clone(),
            title: "Invented title".into(),
            quote: QUOTE.into(),
        }),
        ..Default::default()
    };
    let store = Arc::new(Mutex::new(db));
    let native = LocalLearning {
        store: store.clone(),
        wiki: WikiState::new(root.path().join("packs")),
    };
    let engine = Arc::new(
        Engine::with_transport(store, Arc::new(MemorySecrets::default()), transport)
            .with_learning(Arc::new(native)),
    );
    let reply = engine.start_with_learning(SendInput {
        chat_id:chat.id.clone(), provider_id:provider_id.clone(), model_id:model.into(), web_search:false, folder_context:false, retry:false,
        content:"What was the signal identifier? Answer in one sentence and cite the passage with [observation](melly-source:SOURCE_ID), using the exact supplied id.".into()
    },None,&[],Arc::new(|_|{}),None,scope.clone())?;
    tokio::time::timeout(timeout, async {
        while engine.is_active(&chat.id) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    if guided {
        let structured = |content: String| {
            let engine = engine.clone();
            let input = SendInput {
                chat_id: chat.id.clone(),
                provider_id: provider_id.clone(),
                model_id: model.into(),
                web_search: false,
                folder_context: false,
                retry: false,
                content,
            };
            let scope = scope.clone();
            async move {
                let assistant =
                    engine.start_with_learning(input, None, &[], Arc::new(|_| {}), None, scope)?;
                tokio::time::timeout(timeout, async {
                    while engine.is_active(&assistant.chat_id) {
                        tokio::time::sleep(Duration::from_millis(15)).await;
                    }
                })
                .await?;
                let message = engine.store.lock().unwrap().message(&assistant.id)?;
                ensure!(
                    message.status == "complete"
                        && message.sources.len() == 1
                        && message.sources[0].snippet == QUOTE,
                    "Tutor turn did not preserve its citation"
                );
                let first = message
                    .content
                    .find('{')
                    .context("Missing tutor response object")?;
                let value = serde_json::Deserializer::from_str(&message.content[first..])
                    .into_iter::<serde_json::Value>()
                    .next()
                    .context("Empty tutor response")??;
                anyhow::Ok(value)
            }
        };
        let exercise = structured("Create one unfamiliar application question about the selected passage. Start from a concrete, invented example. Do not give the answer in the question. Use only ideas supported by the passage. Include a short criterion for checking an answer, one hint, and a concise concept name. Return a JSON object with string fields question, criterion, hint, concept.".into()).await?;
        for key in ["question", "criterion", "hint", "concept"] {
            ensure!(
                exercise[key].as_str().is_some_and(|s| !s.trim().is_empty()),
                "Missing exercise field {key}"
            );
        }
        let feedback = structured(format!("Assess the first answer against the passage. Question: {}. Criterion: {}. First answer: I did not understand. Return a JSON object with outcome (correct, partial, incorrect, or ungraded) and a short reason grounded in the selected passage.",exercise["question"],exercise["criterion"])).await?;
        ensure!(
            matches!(
                feedback["outcome"].as_str(),
                Some("partial" | "incorrect" | "ungraded")
            ) && feedback["reason"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty()),
            "Missing grounded assessment or unsupported positive grade"
        );
    }
    drop(engine);
    let reopened = Store::open(&db_path)?;
    let discussion = reopened.reader_chat(&project.id, "file", &location.id, TITLE)?;
    ensure!(
        discussion.id == chat.id,
        "The reading conversation did not resume after relaunch"
    );
    let answer = reopened.message(&reply.id)?;
    ensure!(
        answer.status == "complete",
        "Incomplete model reply: {:?}",
        answer.content
    );
    ensure!(
        answer.content.contains("IBIS-417"),
        "Model did not report the identifier"
    );
    ensure!(answer.sources.len() == 1, "Unexpected evidence count");
    let source = &answer.sources[0];
    ensure!(
        answer
            .content
            .contains(&format!("melly-source:{}", source.id)),
        "The model's reply omitted the inline citation"
    );
    ensure!(
        source.title == TITLE
            && source.snippet == QUOTE
            && source.reading.as_ref() == Some(&location),
        "The saved evidence lost its exact coordinates"
    );
    let (title, exact_text) = reader::resolve_passage(
        &Arc::new(Mutex::new(reopened)),
        &project.id,
        &location.id,
        &location.locator,
        &source.snippet,
    )?;
    ensure!(
        title == TITLE && exact_text == QUOTE,
        "The saved citation did not reopen its passage"
    );
    Ok(())
}

#[tokio::test]
async fn native_passage_reaches_transport_and_reopens_from_a_saved_citation() -> Result<()> {
    passage_to_answer(
        Arc::new(CiteEvidence),
        "http://127.0.0.1:18347/v1",
        "scripted",
        Duration::from_secs(10),
        false,
    )
    .await
}

// Start a local Chat Completions server, then supply its model identifier and run this ignored test.
#[tokio::test]
#[ignore = "requires MELLY_TEST_LOCAL_MODEL and a running loopback Chat Completions server"]
async fn a_live_local_model_cites_the_selected_file_passage() -> Result<()> {
    let model = std::env::var("MELLY_TEST_LOCAL_MODEL").context("Set MELLY_TEST_LOCAL_MODEL")?;
    let base = std::env::var("MELLY_TEST_LOCAL_BASE")
        .unwrap_or_else(|_| "http://127.0.0.1:8000/v1".into());
    passage_to_answer(
        Arc::new(CloudTransport),
        &base,
        &model,
        Duration::from_secs(180),
        true,
    )
    .await
}

#[path = "../../crates/melly-core/tests/fixtures/night_sky.rs"]
mod night_sky;

#[test]
fn offline_archive_and_personal_notes_return_independently_openable_evidence() -> Result<()> {
    use melly_core::study::NoteInput;
    let root = tempfile::tempdir()?;
    let db = Store::open(&root.path().join("profile.sqlite"))?;
    let project = db.create_project("Observations")?;
    let chat = db.create_chat(Some(&project.id))?;
    let note = db.study_save_note(
        &project.id,
        &NoteInput {
            id: Uuid::new_v4().to_string(),
            expected_version: None,
            source: None,
            body: "My telescope sketch uses Tycho as a landmark.".into(),
            question: String::new(),
        },
    )?;
    let wiki = WikiState::new(root.path().join("packs"));
    let archive = root.path().join("sky.zim");
    night_sky::fixture(&archive);
    let cancel = CancellationToken::new();
    let pack = wiki.library.import(&archive, &cancel, &|_, _, _| {})?;
    wiki.library.index(&pack.id, &cancel, &|_, _, _| {})?;
    let lookup = LocalLearning {
        store: Arc::new(Mutex::new(db)),
        wiki,
    };
    let scope = LearningScope {
        wiki: true,
        notes: true,
        ..Default::default()
    };
    let evidence = lookup.retrieve(&chat.id, Some(&project.id), &scope, "Tycho", &cancel)?;
    let article = evidence
        .iter()
        .find(|s| s.kind == "reading")
        .context("Missing archive evidence")?;
    let location = article.reading.as_ref().unwrap();
    let exact = lookup.resolve(
        Some(&project.id),
        &ReadingSelection {
            location: location.clone(),
            title: article.title.clone(),
            quote: article.snippet.clone(),
        },
    )?;
    assert_eq!(exact.id, article.id);
    assert_eq!(exact.figures.len(), 1);
    assert_eq!(exact.figures[0].number, 1);
    assert_eq!(
        article.figures[0].caption,
        "Two viewpoints of the same hemisphere."
    );
    assert!(exact.snippet.contains("Tycho"));
    assert!(
        evidence
            .iter()
            .any(|s| s.kind == "study" && s.id == note.summary.id)
    );
    let other = {
        let store = lookup.store.lock().unwrap();
        let p = store.create_project("Separate observations")?;
        (store.create_chat(Some(&p.id))?, p)
    };
    let independent = lookup.retrieve(&other.0.id, Some(&other.1.id), &scope, "Tycho", &cancel)?;
    assert!(independent.iter().any(|s| s.id == article.id));
    assert!(!independent.iter().any(|s| s.kind == "study"));
    Ok(())
}

#[test]
fn learning_history_is_scoped_to_explicit_consent_and_the_chat_owner() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = Store::open(&root.path().join("profile.sqlite"))?;
    let project = db.create_project("Synthetic learning")?;
    let other = db.create_project("Other subject")?;
    let chat = db.create_chat(Some(&project.id))?;
    let other_chat = db.create_chat(Some(&other.id))?;
    db.knowledge_encounter(&project.id, "Synthetic concept", None, None)?;
    let lookup = LocalLearning {
        store: Arc::new(Mutex::new(db)),
        wiki: WikiState::new(root.path().join("packs")),
    };
    let cancel = CancellationToken::new();
    let mut scope = LearningScope::default();
    assert!(
        lookup
            .retrieve(&chat.id, Some(&project.id), &scope, "progress", &cancel)?
            .is_empty()
    );
    scope.progress = true;
    assert!(scope.validate(None).is_err());
    let result = lookup.retrieve(&chat.id, Some(&project.id), &scope, "progress", &cancel)?;
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].title, "Synthetic concept");
    assert!(
        result[0]
            .id
            .starts_with(&format!("concept:{}:", project.id))
    );
    assert!(result[0].snippet.contains("No assessed attempt recorded"));
    assert!(
        lookup
            .retrieve(
                &other_chat.id,
                Some(&project.id),
                &scope,
                "progress",
                &cancel
            )?
            .is_empty()
    );
    Ok(())
}
