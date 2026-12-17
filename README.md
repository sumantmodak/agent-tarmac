<div align="center">
  <img src="public/tarmac-icon.svg" alt="AgentTarmac icon" width="96" height="96" />
  <h1>AgentTarmac</h1>
  <p><strong>A native Windows-first desktop launchpad for running parallel coding agents and terminals across Git repositories and worktrees.</strong></p>
  <p>
    <img src="https://img.shields.io/badge/platform-Windows-0078d4" alt="Platform: Windows" />
    <img src="https://img.shields.io/badge/Tauri-2.x-24c8db" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Rust-ConPTY-dea584" alt="Rust ConPTY" />
    <img src="https://img.shields.io/badge/React-19-61dafb" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5.7-3178c6" alt="TypeScript 5.7" />
  </p>
</div>

---

**AgentTarmac** is a fast, 100% local desktop workspace built with **Tauri 2, React 19, xterm.js, and Rust/ConPTY**. Run **PowerShell**, **GitHub Copilot CLI**, **Claude Code**, and **Agency Copilot** side by side across local Git repositories—with live attention states, auto-discovered session resume, rich hover telemetry, and zero cloud dependencies.

## Screenshots

### Dark Theme

Parallel sessions grouped by repository, with GitHub Copilot CLI active in the terminal workspace.

![AgentTarmac in dark theme with repository sidebar, parallel session tabs, and an active Copilot terminal](docs/screenshots/dark-theme.png)

### Light Theme

The same workspace in light theme, with a Claude Code session active.

![AgentTarmac in light theme with repository sidebar, parallel session tabs, and an active Claude Code terminal](docs/screenshots/light-theme.png)

## Supported CLIs

Click **+** beside any repository tree root or in the horizontal tab strip to launch any session type (with **Terminal** as the default):

| Option             | Launch (new)                    | Resume (existing transcript)    | Metadata & Telemetry                                                |
| ------------------ | ------------------------------- | ------------------------------- | ------------------------------------------------------------------- |
| **Terminal**       | `powershell.exe -NoLogo`        | —                               | Plain interactive PowerShell in repo root                           |
| **Copilot**        | `copilot --session-id <uuid>`   | `copilot --resume <uuid>`       | Name sync, rename, model, effort, tokens, context, AI credits, turn |
| **Claude**         | `claude --session-id <uuid>`    | `claude --resume <uuid>`        | Title/summary, last prompt, model, tokens, context, turns, worktree |
| **Agency Copilot** | `agency cp --session-id <uuid>` | `agency cp --session-id <uuid>` | Name sync, rename, model, effort, tokens, context, AI credits, turn |

> Authentication and Git credentials are handled natively by each CLI and your repository's existing Git configuration. If an agent CLI exits or cannot launch, the underlying PowerShell session stays interactive.

## Features

### Parallel Agent Supervision

- **Live Attention States:** Cached transcript parsing (`events.jsonl` and Claude `.jsonl`) surfaces real-time agent states directly on every tab:
  - **Working** — Rapid pulsing accent dot with live tool detail (e.g., `Running powershell…`).
  - **Waiting** — Amber `!` badge when an agent is blocked on a permission prompt or user question (`ask_user` / `AskUserQuestion`).
  - **Done** — Emerald checkmark (`✓`) when a background tab finishes its turn, automatically clearing once viewed.
- **One-Click Jump Counters:** Clickable `N waiting` and `N done` counters in both the sidebar and bottom status bar jump straight to sessions needing attention—even when the sidebar is auto-hidden.
- **Single Default Resume & Pause:** On startup, only the single last-active session launches automatically; all other saved tabs stay `Idle` until clicked. Right-click any live tab → **Pause session** to stop its PowerShell process and free RAM while keeping the card in place for 1-click resume.

### Workspace & Tab Ergonomics

