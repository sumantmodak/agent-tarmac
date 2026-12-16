use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    #[default]
    Agency,
    Copilot,
    Claude,
    Terminal,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentActivity {
    Working,
    Waiting,
    Ready,
}

#[derive(Deserialize)]
pub struct SessionQuery {
    pub id: String,
    #[serde(default)]
    pub agent: AgentKind,
}

#[derive(Deserialize)]
struct WorkspaceMetadata {
    name: Option<String>,
    summary: Option<String>,
    user_named: Option<bool>,
    branch: Option<String>,
    cwd: Option<String>,
    git_root: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionName {
    id: String,
    name: String,
    user_named: Option<bool>,
    branch: Option<String>,
    cwd: Option<String>,
    worktree: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    size_bytes: Option<u64>,
    turn_count: Option<u32>,
    last_prompt: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    context_tokens: Option<u64>,
    max_context_tokens: Option<u64>,
    ai_credits: Option<f64>,
    premium_requests: Option<u64>,
    activity: Option<AgentActivity>,
    activity_detail: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

pub fn detect_worktree(start: &Path) -> Option<String> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            let folder = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .filter(|n| !n.is_empty());
            return Some(match folder {
                Some(name) => format!("{name} (main)"),
                None => "main".to_owned(),
            });
        }
        if dot_git.is_file() {
            let mut content = String::new();
            if std::fs::File::open(&dot_git)
                .and_then(|f| f.take(4096).read_to_string(&mut content))
                .is_ok()
            {
                if let Some(raw) = content
                    .lines()
                    .find_map(|line| line.trim().strip_prefix("gitdir:"))
                {
                    let gitdir = raw.trim();
                    let normalized = gitdir.replace('\\', "/");
                    if let Some((_, wt)) = normalized.rsplit_once("/worktrees/") {
                        let name = wt.trim_end_matches('/').trim();
                        if !name.is_empty() {
                            return Some(format!("{name} (linked)"));
                        }
                    }
                }
            }
            let folder = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| "worktree".to_owned());
            return Some(format!("{folder} (linked)"));
        }
        current = dir.parent();
    }
    None
}

pub(super) fn clean_windows_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(unc) = trimmed.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else {
        trimmed
            .strip_prefix("\\\\?\\")
            .unwrap_or(trimmed)
            .to_owned()
    }
}

fn dir_size_bytes(dir: &Path, depth: u8) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_file() {
            total = total.saturating_add(meta.len());
        } else if meta.is_dir() && depth > 0 {
            total = total.saturating_add(dir_size_bytes(&entry.path(), depth - 1));
        }
    }
    total
}

#[derive(Clone, Default)]
struct EventsStats {
    model: Option<String>,
    reasoning_effort: Option<String>,
    turn_count: Option<u32>,
    last_prompt: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    context_tokens: Option<u64>,
    max_context_tokens: Option<u64>,
    ai_credits: Option<f64>,
    premium_requests: Option<u64>,
    activity: Option<AgentActivity>,
    activity_detail: Option<String>,
    claude_name: Option<String>,
    claude_user_named: Option<bool>,
    claude_branch: Option<String>,
    claude_cwd: Option<String>,
    claude_created_at: Option<String>,
    claude_updated_at: Option<String>,
}

type EventsCache = HashMap<PathBuf, (u64, Option<SystemTime>, EventsStats)>;

fn events_cache() -> &'static Mutex<EventsCache> {
    static CACHE: OnceLock<Mutex<EventsCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn extract_json_string_field(line: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let mut search = line;
    while let Some(pos) = search.find(&needle) {
        let after_key = &search[pos + needle.len()..];
        let trimmed = after_key.trim_start();
        let Some(after_colon) = trimmed.strip_prefix(':') else {
            search = after_key;
            continue;
        };
        let value_start = after_colon.trim_start();
        let Some(rest) = value_start.strip_prefix('"') else {
            search = after_colon;
            continue;
        };
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(ch) = chars.next() {
            match ch {
                '\\' => match chars.next() {
                    Some('n') => out.push('\n'),
                    Some('r') => out.push('\r'),
                    Some('t') => out.push('\t'),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some('/') => out.push('/'),
                    Some('u') => {
                        let hex: String = chars.by_ref().take(4).collect();
                        if let Ok(code) = u32::from_str_radix(&hex, 16) {
                            if let Some(decoded) = char::from_u32(code) {
                                out.push(decoded);
                            }
                        }
                    }
                    Some(other) => out.push(other),
                    None => break,
                },
                '"' => {
                    let value = out.trim();
                    if !value.is_empty() {
                        return Some(value.to_owned());
                    }
                    break;
                }
                _ => out.push(ch),
            }
        }
        search = after_colon;
    }
    None
}

fn extract_json_u64_field(line: &str, key: &str) -> Option<u64> {
    let needle = format!("\"{key}\"");
    let mut search = line;
    while let Some(pos) = search.find(&needle) {
        let after_key = &search[pos + needle.len()..];
        let trimmed = after_key.trim_start();
        let Some(after_colon) = trimmed.strip_prefix(':') else {
            search = after_key;
            continue;
        };
        let digits: String = after_colon
            .trim_start()
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if !digits.is_empty() {
            if let Ok(val) = digits.parse::<u64>() {
                return Some(val);
            }
        }
        search = after_colon;
    }
    None
}

fn format_prompt_preview(raw: &str) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 180;
    if collapsed.chars().count() <= MAX_CHARS {
        Some(collapsed)
    } else {
        let truncated: String = collapsed.chars().take(MAX_CHARS - 1).collect();
        Some(format!("{}…", truncated.trim_end()))
    }
}

