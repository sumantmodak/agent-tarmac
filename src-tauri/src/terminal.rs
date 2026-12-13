use crate::session_names::{copilot_session_exists, find_claude_session_file, AgentKind};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl ReasoningEffort {
    fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ContextTier {
    Default,
    LongContext,
}

impl ContextTier {
    fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::LongContext => "long_context",
        }
    }
}

pub fn sanitize_model_arg(model: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = model.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if raw.len() > 128
        || !raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/'))
    {
        return Err("Invalid model identifier".into());
    }
    Ok(Some(raw.to_owned()))
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum TerminalEvent {
    Output { data: Vec<u8> },
    Exit { code: Option<u32> },
    Error { message: String },
}

pub struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
}

#[derive(Default, Clone)]
pub struct Terminals(Arc<Mutex<HashMap<String, Session>>>);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 500),
        rows: rows.clamp(1, 300),
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn build_agent_command(
    agent: AgentKind,
    conversation_id: uuid::Uuid,
    has_existing_session: bool,
    model: Option<&str>,
    effort: Option<ReasoningEffort>,
    context_tier: Option<ContextTier>,
) -> Option<String> {
    match agent {
        AgentKind::Agency => {
            let mut cmd = format!("agency cp --session-id {conversation_id}");
            let mut extra = Vec::new();
            if let Some(m) = model {
                extra.push(format!("--model {m}"));
            }
            if let Some(e) = effort {
                extra.push(format!("--reasoning-effort {}", e.as_str()));
            }
            if let Some(c) = context_tier {
                extra.push(format!("--context {}", c.as_str()));
            }
            if !extra.is_empty() {
                cmd.push_str(" -- ");
                cmd.push_str(&extra.join(" "));
            }
            Some(cmd)
        }
        AgentKind::Copilot => {
            let mut cmd = if has_existing_session {
                format!("copilot --resume {conversation_id}")
            } else {
                format!("copilot --session-id {conversation_id}")
            };
            if let Some(m) = model {
                cmd.push_str(&format!(" --model {m}"));
            }
            if let Some(e) = effort {
                cmd.push_str(&format!(" --reasoning-effort {}", e.as_str()));
            }
            if let Some(c) = context_tier {
                cmd.push_str(&format!(" --context {}", c.as_str()));
            }
            Some(cmd)
        }
        AgentKind::Claude => {
            let mut cmd = if has_existing_session {
                format!("claude --resume {conversation_id}")
            } else {
                format!("claude --session-id {conversation_id}")
            };
            if let Some(m) = model {
                cmd.push_str(&format!(" --model {m}"));
            }
            if let Some(e) = effort {
                cmd.push_str(&format!(" --effort {}", e.as_str()));
            }
            Some(cmd)
        }
        AgentKind::Terminal => None,
    }
}