- **Dual Tab Navigation:** Synchronized **vertical repository tree** (collapsible sections and repos, live search, drag-to-reorder within each repo) and **horizontal tab strip** (with mouse-wheel horizontal scrolling and auto-scroll to active tab).
- **Pinned Sessions:** Right-click → **Pin session** to anchor long-lived sessions at the top/left of their repository with close protection and a clean visual divider.
- **Manual Unread Reminders:** Right-click a session in the sidebar or tab strip (or focus it and press **Shift+F10**) to **Mark as unread/read**, without selecting or resuming it. Unread titles have a blue dot and stronger weight, independently of agent status. Opening a different unread session while the window is focused clears its reminder; marking the active session unread survives same-session selection, restore, output, hover, and window refocus until you leave and intentionally return. Use **Unread sessions** to filter both navigation surfaces without removing the active terminal, and **All sessions** to return. Repository unread badges count every session, including hidden/collapsed ones; click the badge to **Mark repository as read**.
- **Resizable & Auto-Hide Sidebar:** Drag the sidebar border (`200px`–`520px`, double-click to reset) or press **`Ctrl+Shift+B`** to collapse it into an edge-hover overlay drawer.
- **Persistent Right-Click Rename:** Right-click any tab → **Rename** to update both AgentTarmac and Copilot's `workspace.yaml` (`user_named: true`) without losing sync.
- **Copy Response as Markdown:** A persistent action strip above the terminal shows the active agent and **Copy response as Markdown**, with a visible **Ctrl+Shift+M** hint, keeping the terminal layout steady between turns. Click the button or press **Ctrl+Shift+M**, including while the terminal has focus, to copy the active session's latest completed Copilot, Agency, or Claude response. Copying is disabled while the agent is working or waiting for input. Copying reads the original local transcript, preserving headings, links, tables, code fences, and whitespace while excluding tool output and reasoning. Claude text blocks are joined without inserting formatting, and only the final assistant message is copied, not earlier tool commentary. Missing, incomplete, interrupted, or unreadable responses never replace your clipboard; failures are reported in the app. Claude transcript revisions and new-turn metadata invalidate pending copies. Plain terminal sessions show the strip with copying disabled; when copying is unavailable, the shortcut passes through to the terminal. Normal terminal copy/paste is unchanged.
  - Claude uses `<CLAUDE_CONFIG_DIR or ~/.claude>\projects\<project-folder>\<session-id>.jsonl`. Its final assistant message must have a successful `end_turn` or `stop_sequence` and a subsequent `system` / `turn_duration` record: `end_turn` on a single content-block record is not proof that every block has been written. Transcripts without that completion boundary, with a partial final line, or with a truncated `max_tokens` response remain unavailable rather than falling back to an older answer.
- **Themes, Fonts & Native Startup:** Light and dark themes synced to the native Windows titlebar and splash screen (launching maximized with zero black flash), plus an in-app UI font switcher (**Cascadia Mono** default, **Mona Sans**, **Segoe UI**, **Bahnschrift**, and **Sitka**).

### Auto-Discover Session Picker (`Ctrl+Shift+R`)

- Scans up to 500 local sessions across `~/.copilot/session-state/` and `~/.claude/projects/`—automatically matching repositories, subdirectories, and linked Git worktrees.
- Resizable modal with instant filtering by title, last prompt, model, branch, path, or UUID, **`This repo` / `All repos`** scope pills, **`Copilot` / `Agency Copilot`** launcher toggle, and a **Paste UUID** fallback tab.

### Review Changes

The repository row shows the changed-file count for its checkout once, instead of repeating it on every session using that folder. Click it to open **Repository changes · Shared checkout** beside the selected terminal, without starting another session. Sessions whose recorded directory resolves to a separate worktree have their own count on their sidebar and horizontal tabs; clicking that count selects the session and opens its worktree's diff. Scope is determined from canonical checkout paths, not branch names. A linked checkout explicitly opened as a repository has its own repository-level count.

You can also select a session and click **Review changes** above its terminal. Closing repository review or selecting another session returns the toolbar and shortcut to that session's review scope. The terminal stays visible beside a continuous **All files** diff. The file list and diffs are grouped under **Staged**, **Unstaged**, and **Untracked** headings with file counts; conflicts have their own group. Each diff also carries a comparison badge and its group's baseline. Filter to an individual file/comparison or collapse file sections independently. Drag to select ordinary code text (including partial lines), use keyboard selection, or choose **Comment on hunk** to reveal its floating composer. Additional instructions are optional; selected context can be copied immediately. Copying selected code excludes line numbers and diff signs.

