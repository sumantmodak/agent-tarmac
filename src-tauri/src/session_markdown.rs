use crate::session_names::AgentKind;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

const IN_PROGRESS: &str = "The latest response is still in progress. Try again after it finishes.";
const NO_RESPONSE: &str = "No completed assistant response is available for this session.";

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

fn transcript_path(home: &Path, id: &str, agent: AgentKind) -> Result<PathBuf, String> {
    if !matches!(agent, AgentKind::Copilot | AgentKind::Agency) {
        return Err("Copy Markdown currently supports Copilot and Agency sessions only.".into());
    }
    let id = uuid::Uuid::parse_str(id).map_err(|_| "Invalid session UUID.")?;
    Ok(home
        .join("session-state")
        .join(id.to_string())
        .join("events.jsonl"))
}

pub fn read_last_response(home: &Path, id: &str, agent: AgentKind) -> Result<String, String> {
    let path = transcript_path(home, id, agent)?;
    let file = std::fs::File::open(path)
        .map_err(|e| format!("Could not open this session's transcript: {e}"))?;
    let length = file
        .metadata()
        .map_err(|e| format!("Could not inspect this session's transcript: {e}"))?
        .len();
    // Read a fixed snapshot rather than chasing a transcript that is still growing.
    parse_response_state(BufReader::new(file.take(length)))?.into_markdown()
}

pub fn is_response_ready(home: &Path, id: &str, agent: AgentKind) -> Result<bool, String> {
    let path = transcript_path(home, id, agent)?;
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Could not open this session's transcript: {error}")),
    };
    let metadata = file
        .metadata()
        .map_err(|e| format!("Could not inspect this session's transcript: {e}"))?;
    let modified = metadata
        .modified()
        .map_err(|e| format!("Could not inspect this session's transcript timestamp: {e}"))?;
    let length = metadata.len();
    let cache = READINESS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(cached) = cache
        .lock()
        .map_err(|_| "Could not access the response status cache.")?
        .get(&path)
        .filter(|cached| cached.length == length && cached.modified == modified)
    {
        return Ok(cached.ready);
    }
    let ready = matches!(
        parse_response_state(BufReader::new(file.take(length)))?,
        ResponseState::Ready(_)
    );
    cache
        .lock()
        .map_err(|_| "Could not access the response status cache.")?
        .insert(
            path,
            CachedReadiness {
                length,
                modified,
                ready,
            },
        );
    Ok(ready)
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
            read_last_response(home, "..\\outside", AgentKind::Copilot).unwrap_err(),
            "Invalid session UUID."
        );
        for agent in [AgentKind::Claude, AgentKind::Terminal] {
            assert!(read_last_response(home, "..\\outside", agent)
                .unwrap_err()
                .contains("Copilot and Agency"));
        }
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
                read_last_response(&home, &id.to_uppercase(), agent).unwrap(),
                "**Original**"
            );
        }
        let path = directory.join("events.jsonl");
        let mut events = completed("Old answer");
        events.push(json!({"type":"user.message","data":{"content":"Next question"}}));
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(!is_response_ready(&home, id, AgentKind::Copilot).unwrap());
        assert_eq!(
            read_last_response(&home, id, AgentKind::Copilot).unwrap_err(),
            IN_PROGRESS
        );
        events.extend(completed("New answer"));
        std::fs::write(&path, transcript(&events)).unwrap();
        assert!(is_response_ready(&home, id, AgentKind::Copilot).unwrap());
        assert_eq!(
            read_last_response(&home, id, AgentKind::Copilot).unwrap(),
            "New answer"
        );
        std::fs::write(&path, "not json\n").unwrap();
        assert!(is_response_ready(&home, id, AgentKind::Copilot)
            .unwrap_err()
            .contains("invalid JSON"));
        std::fs::remove_dir_all(&home).unwrap();
    }
}
