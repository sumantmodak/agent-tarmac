use crate::session_names::{try_find_claude_session_file, AgentKind};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::Metadata;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

const IN_PROGRESS: &str = "The latest response is still in progress. Try again after it finishes.";
const NO_RESPONSE: &str = "No completed assistant response is available for this session.";
const RESPONSE_CHANGED: &str =
    "The session transcript changed. Wait for the latest response and try again.";

#[derive(Serialize)]
pub struct ResponseStatus {
    ready: bool,
    revision: Option<String>,
}

enum ResponseState {
    Ready(String),
    InProgress,
    Missing,
    Interrupted,
}

impl ResponseState {
    fn into_markdown(self) -> Result<String, String> {
        match self {
            Self::Ready(text) => Ok(text),
            Self::InProgress => Err(IN_PROGRESS.into()),
            Self::Missing => Err(NO_RESPONSE.into()),
            Self::Interrupted => {
                Err("The latest response was interrupted or failed. Nothing was copied.".into())
            }
        }
    }
}

struct CachedReadiness {
    length: u64,
    modified: SystemTime,
    ready: bool,
}

static READINESS_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedReadiness>>> = OnceLock::new();

#[derive(Deserialize)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    data: Value,
    #[serde(rename = "parentToolCallId")]
    parent_tool_call_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    content: Option<String>,
    phase: Option<String>,
    #[serde(default)]
    tool_requests: Vec<serde::de::IgnoredAny>,
    message_id: Option<String>,
    originating_message_id: Option<String>,
    chunk_index: Option<usize>,
    chunk_count: Option<usize>,
}

struct Response {
    text: String,
    origin: Option<String>,
    next_chunk: usize,
    chunk_count: usize,
}

fn collect_message(response: &mut Option<Response>, message: Message) -> Result<(), String> {
    let text = if message.tool_requests.is_empty()
        && matches!(message.phase.as_deref(), None | Some("final_answer"))
    {
        message.content.unwrap_or_default()
    } else {
        String::new()
    };
    let origin = message.originating_message_id.or(message.message_id);
    let (index, count) = match (message.chunk_index, message.chunk_count) {
        (None, None) => (0, 1),
        (Some(index), Some(count)) if count > 0 && index < count => (index, count),
        _ => return Err("The response has invalid chunk metadata.".into()),
    };
    if count > 1 && origin.is_none() {
        return Err("The chunked response has no message identity.".into());
    }
    if index == 0 {
        *response = Some(Response {
            text,
            origin,
            next_chunk: 1,
            chunk_count: count,
        });
    } else {
        let current = response
            .as_mut()
            .ok_or("The response is missing its first text chunk.")?;
        if current.origin != origin || current.next_chunk != index || current.chunk_count != count {
            return Err("The response has missing or out-of-order text chunks.".into());
        }
        current.text.push_str(&text);
        current.next_chunk += 1;
    }
    Ok(())
}