- **Scope:** Existing agents use their recorded working directory, including linked worktrees and subdirectories of the configured repository. New agents and plain terminals use their launch repository; interactive shell `cd` changes are not tracked. Missing, unreadable, or mismatched existing agent metadata produces an error rather than silently using another worktree. Only local uncommitted changes are shown: staged **HEAD → index**, unstaged **index → working tree**, and untracked new files. A file with both staged and unstaged edits has two explicitly labelled comparisons, not two copies of the same diff.
- **Drafts:** Selecting code opens a floating composer in the review pane, so the comment box and copy button stay available even for long files without moving the diff. On app startup the composer stays closed, even when saved drafts exist; browsing or refreshing diffs does not open it. Click the diff without selecting text, or use **X**, to hide it; **Comment on selection** reopens the same draft. Selecting code or choosing **Comment on hunk** opens it again. Its file/comparison and line range identify the selected context. Return to a file/comparison using its file filter to restore its saved draft. Comments, exact selections, the selected draft, file filters, and collapse state are stored separately per session in local WebView storage. The repository-level review has its own drafts, independent of all session reviews; existing session drafts remain accessible through that session's **Review changes** toolbar action. Repository-level context does not claim a session or agent. Two sessions sharing a worktree share Git changes, never session comment drafts. Closing the panel, changing themes, switching sessions, or restarting the app retains drafts. Selecting a different set of lines immediately replaces that file draft's context and clears its comment and previous copy result. Re-selecting the same context keeps its comment; other files' drafts remain independent. **Discard draft** removes an individual draft.
- **Copying context:** Use **Copy context for CLI** or **Ctrl+Shift+C** while focused in a diff or its comment composer to copy the selected file/text, old/new ranges, nearby diff context, and optional comment. The shortcut is shown on the button and below each diff. **Ctrl+C** still copies only the selected text; terminal shortcuts are unchanged. Paste the context into your CLI to continue the conversation. **Focus original CLI** (or **Focus original terminal** for PowerShell) selects/resumes and focuses that session without inserting text. Copying re-reads the session worktree, baseline, and file; changed context blocks copying and retains the draft. Refresh and select code again to update it. Selecting new context cancels pending validation for the previous selection; a clipboard write already in progress cannot be undone, so copy the new selection again before pasting. Clipboard errors expose the validated text for manual copying.
- **Limits:** Binary, non-UTF-8, submodule/conflicted, and non-regular untracked files are metadata-only. Empty files and rename/mode-only changes have no line selection; hunk comments are disabled when a hunk has no selectable text, including a single blank row. Text review is limited to 256 KiB per patch/file, 4,000 lines, 4 KiB per line, 100 comparison entries, and a 2 MiB snapshot text budget. Limits/errors are labelled; text is never silently truncated as a complete diff. Refresh changes manually or refocus the app; sidebar counts refresh approximately every 10 seconds in a bounded parallel batch, counting each canonical checkout only once. Reviewing does not stage, edit, or commit files.

Review changes requires the native desktop app (`.\start.ps1` or `npm run tauri dev`), not the browser-only preview.

Toggle the current review pane with **Ctrl+Shift+D**, also shown on the toolbar button. Drag its left edge to resize it beside the terminal; the width is remembered for that review. The divider also supports **Left/Right Arrow** in 16-pixel steps, and **Home** or a double-click restores the default split. Width adapts when the window or sidebar changes, keeping space for the terminal.

### Rich Hover Telemetry & Interactive Status Bar

- **Tab Hover Card:** Hover any vertical or horizontal tab to view live status, agent badge, 2-line **last prompt preview**, model & reasoning effort, **AI Credits (AIU)** & premium requests, cumulative tokens, context window %, disk size, turn count, repo, branch, **Git worktree** (`main` or `linked`), timestamps, full UUID, and working directory.
- **Bottom Status Bar:** Full-width `26px` bar displaying live/idle counts, attention jump pills, active agent/branch, clickable **Model** (24+ curated models + live filter/custom ID), **Reasoning Effort** (`low`–`max`), and **Context** (`Compact /compact` + `Default` / `Long context` tier) pickers, plus zero-dependency Win32 **CPU %**, **RAM GB**, uptime, and live clock.