fn parse_events_stats(events_path: &Path) -> EventsStats {
    let Ok(file) = std::fs::File::open(events_path) else {
        return EventsStats::default();
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();

    let mut model: Option<String> = None;
    let mut reasoning_effort: Option<String> = None;
    let mut turn_count: u32 = 0;
    let mut last_prompt: Option<String> = None;
    let mut total_input: u64 = 0;
    let mut total_output: u64 = 0;
    let mut has_usage = false;
    let mut context_tokens: Option<u64> = None;
    let mut max_context_tokens: Option<u64> = None;
    let mut checkpoint_nano_aiu: Option<u64> = None;
    let mut trailing_nano_aiu: u64 = 0;
    let mut has_nano_aiu = false;
    let mut premium_requests: Option<u64> = None;
    let mut activity: Option<AgentActivity> = None;
    let mut activity_detail: Option<String> = None;
    let mut pending_permissions: u32 = 0;

    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        if line.contains("\"type\":\"user.message\"") {
            turn_count = turn_count.saturating_add(1);
            pending_permissions = 0;
            activity = Some(AgentActivity::Working);
            activity_detail = Some("Thinking…".to_owned());
            if let Some(content) = extract_json_string_field(&line, "content") {
                if let Some(preview) = format_prompt_preview(&content) {
                    last_prompt = Some(preview);
                }
            }
        } else if line.contains("\"type\":\"assistant.turn_start\"")
            || line.contains("\"type\":\"subagent.started\"")
        {
            if pending_permissions == 0 {
                activity = Some(AgentActivity::Working);
                activity_detail = Some("Thinking…".to_owned());
            }
        } else if line.contains("\"type\":\"permission.requested\"") {
            pending_permissions = pending_permissions.saturating_add(1);
            activity = Some(AgentActivity::Waiting);
            activity_detail = Some("Waiting for permission".to_owned());
        } else if line.contains("\"type\":\"permission.completed\"") {
            pending_permissions = pending_permissions.saturating_sub(1);
            if pending_permissions == 0 {
                activity = Some(AgentActivity::Working);
                activity_detail = Some("Working…".to_owned());
            }
        } else if line.contains("\"type\":\"tool.execution_start\"") {
            let tool = extract_json_string_field(&line, "toolName");
            if tool.as_deref() == Some("ask_user") {
                activity = Some(AgentActivity::Waiting);
                activity_detail = Some("Waiting for answer".to_owned());
            } else if pending_permissions == 0 {
                activity = Some(AgentActivity::Working);
                activity_detail = Some(match tool {
                    Some(name) => format!("Running {name}…"),
                    None => "Running tool…".to_owned(),
                });
            }
        } else if line.contains("\"type\":\"tool.execution_complete\"") {
            if pending_permissions == 0 {
                activity = Some(AgentActivity::Working);
                activity_detail = Some("Thinking…".to_owned());
            }
        } else if line.contains("\"type\":\"assistant.turn_end\"")
            || line.contains("\"type\":\"abort\"")
        {
            pending_permissions = 0;
            activity = Some(AgentActivity::Ready);
            activity_detail = Some("Ready".to_owned());
        } else if line.contains("\"type\":\"session.usage_checkpoint\"") {
            if let Some(nano) = extract_json_u64_field(&line, "totalNanoAiu") {
                checkpoint_nano_aiu = Some(nano);
                trailing_nano_aiu = 0;
                has_nano_aiu = true;
            }
            if let Some(prem) = extract_json_u64_field(&line, "totalPremiumRequests") {
                premium_requests = Some(prem);
            }
        } else if line.contains("\"type\":\"session.usage_record\"")
            || line.contains("\"type\":\"assistant.usage\"")
        {
            if let Some(inp) = extract_json_u64_field(&line, "inputTokens") {
                total_input = total_input.saturating_add(inp);
                context_tokens = Some(inp);
                has_usage = true;
            }
            if let Some(out) = extract_json_u64_field(&line, "outputTokens") {
                total_output = total_output.saturating_add(out);
                has_usage = true;
            }
            if let Some(max_ctx) = extract_json_u64_field(&line, "maxPromptTokens") {
                if max_ctx > 0 {
                    max_context_tokens = Some(max_ctx);
                }
            }
            if let Some(nano) = extract_json_u64_field(&line, "totalNanoAiu") {
                trailing_nano_aiu = trailing_nano_aiu.saturating_add(nano);
                has_nano_aiu = true;
            }
        }
        if line.contains("reasoningEffort") || line.contains("reasoning_effort") {
            if let Some(effort) = extract_json_string_field(&line, "reasoningEffort")
                .or_else(|| extract_json_string_field(&line, "reasoning_effort"))
            {
                reasoning_effort = Some(effort);
            }
        }
        if line.contains("Model") || line.contains("\"model\"") {
            if let Some(found) = extract_json_string_field(&line, "newModel")
                .or_else(|| extract_json_string_field(&line, "selectedModel"))
                .or_else(|| extract_json_string_field(&line, "model"))
            {
                model = Some(found);
            }
        }
    }

    let ai_credits = if has_nano_aiu {
        let total_nano = checkpoint_nano_aiu
            .unwrap_or(0)
            .saturating_add(trailing_nano_aiu);
        let credits = total_nano as f64 / 1_000_000_000.0;
        Some((credits * 100.0).round() / 100.0)
    } else {
        None
    };

    EventsStats {
        model,
        reasoning_effort,
        turn_count: Some(turn_count),
        last_prompt,
        input_tokens: has_usage.then_some(total_input),
        output_tokens: has_usage.then_some(total_output),
        context_tokens,
        max_context_tokens,
        ai_credits,
        premium_requests,
        activity,
        activity_detail,
        ..EventsStats::default()
    }
}

fn read_events_stats(events_path: &Path) -> EventsStats {
    let Ok(meta) = std::fs::metadata(events_path) else {
        return EventsStats::default();
    };
    let len = meta.len();
    let modified = meta.modified().ok();
    if let Ok(cache) = events_cache().lock() {
        if let Some((cached_len, cached_mod, stats)) = cache.get(events_path) {
            if *cached_len == len && *cached_mod == modified {
                return stats.clone();
            }
        }
    }
    let stats = parse_events_stats(events_path);
    if let Ok(mut cache) = events_cache().lock() {
        if cache.len() > 1024 {
            cache.clear();
        }
        cache.insert(events_path.to_path_buf(), (len, modified, stats.clone()));
    }
    stats
}

