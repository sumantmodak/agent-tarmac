import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  X,
} from "lucide-react";
import type { AgentKind, DiscoveredSession, Repository } from "./types";
import {
  AGENTS,
  agentShortLabel,
  copilotSessionId,
  formatBytes,
  formatRelativeTime,
  shortSessionId,
} from "./workspace";

interface Props {
  repository: Repository;
  existingSessionIds: Set<string>;
  onClose: () => void;
  onResumeDiscovered: (
    discovered: DiscoveredSession,
    chosenAgent: AgentKind,
  ) => void;
  onResumeManual: (id: string, agent: AgentKind) => void;
  onError: (message: string) => void;
}

const RESUME_SIZE_KEY = "agent-tarmac.resume-modal-size";

interface ModalSize {
  width: number;
  height: number;
}

function clampModalSize(width: number, height: number): ModalSize {
  const maxW = Math.max(560, Math.floor(window.innerWidth * 0.96));
  const maxH = Math.max(400, Math.floor(window.innerHeight * 0.94));
  return {
    width: Math.round(Math.min(maxW, Math.max(560, width))),
    height: Math.round(Math.min(maxH, Math.max(400, height))),
  };
}

function defaultModalSize(): ModalSize {
  return clampModalSize(
    Math.min(1040, Math.floor(window.innerWidth * 0.92)),
    Math.min(780, Math.floor(window.innerHeight * 0.88)),
  );
}