## Keyboard Shortcuts

| Shortcut         | Action                                                          |
| ---------------- | --------------------------------------------------------------- |
| `Ctrl+Shift+T`   | New default (`Terminal`) session in the active repository       |
| `Ctrl+Shift+R`   | Open the Auto-Discover **Resume session** picker                |
| `Ctrl+Shift+B`   | Toggle left sidebar **Auto-hide / Pin**                         |
| `Ctrl+Shift+M`   | Copy the active session's latest completed response as Markdown |
| `Ctrl+Tab`       | Next session in the active repository                           |
| `Ctrl+Shift+Tab` | Previous session in the active repository                       |

## Architecture

```mermaid
flowchart LR
    subgraph UI ["Frontend WebView (src/)"]
        Main["main.tsx · Theme boot & splash"]
        App["App.tsx · Workspace, attention & IPC"]
        Sidebar["SessionSidebar.tsx · Tree, drag & pins"]
        Tabs["SessionTabs.tsx · Wheel-scroll tabs"]
        Pane["TerminalPane.tsx · xterm.js + FitAddon"]
        Status["StatusBar.tsx · Pickers & telemetry"]
    end

    subgraph Rust ["Rust Backend (src-tauri/src/)"]
        Lib["lib.rs · Tauri commands & window theme"]
        Term["terminal.rs · portable-pty (ConPTY)"]
        Meta["session_names.rs · Cached Copilot & Claude parsers"]
        Git["git.rs · Repo root, branch & worktree wrapper"]
        Sys["system_stats.rs · Win32 CPU, RAM & uptime"]
    end

    Main --> App
    App --> Sidebar & Tabs & Pane & Status
    App <--> Lib
    Pane <--> Term
    Lib --> Term & Meta & Git & Sys
```

## Getting Started

### Prerequisites

- **Windows 10/11** with **Microsoft Edge WebView2 Runtime**
- **Node.js 22.12+** (LTS recommended)
- **Rust** stable MSVC toolchain + **Visual Studio C++ Build Tools** & **Windows SDK**
- **Git** on `PATH`
- One or more agent CLIs on `PATH` (`copilot`, `claude`, `agency`) — plain PowerShell `Terminal` sessions work with no agent CLI installed

### Run in Development

```powershell
# Quickest — installs dependencies if needed and launches Tauri dev
.\start.ps1

# Or manually
npm install
npm run tauri dev
```

> `npm run dev` alone opens a browser-only UI preview; native ConPTY terminals and local session discovery require the Tauri desktop app.

### Standalone Beta Downloads