pub fn copilot_session_exists(copilot_home: &Path, id: &str) -> bool {
    let Ok(parsed) = uuid::Uuid::parse_str(id) else {
        return false;
    };
    let dir = copilot_home.join("session-state").join(parsed.to_string());
    dir.join("events.jsonl").is_file() || dir.join("workspace.yaml").is_file()
}

pub fn find_claude_session_file(claude_home: &Path, id: &str) -> Option<PathBuf> {
    try_find_claude_session_file(claude_home, id).ok().flatten()
}

pub fn try_find_claude_session_file(
    claude_home: &Path,
    id: &str,
) -> Result<Option<PathBuf>, String> {
    let parsed = uuid::Uuid::parse_str(id)
        .map_err(|_| "Invalid session UUID.")?
        .to_string();
    let target_name = format!("{parsed}.jsonl");
    let projects_dir = claude_home.join("projects");
    let entries = match std::fs::read_dir(projects_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Could not search Claude session transcripts: {error}"
            ))
        }
    };
    let mut discovery_error = None;
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                discovery_error = Some(format!(
                    "Could not search Claude session transcripts: {error}"
                ));
                continue;
            }
        };
        let path = entry.path();
        let metadata = match path.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                discovery_error = Some(format!("Could not inspect Claude session folder: {error}"));
                continue;
            }
        };
        if metadata.is_dir() {
            let candidate = path.join(&target_name);
            match candidate.metadata() {
                Ok(metadata) if metadata.is_file() => return Ok(Some(candidate)),
                Ok(_) => {
                    discovery_error = Some("The Claude transcript is not a regular file.".into())
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    discovery_error =
                        Some(format!("Could not inspect this Claude transcript: {error}"))
                }
            }
        }
    }
    match discovery_error {
        Some(error) => Err(error),
        None => Ok(None),
    }
}

fn parse_claude_jsonl(events_path: &Path) -> EventsStats {
    let Ok(file) = std::fs::File::open(events_path) else {
        return EventsStats::default();
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();

    let mut model: Option<String> = None;
    let mut reasoning_effort: Option<String> = None;
    let mut turn_count: u32 = 0;
    let mut first_prompt: Option<String> = None;
    let mut last_prompt: Option<String> = None;
    let mut custom_title: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut total_input: u64 = 0;
    let mut total_output: u64 = 0;
    let mut has_usage = false;
    let mut context_tokens: Option<u64> = None;
    let mut branch: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut created_at: Option<String> = None;
    let mut updated_at: Option<String> = None;
    let mut activity: Option<AgentActivity> = None;
    let mut activity_detail: Option<String> = None;

    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        if let Some(ts) = extract_json_string_field(&line, "timestamp") {
            if created_at.is_none() {
                created_at = Some(ts.clone());
            }
            updated_at = Some(ts);
        }
        if let Some(raw_cwd) = extract_json_string_field(&line, "cwd") {
            let cleaned = clean_windows_path(&raw_cwd);
            if !cleaned.is_empty() {
                cwd = Some(cleaned);
            }
        }
        if let Some(gb) = extract_json_string_field(&line, "gitBranch") {
            if gb != "HEAD" {
                branch = Some(gb);
            }
        }
        if line.contains("\"type\":\"custom-title\"") {
            if let Some(title) = extract_json_string_field(&line, "customTitle") {
                custom_title = Some(title);
            }
        } else if line.contains("\"type\":\"summary\"") {
            if let Some(sum) = extract_json_string_field(&line, "summary") {
                summary = Some(sum);
            }
        } else if line.contains("\"type\":\"user\"") {
            activity = Some(AgentActivity::Working);
            activity_detail = Some("Thinking…".to_owned());
            if !line.contains("\"tool_result\"") {
                turn_count = turn_count.saturating_add(1);
                let prompt = extract_json_string_field(&line, "content")
                    .or_else(|| extract_json_string_field(&line, "text"));
                if let Some(raw) = prompt {
                    if let Some(preview) = format_prompt_preview(&raw) {
                        if first_prompt.is_none() {
                            first_prompt = Some(preview.clone());
                        }
                        last_prompt = Some(preview);
                    }
                }
            }
        } else if line.contains("\"type\":\"assistant\"") {
            if let Some(m) = extract_json_string_field(&line, "model") {
                model = Some(m);
            }
            if let Some(effort) = extract_json_string_field(&line, "effort")
                .or_else(|| extract_json_string_field(&line, "reasoningEffort"))
            {
                reasoning_effort = Some(effort);
            }
            let stop_reason = extract_json_string_field(&line, "stop_reason");
            if stop_reason.as_deref() == Some("tool_use") || line.contains("\"type\":\"tool_use\"")
            {
                let tool = extract_json_string_field(&line, "name");
                if tool.as_deref() == Some("AskUserQuestion") {
                    activity = Some(AgentActivity::Waiting);
                    activity_detail = Some("Waiting for answer".to_owned());
                } else {
                    activity = Some(AgentActivity::Working);
                    activity_detail = Some(match tool {
                        Some(name) => format!("Running {name}…"),
                        None => "Running tool…".to_owned(),
                    });
                }
            } else if matches!(
                stop_reason.as_deref(),
                Some("end_turn" | "stop_sequence" | "max_tokens")
            ) {
                activity = Some(AgentActivity::Ready);
                activity_detail = Some("Ready".to_owned());
            }
            let inp = extract_json_u64_field(&line, "input_tokens").unwrap_or(0);
            let cache_create =
                extract_json_u64_field(&line, "cache_creation_input_tokens").unwrap_or(0);
            let cache_read = extract_json_u64_field(&line, "cache_read_input_tokens").unwrap_or(0);
            let out = extract_json_u64_field(&line, "output_tokens").unwrap_or(0);
            let turn_in = inp.saturating_add(cache_create).saturating_add(cache_read);
            if turn_in > 0 || out > 0 {
                total_input = total_input.saturating_add(turn_in);
                total_output = total_output.saturating_add(out);
                if turn_in > 0 {
                    context_tokens = Some(turn_in);
                }
                has_usage = true;
            }
        }
    }

    let derived_name = custom_title.clone().or(summary).or_else(|| {
        first_prompt.as_deref().map(|p| {
            if p.chars().count() <= 48 {
                p.to_owned()
            } else {
                let s: String = p.chars().take(47).collect();
                format!("{}…", s.trim_end())
            }
        })
    });

    EventsStats {
        model,
        reasoning_effort,
        turn_count: Some(turn_count),
        last_prompt,
        input_tokens: has_usage.then_some(total_input),
        output_tokens: has_usage.then_some(total_output),
        context_tokens,
        max_context_tokens: None,
        ai_credits: None,
        premium_requests: None,
        activity,
        activity_detail,
        claude_name: derived_name,
        claude_user_named: custom_title.map(|_| true),
        claude_branch: branch,
        claude_cwd: cwd,
        claude_created_at: created_at,
        claude_updated_at: updated_at,
    }
}