fn parse_response_state(mut reader: impl BufRead) -> Result<ResponseState, String> {
    let mut line = Vec::new();
    let mut line_number = 0;
    let mut response: Option<Response> = None;
    let mut turn_id: Option<String> = None;
    let mut in_progress = false;
    let mut has_tools = false;
    let mut interrupted = false;

    loop {
        line.clear();
        if reader
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("Could not read the session transcript: {e}"))?
            == 0
        {
            break;
        }
        line_number += 1;
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let event: Event = match serde_json::from_slice(&line) {
            Ok(event) => event,
            Err(error) if error.is_eof() && !line.ends_with(b"\n") => {
                return Ok(ResponseState::InProgress);
            }
            Err(_) => {
                return Err(format!(
                    "The session transcript has invalid JSON at line {line_number}."
                ));
            }
        };
        if event.parent_tool_call_id.is_some()
            || event
                .data
                .get("parentToolCallId")
                .is_some_and(|id| !id.is_null())
        {
            continue;
        }
        match event.kind.as_str() {
            "user.message" | "assistant.turn_start" => {
                response = None;
                turn_id = event.data["turnId"].as_str().map(str::to_owned);
                in_progress = true;
                has_tools = false;
                interrupted = false;
            }
            "assistant.message" => {
                if let (Some(expected), Some(actual)) =
                    (turn_id.as_deref(), event.data["turnId"].as_str())
                {
                    if expected != actual {
                        continue;
                    }
                }
                in_progress = true;
                let message: Message = serde_json::from_value(event.data)
                    .map_err(|_| "The session uses an unsupported assistant message format.")?;
                has_tools |= !message.tool_requests.is_empty();
                collect_message(&mut response, message)?;
            }
            "tool.execution_start" => has_tools = true,
            "assistant.turn_end" => {
                if let (Some(expected), Some(actual)) =
                    (turn_id.as_deref(), event.data["turnId"].as_str())
                {
                    if expected != actual {
                        continue;
                    }
                }
                in_progress = false;
            }
            "abort" | "session.error" => {
                response = None;
                in_progress = false;
                interrupted = true;
            }
            _ => {}
        }
    }

    if in_progress {
        return Ok(ResponseState::InProgress);
    }
    if interrupted {
        return Ok(ResponseState::Interrupted);
    }
    let response = response.filter(|response| !response.text.trim().is_empty() && !has_tools);
    let Some(response) = response else {
        return Ok(ResponseState::Missing);
    };
    if response.next_chunk != response.chunk_count {
        return Err("The latest response is missing text chunks. Nothing was copied.".into());
    }
    Ok(ResponseState::Ready(response.text))
}

#[derive(Default)]
struct ClaudeResponse {
    id: String,
    text: String,
    has_tools: bool,
    stop_reason: Option<String>,
}