Download `AgentTarmac_<version>_windows-x64.exe` from [GitHub Releases](https://github.com/sumantmodak/agent-tarmac/releases), then run it directly. Beta builds are Windows x64 only: there is no MSI, setup wizard, or automatic updater.

- Requires **Windows 10/11** and the **Microsoft Edge WebView2 Runtime**, which is included with Windows 11 and present on most Windows 10 installations. If missing, install it from [Microsoft](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).
- Node.js, Rust, and Visual Studio are **not** required to run the executable. Install Git and the agent CLIs you want to use separately.
- Betas are **unsigned**, so Windows may display SmartScreen or unknown-publisher warnings. Only run builds from a source you trust.
- Standalone means no installation, not fully portable storage: settings remain in the Windows user profile. Replacing the executable does not reset them.
- Download `SHA256SUMS.txt` alongside the executable and compare its checksum with `Get-FileHash .\AgentTarmac_<version>_windows-x64.exe -Algorithm SHA256`. The checksum detects corruption; it does not replace code signing.

### Build Standalone Executable Locally

```powershell
npm ci
npm run tauri build -- --no-bundle -- --locked
# Output: src-tauri\target\release\agent-tarmac.exe
```

### GitHub Beta Builds and Releases

The **Standalone beta** workflow builds the executable and checksum on GitHub-hosted Windows runners:

- **Push to `main`** or use **Actions > Standalone beta > Run workflow**: run frontend/backend tests, build, and upload the `standalone-windows-x64` Actions artifact (retained for 14 days). Manual runs do not publish releases.
- **Push a `v*-beta.*` tag**: run the same checks, then publish the executable and checksum as a public GitHub **prerelease**, never marked Latest. Assets are uploaded to a draft before publishing.

To publish the first beta, merge this workflow and the `0.1.0-beta.1` version changes to `main`, then tag that exact commit:

```powershell
git tag v0.1.0-beta.1 <release-commit-sha>
git push origin v0.1.0-beta.1
```

For subsequent betas, bump the version together in `package.json`, `src-tauri\Cargo.toml`, and `src-tauri\tauri.conf.json`, and update both committed lockfiles (`npm install --package-lock-only` and `cargo update --manifest-path src-tauri\Cargo.toml --package agent-tarmac --offline`). Merge, then push a matching tag such as `v0.1.0-beta.2`. The workflow rejects mismatched versions or tags.

No signing secrets or personal access token are needed: only the release job receives write access through GitHub's built-in `GITHUB_TOKEN`. If release creation/upload fails, inspect and remove any incomplete draft before rerunning; published assets are not silently overwritten.

## Persistence & Privacy

- **100% Local:** AgentTarmac makes no network calls of its own. Repositories, session order, pins, theme, font, sidebar layout, and conversation UUIDs are stored locally in WebView `localStorage` (plus `<app_data_dir>/theme.txt` for native startup theming).
- **Unread Storage:** Manual unread reminders are app-owned workspace metadata, retained through saved-session restore, pinning and reordering; old/new sessions start read. They never modify CLI transcripts or agent attention. Storage is still origin-isolated: development (`http://127.0.0.1:1420`) and standalone (`http://tauri.localhost`) do not share reminders/workspaces, nor synchronize concurrent instances. Shared file-backed settings (#9) are not implemented yet.
- **Review Draft Privacy:** Review drafts include selected source code and surrounding hunk text in local WebView `localStorage`; they are not written into the Git worktree or agent transcript. Explicit context copying puts the selected feedback on the system clipboard. Discard drafts when no longer needed; closing a session does not erase its retained review storage.
- **Safe Removal:** Removing a repository from the workspace never deletes files on disk. Closing or pausing a session stops its local shell process while preserving the CLI's conversation transcript on disk.
- **Process Boundaries:** Raw terminal scrollback and running shell commands do not survive app exit; agent conversation continuity relies on each CLI's own `--session-id` / `--resume` transcript storage.

## Fonts & Licenses

- **Cascadia Mono** (`microsoft/cascadia-code` release `v2407.24`) — Default UI and permanent terminal font (`16px` / 12pt with Consolas fallback). Licensed under SIL OFL 1.1 at [`public/fonts/Cascadia-OFL.txt`](public/fonts/Cascadia-OFL.txt).
- **Mona Sans** (`github/mona-sans`, revision `4bc6ba8b354c36b4fb66d32cd67b4c1f2beb0a06`) — Optional UI font in the in-app font picker. Licensed under SIL OFL 1.1 at [`public/fonts/OFL.txt`](public/fonts/OFL.txt).

## Development Checks

The terminal generates runtime styles for ANSI colors and cell layout. Keep `style-src 'self' 'unsafe-inline'` and `dangerousDisableAssetCspModification: ["style-src"]` together in the Tauri security configuration: adding style nonces makes browsers ignore `'unsafe-inline'`, blocking xterm's generated styles in standalone builds. Script CSP modification and the remaining directives must stay enabled.

Check colors in a standalone build as well as development: in a plain Terminal tab, run `$e = [char]27; [Console]::WriteLine("$e[31mRED $e[32mGREEN $e[34mBLUE$e[0m")`. The words must appear red, green, and blue respectively.

```powershell
npm test
npm run build
npm run format:check
cargo test --manifest-path src-tauri\Cargo.toml
cargo fmt --manifest-path src-tauri\Cargo.toml -- --check
cargo clippy --manifest-path src-tauri\Cargo.toml -- -D warnings
```