fn read_claude_stats(events_path: &Path) -> EventsStats {
    let Ok(meta) = std::fs::metadata(events_path) else {
        return EventsStats::default();
    };
    let len = meta.len();
    let modified = meta.modified().ok();
    if let Ok(cache) = events_cache().lock() {
        if let Some((cached_len, cached_mod, stats)) = cache.get(events_path) {
            if *cached_len == len && *cached_mod == modified {
                return stats.clone();
            }
        }
    }
    let stats = parse_claude_jsonl(events_path);
    if let Ok(mut cache) = events_cache().lock() {
        if cache.len() > 1024 {
            cache.clear();
        }
        cache.insert(events_path.to_path_buf(), (len, modified, stats.clone()));
    }
    stats
}

fn read_copilot_session(home: &Path, id: &str) -> Option<SessionName> {
    let id = uuid::Uuid::parse_str(id).ok()?.to_string();
    let session_dir = home.join("session-state").join(&id);
    let path = session_dir.join("workspace.yaml");
    let mut yaml = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(65_537)
        .read_to_string(&mut yaml)
        .ok()?;
    if yaml.len() > 65_536 {
        return None;
    }
    // Copilot may be replacing this file during /rename; retry next poll.
    let metadata: WorkspaceMetadata = serde_yaml_ng::from_str(&yaml).ok()?;
    let name = metadata
        .name
        .filter(|name| !name.trim().is_empty())
        .or(metadata.summary)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_default();
    let branch = metadata
        .branch
        .map(|b| b.trim().to_owned())
        .filter(|b| !b.is_empty());
    let cwd = metadata
        .cwd
        .as_deref()
        .map(clean_windows_path)
        .filter(|c| !c.is_empty());
    let git_root = metadata
        .git_root
        .as_deref()
        .map(clean_windows_path)
        .filter(|c| !c.is_empty());
    let worktree = git_root
        .as_deref()
        .or(cwd.as_deref())
        .and_then(|p| detect_worktree(Path::new(p)));
    let created_at = metadata
        .created_at
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty());
    let updated_at = metadata
        .updated_at
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty());
    let total_size = dir_size_bytes(&session_dir, 2);
    let size_bytes = if total_size > 0 {
        Some(total_size)
    } else {
        None
    };
    let stats = read_events_stats(&session_dir.join("events.jsonl"));
    if name.is_empty()
        && branch.is_none()
        && cwd.is_none()
        && worktree.is_none()
        && stats.model.is_none()
        && stats.last_prompt.is_none()
        && created_at.is_none()
        && updated_at.is_none()
    {
        return None;
    }
    Some(SessionName {
        id,
        name,
        user_named: metadata.user_named,
        branch,
        cwd,
        worktree,
        model: stats.model,
        reasoning_effort: stats.reasoning_effort,
        size_bytes,
        turn_count: stats.turn_count,
        last_prompt: stats.last_prompt,
        input_tokens: stats.input_tokens,
        output_tokens: stats.output_tokens,
        context_tokens: stats.context_tokens,
        max_context_tokens: stats.max_context_tokens,
        ai_credits: stats.ai_credits,
        premium_requests: stats.premium_requests,
        activity: stats.activity,
        activity_detail: stats.activity_detail,
        created_at,
        updated_at,
    })
}

fn read_claude_session(claude_home: &Path, id: &str) -> Option<SessionName> {
    let parsed_id = uuid::Uuid::parse_str(id).ok()?.to_string();
    let jsonl = find_claude_session_file(claude_home, &parsed_id)?;
    let size_bytes = std::fs::metadata(&jsonl).ok().map(|m| m.len());
    let stats = read_claude_stats(&jsonl);
    let worktree = stats
        .claude_cwd
        .as_deref()
        .and_then(|p| detect_worktree(Path::new(p)));
    Some(SessionName {
        id: parsed_id,
        name: stats.claude_name.unwrap_or_default(),
        user_named: stats.claude_user_named,
        branch: stats.claude_branch,
        cwd: stats.claude_cwd,
        worktree,
        model: stats.model,
        reasoning_effort: stats.reasoning_effort,
        size_bytes,
        turn_count: stats.turn_count,
        last_prompt: stats.last_prompt,
        input_tokens: stats.input_tokens,
        output_tokens: stats.output_tokens,
        context_tokens: stats.context_tokens,
        max_context_tokens: stats.max_context_tokens,
        ai_credits: None,
        premium_requests: None,
        activity: stats.activity,
        activity_detail: stats.activity_detail,
        created_at: stats.claude_created_at,
        updated_at: stats.claude_updated_at,
    })
}