fn parse_claude_response_state(mut reader: impl BufRead) -> Result<ResponseState, String> {
    let mut line = Vec::new();
    let mut line_number = 0;
    let mut response: Option<ClaudeResponse> = None;
    let mut seen = HashSet::new();
    let mut completed = false;
    let mut interrupted = false;

    loop {
        line.clear();
        if reader
            .read_until(b'\n', &mut line)
            .map_err(|error| format!("Could not read the Claude transcript: {error}"))?
            == 0
        {
            break;
        }
        line_number += 1;
        // A writer may have flushed a valid JSON prefix but not the complete record yet.
        if !line.ends_with(b"\n") {
            return Ok(ResponseState::InProgress);
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let event: Value = serde_json::from_slice(&line).map_err(|_| {
            format!("The Claude transcript has invalid JSON at line {line_number}.")
        })?;
        if event["isSidechain"] == true {
            continue;
        }
        if let Some(uuid) = event["uuid"].as_str() {
            if !seen.insert(uuid.to_owned()) {
                continue;
            }
        }
        match event["type"].as_str() {
            Some("user") => {
                response = None;
                completed = false;
                let content = &event["message"]["content"];
                interrupted = content
                    .as_str()
                    .is_some_and(|text| text.starts_with("[Request interrupted by user"))
                    || content.as_array().is_some_and(|blocks| {
                        blocks.iter().any(|block| {
                            block["type"] == "text"
                                && block["text"].as_str().is_some_and(|text| {
                                    text.starts_with("[Request interrupted by user")
                                })
                        })
                    });
            }
            Some("assistant") => {
                completed = false;
                if event["isApiErrorMessage"] == true {
                    response = None;
                    interrupted = true;
                    continue;
                }
                interrupted = false;
                let message = &event["message"];
                if message["role"] != "assistant" {
                    return Err("The Claude response has an invalid message role.".into());
                }
                let id = message["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or("The Claude response has no message identity.")?;
                let blocks = message["content"]
                    .as_array()
                    .ok_or("The session uses an unsupported Claude response format.")?;
                if response.as_ref().is_none_or(|current| current.id != id) {
                    response = Some(ClaudeResponse {
                        id: id.to_owned(),
                        ..ClaudeResponse::default()
                    });
                }
                let current = response.as_mut().unwrap();
                for block in blocks {
                    match block["type"].as_str() {
                        Some("text") => current.text.push_str(
                            block["text"]
                                .as_str()
                                .ok_or("The Claude response contains an invalid text block.")?,
                        ),
                        Some("tool_use" | "server_tool_use") => current.has_tools = true,
                        Some(_) => {}
                        None => return Err("The Claude response contains an invalid block.".into()),
                    }
                }
                if let Some(reason) = message["stop_reason"].as_str() {
                    current.stop_reason = Some(reason.to_owned());
                }
            }
            Some("system") => match event["subtype"].as_str() {
                // Claude 2.1 writes separate content-block records, each of which can
                // already say end_turn. Only the later turn boundary seals them all.
                Some("turn_duration") => completed = true,
                Some("api_error" | "error" | "compact_boundary") => {
                    response = None;
                    completed = false;
                    interrupted = true;
                }
                _ => {}
            },
            Some("abort" | "error") => {
                response = None;
                completed = false;
                interrupted = true;
            }
            Some(_) => {}
            None => return Err("The Claude transcript contains an invalid event.".into()),
        }
    }

    if interrupted {
        return Ok(ResponseState::Interrupted);
    }
    if !completed {
        return Ok(ResponseState::InProgress);
    }
    let Some(response) = response else {
        return Ok(ResponseState::Missing);
    };
    if response.has_tools || response.text.trim().is_empty() {
        return Ok(ResponseState::Missing);
    }
    if !matches!(
        response.stop_reason.as_deref(),
        Some("end_turn" | "stop_sequence")
    ) {
        return Ok(ResponseState::Interrupted);
    }
    Ok(ResponseState::Ready(response.text))
}

fn parse_for_agent(reader: impl BufRead, agent: AgentKind) -> Result<ResponseState, String> {
    match agent {
        AgentKind::Claude => parse_claude_response_state(reader),
        _ => parse_response_state(reader),
    }
}

fn transcript_path(home: &Path, id: &str, agent: AgentKind) -> Result<Option<PathBuf>, String> {
    if agent == AgentKind::Terminal {
        return Err("Copy Markdown is unavailable for plain terminal sessions.".into());
    }
    if agent == AgentKind::Claude {
        return try_find_claude_session_file(home, id);
    }
    let id = uuid::Uuid::parse_str(id).map_err(|_| "Invalid session UUID.")?;
    Ok(Some(
        home.join("session-state")
            .join(id.to_string())
            .join("events.jsonl"),
    ))
}

fn revision(metadata: &Metadata) -> Result<String, String> {
    let modified = metadata
        .modified()
        .map_err(|error| format!("Could not inspect the transcript timestamp: {error}"))?;
    Ok(format!("{}:{modified:?}", metadata.len()))
}

fn snapshot_unchanged(file: &std::fs::File, path: &Path, expected: &str) -> Result<bool, String> {
    let opened = file
        .metadata()
        .map_err(|error| format!("Could not inspect the open session transcript: {error}"))?;
    let current = std::fs::metadata(path)
        .map_err(|error| format!("Could not inspect this session's transcript: {error}"))?;
    Ok(revision(&opened)? == expected && revision(&current)? == expected)
}

pub fn read_last_response(
    home: &Path,
    id: &str,
    agent: AgentKind,
    expected_revision: Option<&str>,
) -> Result<String, String> {
    let path = transcript_path(home, id, agent)?.ok_or(NO_RESPONSE)?;
    let file = std::fs::File::open(&path)
        .map_err(|e| format!("Could not open this session's transcript: {e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("Could not inspect this session's transcript: {e}"))?;
    let current_revision = revision(&metadata)?;
    if expected_revision.is_some_and(|expected| expected != current_revision) {
        return Err(RESPONSE_CHANGED.into());
    }
    // Read a fixed snapshot rather than chasing a transcript that is still growing.
    let response = parse_for_agent(BufReader::new((&file).take(metadata.len())), agent)?;
    if agent == AgentKind::Claude && !snapshot_unchanged(&file, &path, &current_revision)? {
        return Err(RESPONSE_CHANGED.into());
    }
    response.into_markdown()
}

pub fn is_response_ready(home: &Path, id: &str, agent: AgentKind) -> Result<bool, String> {
    Ok(response_status(home, id, agent)?.ready)
}

pub fn response_status(home: &Path, id: &str, agent: AgentKind) -> Result<ResponseStatus, String> {
    let missing = || ResponseStatus {
        ready: false,
        revision: None,
    };
    let Some(path) = transcript_path(home, id, agent)? else {
        return Ok(missing());
    };
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(missing()),
        Err(error) => return Err(format!("Could not open this session's transcript: {error}")),
    };
    let metadata = file
        .metadata()
        .map_err(|e| format!("Could not inspect this session's transcript: {e}"))?;
    let modified = metadata
        .modified()
        .map_err(|e| format!("Could not inspect this session's transcript timestamp: {e}"))?;
    let length = metadata.len();
    let current_revision = revision(&metadata)?;
    let cache = READINESS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(cached) = cache
        .lock()
        .map_err(|_| "Could not access the response status cache.")?
        .get(&path)
        .filter(|cached| cached.length == length && cached.modified == modified)
    {
        return Ok(ResponseStatus {
            ready: cached.ready,
            revision: Some(current_revision),
        });
    }
    let ready = matches!(
        parse_for_agent(BufReader::new((&file).take(length)), agent)?,
        ResponseState::Ready(_)
    );
    if agent == AgentKind::Claude && !snapshot_unchanged(&file, &path, &current_revision)? {
        return Ok(missing());
    }
    let mut cache = cache
        .lock()
        .map_err(|_| "Could not access the response status cache.")?;
    if cache.len() >= 1024 {
        cache.clear();
    }
    cache.insert(
        path,
        CachedReadiness {
            length,
            modified,
            ready,
        },
    );
    Ok(ResponseStatus {
        ready,
        revision: Some(current_revision),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse_response(reader: impl BufRead) -> Result<String, String> {
        parse_response_state(reader)?.into_markdown()
    }

    fn transcript(events: &[Value]) -> String {
        events.iter().map(|event| format!("{event}\n")).collect()
    }

    fn completed(text: &str) -> Vec<Value> {
        vec![
            json!({"type":"assistant.turn_start","data":{"turnId":"0"}}),
            json!({"type":"assistant.message","data":{
                "turnId":"0","phase":"final_answer","content":text,
                "reasoningText":"private reasoning","toolRequests":[]
            }}),
            json!({"type":"assistant.turn_end","data":{"turnId":"0"}}),
        ]
    }

    #[test]
    fn preserves_original_markdown_and_ignores_non_response_content() {
        let markdown = "# Result\n\n- **Bold** [link](https://example.com)\n\n```rs\n  x();\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nTrailing spaces  \n\u{1f680}";
        let mut events = completed("Old answer");
        events.push(json!({"type":"user.message","data":{"content":"Next question"}}));
        events.push(json!({"type":"assistant.turn_start","data":{"turnId":"0"}}));
        events.push(json!({"type":"assistant.message","data":{
            "turnId":"0","phase":"commentary","content":"Progress update"
        }}));
        events.push(json!({"type":"assistant.message","data":{
            "parentToolCallId":"child","content":"Subagent output"
        }}));
        events.extend(completed(markdown));
        events.push(json!({"type":"session.usage_record","data":{"outputTokens":12}}));
        assert_eq!(
            parse_response(transcript(&events).as_bytes()).unwrap(),
            markdown
        );
    }

    #[test]
    fn accepts_legacy_responses_without_a_phase() {
        let events = [
            json!({"type":"assistant.turn_start","data":{}}),
            json!({"type":"assistant.message","data":{"content":"## Answer\n\nOriginal text"}}),
            json!({"type":"assistant.turn_end","data":{}}),
        ];
        assert_eq!(
            parse_response(transcript(&events).as_bytes()).unwrap(),
            "## Answer\n\nOriginal text"
        );
    }

    #[test]
    fn does_not_copy_an_older_answer_during_a_new_response() {
        for latest in [
            json!({"type":"user.message","data":{"content":"Next question"}}),
            json!({"type":"assistant.turn_start","data":{"turnId":"1"}}),
            json!({"type":"assistant.message","data":{"content":"Partial answer"}}),
        ] {
            let mut events = completed("Old answer");
            events.push(latest);
            assert_eq!(
                parse_response(transcript(&events).as_bytes()).unwrap_err(),
                IN_PROGRESS
            );
        }
    }

    #[test]
    fn excludes_commentary_and_tool_only_turns() {
        for message in [
            json!({"content":"Progress update","phase":"commentary"}),
            json!({"content":"Using a tool","toolRequests":[{"name":"read_file"}]}),
            json!({"content":"","reasoningText":"private reasoning"}),
        ] {
            let events = [
                json!({"type":"assistant.turn_start","data":{}}),
                json!({"type":"assistant.message","data":message}),
                json!({"type":"assistant.turn_end","data":{}}),
            ];
            assert_eq!(
                parse_response(transcript(&events).as_bytes()).unwrap_err(),
                NO_RESPONSE
            );
        }
    }

    #[test]
    fn refuses_interrupted_responses_and_malformed_or_partial_transcripts() {
        let original = transcript(&completed("Old answer"));
        for kind in ["abort", "session.error"] {
            let input = format!("{original}{}\n", json!({"type":kind,"data":{}}));
            assert!(parse_response(input.as_bytes())
                .unwrap_err()
                .contains("interrupted"));
        }
        assert_eq!(
            parse_response(format!("{original}{{\"type\":").as_bytes()).unwrap_err(),
            IN_PROGRESS
        );
        assert!(parse_response(format!("{original}not json\n").as_bytes())
            .unwrap_err()
            .contains("invalid JSON"));
    }

    #[test]
    fn joins_original_text_chunks_without_inserting_formatting() {
        let events = [
            json!({"type":"assistant.turn_start","data":{"turnId":"0"}}),
            json!({"type":"assistant.message","data":{
                "content":"# Answer\n\n```","phase":"final_answer","originatingMessageId":"answer",
                "chunkIndex":0,"chunkCount":2
            }}),
            json!({"type":"assistant.message","data":{
                "content":"ts\ncode();\n```","phase":"final_answer","originatingMessageId":"answer",
                "chunkIndex":1,"chunkCount":2
            }}),
            json!({"type":"assistant.turn_end","data":{"turnId":"0"}}),
        ];
        assert_eq!(
            parse_response(transcript(&events).as_bytes()).unwrap(),
            "# Answer\n\n```ts\ncode();\n```"
        );
        let missing_chunk = [events[0].clone(), events[1].clone(), events[3].clone()];
        assert!(parse_response(transcript(&missing_chunk).as_bytes())
            .unwrap_err()
            .contains("missing text chunks"));
    }

    #[test]
    fn excludes_commentary_and_reasoning_chunks_before_the_final_text() {
        for leading in [
            json!({"content":"Progress update","phase":"commentary"}),
            json!({"content":"","reasoningText":"private reasoning"}),
        ] {
            let mut first = leading;
            first["originatingMessageId"] = json!("answer");
            first["chunkIndex"] = json!(0);
            first["chunkCount"] = json!(2);
            let events = [
                json!({"type":"assistant.turn_start","data":{}}),
                json!({"type":"assistant.message","data":first}),
                json!({"type":"assistant.message","data":{
                    "content":"**Final answer**","phase":"final_answer",
                    "originatingMessageId":"answer","chunkIndex":1,"chunkCount":2
                }}),
                json!({"type":"assistant.turn_end","data":{}}),
            ];
            assert_eq!(
                parse_response(transcript(&events).as_bytes()).unwrap(),
                "**Final answer**"
            );
        }
    }

    #[test]
    fn child_events_cannot_complete_the_parent_response() {
        let events = [
            json!({"type":"assistant.turn_start","data":{"turnId":"parent"}}),
            json!({"type":"assistant.message","data":{"turnId":"parent","content":"Partial"}}),
            json!({"type":"assistant.turn_end","parentToolCallId":"child","data":{}}),
            json!({"type":"assistant.turn_end","data":{"turnId":"other"}}),
        ];
        assert_eq!(
            parse_response(transcript(&events).as_bytes()).unwrap_err(),
            IN_PROGRESS
        );
    }

    #[test]
    fn validates_session_ids_and_supported_agents_before_reading_files() {
        let home = Path::new("unused");
        assert_eq!(
            read_last_response(home, "..\\outside", AgentKind::Copilot, None).unwrap_err(),
            "Invalid session UUID."
        );
        assert_eq!(
            read_last_response(home, "..\\outside", AgentKind::Claude, None).unwrap_err(),
            "Invalid session UUID."
        );
        assert!(
            read_last_response(home, "..\\outside", AgentKind::Terminal, None)
                .unwrap_err()
                .contains("plain terminal")
        );
    }

    #[test]
    fn reads_copilot_and_agency_transcripts_from_the_configured_home() {
        let id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
        let home = std::env::temp_dir().join(format!(
            "tarmac-markdown-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let directory = home.join("session-state").join(id);
        std::fs::create_dir_all(&directory).unwrap();
        assert!(!is_response_ready(&home, id, AgentKind::Copilot).unwrap());
        std::fs::write(
            directory.join("events.jsonl"),
            transcript(&completed("**Original**")),
        )
        .unwrap();
        for agent in [AgentKind::Copilot, AgentKind::Agency] {
            assert!(is_response_ready(&home, id, agent).unwrap());
            assert_eq!(
                read_last_response(&home, &id.to_uppercase(), agent, None).unwrap(),
                "**Original**"
            );
        }
        let path = directory.join("events.jsonl");
        let mut events = completed("Old answer");
        events.push(json!({"type":"user.message","data":{"content":"Next question"}}));
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(!is_response_ready(&home, id, AgentKind::Copilot).unwrap());
        assert_eq!(
            read_last_response(&home, id, AgentKind::Copilot, None).unwrap_err(),
            IN_PROGRESS
        );
        events.extend(completed("New answer"));
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(is_response_ready(&home, id, AgentKind::Copilot).unwrap());
        assert_eq!(
            read_last_response(&home, id, AgentKind::Copilot, None).unwrap(),
            "New answer"
        );
        std::fs::write(&path, "not json\n").unwrap();
        assert!(is_response_ready(&home, id, AgentKind::Copilot)
            .unwrap_err()
            .contains("invalid JSON"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    fn claude_message(id: &str, uuid: &str, content: Value, stop: Value) -> Value {
        json!({
            "type":"assistant", "uuid":uuid, "isSidechain":false,
            "message":{"id":id,"role":"assistant","content":content,"stop_reason":stop}
        })
    }

    fn claude_completed(id: &str, text: &str) -> Vec<Value> {
        vec![
            json!({"type":"user","uuid":format!("{id}-user"),
                "message":{"role":"user","content":"Question"}}),
            claude_message(
                id,
                &format!("{id}-text"),
                json!([
                    {"type":"text","text":text}
                ]),
                json!("end_turn"),
            ),
            claude_message(
                id,
                &format!("{id}-thinking"),
                json!([
                    {"type":"thinking","thinking":"Do not copy","signature":"hidden"}
                ]),
                json!("end_turn"),
            ),
            json!({"type":"system","subtype":"stop_hook_summary"}),
            json!({"type":"system","subtype":"turn_duration"}),
        ]
    }

    fn parse_claude(events: &[Value]) -> Result<String, String> {
        parse_claude_response_state(transcript(events).as_bytes())?.into_markdown()
    }

    #[test]
    fn claude_joins_message_blocks_exactly_and_excludes_tools_and_reasoning() {
        let mut events = claude_completed("old", "Old answer");
        events.push(json!({"type":"user","message":{"content":"Next question"}}));
        events.push(claude_message(
            "tools",
            "tools-1",
            json!([
                {"type":"text","text":"Tool commentary"},
                {"type":"tool_use","id":"tool","name":"Read","input":{}}
            ]),
            json!("tool_use"),
        ));
        events.push(json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"tool","content":"Tool output"}
        ]}}));
        events.push(claude_message(
            "final",
            "final-1",
            json!([
                {"type":"thinking","thinking":"Private"},
                {"type":"text","text":" \r\n# Answer\n\n```"},
                {"type":"redacted_thinking","data":"Private"}
            ]),
            json!("end_turn"),
        ));
        events.push(claude_message("final", "final-2", json!([
            {"type":"text","text":"rs\n  code();\n```\n\n"},
            {"type":"text","text":"| A | B |\n|---|---|\n| 1 | 2 |\n\n- **Bold** [link](https://example.com)  \n\u{1f680}\n"}
        ]), json!("end_turn")));
        // The same persisted record can be replayed; it is not another text chunk.
        events.push(events.last().unwrap().clone());
        events.push(claude_message(
            "final",
            "final-3",
            json!([
                {"type":"thinking","thinking":"Private"}
            ]),
            json!("end_turn"),
        ));
        events.push(json!({"type":"system","subtype":"turn_duration"}));
        events.push(json!({"type":"last-prompt","lastPrompt":"metadata"}));
        assert_eq!(parse_claude(&events).unwrap(),
            " \r\n# Answer\n\n```rs\n  code();\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- **Bold** [link](https://example.com)  \n\u{1f680}\n");
    }

    #[test]
    fn claude_never_uses_end_turn_on_a_single_block_as_the_turn_boundary() {
        let old = claude_completed("old", "Old answer");
        let latest = claude_completed("new", "New answer");
        for count in 1..latest.len() {
            let mut events = old.clone();
            events.extend_from_slice(&latest[..count]);
            assert_eq!(parse_claude(&events).unwrap_err(), IN_PROGRESS);
        }
        let mut events = old;
        events.extend(latest);
        assert_eq!(parse_claude(&events).unwrap(), "New answer");
    }

    #[test]
    fn claude_rejects_partial_malformed_and_unreadable_transcripts() {
        let original = transcript(&claude_completed("old", "Old answer"));
        for tail in ["{\"type\":", "{\"type\":\"user\"}", " "] {
            assert_eq!(
                parse_claude_response_state(format!("{original}{tail}").as_bytes())
                    .unwrap()
                    .into_markdown()
                    .unwrap_err(),
                IN_PROGRESS
            );
        }
        assert!(
            parse_claude_response_state(format!("{original}not json\n").as_bytes())
                .err()
                .unwrap()
                .contains("invalid JSON")
        );
        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("read failed"))
            }
        }
        assert!(parse_claude_response_state(BufReader::new(Broken))
            .err()
            .unwrap()
            .contains("read failed"));
    }

    #[test]
    fn claude_refuses_interrupted_failed_truncated_and_tool_only_latest_turns() {
        for latest in [
            json!({"type":"user","message":{"content":"[Request interrupted by user]"}}),
            json!({"type":"user","message":{"content":[
                {"type":"text","text":"[Request interrupted by user for tool use]"}
            ]}}),
            json!({"type":"system","subtype":"api_error"}),
            json!({"type":"abort"}),
            json!({"type":"assistant","isApiErrorMessage":true,
                "message":{"id":"failure","role":"assistant","stop_reason":"stop_sequence",
                    "content":[{"type":"text","text":"API Error: synthetic"}]}}),
        ] {
            let mut events = claude_completed("old", "Old answer");
            events.push(latest);
            events.push(json!({"type":"system","subtype":"turn_duration"}));
            assert!(parse_claude(&events).unwrap_err().contains("interrupted"));
            events.extend(claude_completed("recovered", "Recovered"));
            assert_eq!(parse_claude(&events).unwrap(), "Recovered");
        }
        for stop in [json!("max_tokens"), json!("refusal"), Value::Null] {
            let mut events = claude_completed("old", "Old answer");
            events.push(claude_message(
                "partial",
                "partial",
                json!([
                    {"type":"text","text":"Truncated"}
                ]),
                stop,
            ));
            events.push(json!({"type":"system","subtype":"turn_duration"}));
            assert!(parse_claude(&events).is_err());
        }
        for blocks in [
            json!([{"type":"text","text":"Commentary"},{"type":"tool_use","name":"Read"}]),
            json!([{"type":"thinking","thinking":"Private"}]),
            json!([{"type":"text","text":" \r\n\t"}]),
            json!([]),
        ] {
            let mut events = claude_completed("old", "Old answer");
            events.push(claude_message(
                "latest",
                "latest",
                blocks,
                json!("end_turn"),
            ));
            events.push(json!({"type":"system","subtype":"turn_duration"}));
            assert_eq!(parse_claude(&events).unwrap_err(), NO_RESPONSE);
        }
    }

    #[test]
    fn claude_ignores_sidechain_records_but_never_skips_an_invalid_parent_response() {
        let mut events = claude_completed("parent", "Parent answer");
        for mut child in claude_completed("child", "Child answer") {
            child["isSidechain"] = json!(true);
            events.push(child);
        }
        assert_eq!(parse_claude(&events).unwrap(), "Parent answer");
        for latest in [
            claude_message(
                "latest",
                "latest",
                json!([{"type":"text","text":null}]),
                json!("end_turn"),
            ),
            claude_message(
                "latest",
                "latest",
                json!("Unsupported content"),
                json!("end_turn"),
            ),
            json!({"type":"assistant","message":{"role":"assistant","content":[]}}),
            json!({"type":"assistant","message":{"id":"latest","role":"user","content":[]}}),
        ] {
            let mut input = events.clone();
            input.push(latest);
            assert!(parse_claude(&input).is_err());
        }
    }

    #[test]
    fn claude_uses_the_configured_home_and_rejects_a_stale_response_revision() {
        let id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
        let home = std::env::temp_dir().join(format!(
            "tarmac-claude-markdown-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let agent = AgentKind::Claude;
        assert!(!is_response_ready(&home, id, agent).unwrap());
        assert!(read_last_response(&home, id, agent, None).is_err());
        let directory = home.join("projects").join("C--dev-test");
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(format!("{id}.jsonl"));
        let text = "# Original\n\n```rs\n  code();\n```\n";
        std::fs::write(&path, transcript(&claude_completed("first", text))).unwrap();
        let status = response_status(&home, &id.to_uppercase(), agent).unwrap();
        assert!(status.ready);
        assert_eq!(
            read_last_response(&home, id, agent, status.revision.as_deref()).unwrap(),
            text
        );
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let locked = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&path)
                .unwrap();
            assert!(is_response_ready(&home, id, agent)
                .unwrap_err()
                .contains("Could not open"));
            assert!(
                read_last_response(&home, id, agent, status.revision.as_deref())
                    .unwrap_err()
                    .contains("Could not open")
            );
            drop(locked);
        }
        let mut events = claude_completed("second", "A different completed response");
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(is_response_ready(&home, id, agent).unwrap());
        assert_eq!(
            read_last_response(&home, id, agent, status.revision.as_deref()).unwrap_err(),
            RESPONSE_CHANGED
        );
        events.push(json!({"type":"user","message":{"content":"Newest question"}}));
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(!is_response_ready(&home, id, agent).unwrap());
        assert_eq!(
            read_last_response(&home, id, agent, None).unwrap_err(),
            IN_PROGRESS
        );
        std::fs::write(&path, "invalid JSON\n").unwrap();
        assert!(is_response_ready(&home, id, agent)
            .unwrap_err()
            .contains("invalid JSON"));
        std::fs::remove_file(&path).unwrap();
        assert!(!is_response_ready(&home, id, agent).unwrap());
        std::fs::remove_dir_all(&home).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("projects"), "not a directory").unwrap();
        assert!(is_response_ready(&home, id, agent)
            .unwrap_err()
            .contains("search Claude"));
        std::fs::remove_dir_all(&home).unwrap();
    }
}
