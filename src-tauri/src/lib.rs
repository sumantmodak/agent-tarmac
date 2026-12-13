mod git;
mod session_markdown;
mod session_names;
mod system_stats;
mod terminal;
#[cfg(all(test, windows))]
mod terminal_tests;

use system_stats::{SystemMonitor, SystemStats};
use tauri::{ipc::Channel, window::Color, Manager, State, Theme};
use terminal::{TerminalEvent, Terminals};

fn theme_file_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("theme.txt"))
}

fn read_saved_theme(app: &tauri::AppHandle) -> Option<Theme> {
    let path = theme_file_path(app)?;
    let content = std::fs::read_to_string(path).ok()?;
    match content.trim() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

fn apply_window_theme(window: &tauri::WebviewWindow, theme: Theme) {
    let bg = match theme {
        Theme::Light => Color(255, 255, 255, 255),
        _ => Color(13, 17, 23, 255),
    };
    let _ = window.set_background_color(Some(bg));
    let _ = window.set_theme(Some(theme));
}

#[tauri::command]
fn set_app_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    let resolved = match theme.trim() {
        "light" => Theme::Light,
        "dark" => Theme::Dark,
        _ => return Err("Expected 'light' or 'dark' theme".into()),
    };
    if let Some(path) = theme_file_path(&app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, theme.trim());
    }
    if let Some(window) = app.get_webview_window("main") {
        apply_window_theme(&window, resolved);
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_repository(path: String) -> Result<git::Repository, String> {
    blocking(move || git::repository(&path)).await
}

fn copilot_home(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    std::env::var_os("COPILOT_HOME")
        .map(std::path::PathBuf::from)
        .map(Ok)
        .unwrap_or_else(|| {
            app.path()
                .home_dir()
                .map(|dir| dir.join(".copilot"))
                .map_err(|e| e.to_string())
        })
}

fn claude_home(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(std::path::PathBuf::from)
        .map(Ok)
        .unwrap_or_else(|| {
            app.path()
                .home_dir()
                .map(|dir| dir.join(".claude"))
                .map_err(|e| e.to_string())
        })
}

#[tauri::command]
async fn get_session_names(
    app: tauri::AppHandle,
    sessions: Vec<session_names::SessionQuery>,
) -> Result<Vec<session_names::SessionName>, String> {
    let copilot = copilot_home(&app)?;
    let claude = claude_home(&app)?;
    blocking(move || Ok(session_names::read_names(&copilot, &claude, &sessions))).await
}

#[tauri::command]
async fn get_session_markdown(
    app: tauri::AppHandle,
    id: String,
    agent: session_names::AgentKind,
) -> Result<String, String> {
    let home = copilot_home(&app)?;
    blocking(move || session_markdown::read_last_response(&home, &id, agent)).await
}

#[tauri::command]
async fn is_session_response_ready(
    app: tauri::AppHandle,
    id: String,
    agent: session_names::AgentKind,
) -> Result<bool, String> {
    let home = copilot_home(&app)?;
    blocking(move || session_markdown::is_response_ready(&home, &id, agent)).await
}

#[tauri::command]
async fn discover_sessions(
    app: tauri::AppHandle,
    repository: String,
    limit: Option<usize>,
) -> Result<Vec<session_names::DiscoveredSession>, String> {
    let copilot = copilot_home(&app)?;
    let claude = claude_home(&app)?;
    let limit = limit.unwrap_or(500).clamp(1, 1000);
    blocking(move || {
        Ok(session_names::discover_sessions(
            &copilot,
            &claude,
            &repository,
            limit,
        ))
    })
    .await
}

#[tauri::command]
async fn rename_session(
    app: tauri::AppHandle,
    id: String,
    name: String,
    agent: Option<session_names::AgentKind>,
) -> Result<bool, String> {
    let home = copilot_home(&app)?;
    let agent = agent.unwrap_or_default();
    blocking(move || session_names::rename_session(&home, &id, &name, agent)).await
}

#[tauri::command]
async fn git_status(repository: String) -> Result<git::GitStatus, String> {
    blocking(move || git::status(&repository)).await
}

#[tauri::command]
async fn git_diff(
    repository: String,
    path: String,
    staged: bool,
    untracked: bool,
) -> Result<String, String> {
    blocking(move || git::diff(&repository, &path, staged, untracked)).await
}

#[tauri::command]
async fn git_stage(
    repository: String,
    path: String,
    original_path: Option<String>,
    staged: bool,
) -> Result<(), String> {
    blocking(move || git::stage(&repository, &path, original_path.as_deref(), staged)).await
}

#[tauri::command]
async fn git_history(repository: String) -> Result<Vec<git::GitCommit>, String> {
    blocking(move || git::history(&repository)).await
}

#[tauri::command]
async fn git_commit(repository: String, message: String) -> Result<(), String> {
    blocking(move || git::commit(&repository, &message)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn create_session(
    app: tauri::AppHandle,
    state: State<'_, Terminals>,
    id: String,
    repository: String,
    conversation_id: String,
    agent: Option<session_names::AgentKind>,
    model: Option<String>,
    effort: Option<terminal::ReasoningEffort>,
    context_tier: Option<terminal::ContextTier>,
    cols: u16,
    rows: u16,
    events: Channel<TerminalEvent>,
) -> Result<(), String> {
    let terminals = state.inner().clone();
    let copilot = copilot_home(&app)?;
    let claude = claude_home(&app)?;
    let agent = agent.unwrap_or_default();
    blocking(move || {
        terminals.create(
            id,
            repository,
            conversation_id,
            agent,
            model,
            effort,
            context_tier,
            &copilot,
            &claude,
            cols,
            rows,
            events,
        )
    })
    .await
}

#[tauri::command]
async fn write_session(
    state: State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    let terminals = state.inner().clone();
    blocking(move || terminals.write(&id, &data)).await
}

#[tauri::command]
fn resize_session(
    state: State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(&id, cols, rows)
}

#[tauri::command]
fn get_system_stats(monitor: State<'_, SystemMonitor>) -> SystemStats {
    monitor.snapshot()
}

#[tauri::command]
async fn close_session(state: State<'_, Terminals>, id: String) -> Result<(), String> {
    let terminals = state.inner().clone();
    blocking(move || terminals.close(&id)).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Terminals::default())
        .manage(SystemMonitor::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let theme = read_saved_theme(app.handle())
                    .or_else(|| window.theme().ok())
                    .unwrap_or(Theme::Light);
                apply_window_theme(&window, theme);
                let _ = window.maximize();
                let _ = window.show();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_repository,
            get_session_names,
            get_session_markdown,
            is_session_response_ready,
            discover_sessions,
            rename_session,
            set_app_theme,
            get_system_stats,
            git_status,
            git_diff,
            git_stage,
            git_history,
            git_commit,
            create_session,
            write_session,
            resize_session,
            close_session,
        ])
        .build(tauri::generate_context!())
        .expect("Could not start AgentTarmac")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<Terminals>().close_all();
            }
        });
}