pub fn review_directory(
    copilot_home: &Path,
    claude_home: &Path,
    id: &str,
    agent: AgentKind,
) -> Result<Option<String>, String> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|_| "Invalid review session UUID")?
        .to_string();
    let directory = match agent {
        AgentKind::Terminal => return Ok(None),
        AgentKind::Agency | AgentKind::Copilot => {
            let dir = copilot_home.join("session-state").join(&id);
            let path = dir.join("workspace.yaml");
            let file = match std::fs::File::open(&path) {
                Ok(file) => file,
                Err(e)
                    if e.kind() == std::io::ErrorKind::NotFound
                        && !dir.join("events.jsonl").exists() =>
                {
                    return Ok(None)
                }
                Err(e) => {
                    return Err(format!(
                        "Cannot determine the session worktree from workspace.yaml: {e}"
                    ))
                }
            };
            let mut yaml = String::new();
            file.take(65_537)
                .read_to_string(&mut yaml)
                .map_err(|e| format!("Cannot read session worktree metadata: {e}"))?;
            if yaml.len() > 65_536 {
                return Err("Session worktree metadata exceeds 64 KiB.".into());
            }
            let metadata: WorkspaceMetadata = serde_yaml_ng::from_str(&yaml)
                .map_err(|e| format!("Cannot parse session worktree metadata: {e}"))?;
            metadata
                .cwd
                .filter(|s| !s.trim().is_empty())
                .or(metadata.git_root)
        }
        AgentKind::Claude => {
            let Some(path) = find_claude_session_file(claude_home, &id) else {
                return Ok(None);
            };
            std::fs::File::open(&path).map_err(|e| {
                format!("Cannot read the session's recorded working directory: {e}")
            })?;
            read_claude_stats(&path).claude_cwd
        }
    };
    directory.map(|s| clean_windows_path(&s)).filter(|s| !s.is_empty())
        .map(Some)
        .ok_or_else(|| "Existing agent session has no recorded working directory; review scope cannot be determined safely.".into())
}

pub fn read_names(
    copilot_home: &Path,
    claude_home: &Path,
    queries: &[SessionQuery],
) -> Vec<SessionName> {
    queries
        .iter()
        .filter_map(|query| match query.agent {
            AgentKind::Agency | AgentKind::Copilot => read_copilot_session(copilot_home, &query.id),
            AgentKind::Claude => read_claude_session(claude_home, &query.id),
            AgentKind::Terminal => None,
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSession {
    pub id: String,
    pub agent: AgentKind,
    pub name: String,
    pub last_prompt: Option<String>,
    pub model: Option<String>,
    pub branch: Option<String>,
    pub cwd: Option<String>,
    pub worktree: Option<String>,
    pub size_bytes: Option<u64>,
    pub turn_count: Option<u32>,
    pub updated_at: Option<String>,
    pub matches_repository: bool,
}

fn normalize_repo_key(path: &str) -> String {
    clean_windows_path(path)
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn linked_worktree_main_repo(start: &Path) -> Option<String> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dir.to_string_lossy().into_owned());
        }
        if dot_git.is_file() {
            let mut content = String::new();
            if std::fs::File::open(&dot_git)
                .and_then(|f| f.take(4096).read_to_string(&mut content))
                .is_ok()
            {
                if let Some(raw) = content
                    .lines()
                    .find_map(|line| line.trim().strip_prefix("gitdir:"))
                {
                    let normalized = raw.trim().replace('\\', "/");
                    if let Some((repo_root, _)) = normalized.split_once("/.git/worktrees/") {
                        if !repo_root.is_empty() {
                            return Some(repo_root.to_owned());
                        }
                    }
                }
            }
            return None;
        }
        current = dir.parent();
    }
    None
}

fn path_matches_repo(candidate: Option<&str>, repo_key: &str) -> bool {
    let Some(raw) = candidate else {
        return false;
    };
    if repo_key.is_empty() {
        return false;
    }
    let key = normalize_repo_key(raw);
    if key == repo_key || key.starts_with(&format!("{repo_key}/")) {
        return true;
    }
    // Also match linked worktrees whose main .git lives inside the selected repo.
    if let Some(main_repo) = linked_worktree_main_repo(Path::new(&clean_windows_path(raw))) {
        let main_key = normalize_repo_key(&main_repo);
        if main_key == repo_key {
            return true;
        }
    }
    false
}

fn claude_folder_matches_repo(folder_name: &str, repo_key: &str) -> bool {
    if repo_key.is_empty() {
        return false;
    }
    let encoded_repo: String = repo_key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let encoded_folder: String = folder_name
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    encoded_folder == encoded_repo || encoded_folder.starts_with(&format!("{encoded_repo}-"))
}

