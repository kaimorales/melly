use super::*;
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

// Only this test creates the loopback endpoint. The application always uses BASE.
async fn fixture(
    details: Value,
    status: u16,
    response: &str,
) -> Result<(String, tokio::task::JoinHandle<Value>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("http://{}", listener.local_addr()?);
    let response = response.to_owned();
    let task = tokio::spawn(async move {
        let mut last = Value::Null;
        for (path, code, text) in [
            ("/api/show", 200, details.to_string()),
            ("/api/chat", status, response),
        ] {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(socket);
            let mut line = String::new();
            socket.read_line(&mut line).await.unwrap();
            assert_eq!(line, format!("POST {path} HTTP/1.1\r\n"));
            let mut size = 0;
            loop {
                line.clear();
                socket.read_line(&mut line).await.unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(len) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    size = len.trim().parse().unwrap();
                }
            }
            assert!((1..=64_000).contains(&size));
            let mut body = vec![0; size];
            socket.read_exact(&mut body).await.unwrap();
            last = serde_json::from_slice(&body).unwrap();
            socket.get_mut().write_all(format!("HTTP/1.1 {code} Fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len()).as_bytes()).await.unwrap();
        }
        last
    });
    Ok((endpoint, task))
}

#[tokio::test]
async fn tutor_http_sends_the_complete_long_answer_and_leaves_chat_defaults_intact() -> Result<()> {
    let answer: String = "The acceleration points in the direction of the net force. "
        .chars()
        .cycle()
        .take(4000)
        .collect();
    let excerpts = vec![
        json!({"title":"Lecture 2","excerpt":"Course material on direction and force. ".repeat(12)});
        3
    ];
    let text = json!({"task":"grade","question":"Which way does acceleration point?","criteria":["Relates the directions","Explains the force"],"answer":answer,"excerpts":excerpts});
    let request = ProviderRequest {
        connection: Connection {
            provider_id: "ollama-local".into(),
            model_id: "fixture".into(),
            base_url: BASE.into(),
        },
        system_prompt: "Use only the supplied fixed rubric. ".repeat(30),
        messages: vec![WireMessage::text("user", text.to_string())],
        tools: vec![],
        web_search: false,
    };
    // This exact request exceeded the old one-byte-per-token chat estimate.
    assert!(history(&request, 8192).is_err());
    for (limit, thinking, expected) in [
        (Some(640), json!({"values":[true,false]}), json!(false)),
        (Some(640), json!({"values":["low","high"]}), json!("low")),
        (None, json!({"values":[true,false]}), Value::Null),
    ] {
        let details = json!({"model_info":{"fixture.context_length":8192},"capabilities":["completion","thinking"],"thinking":thinking});
        let (base, server) = fixture(
            details,
            200,
            "{\"message\":{\"content\":\"{}\"},\"done\":true,\"done_reason\":\"stop\"}\n",
        )
        .await?;
        let mut req = request.clone();
        if limit.is_none() {
            req.messages[0].content = "Plain chat".into();
        }
        stream_at(
            &base,
            req,
            Arc::new(|_| {}),
            CancellationToken::new(),
            Some(8192),
            limit.map(|reply_tokens| TutorOutput {
                reply_tokens,
                schema: None,
            }),
        )
        .await?;
        let posted = server.await?;
        assert_eq!(posted["think"], expected);
        if limit.is_some() {
            assert_eq!(posted["format"], "json");
            assert_eq!(posted["options"]["num_ctx"], 8192);
            assert_eq!(posted["options"]["num_predict"], 640);
            assert_eq!(posted["truncate"], false);
            assert_eq!(posted["shift"], false);
            assert_eq!(
                serde_json::from_str::<Value>(posted["messages"][1]["content"].as_str().unwrap())?,
                text
            );
        } else {
            for key in ["format", "think", "truncate", "shift"] {
                assert!(posted.get(key).is_none());
            }
            assert_eq!(posted["options"]["num_predict"], 2048);
        }
    }
    let (base,server)=fixture(json!({"model_info":{"fixture.context_length":8192}}),400,
        r#"{"error":"the prompt is longer than the context length currently available to the model; private source"}"#).await?;
    let refused = stream_at(
        &base,
        request,
        Arc::new(|_| {}),
        CancellationToken::new(),
        Some(8192),
        Some(TutorOutput {
            reply_tokens: 640,
            schema: None,
        }),
    )
    .await
    .unwrap_err();
    assert!(refused.is::<TutorContextExceeded>());
    assert!(!refused.to_string().contains("private source"));
    server.await?;
    Ok(())
}
