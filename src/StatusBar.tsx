import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  ChevronUp,
  Clock,
  Cpu,
  Gauge,
  GitBranch,
  MemoryStick,
  Minimize2,
  RotateCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type {
  ContextTier,
  ReasoningEffort,
  Session,
  SessionStatus,
  SystemStats,
} from "./types";
import {
  agentLabel,
  agentShortLabel,
  CLAUDE_MODELS,
  COPILOT_MODELS,
  EFFORT_LEVELS,
  formatTokens,
  isSafeModelName,
  sessionAgent,
} from "./workspace";

interface Props {
  desktop: boolean;
  liveCount: number;
  idleCount: number;
  waitingCount: number;
  workingCount: number;
  doneCount: number;
  onJumpToAttention: (target: "waiting" | "done") => void;
  activeSession?: Session;
  knownModels: string[];
  activeBranch?: string;
  activeStatus?: SessionStatus;
  onSelectModel: (session: Session, model: string) => void;
  onSelectEffort: (session: Session, effort: ReasoningEffort) => void;
  onSelectContextTier: (session: Session, tier: ContextTier) => void;
  onCompactContext: (session: Session) => void;
  onOpenLiveModelPicker: (session: Session) => void;
  onReattachSession: (session: Session) => void;
}

type OpenMenu = "model" | "effort" | "context" | null;

function formatGigabytes(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  return gb >= 100 ? `${Math.round(gb)}` : gb.toFixed(1);
}