pub fn discover_sessions(
    copilot_home: &Path,
    claude_home: &Path,
    repository: &str,
    limit: usize,
) -> Vec<DiscoveredSession> {
    let repo_key = normalize_repo_key(repository);
    let max_scan = limit.clamp(50, 1000);
    let mut results: Vec<(bool, SystemTime, DiscoveredSession)> = Vec::new();

    // 1. Scan Copilot / Agency sessions under <copilot_home>/session-state/<uuid>/
    let copilot_root = copilot_home.join("session-state");
    if let Ok(entries) = std::fs::read_dir(&copilot_root) {
        let mut candidates: Vec<(SystemTime, String)> = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Ok(parsed) = uuid::Uuid::parse_str(name) else {
                continue;
            };
            if parsed.get_version() != Some(uuid::Version::Random) {
                continue;
            }
            let ws_meta = std::fs::metadata(path.join("workspace.yaml")).ok();
            let ev_meta = std::fs::metadata(path.join("events.jsonl")).ok();
            if ws_meta.is_none() && ev_meta.is_none() {
                continue;
            }
            let mtime = ev_meta
                .and_then(|m| m.modified().ok())
                .or_else(|| ws_meta.and_then(|m| m.modified().ok()))
                .unwrap_or(SystemTime::UNIX_EPOCH);
            candidates.push((mtime, parsed.to_string()));
        }
        candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
        for (mtime, id) in candidates.into_iter().take(max_scan) {
            if let Some(info) = read_copilot_session(copilot_home, &id) {
                let matches = path_matches_repo(info.cwd.as_deref(), &repo_key);
                let title = if !info.name.is_empty() {
                    info.name
                } else if let Some(prompt) = info.last_prompt.as_deref() {
                    if prompt.chars().count() <= 54 {
                        prompt.to_owned()
                    } else {
                        let s: String = prompt.chars().take(53).collect();
                        format!("{}…", s.trim_end())
                    }
                } else {
                    format!("Session {}", &id[..8])
                };
                results.push((
                    matches,
                    mtime,
                    DiscoveredSession {
                        id: info.id,
                        agent: AgentKind::Copilot,
                        name: title,
                        last_prompt: info.last_prompt,
                        model: info.model,
                        branch: info.branch,
                        cwd: info.cwd,
                        worktree: info.worktree,
                        size_bytes: info.size_bytes,
                        turn_count: info.turn_count,
                        updated_at: info.updated_at.or(info.created_at),
                        matches_repository: matches,
                    },
                ));
            } else {
                let session_dir = copilot_root.join(&id);
                let stats = read_events_stats(&session_dir.join("events.jsonl"));
                let size_bytes = {
                    let total = dir_size_bytes(&session_dir, 1);
                    (total > 0).then_some(total)
                };
                let title = stats
                    .last_prompt
                    .as_deref()
                    .map(|p| {
                        if p.chars().count() <= 54 {
                            p.to_owned()
                        } else {
                            let s: String = p.chars().take(53).collect();
                            format!("{}…", s.trim_end())
                        }
                    })
                    .unwrap_or_else(|| format!("Session {}", &id[..8]));
                results.push((
                    false,
                    mtime,
                    DiscoveredSession {
                        id,
                        agent: AgentKind::Copilot,
                        name: title,
                        last_prompt: stats.last_prompt,
                        model: stats.model,
                        branch: None,
                        cwd: None,
                        worktree: None,
                        size_bytes,
                        turn_count: stats.turn_count,
                        updated_at: None,
                        matches_repository: false,
                    },
                ));
            }
        }
    }

    // 2. Scan Claude Code sessions under <claude_home>/projects/<project>/<uuid>.jsonl
    let claude_root = claude_home.join("projects");
    if let Ok(projects) = std::fs::read_dir(&claude_root) {
        let mut candidates: Vec<(SystemTime, String, String, PathBuf)> = Vec::new();
        for proj in projects.flatten() {
            let proj_path = proj.path();
            if !proj_path.is_dir() {
                continue;
            }
            let folder_name = proj_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_owned();
            let Ok(files) = std::fs::read_dir(&proj_path) else {
                continue;
            };
            for file in files.flatten() {
                let file_path = file.path();
                if file_path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    continue;
                }
                let Some(stem) = file_path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                let Ok(parsed) = uuid::Uuid::parse_str(stem) else {
                    continue;
                };
                if parsed.get_version() != Some(uuid::Version::Random) {
                    continue;
                }
                let mtime = file
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                candidates.push((mtime, parsed.to_string(), folder_name.clone(), file_path));
            }
        }
        candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
        for (mtime, id, folder_name, jsonl) in candidates.into_iter().take(max_scan) {
            let size_bytes = std::fs::metadata(&jsonl).ok().map(|m| m.len());
            let stats = read_claude_stats(&jsonl);
            let worktree = stats
                .claude_cwd
                .as_deref()
                .and_then(|p| detect_worktree(Path::new(p)));
            let matches = path_matches_repo(stats.claude_cwd.as_deref(), &repo_key)
                || claude_folder_matches_repo(&folder_name, &repo_key);
            let title = stats
                .claude_name
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| format!("Claude {}", &id[..8]));
            results.push((
                matches,
                mtime,
                DiscoveredSession {
                    id,
                    agent: AgentKind::Claude,
                    name: title,
                    last_prompt: stats.last_prompt,
                    model: stats.model,
                    branch: stats.claude_branch,
                    cwd: stats.claude_cwd,
                    worktree,
                    size_bytes,
                    turn_count: stats.turn_count,
                    updated_at: stats.claude_updated_at.or(stats.claude_created_at),
                    matches_repository: matches,
                },
            ));
        }
    }

    // Sort: matching repository first, then newest mtime first.
    results.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    results
        .into_iter()
        .take(limit)
        .map(|(_, _, item)| item)
        .collect()
}