impl Terminals {
    #[allow(clippy::too_many_arguments)]
    pub fn create(
        &self,
        id: String,
        repository: String,
        conversation_id: String,
        agent: AgentKind,
        model: Option<String>,
        effort: Option<ReasoningEffort>,
        context_tier: Option<ContextTier>,
        copilot_home: &Path,
        claude_home: &Path,
        cols: u16,
        rows: u16,
        events: Channel<TerminalEvent>,
    ) -> Result<(), String> {
        let repo = super::git::repository(&repository)?;
        let conversation_id =
            uuid::Uuid::parse_str(&conversation_id).map_err(|_| "Invalid session UUID")?;
        if conversation_id.get_version() != Some(uuid::Version::Random) {
            return Err("Sessions require a UUID v4 session ID".into());
        }
        let model = sanitize_model_arg(model.as_deref())?;
        self.close(&conversation_id.to_string())?;
        let mut sessions = self.0.lock().map_err(|e| e.to_string())?;
        if sessions.contains_key(&id) {
            return Err("This session is already running".into());
        }

        let has_existing_session = match agent {
            AgentKind::Agency | AgentKind::Terminal => false,
            AgentKind::Copilot => {
                copilot_session_exists(copilot_home, &conversation_id.to_string())
            }
            AgentKind::Claude => {
                find_claude_session_file(claude_home, &conversation_id.to_string()).is_some()
            }
        };
        let launch_cmd = build_agent_command(
            agent,
            conversation_id,
            has_existing_session,
            model.as_deref(),
            effort,
            context_tier,
        );

        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let mut command = CommandBuilder::new("powershell.exe");
        #[cfg(not(windows))]
        let mut command = CommandBuilder::new("pwsh");
        if let Some(cmd) = launch_cmd {
            command.args(["-NoLogo", "-NoExit", "-Command"]);
            command.arg(cmd);
        } else {
            command.arg("-NoLogo");
        }
        command.cwd(repo.path());
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("Could not start PowerShell: {e}"))?;
        drop(pair.slave);
        // Use the child handle: portable-pty 0.9's cloned Windows killer reports
        // successful TerminateProcess calls as errors.
        let child = Arc::new(Mutex::new(child));
        sessions.insert(
            id.clone(),
            Session {
                master: pair.master,
                writer,
                child: child.clone(),
            },
        );
        drop(sessions);
        let state = self.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(len) => {
                        if events
                            .send(TerminalEvent::Output {
                                data: buffer[..len].to_vec(),
                            })
                            .is_err()
                        {
                            let _ = state.close(&id);
                            break;
                        }
                    }
                    Err(error) => {
                        let _ = events.send(TerminalEvent::Error {
                            message: error.to_string(),
                        });
                        break;
                    }
                }
            }
            if let Ok(mut sessions) = state.0.lock() {
                if let Some(session) = sessions.remove(&id) {
                    if let Ok(mut child) = session.child.lock() {
                        let _ = child.kill();
                    }
                }
            }
            let code = child
                .lock()
                .ok()
                .and_then(|mut child| child.wait().ok())
                .map(|s| s.exit_code());
            let _ = events.send(TerminalEvent::Exit { code });
        });
        Ok(())
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let mut sessions = self.0.lock().map_err(|e| e.to_string())?;
        let target_key = if sessions.contains_key(id) {
            id.to_owned()
        } else {
            let prefix = format!("{id}:");
            sessions
                .keys()
                .find(|key| key.starts_with(&prefix))
                .cloned()
                .ok_or("Session is no longer running")?
        };
        let session = sessions
            .get_mut(&target_key)
            .ok_or("Session is no longer running")?;
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.0.lock().map_err(|e| e.to_string())?;
        let session = sessions.get(id).ok_or("Session is no longer running")?;
        session
            .master
            .resize(size(cols, rows))
            .map_err(|e| e.to_string())
    }

    pub fn close(&self, id: &str) -> Result<(), String> {
        let mut sessions = self.0.lock().map_err(|e| e.to_string())?;
        // A tab ID closes all its process generations; reader cleanup uses the full ID.
        let prefix = format!("{id}:");
        let ids: Vec<_> = sessions
            .keys()
            .filter(|key| key.as_str() == id || key.starts_with(&prefix))
            .cloned()
            .collect();
        let removed: Vec<_> = ids.iter().filter_map(|id| sessions.remove(id)).collect();
        drop(sessions);
        for session in removed {
            session
                .child
                .lock()
                .map_err(|e| e.to_string())?
                .kill()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let removed: Vec<_> = self
            .0
            .lock()
            .map(|mut sessions| sessions.drain().map(|(_, session)| session).collect())
            .unwrap_or_default();
        for session in removed {
            if let Ok(mut child) = session.child.lock() {
                let _ = child.kill();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_correct_launch_and_resume_commands_per_agent() {
        let id = uuid::Uuid::parse_str("54ce7861-0f34-49e7-a519-465f88c88fb6").unwrap();
        assert_eq!(
            build_agent_command(AgentKind::Agency, id, false, None, None, None).as_deref(),
            Some(format!("agency cp --session-id {id}").as_str())
        );
        assert_eq!(
            build_agent_command(
                AgentKind::Agency,
                id,
                true,
                Some("gemini-4-neon"),
                Some(ReasoningEffort::High),
                Some(ContextTier::LongContext)
            )
            .as_deref(),
            Some(
                format!(
                    "agency cp --session-id {id} -- --model gemini-4-neon --reasoning-effort high --context long_context"
                )
                .as_str()
            )
        );
        assert_eq!(
            build_agent_command(AgentKind::Copilot, id, false, None, None, None).as_deref(),
            Some(format!("copilot --session-id {id}").as_str())
        );
        assert_eq!(
            build_agent_command(
                AgentKind::Copilot,
                id,
                true,
                Some("gpt-6.1-sol"),
                Some(ReasoningEffort::Medium),
                None
            )
            .as_deref(),
            Some(
                format!("copilot --resume {id} --model gpt-6.1-sol --reasoning-effort medium")
                    .as_str()
            )
        );
        assert_eq!(
            build_agent_command(AgentKind::Claude, id, false, None, None, None).as_deref(),
            Some(format!("claude --session-id {id}").as_str())
        );
        assert_eq!(
            build_agent_command(
                AgentKind::Claude,
                id,
                true,
                Some("opus"),
                Some(ReasoningEffort::Max),
                Some(ContextTier::LongContext)
            )
            .as_deref(),
            Some(format!("claude --resume {id} --model opus --effort max").as_str())
        );
        assert_eq!(
            build_agent_command(AgentKind::Terminal, id, false, Some("opus"), None, None),
            None
        );
        assert!(sanitize_model_arg(Some("gemini-4-neon")).is_ok());
        assert!(sanitize_model_arg(Some("bad; calc.exe")).is_err());
    }
}