function formatUptime(secs?: number | null): string | null {
  if (typeof secs !== "number" || secs < 0) return null;
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export default function StatusBar({
  desktop,
  liveCount,
  idleCount,
  waitingCount,
  workingCount,
  doneCount,
  onJumpToAttention,
  activeSession,
  knownModels,
  activeBranch,
  activeStatus,
  onSelectModel,
  onSelectEffort,
  onSelectContextTier,
  onCompactContext,
  onOpenLiveModelPicker,
  onReattachSession,
}: Props) {
  const [now, setNow] = useState(() => new Date());
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [modelQuery, setModelQuery] = useState("");
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const snapshot = await invoke<SystemStats>("get_system_stats");
        if (!disposed) setStats(snapshot);
      } catch {
        // Ignore transient telemetry errors so terminal UX stays uninterrupted.
      } finally {
        pending = false;
      }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 2500);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [desktop]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuContainerRef.current?.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    setOpenMenu(null);
    setModelQuery("");
  }, [activeSession?.id]);

  const activeAgent = activeSession ? sessionAgent(activeSession) : null;
  const isAgentSession = activeSession != null && activeAgent !== "terminal";
  const isLive = activeStatus === "running";
  const supportsContextTier =
    activeAgent === "copilot" || activeAgent === "agency";

  const currentModel =
    activeSession?.model && activeSession.model.toLowerCase() !== "none"
      ? activeSession.model
      : activeSession?.preferredModel;
  const currentEffort =
    activeSession?.reasoningEffort ?? activeSession?.preferredEffort;
  const currentContextTier: ContextTier =
    activeSession?.preferredContext ?? "default";

  const modelChoices = useMemo(() => {
    const base = activeAgent === "claude" ? CLAUDE_MODELS : COPILOT_MODELS;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const m of [currentModel, ...base, ...knownModels]) {
      if (m && m.toLowerCase() !== "none" && !seen.has(m)) {
        seen.add(m);
        list.push(m);
      }
    }
    return list;
  }, [activeAgent, currentModel, knownModels]);

  const filteredModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return modelChoices;
    return modelChoices.filter((m) => m.toLowerCase().includes(needle));
  }, [modelChoices, modelQuery]);

  const trimmedModelQuery = modelQuery.trim();
  const canUseCustomModel =
    isSafeModelName(trimmedModelQuery) &&
    !modelChoices.some(
      (m) => m.toLowerCase() === trimmedModelQuery.toLowerCase(),
    );

  const timeLabel = now.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const dateLabel = now.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const fullDateTime = now.toLocaleString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });

  const cpuValue =
    stats && typeof stats.cpuPercent === "number"
      ? Math.round(stats.cpuPercent)
      : null;
  const memHigh = (stats?.memoryPercent ?? 0) >= 88;
  const cpuHigh = (cpuValue ?? 0) >= 85;
  const uptime = formatUptime(stats?.uptimeSecs);
  const ctxTok = formatTokens(activeSession?.contextTokens);
  const maxCtxTok = formatTokens(activeSession?.maxContextTokens);
  const ctxPct =
    activeSession?.contextTokens != null &&
    activeSession?.maxContextTokens != null &&
    activeSession.maxContextTokens > 0
      ? Math.min(
          100,
          Math.round(
            (activeSession.contextTokens / activeSession.maxContextTokens) *
              100,
          ),
        )
      : null;
  const ctxHigh = (ctxPct ?? 0) >= 75;

  const toggleMenu = (target: Exclude<OpenMenu, null>) => {
    setOpenMenu((previous) => (previous === target ? null : target));
  };

  return (
    <footer
      className="status-bar"
      role="status"
      aria-label="Workspace and system status"
    >
      <div className="status-bar-left" ref={menuContainerRef}>
        <span className="status-bar-item">
          <span
            className={`status-dot ${liveCount > 0 ? "running" : "idle"}`}
            aria-hidden="true"
          />
          <span>
            {liveCount} live
            {idleCount > 0 ? ` · ${idleCount} idle` : ""}
          </span>
        </span>
        {waitingCount > 0 && (
          <button
            type="button"
            className="attention-counter waiting"
            title="Jump to agent waiting for your input"
            onClick={() => onJumpToAttention("waiting")}
          >
            <AlertCircle size={11} />
            <span>{waitingCount} waiting</span>
          </button>
        )}
        {workingCount > 0 && (
          <span className="attention-counter working">
            <span className="status-dot working" aria-hidden="true" />
            <span>{workingCount} working</span>
          </span>
        )}
        {doneCount > 0 && (
          <button
            type="button"
            className="attention-counter done"
            title="Jump to agent that finished its turn"
            onClick={() => onJumpToAttention("done")}
          >
            <Check size={11} strokeWidth={2.5} />
            <span>{doneCount} done</span>
          </button>
        )}
        {activeSession && activeAgent && (
          <span className={`agent-badge inline ${activeAgent}`}>
            {agentShortLabel(activeAgent)}
          </span>
        )}
        {activeBranch && (
          <span className="status-bar-item status-bar-branch">
            <GitBranch size={11} />
            <span>{activeBranch}</span>
          </span>
        )}

        {isAgentSession && activeSession && activeAgent && (
          <>
            {/* Model picker */}
            <div className="status-picker">
              <button
                type="button"
                className={`status-bar-trigger status-bar-model ${openMenu === "model" ? "active" : ""}`}
                title="Click to switch model"
                aria-expanded={openMenu === "model"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("model")}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setOpenMenu("model");
                }}
              >
                <span>{currentModel ?? "Model"}</span>
                <ChevronUp size={10} />
              </button>
              {openMenu === "model" && (
                <div
                  className="status-popover status-popover-model"
                  role="menu"
                  aria-label="Select model"
                >
                  <div className="status-popover-header">
                    <strong>
                      Model · {agentLabel(activeAgent)} ({modelChoices.length})
                    </strong>
                    <span>
                      {isLive ? "Sends /model live" : "Applies on next resume"}
                    </span>
                  </div>
                  <form
                    className="status-model-search"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const chosen =
                        filteredModels[0] ??
                        (canUseCustomModel ? trimmedModelQuery : null);
                      if (!chosen) return;
                      onSelectModel(activeSession, chosen);
                      setModelQuery("");
                      setOpenMenu(null);
                    }}
                  >
                    <Search size={12} />
                    <input
                      autoFocus
                      value={modelQuery}
                      onChange={(event) => setModelQuery(event.target.value)}
                      placeholder="Filter or type model ID…"
                      aria-label="Filter or enter model ID"
                    />
                  </form>
                  <div className="status-popover-list status-popover-list-tall">
                    {filteredModels.map((model) => (
                      <button
                        key={model}
                        type="button"
                        role="menuitemradio"
                        aria-checked={currentModel === model}
                        className={`status-popover-item ${currentModel === model ? "selected" : ""}`}
                        onClick={() => {
                          onSelectModel(activeSession, model);
                          setModelQuery("");
                          setOpenMenu(null);
                        }}
                      >
                        <span className="status-popover-code">{model}</span>
                        {currentModel === model && <Check size={13} />}
                      </button>
                    ))}
                    {canUseCustomModel && (
                      <button
                        type="button"
                        role="menuitem"
                        className="status-popover-item"
                        onClick={() => {
                          onSelectModel(activeSession, trimmedModelQuery);
                          setModelQuery("");
                          setOpenMenu(null);
                        }}
                      >
                        <span className="status-popover-code">
                          Use &ldquo;{trimmedModelQuery}&rdquo;
                        </span>
                      </button>
                    )}
                    {!filteredModels.length && !canUseCustomModel && (
                      <div className="status-popover-empty">
                        No matching models
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Effort picker */}
            <div className="status-picker">
              <button
                type="button"
                className={`status-bar-trigger ${openMenu === "effort" ? "active" : ""}`}
                title="Click to change reasoning effort"
                aria-expanded={openMenu === "effort"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("effort")}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setOpenMenu("effort");
                }}
              >
                <span className="effort-pill">{currentEffort ?? "effort"}</span>
                <ChevronUp size={10} />
              </button>
              {openMenu === "effort" && (
                <div
                  className="status-popover status-popover-narrow"
                  role="menu"
                  aria-label="Select reasoning effort"
                >
                  <div className="status-popover-header">
                    <strong>Reasoning effort</strong>
                    <span>
                      {!isLive
                        ? "Applies on next resume"
                        : activeAgent === "claude"
                          ? "Sends /effort live (no restart)"
                          : "Re-attaches via --resume"}
                    </span>
                  </div>
                  <div className="status-popover-list">
                    {EFFORT_LEVELS.map((level) => (
                      <button
                        key={level}
                        type="button"
                        role="menuitemradio"
                        aria-checked={currentEffort === level}
                        className={`status-popover-item ${currentEffort === level ? "selected" : ""}`}
                        onClick={() => {
                          onSelectEffort(activeSession, level);
                          setOpenMenu(null);
                        }}
                      >
                        <span>{level}</span>
                        {currentEffort === level && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                  {isLive && supportsContextTier && (
                    <>
                      <div className="status-popover-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        className="status-popover-item"
                        onClick={() => {
                          onOpenLiveModelPicker(activeSession);
                          setOpenMenu(null);
                        }}
                      >
                        <span className="status-popover-row">
                          <SlidersHorizontal size={12} />
                          <span>Change live via /model</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="status-popover-item"
                        onClick={() => {
                          onReattachSession(activeSession);
                          setOpenMenu(null);
                        }}
                      >
                        <span className="status-popover-row">
                          <RotateCw size={12} />
                          <span>Re-attach with saved flags</span>
                        </span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Context picker */}
            <div className="status-picker">
              <button
                type="button"
                className={`status-bar-trigger ${ctxHigh ? "status-bar-warn" : ""} ${openMenu === "context" ? "active" : ""}`}
                title={
                  maxCtxTok
                    ? `Context: ${activeSession.contextTokens?.toLocaleString()} / ${activeSession.maxContextTokens?.toLocaleString()} tokens (${ctxPct}%) · Click for options`
                    : "Click for context options"
                }
                aria-expanded={openMenu === "context"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("context")}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setOpenMenu("context");
                }}
              >
                <Gauge size={11} />
                <span>
                  {ctxTok
                    ? `Ctx ${ctxTok}${maxCtxTok ? `/${maxCtxTok}` : ""}${ctxPct !== null ? ` (${ctxPct}%)` : ""}`
                    : "Context"}
                </span>
                {supportsContextTier &&
                  currentContextTier === "long_context" && (
                    <span className="context-tier-pill">long</span>
                  )}
                <ChevronUp size={10} />
              </button>
              {openMenu === "context" && (
                <div
                  className="status-popover"
                  role="menu"
                  aria-label="Context options"
                >
                  <div className="status-popover-header">
                    <strong>
                      Context{ctxTok ? ` · ${ctxTok}` : ""}
                      {maxCtxTok ? ` / ${maxCtxTok}` : ""}
                    </strong>
                    {ctxPct !== null && (
                      <div className="context-meter" aria-hidden="true">
                        <div
                          className={`context-meter-fill ${ctxHigh ? "warn" : ""}`}
                          style={{ width: `${ctxPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    className="status-popover-item"
                    disabled={!isLive}
                    onClick={() => {
                      onCompactContext(activeSession);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="status-popover-row">
                      <Minimize2 size={12} />
                      <span>Compact context (/compact)</span>
                    </span>
                  </button>
                  {supportsContextTier && (
                    <>
                      <div className="status-popover-divider" />
                      <div className="status-popover-subhead">
                        Context tier{" "}
                        {isLive ? "(re-attaches via --resume)" : "(on resume)"}
                      </div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={currentContextTier === "default"}
                        className={`status-popover-item ${currentContextTier === "default" ? "selected" : ""}`}
                        onClick={() => {
                          onSelectContextTier(activeSession, "default");
                          setOpenMenu(null);
                        }}
                      >
                        <span>Default</span>
                        {currentContextTier === "default" && (
                          <Check size={13} />
                        )}
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={currentContextTier === "long_context"}
                        className={`status-popover-item ${currentContextTier === "long_context" ? "selected" : ""}`}
                        onClick={() => {
                          onSelectContextTier(activeSession, "long_context");
                          setOpenMenu(null);
                        }}
                      >
                        <span>Long context</span>
                        {currentContextTier === "long_context" && (
                          <Check size={13} />
                        )}
                      </button>
                      {isLive && (
                        <>
                          <div className="status-popover-divider" />
                          <button
                            type="button"
                            role="menuitem"
                            className="status-popover-item"
                            onClick={() => {
                              onOpenLiveModelPicker(activeSession);
                              setOpenMenu(null);
                            }}
                          >
                            <span className="status-popover-row">
                              <SlidersHorizontal size={12} />
                              <span>Change live via /model</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="status-popover-item"
                            onClick={() => {
                              onReattachSession(activeSession);
                              setOpenMenu(null);
                            }}
                          >
                            <span className="status-popover-row">
                              <RotateCw size={12} />
                              <span>Re-attach with saved flags</span>
                            </span>
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {activeStatus === "exited" && (
          <span className="status-bar-item status-bar-warn">Session ended</span>
        )}
      </div>

      <div className="status-bar-right">
        {cpuValue !== null && (
          <span
            className={`status-bar-item ${cpuHigh ? "status-bar-warn" : ""}`}
            title={`System CPU utilization: ${stats?.cpuPercent?.toFixed(1)}%${uptime ? ` · Uptime ${uptime}` : ""}`}
          >
            <Cpu size={11} />
            <span>CPU {cpuValue}%</span>
          </span>
        )}
        {stats?.memoryUsedBytes != null && stats?.memoryTotalBytes != null && (
          <span
            className={`status-bar-item ${memHigh ? "status-bar-warn" : ""}`}
            title={`Memory: ${stats.memoryPercent ?? 0}% used${uptime ? ` · Uptime ${uptime}` : ""}`}
          >
            <MemoryStick size={11} />
            <span>
              RAM {formatGigabytes(stats.memoryUsedBytes)}/
              {formatGigabytes(stats.memoryTotalBytes)} GB
            </span>
          </span>
        )}
        <span className="status-bar-item status-bar-clock" title={fullDateTime}>
          <Clock size={11} />
          <span>
            {dateLabel} · {timeLabel}
          </span>
        </span>
      </div>
    </footer>
  );
}