pub fn rename_session(
    home: &Path,
    id: &str,
    new_name: &str,
    agent: AgentKind,
) -> Result<bool, String> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|_| "Invalid session UUID".to_owned())?
        .to_string();
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("Session name cannot be empty".to_owned());
    }
    if matches!(agent, AgentKind::Claude | AgentKind::Terminal) {
        return Ok(false);
    }
    let path = home.join("session-state").join(&id).join("workspace.yaml");
    if !path.exists() {
        return Ok(false);
    }
    let mut yaml = String::new();
    std::fs::File::open(&path)
        .map_err(|e| e.to_string())?
        .take(65_537)
        .read_to_string(&mut yaml)
        .map_err(|e| e.to_string())?;
    if yaml.len() > 65_536 {
        return Err("workspace.yaml exceeds size limit".to_owned());
    }
    let mut doc: serde_yaml_ng::Value =
        serde_yaml_ng::from_str(&yaml).map_err(|e| e.to_string())?;
    let map = doc
        .as_mapping_mut()
        .ok_or_else(|| "Unexpected workspace.yaml format".to_owned())?;
    map.insert(
        serde_yaml_ng::Value::String("name".to_owned()),
        serde_yaml_ng::Value::String(trimmed.to_owned()),
    );
    map.insert(
        serde_yaml_ng::Value::String("user_named".to_owned()),
        serde_yaml_ng::Value::Bool(true),
    );
    let updated = serde_yaml_ng::to_string(&doc).map_err(|e| e.to_string())?;
    std::fs::write(&path, updated).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_copilot_names_and_detects_renames_without_reading_conversations() {
        let home = std::env::temp_dir().join(format!(
            "agency-session-names-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
        let directory = home.join("session-state").join(id);
        std::fs::create_dir_all(&directory).unwrap();
        let metadata = directory.join("workspace.yaml");
        let queries = vec![
            SessionQuery {
                id: id.to_owned(),
                agent: AgentKind::Agency,
            },
            SessionQuery {
                id: "..\\outside".to_owned(),
                agent: AgentKind::Agency,
            },
        ];
        std::fs::write(
            &metadata,
            "name: 'Fix login: retries'\nsummary: Older name\nbranch: main\ncwd: '\\\\?\\C:\\dev\\app'\ncreated_at: 2026-12-12T09:10:15.193Z\nupdated_at: 2026-12-12T09:10:47.317Z\n",
        )
        .unwrap();
        std::fs::write(
            directory.join("events.jsonl"),
            concat!(
                "{\"type\":\"session.start\",\"data\":{\"selectedModel\":\"gpt-5.3-codex\"}}\n",
                "{\"type\":\"user.message\",\"data\":{\"content\":\"hi\"}}\n",
                "{\"type\":\"session.usage_checkpoint\",\"data\":{\"totalNanoAiu\":12000000000,\"totalPremiumRequests\":3}}\n",
                "{\"type\":\"session.model_change\",\"data\":{\"newModel\":\"gemini-4-neon\"}}\n",
                "{\"type\":\"user.message\",\"data\":{\"content\":\"Fix login\\nretries with backoff\"}}\n",
                "{\"type\":\"session.usage_record\",\"data\":{\"usage\":{\"model\":\"gemini-4-neon\",\"reasoningEffort\":\"high\",\"inputTokens\":120000,\"outputTokens\":450,\"maxPromptTokens\":983040,\"copilotUsage\":{\"totalNanoAiu\":2500000000}}}}\n"
            ),
        )
        .unwrap();
        let entries = read_names(&home, &home, &queries);
        assert_eq!(entries[0].name, "Fix login: retries");
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert_eq!(entries[0].cwd.as_deref(), Some("C:\\dev\\app"));
        assert_eq!(entries[0].model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(entries[0].reasoning_effort.as_deref(), Some("high"));
        assert_eq!(entries[0].turn_count, Some(2));
        assert_eq!(
            entries[0].last_prompt.as_deref(),
            Some("Fix login retries with backoff")
        );
        assert_eq!(entries[0].input_tokens, Some(120000));
        assert_eq!(entries[0].output_tokens, Some(450));
        assert_eq!(entries[0].context_tokens, Some(120000));
        assert_eq!(entries[0].max_context_tokens, Some(983040));
        assert_eq!(entries[0].ai_credits, Some(14.5));
        assert_eq!(entries[0].premium_requests, Some(3));
        assert!(entries[0].size_bytes.unwrap_or(0) > 100);
        assert_eq!(
            entries[0].updated_at.as_deref(),
            Some("2026-12-12T09:10:47.317Z")
        );
        std::fs::write(
            &metadata,
            "name: |\n  Review session restore\n  edge cases\n",
        )
        .unwrap();
        assert!(read_names(&home, &home, &queries)[0]
            .name
            .contains("edge cases"));
        std::fs::write(&metadata, "summary: Legacy title\n").unwrap();
        assert_eq!(read_names(&home, &home, &queries)[0].name, "Legacy title");
        std::fs::write(&metadata, "name: [incomplete").unwrap();
        assert!(read_names(&home, &home, &queries).is_empty());
        std::fs::remove_dir_all(&home).unwrap();
        assert!(read_names(&home, &home, &queries).is_empty());
    }

    #[test]
    fn detects_main_and_linked_git_worktrees() {
        let base = std::env::temp_dir().join(format!(
            "agency-worktree-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let main_repo = base.join("my-repo");
        std::fs::create_dir_all(main_repo.join(".git")).unwrap();
        let nested = main_repo.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        assert_eq!(detect_worktree(&nested).as_deref(), Some("my-repo (main)"));

        let linked = base.join("wt-feature");
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(
            linked.join(".git"),
            "gitdir: C:/dev/my-repo/.git/worktrees/feature-login\n",
        )
        .unwrap();
        assert_eq!(
            detect_worktree(&linked).as_deref(),
            Some("feature-login (linked)")
        );
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn renames_workspace_yaml_preserving_existing_fields() {
        let home = std::env::temp_dir().join(format!(
            "agency-rename-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
        let directory = home.join("session-state").join(id);
        std::fs::create_dir_all(&directory).unwrap();
        let metadata = directory.join("workspace.yaml");
        std::fs::write(&metadata, "name: Old name\nbranch: main\n").unwrap();

        assert!(rename_session(&home, id, "  Auth refactor  ", AgentKind::Agency).unwrap());
        let entries = read_names(
            &home,
            &home,
            &[SessionQuery {
                id: id.to_owned(),
                agent: AgentKind::Agency,
            }],
        );
        assert_eq!(entries[0].name, "Auth refactor");
        assert_eq!(entries[0].user_named, Some(true));
        assert_eq!(entries[0].branch.as_deref(), Some("main"));

        assert!(rename_session(&home, id, "   ", AgentKind::Agency).is_err());
        assert!(rename_session(&home, "..\\bad", "Valid", AgentKind::Agency).is_err());
        assert!(!rename_session(
            &home,
            "54ce7861-0f34-49e7-a519-465f88c88fb6",
            "Unwritten",
            AgentKind::Agency
        )
        .unwrap());
        assert!(!rename_session(&home, id, "Claude title", AgentKind::Claude).unwrap());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn reads_claude_code_jsonl_metadata() {
        let home = std::env::temp_dir().join(format!(
            "tarmac-claude-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let id = "24dc9a0e-f562-4995-8000-9ab2212cc081";
        let proj = home.join("projects").join("C--dev-sample");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(
            proj.join(format!("{id}.jsonl")),
            concat!(
                "{\"type\":\"user\",\"cwd\":\"C:\\\\dev\\\\sample\",\"gitBranch\":\"feat/claude\",\"timestamp\":\"2026-12-12T10:00:00Z\",\"message\":{\"role\":\"user\",\"content\":\"Refactor auth flow\"}}\n",
                "{\"type\":\"assistant\",\"timestamp\":\"2026-12-12T10:00:05Z\",\"message\":{\"role\":\"assistant\",\"model\":\"claude-sonnet-4-6\",\"usage\":{\"input_tokens\":500,\"cache_creation_input_tokens\":1000,\"cache_read_input_tokens\":4000,\"output_tokens\":250}}}\n",
                "{\"type\":\"user\",\"timestamp\":\"2026-12-12T10:01:00Z\",\"message\":{\"role\":\"user\",\"content\":\"Add unit tests\"}}\n"
            ),
        )
        .unwrap();
        assert!(find_claude_session_file(&home, id).is_some());
        let entries = read_names(
            &home,
            &home,
            &[SessionQuery {
                id: id.to_owned(),
                agent: AgentKind::Claude,
            }],
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "Refactor auth flow");
        assert_eq!(entries[0].last_prompt.as_deref(), Some("Add unit tests"));
        assert_eq!(entries[0].model.as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(entries[0].branch.as_deref(), Some("feat/claude"));
        assert_eq!(entries[0].turn_count, Some(2));
        assert_eq!(entries[0].input_tokens, Some(5500));
        assert_eq!(entries[0].output_tokens, Some(250));
        assert_eq!(entries[0].context_tokens, Some(5500));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn discovers_copilot_and_claude_sessions_for_repository() {
        let base = std::env::temp_dir().join(format!(
            "tarmac-discover-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let copilot = base.join("copilot");
        let claude = base.join("claude");
        let cp_id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
        let cl_id = "24dc9a0e-f562-4995-8000-9ab2212cc081";
        let other_id = "54ce7861-0f34-49e7-a519-465f88c88fb6";

        let cp_dir = copilot.join("session-state").join(cp_id);
        std::fs::create_dir_all(&cp_dir).unwrap();
        std::fs::write(
            cp_dir.join("workspace.yaml"),
            "name: Repo copilot session\ncwd: C:\\dev\\my-app\nbranch: main\n",
        )
        .unwrap();

        let other_dir = copilot.join("session-state").join(other_id);
        std::fs::create_dir_all(&other_dir).unwrap();
        std::fs::write(
            other_dir.join("workspace.yaml"),
            "name: Other repo session\ncwd: C:\\dev\\other\n",
        )
        .unwrap();

        let cl_dir = claude.join("projects").join("C--dev-my-app");
        std::fs::create_dir_all(&cl_dir).unwrap();
        std::fs::write(
            cl_dir.join(format!("{cl_id}.jsonl")),
            "{\"type\":\"user\",\"cwd\":\"C:\\\\dev\\\\my-app\",\"gitBranch\":\"feat\",\"message\":{\"role\":\"user\",\"content\":\"Debug build\"}}\n",
        )
        .unwrap();

        let found = discover_sessions(&copilot, &claude, "C:\\dev\\my-app", 20);
        assert_eq!(found.len(), 3);
        // Matching repo sessions must sort ahead of unrelated repo sessions.
        assert!(found[0].matches_repository);
        assert!(found[1].matches_repository);
        assert!(!found[2].matches_repository);
        assert_eq!(found[2].id, other_id);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn tracks_agent_attention_states_across_tool_permission_and_turn_end() {
        let base = std::env::temp_dir().join(format!(
            "tarmac-activity-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let events = base.join("events.jsonl");

        // Tool running + trailing hook noise should stay Working("Running powershell…")
        std::fs::write(
            &events,
            concat!(
                "{\"type\":\"user.message\",\"data\":{\"content\":\"run tests\"}}\n",
                "{\"type\":\"tool.execution_start\",\"data\":{\"toolName\":\"powershell\"}}\n",
                "{\"type\":\"hook.end\",\"data\":{}}\n"
            ),
        )
        .unwrap();
        let s1 = parse_events_stats(&events);
        assert_eq!(s1.activity, Some(AgentActivity::Working));
        assert_eq!(s1.activity_detail.as_deref(), Some("Running powershell…"));

        // Permission requested -> Waiting("Waiting for permission")
        std::fs::write(
            &events,
            concat!(
                "{\"type\":\"tool.execution_start\",\"data\":{\"toolName\":\"powershell\"}}\n",
                "{\"type\":\"permission.requested\",\"data\":{}}\n"
            ),
        )
        .unwrap();
        let s2 = parse_events_stats(&events);
        assert_eq!(s2.activity, Some(AgentActivity::Waiting));
        assert_eq!(
            s2.activity_detail.as_deref(),
            Some("Waiting for permission")
        );

        // Turn ended -> Ready("Ready")
        std::fs::write(
            &events,
            concat!(
                "{\"type\":\"permission.requested\",\"data\":{}}\n",
                "{\"type\":\"permission.completed\",\"data\":{}}\n",
                "{\"type\":\"assistant.turn_end\",\"data\":{}}\n"
            ),
        )
        .unwrap();
        let s3 = parse_events_stats(&events);
        assert_eq!(s3.activity, Some(AgentActivity::Ready));
        assert_eq!(s3.activity_detail.as_deref(), Some("Ready"));

        // Claude tool_use vs end_turn
        let claude = base.join("claude.jsonl");
        std::fs::write(
            &claude,
            concat!(
                "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"fix\"}}\n",
                "{\"type\":\"assistant\",\"message\":{\"stop_reason\":\"tool_use\",\"content\":[{\"type\":\"tool_use\",\"name\":\"AskUserQuestion\"}]}}\n"
            ),
        )
        .unwrap();
        let c1 = parse_claude_jsonl(&claude);
        assert_eq!(c1.activity, Some(AgentActivity::Waiting));
        assert_eq!(c1.activity_detail.as_deref(), Some("Waiting for answer"));

        std::fs::write(
            &claude,
            concat!(
                "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"fix\"}}\n",
                "{\"type\":\"assistant\",\"message\":{\"stop_reason\":\"end_turn\",\"content\":[]}}\n"
            ),
        )
        .unwrap();
        let c2 = parse_claude_jsonl(&claude);
        assert_eq!(c2.activity, Some(AgentActivity::Ready));

        std::fs::remove_dir_all(&base).unwrap();
    }
}