export default function ResumeModal({
  repository,
  existingSessionIds,
  onClose,
  onResumeDiscovered,
  onResumeManual,
  onError,
}: Props) {
  const [tab, setTab] = useState<"recent" | "manual">("recent");
  const [scope, setScope] = useState<"repo" | "all">("repo");
  const [copilotLauncher, setCopilotLauncher] = useState<"copilot" | "agency">(
    "copilot",
  );
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredSession[]>([]);
  const [size, setSize] = useState<ModalSize>(() => {
    try {
      const raw = localStorage.getItem(RESUME_SIZE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ModalSize>;
        if (
          typeof parsed.width === "number" &&
          typeof parsed.height === "number"
        ) {
          return clampModalSize(parsed.width, parsed.height);
        }
      }
    } catch {}
    return defaultModalSize();
  });

  const [manualId, setManualId] = useState("");
  const [manualAgent, setManualAgent] = useState<AgentKind>("copilot");

  useEffect(() => {
    try {
      localStorage.setItem(RESUME_SIZE_KEY, JSON.stringify(size));
    } catch {}
  }, [size]);

  useEffect(() => {
    const onWindowResize = () => {
      setSize((current) => clampModalSize(current.width, current.height));
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  const startResize = (
    axis: "right" | "bottom" | "corner",
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startW = size.width;
    const startH = size.height;
    document.body.classList.add("resizing-modal");

    const onMove = (moveEvent: PointerEvent) => {
      // Dialog is centered, so dragging right/bottom edge expands symmetrically (2x delta).
      const nextW =
        axis === "right" || axis === "corner"
          ? startW + (moveEvent.clientX - startX) * 2
          : startW;
      const nextH =
        axis === "bottom" || axis === "corner"
          ? startH + (moveEvent.clientY - startY) * 2
          : startH;
      setSize(clampModalSize(nextW, nextH));
    };

    const onUp = () => {
      document.body.classList.remove("resizing-modal");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const loadSessions = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const items = await invoke<DiscoveredSession[]>("discover_sessions", {
        repository: repository.path,
        limit: 500,
      });
      setDiscovered(items);
      const repoMatches = items.filter((item) => item.matchesRepository).length;
      if (repoMatches === 0 && items.length > 0) {
        setScope("all");
      }
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repository.path]);

  const repoCount = useMemo(
    () => discovered.filter((item) => item.matchesRepository).length,
    [discovered],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return discovered.filter((item) => {
      if (scope === "repo" && !item.matchesRepository) return false;
      if (!needle) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.id.toLowerCase().includes(needle) ||
        (item.lastPrompt?.toLowerCase().includes(needle) ?? false) ||
        (item.model?.toLowerCase().includes(needle) ?? false) ||
        (item.branch?.toLowerCase().includes(needle) ?? false) ||
        (item.cwd?.toLowerCase().includes(needle) ?? false)
      );
    });
  }, [discovered, scope, query]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <div
        className="session-dialog resume-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resume-title"
        style={{ width: `${size.width}px`, height: `${size.height}px` }}
      >
        <div className="resume-header">
          <div>
            <h2 id="resume-title">Resume a session</h2>
            <p className="resume-subtitle">
              Import recent local Copilot &amp; Claude sessions for{" "}
              <strong>{repository.name}</strong>, or paste a UUID.
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            title="Close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="resume-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "recent"}
            className={`resume-tab ${tab === "recent" ? "active" : ""}`}
            onClick={() => setTab("recent")}
          >
            Recent sessions ({discovered.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "manual"}
            className={`resume-tab ${tab === "manual" ? "active" : ""}`}
            onClick={() => setTab("manual")}
          >
            Paste UUID
          </button>
        </div>

        {tab === "recent" ? (
          <div className="resume-discover-body">
            <div className="resume-toolbar">
              <label className="resume-search">
                <Search size={14} />
                <input
                  type="search"
                  autoFocus
                  aria-label="Filter discovered sessions"
                  placeholder="Filter by title, last prompt, model, branch, or ID…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="icon-button"
                title="Refresh local sessions"
                aria-label="Refresh local sessions"
                disabled={loading}
                onClick={() => void loadSessions()}
              >
                <RefreshCw size={14} className={loading ? "spin" : ""} />
              </button>
            </div>

            <div className="resume-filters">
              <div
                className="resume-scope-group"
                role="group"
                aria-label="Scope"
              >
                <button
                  type="button"
                  className={`resume-pill ${scope === "repo" ? "active" : ""}`}
                  onClick={() => setScope("repo")}
                >
                  This repo ({repoCount})
                </button>
                <button
                  type="button"
                  className={`resume-pill ${scope === "all" ? "active" : ""}`}
                  onClick={() => setScope("all")}
                >
                  All repos ({discovered.length})
                </button>
              </div>
              <div className="resume-launcher-group">
                <span className="resume-launcher-label">Copilot via:</span>
                <button
                  type="button"
                  className={`resume-pill ${copilotLauncher === "copilot" ? "active" : ""}`}
                  onClick={() => setCopilotLauncher("copilot")}
                >
                  Copilot
                </button>
                <button
                  type="button"
                  className={`resume-pill ${copilotLauncher === "agency" ? "active" : ""}`}
                  onClick={() => setCopilotLauncher("agency")}
                >
                  Agency Copilot
                </button>
              </div>
            </div>

            {loading && (
              <div className="resume-progress" aria-hidden="true">
                <div className="resume-progress-bar" />
              </div>
            )}

            {loadError && (
              <div className="resume-error" role="alert">
                {loadError}
              </div>
            )}

            <div
              className={`resume-list ${loading && discovered.length ? "is-refreshing" : ""}`}
            >
              {loading && !discovered.length ? (
                <div
                  className="resume-loading"
                  role="status"
                  aria-live="polite"
                >
                  <div className="resume-loading-banner">
                    <Loader2 size={14} className="spin" />
                    <span>Scanning local Copilot &amp; Claude sessions…</span>
                  </div>
                  <div className="resume-skeleton-list" aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, index) => (
                      <div key={index} className="resume-skeleton-card">
                        <div className="resume-skeleton-top">
                          <span className="skeleton-pill" />
                          <span
                            className="skeleton-line"
                            style={{ width: `${38 + (index % 3) * 14}%` }}
                          />
                          <span className="skeleton-time" />
                        </div>
                        <span
                          className="skeleton-line short"
                          style={{ width: `${64 + (index % 2) * 18}%` }}
                        />
                        <div className="resume-skeleton-meta">
                          <span className="skeleton-chip" />
                          <span className="skeleton-chip wide" />
                          <span className="skeleton-chip" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : !visible.length ? (
                <div className="resume-empty">
                  {query
                    ? "No local sessions match your filter."
                    : scope === "repo"
                      ? `No saved sessions found in ${repository.name}. Try "All repos" or "Paste UUID".`
                      : "No local Copilot or Claude sessions found on disk."}
                </div>
              ) : (
                visible.map((item) => {
                  const effectiveAgent: AgentKind =
                    item.agent === "claude" ? "claude" : copilotLauncher;
                  const alreadyInWorkspace = existingSessionIds.has(item.id);
                  const relative = formatRelativeTime(item.updatedAt);
                  const size = formatBytes(item.sizeBytes);
                  const meta = [
                    item.model && item.model.toLowerCase() !== "none"
                      ? item.model
                      : null,
                    size,
                    typeof item.turnCount === "number" && item.turnCount > 0
                      ? `${item.turnCount} ${item.turnCount === 1 ? "turn" : "turns"}`
                      : null,
                    shortSessionId(item.id),
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  return (
                    <button
                      key={`${item.agent}:${item.id}`}
                      type="button"
                      className="resume-item"
                      onClick={() => onResumeDiscovered(item, effectiveAgent)}
                    >
                      <div className="resume-item-top">
                        <span
                          className={`agent-badge inline ${effectiveAgent}`}
                        >
                          {agentShortLabel(effectiveAgent)}
                        </span>
                        <strong className="resume-item-title">
                          {item.name}
                        </strong>
                        {alreadyInWorkspace && (
                          <span className="resume-open-chip">In workspace</span>
                        )}
                        {relative && (
                          <span className="resume-item-time">{relative}</span>
                        )}
                      </div>
                      {item.lastPrompt && (
                        <p className="resume-item-prompt">{item.lastPrompt}</p>
                      )}
                      <div className="resume-item-meta">
                        {item.branch && (
                          <span className="resume-item-branch">
                            <GitBranch size={10} />
                            {item.branch}
                          </span>
                        )}
                        <span>{meta}</span>
                        {scope === "all" && item.cwd && (
                          <span className="resume-item-cwd" title={item.cwd}>
                            {item.cwd}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <form
            className="resume-manual-form"
            onSubmit={(event) => {
              event.preventDefault();
              const id = copilotSessionId(manualId);
              if (!id) {
                onError(
                  "Enter a full session UUID v4 (e.g. from /session id in Copilot or Claude Code).",
                );
                return;
              }
              onResumeManual(id, manualAgent);
            }}
          >
            <p>
              Paste a saved session UUID v4 (e.g. from <code>/session id</code>{" "}
              in Copilot/Agency or a Claude Code session ID).
            </p>
            <label>Agent CLI</label>
            <div
              className="agent-selector"
              role="radiogroup"
              aria-label="Agent CLI"
            >
              {AGENTS.filter((item) => item.resumable).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={manualAgent === item.id}
                  className={`agent-selector-option ${manualAgent === item.id ? "selected" : ""}`}
                  onClick={() => setManualAgent(item.id)}
                >
                  <Terminal size={12} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
            <label htmlFor="resume-id">Session ID</label>
            <input
              id="resume-id"
              autoFocus
              value={manualId}
              onChange={(event) => setManualId(event.target.value)}
              placeholder="xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx"
            />
            <div className="session-actions">
              <button type="button" className="text-button" onClick={onClose}>
                Cancel
              </button>
              <button className="primary-button" disabled={!manualId.trim()}>
                <History size={14} /> Resume session
              </button>
            </div>
          </form>
        )}
        <div
          className="modal-resize-right"
          aria-hidden="true"
          title="Drag to resize width · Double-click to reset"
          onPointerDown={(event) => startResize("right", event)}
          onDoubleClick={() => setSize(defaultModalSize())}
        />
        <div
          className="modal-resize-bottom"
          aria-hidden="true"
          title="Drag to resize height · Double-click to reset"
          onPointerDown={(event) => startResize("bottom", event)}
          onDoubleClick={() => setSize(defaultModalSize())}
        />
        <div
          className="modal-resize-corner"
          aria-hidden="true"
          title="Drag to resize · Double-click to reset"
          onPointerDown={(event) => startResize("corner", event)}
          onDoubleClick={() => setSize(defaultModalSize())}
        />
      </div>
    </div>
  );
}
