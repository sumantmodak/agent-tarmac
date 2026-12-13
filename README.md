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
- **Resizable & Auto-Hide Sidebar:** Drag the sidebar border (`200px`–`520px`, double-click to reset) or press **`Ctrl+Shift+B`** to collapse it into an edge-hover overlay drawer.
- **Persistent Right-Click Rename:** Right-click any tab → **Rename** to update both AgentTarmac and Copilot's `workspace.yaml` (`user_named: true`) without losing sync.
- **Copy Response as Markdown:** A persistent action strip above the terminal shows the active agent and **Copy response as Markdown**, keeping the terminal layout steady between turns. Copying is enabled only for a completed Copilot or Agency response and disabled while the agent is working or waiting for input. Copying reads the original local transcript, preserving headings, links, tables, code fences, and whitespace while excluding commentary, tool output, and reasoning. Missing, incomplete, or unreadable responses never replace your clipboard. Claude and plain terminal sessions show the strip with copying disabled; normal terminal copy/paste is unchanged.
- **Themes, Fonts & Native Startup:** Light and dark themes synced to the native Windows titlebar and splash screen (launching maximized with zero black flash), plus an in-app UI font switcher (**Cascadia Mono** default, **Mona Sans**, **Segoe UI**, **Bahnschrift**, and **Sitka**).

### Auto-Discover Session Picker (`Ctrl+Shift+R`)

- Scans up to 500 local sessions across `~/.copilot/session-state/` and `~/.claude/projects/`—automatically matching repositories, subdirectories, and linked Git worktrees.
- Resizable modal with instant filtering by title, last prompt, model, branch, path, or UUID, **`This repo` / `All repos`** scope pills, **`Copilot` / `Agency Copilot`** launcher toggle, and a **Paste UUID** fallback tab.

### Rich Hover Telemetry & Interactive Status Bar

- **Tab Hover Card:** Hover any vertical or horizontal tab to view live status, agent badge, 2-line **last prompt preview**, model & reasoning effort, **AI Credits (AIU)** & premium requests, cumulative tokens, context window %, disk size, turn count, repo, branch, **Git worktree** (`main` or `linked`), timestamps, full UUID, and working directory.
- **Bottom Status Bar:** Full-width `26px` bar displaying live/idle counts, attention jump pills, active agent/branch, clickable **Model** (24+ curated models + live filter/custom ID), **Reasoning Effort** (`low`–`max`), and **Context** (`Compact /compact` + `Default` / `Long context` tier) pickers, plus zero-dependency Win32 **CPU %**, **RAM GB**, uptime, and live clock.

## Keyboard Shortcuts

| Shortcut         | Action                                                    |
| ---------------- | --------------------------------------------------------- |
| `Ctrl+Shift+T`   | New default (`Terminal`) session in the active repository |
| `Ctrl+Shift+R`   | Open the Auto-Discover **Resume session** picker          |
| `Ctrl+Shift+B`   | Toggle left sidebar **Auto-hide / Pin**                   |
| `Ctrl+Tab`       | Next session in the active repository                     |
| `Ctrl+Shift+Tab` | Previous session in the active repository                 |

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
