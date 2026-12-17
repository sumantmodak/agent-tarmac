import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderGit2,
  FolderPlus,
  History,
  Moon,
  PanelLeftClose,
  Pin,
  Plus,
  Search,
  Sun,
  Type,
  X,
} from "lucide-react";
import type {
  AgentKind,
  AppTheme,
  AttentionState,
  Repository,
  Session,
  SessionStatus,
  UiFont,
} from "./types";
import {
  agentShortLabel,
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  formatRelativeTime,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  sessionAgent,
  sessionStatusLabel,
  shortSessionId,
  UI_FONTS,
} from "./workspace";
import { hasWorktreeReview, type ReviewCounts } from "./review";
import SessionFilter from "./SessionFilter";

interface Props {
  repositories: Repository[];
  sessions: Session[];
  unreadOnly: boolean;
  onChangeUnreadOnly: (unreadOnly: boolean) => void;
  onMarkRepositoryRead: (repo: Repository) => void;
  statuses: Record<string, SessionStatus>;
  attentions: Record<string, AttentionState>;
  waitingCount: number;
  workingCount: number;
  doneCount: number;
  onJumpToAttention: (target: "waiting" | "done") => void;
  activeId?: string;
  selectedRepository?: string;
  disabled: boolean;
  adding: boolean;
  theme: AppTheme;
  font: UiFont;
  width: number;
  autoHide: boolean;
  revealed: boolean;
  onToggleTheme: () => void;
  onChangeFont: (font: UiFont) => void;
  onResizeWidth: (width: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  onToggleAutoHide: () => void;
  onAddRepository: () => void;
  onSelectRepository: (repo: Repository) => void;
  onSelectSession: (session: Session) => void;
  reviewCounts: ReviewCounts;
  onReviewSession: (session: Session) => void;
  onReviewRepository: (repo: Repository) => void;
  onReorderSession: (
    sourceId: string,
    targetId: string,
    position: "before" | "after",
  ) => void;
  onOpenNewSessionMenu: (repo: Repository, rect: DOMRect) => void;
  onCloseSession: (session: Session) => void;
  onResumeSession: () => void;
  onRemoveRepository: (repo: Repository) => void;
  defaultAgent: AgentKind;
  onHoverSession: (
    session: Session,
    repository: Repository,
    rect: DOMRect,
    placement: "right" | "bottom",
  ) => void;
  onLeaveSession: () => void;
  onContextMenuSession: (session: Session, x: number, y: number) => void;
  onSidebarMouseEnter?: () => void;
  onSidebarMouseLeave?: () => void;
  onSidebarFocusCapture?: () => void;
  onSidebarBlurCapture?: (event: React.FocusEvent<HTMLElement>) => void;
}

const COLLAPSED_REPOS_KEY = "agent-tarmac.collapsed-repos";
const SESSIONS_COLLAPSED_KEY = "agent-tarmac.sessions-collapsed";

export default function SessionSidebar(props: Props) {
  const [query, setQuery] = useState("");
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [dragState, setDragState] = useState<{
    sourceId: string;
    repoPath: string;
    targetId: string;
    position: "before" | "after";
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [sessionsCollapsed, setSessionsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SESSIONS_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [collapsedRepos, setCollapsedRepos] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_REPOS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return new Set(
            parsed.filter((item): item is string => typeof item === "string"),
          );
        }
      }
    } catch {}
    return new Set();
  });
  const fontMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SESSIONS_COLLAPSED_KEY, String(sessionsCollapsed));
    } catch {}
  }, [sessionsCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(
        COLLAPSED_REPOS_KEY,
        JSON.stringify([...collapsedRepos]),
      );
    } catch {}
  }, [collapsedRepos]);

  const toggleRepoCollapsed = (path: string) => {
    setCollapsedRepos((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const startSessionDrag = (
    session: Session,
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0 || needle || props.unreadOnly) return;
    if (
      (event.target as HTMLElement).closest(
        ".sidebar-session-close, .session-change-count",
      )
    )
      return;

    const startY = event.clientY;
    const repoPath = session.repository;
    const sourcePinned = session.pinned ? "true" : "false";
    let active = false;
    let latestTarget: {
      targetId: string;
      position: "before" | "after";
    } | null = null;

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (!active) {
        if (Math.abs(moveEvent.clientY - startY) < 5) return;
        active = true;
        suppressClickRef.current = true;
        props.onLeaveSession();
        document.body.classList.add("dragging-session");
      }

      const nodes = document.querySelectorAll<HTMLElement>(
        `.sidebar-session-item[data-repo="${CSS.escape(repoPath)}"][data-pinned="${sourcePinned}"]`,
      );
      let found: { targetId: string; position: "before" | "after" } | null =
        null;
      for (const node of nodes) {
        const id = node.dataset.sessionId;
        if (!id || id === session.id) continue;
        const rect = node.getBoundingClientRect();
        if (moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
          found = {
            targetId: id,
            position:
              moveEvent.clientY < rect.top + rect.height / 2
                ? "before"
                : "after",
          };
          break;
        }
      }
      if (!found && nodes.length > 1) {
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (
          first.dataset.sessionId &&
          first.dataset.sessionId !== session.id &&
          moveEvent.clientY < first.getBoundingClientRect().top
        ) {
          found = { targetId: first.dataset.sessionId, position: "before" };
        } else if (
          last.dataset.sessionId &&
          last.dataset.sessionId !== session.id &&
          moveEvent.clientY > last.getBoundingClientRect().bottom
        ) {
          found = { targetId: last.dataset.sessionId, position: "after" };
        }
      }

      latestTarget = found;
      setDragState(
        found
          ? {
              sourceId: session.id,
              repoPath,
              targetId: found.targetId,
              position: found.position,
            }
          : {
              sourceId: session.id,
              repoPath,
              targetId: session.id,
              position: "before",
            },
      );
    };

    const finish = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("dragging-session");
      if (active && latestTarget && latestTarget.targetId !== session.id) {
        props.onReorderSession(
          session.id,
          latestTarget.targetId,
          latestTarget.position,
        );
      }
      setDragState(null);
      if (active) {
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const expandRepo = (path: string) => {
    setSessionsCollapsed(false);
    setCollapsedRepos((previous) => {
      if (!previous.has(path)) return previous;
      const next = new Set(previous);
      next.delete(path);
      return next;
    });
  };

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = props.width;
    setResizing(true);
    props.onResizingChange?.(true);
    document.body.classList.add("resizing-sidebar");

    const onPointerMove = (moveEvent: PointerEvent) => {
      const nextWidth = clampSidebarWidth(
        startWidth + (moveEvent.clientX - startX),
        window.innerWidth,
      );
      props.onResizeWidth(nextWidth);
    };

    const finish = () => {
      setResizing(false);
      props.onResizingChange?.(false);
      document.body.classList.remove("resizing-sidebar");
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  useEffect(() => {
    if (!fontMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!fontMenuRef.current?.contains(event.target as Node)) {
        setFontMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFontMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [fontMenuOpen]);

  const needle = query.trim().toLowerCase();
  const filtered = props.repositories.filter(
    (repo) =>
      !needle ||
      repo.name.toLowerCase().includes(needle) ||
      (repo.branch?.toLowerCase().includes(needle) ?? false) ||
      props.sessions.some(
        (session) =>
          session.repository === repo.path &&
          (session.name.toLowerCase().includes(needle) ||
            session.id.toLowerCase().includes(needle) ||
            (session.model?.toLowerCase().includes(needle) ?? false)),
      ),
  );

  const activeFontLabel =
    UI_FONTS.find((item) => item.id === props.font)?.label ?? "Cascadia Mono";

  return (
    <aside
      className={`sidebar ${props.autoHide ? "auto-hide" : ""} ${props.revealed ? "revealed" : ""} ${resizing ? "resizing" : ""}`}
      style={{ width: `${props.width}px` }}
      onMouseEnter={props.onSidebarMouseEnter}
      onMouseLeave={props.onSidebarMouseLeave}
      onFocusCapture={props.onSidebarFocusCapture}
      onBlurCapture={props.onSidebarBlurCapture}
    >
      <div className="sidebar-brand">
        <span className="brand-lockup">
          <img
            src="/tarmac-icon.svg"
            alt=""
            className="brand-logo"
            width={20}
            height={20}
          />
          <strong>AgentTarmac</strong>
        </span>
        <div className="sidebar-brand-actions">
          <div className="font-picker" ref={fontMenuRef}>
            <button
              type="button"
              className={`icon-button ${fontMenuOpen ? "active" : ""}`}
              title={`UI font: ${activeFontLabel}`}
              aria-label={`Change UI font (current: ${activeFontLabel})`}
              aria-expanded={fontMenuOpen}
              aria-haspopup="menu"
              onClick={() => setFontMenuOpen((open) => !open)}
            >
              <Type size={15} />
            </button>
            {fontMenuOpen && (
              <div className="font-menu" role="menu" aria-label="UI font">
                <div className="font-menu-heading">Interface font</div>
                {UI_FONTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={props.font === item.id}
                    className={`font-menu-item font-preview-${item.id} ${props.font === item.id ? "selected" : ""}`}
                    onClick={() => {
                      props.onChangeFont(item.id);
                      setFontMenuOpen(false);
                    }}
                  >
                    <span className="font-menu-text">
                      <span className="font-menu-label">{item.label}</span>
                      <span className="font-menu-desc">{item.description}</span>
                    </span>
                    {props.font === item.id && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            title={`Switch to ${props.theme === "dark" ? "light" : "dark"} theme`}
            aria-label={`Switch to ${props.theme === "dark" ? "light" : "dark"} theme`}
            onClick={props.onToggleTheme}
          >
            {props.theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            type="button"
            className={`icon-button ${props.autoHide ? "active" : ""}`}
            title={
              props.autoHide
                ? "Pin sidebar (Ctrl+Shift+B)"
                : "Auto-hide sidebar (Ctrl+Shift+B)"
            }
            aria-label={props.autoHide ? "Pin sidebar" : "Auto-hide sidebar"}
            onClick={props.onToggleAutoHide}
          >
            {props.autoHide ? <Pin size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>
      </div>

      <label className="session-search">
        <Search size={14} />
        <input
          type="search"
          aria-label="Search sessions"
          placeholder="Search sessions…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      <SessionFilter
        unreadOnly={props.unreadOnly}
        onChange={props.onChangeUnreadOnly}
      />
      {props.unreadOnly &&
        !props.sessions.some((session) => session.unread) && (
          <p className="unread-empty" role="status">
            No unread sessions. Choose All sessions to see every session.
          </p>
        )}

      <div className="sidebar-heading">
        <button
          type="button"
          className="sidebar-section-toggle"
          aria-expanded={!sessionsCollapsed || Boolean(needle)}
          onClick={() => setSessionsCollapsed((previous) => !previous)}
        >
          {sessionsCollapsed && !needle ? (
            <ChevronRight size={13} />
          ) : (
            <ChevronDown size={13} />
          )}
          <span>Sessions</span>
          <span className="sidebar-section-count">{props.sessions.length}</span>
        </button>
        <button
          type="button"
          className="sidebar-add-repo-inline"
          title="Add a local Git repository"
          disabled={props.disabled || props.adding}
          onClick={props.onAddRepository}
        >
          <Plus size={13} />
          <span>Repo</span>
        </button>
      </div>

      {(props.waitingCount > 0 ||
        props.workingCount > 0 ||
        props.doneCount > 0) && (
        <div className="sidebar-attention-strip">
          {props.waitingCount > 0 && (
            <button
              type="button"
              className="attention-counter waiting"
              title="Jump to session waiting for your input"
              onClick={() => props.onJumpToAttention("waiting")}
            >
              <AlertCircle size={11} />
              <span>{props.waitingCount} waiting</span>
            </button>
          )}
          {props.workingCount > 0 && (
            <span className="attention-counter working">
              <span className="status-dot working" aria-hidden="true" />
              <span>{props.workingCount} working</span>
            </span>
          )}
          {props.doneCount > 0 && (
            <button
              type="button"
              className="attention-counter done"
              title="Jump to session that finished its turn"
              onClick={() => props.onJumpToAttention("done")}
            >
              <Check size={11} strokeWidth={2.5} />
              <span>{props.doneCount} done</span>
            </button>
          )}
        </div>
      )}

      {(!sessionsCollapsed || Boolean(needle)) && (
        <nav className="sidebar-nav" aria-label="Repositories and sessions">
          {filtered.map((repo) => {
            const unreadCount = props.sessions.filter(
              (session) => session.repository === repo.path && session.unread,
            ).length;
            const matchesRepository =
              !needle ||
              repo.name.toLowerCase().includes(needle) ||
              (repo.branch?.toLowerCase().includes(needle) ?? false);
            const sessions = props.sessions.filter(
              (session) =>
                session.repository === repo.path &&
                (!props.unreadOnly || session.unread) &&
                (matchesRepository ||
                  session.name.toLowerCase().includes(needle) ||
                  session.id.toLowerCase().includes(needle) ||
                  (session.model?.toLowerCase().includes(needle) ?? false)),
            );
            const isRepoSelected = props.selectedRepository === repo.path;
            const isCollapsed = collapsedRepos.has(repo.path) && !needle;

            return (
              <div className="repository-group" key={repo.path}>
                <div
                  className={`repository-row ${isRepoSelected ? "active" : ""}`}
                >
                  <button
                    type="button"
                    className="icon-button repo-collapse-toggle"
                    title={
                      isCollapsed
                        ? `Expand ${repo.name}`
                        : `Collapse ${repo.name}`
                    }
                    aria-label={
                      isCollapsed
                        ? `Expand ${repo.name} sessions`
                        : `Collapse ${repo.name} sessions`
                    }
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleRepoCollapsed(repo.path)}
                  >
                    {isCollapsed ? (
                      <ChevronRight size={13} />
                    ) : (
                      <ChevronDown size={13} />
                    )}
                  </button>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      className="repository-unread-count"
                      aria-label={`Mark repository as read: ${repo.name} (${unreadCount} unread)`}
                      title={`${unreadCount} unread. Mark repository as read`}
                      onClick={() => props.onMarkRepositoryRead(repo)}
                    >
                      {unreadCount}
                    </button>
                  )}
                  <button
                    type="button"
                    className="repository-select"
                    title={
                      repo.branch ? `${repo.path} (${repo.branch})` : repo.path
                    }
                    onClick={() => props.onSelectRepository(repo)}
                  >
                    <FolderGit2 size={15} strokeWidth={1.75} />
                    <span className="repository-name">{repo.name}</span>
                    {isCollapsed && sessions.length > 0 && (
                      <span className="repo-collapsed-count">
                        {sessions.length}
                      </span>
                    )}
                    {!isCollapsed && repo.branch && (
                      <span className="repository-branch">{repo.branch}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="repository-change-count session-change-count"
                    disabled={props.disabled}
                    aria-label={`Review repository changes for ${repo.name}`}
                    title={
                      props.reviewCounts.repositories[repo.path]?.error
                        ? `Could not count repository changes: ${props.reviewCounts.repositories[repo.path].error}`
                        : `Review ${props.reviewCounts.repositories[repo.path]?.count ?? "…"} changed files in the repository checkout (shared by sessions using it)`
                    }
                    onClick={() => {
                      props.onLeaveSession();
                      props.onReviewRepository(repo);
                    }}
                  >
                    {props.reviewCounts.repositories[repo.path]?.error
                      ? "!"
                      : (props.reviewCounts.repositories[repo.path]?.count ??
                        "…")}
                  </button>
                  <div className="repository-actions">
                    <button
                      type="button"
                      className="icon-button repo-add-session"
                      title={`New session in ${repo.name} (Terminal / Copilot / Claude / Agency Copilot)`}
                      aria-label={`New session in ${repo.name}`}
                      aria-haspopup="menu"
                      disabled={props.disabled}
                      onClick={(event) => {
                        expandRepo(repo.path);
                        props.onOpenNewSessionMenu(
                          repo,
                          event.currentTarget.getBoundingClientRect(),
                        );
                      }}
                    >
                      <Plus size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button remove-repo"
                      title={`Remove ${repo.name}`}
                      aria-label={`Remove ${repo.name}`}
                      onClick={() => props.onRemoveRepository(repo)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div
                    className="sidebar-session-list"
                    role="tablist"
                    aria-orientation="vertical"
                    aria-label={`${repo.name} sessions`}
                  >
                    {sessions.map((session, sessionIndex) => {
                      const status = props.statuses[session.id] ?? "idle";
                      const attention = props.attentions[session.id] ?? null;
                      const agent = sessionAgent(session);
                      const selected = session.id === props.activeId;
                      const nextSession = sessions[sessionIndex + 1];
                      const showPinnedDivider =
                        Boolean(session.pinned) &&
                        Boolean(nextSession) &&
                        !nextSession.pinned;
                      const relative = formatRelativeTime(
                        session.updatedAt ?? session.createdAt,
                      );
                      const branch = session.branch ?? repo.branch;
                      const primaryStatus =
                        attention === "waiting"
                          ? (session.activityDetail ?? "Waiting for you")
                          : attention === "working"
                            ? (session.activityDetail ?? "Working…")
                            : attention === "done"
                              ? "Finished turn"
                              : sessionStatusLabel(status);
                      const meta = [
                        primaryStatus,
                        shortSessionId(session.id),
                        attention ? null : (relative ?? branch),
                      ]
                        .filter(Boolean)
                        .join(" · ");

                      const isDragging = dragState?.sourceId === session.id;
                      const dropClass =
                        dragState &&
                        dragState.targetId === session.id &&
                        dragState.sourceId !== session.id
                          ? dragState.position === "before"
                            ? "drop-before"
                            : "drop-after"
                          : "";

                      return (
                        <div
                          key={session.id}
                          data-session-id={session.id}
                          data-repo={repo.path}
                          data-pinned={session.pinned ? "true" : "false"}
                          className={`sidebar-session-item ${selected ? "selected" : ""} ${session.pinned ? "pinned" : ""} ${showPinnedDivider ? "pinned-divider" : ""} ${attention ? `attention-${attention}` : ""} ${isDragging ? "dragging" : ""} ${dropClass}`}
                          onPointerDown={(event) =>
                            startSessionDrag(session, event)
                          }
                          onContextMenu={(event) => {
                            event.preventDefault();
                            props.onLeaveSession();
                            props.onContextMenuSession(
                              session,
                              event.clientX,
                              event.clientY,
                            );
                          }}
                          onMouseEnter={(event) => {
                            if (dragState) return;
                            props.onHoverSession(
                              session,
                              repo,
                              event.currentTarget.getBoundingClientRect(),
                              "right",
                            );
                          }}
                          onMouseLeave={props.onLeaveSession}
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={selected}
                            aria-label={`${session.name}, ${session.unread ? "unread" : "read"}`}
                            aria-description={`${agentShortLabel(agent)}, ${primaryStatus}`}
                            aria-haspopup="menu"
                            aria-keyshortcuts="Shift+F10"
                            className="sidebar-session"
                            onKeyDown={(event) => {
                              if (
                                event.key === "ContextMenu" ||
                                (event.shiftKey && event.key === "F10")
                              ) {
                                event.preventDefault();
                                const rect =
                                  event.currentTarget.getBoundingClientRect();
                                props.onLeaveSession();
                                props.onContextMenuSession(
                                  session,
                                  rect.left,
                                  rect.bottom,
                                );
                              }
                            }}
                            onFocus={(event) => {
                              if (dragState) return;
                              props.onHoverSession(
                                session,
                                repo,
                                event.currentTarget.getBoundingClientRect(),
                                "right",
                              );
                            }}
                            onBlur={props.onLeaveSession}
                            onClick={() => {
                              if (suppressClickRef.current) return;
                              props.onLeaveSession();
                              props.onSelectSession(session);
                            }}
                          >
                            {attention === "waiting" ? (
                              <span
                                className="attention-icon waiting"
                                aria-hidden="true"
                              >
                                <AlertCircle size={13} />
                              </span>
                            ) : attention === "done" ? (
                              <span
                                className="attention-icon done"
                                aria-hidden="true"
                              >
                                <Check size={12} strokeWidth={2.5} />
                              </span>
                            ) : (
                              <span
                                className={`status-dot ${attention ?? status}`}
                                aria-hidden="true"
                              />
                            )}
                            <span className="sidebar-session-body">
                              <span className="session-title-line">
                                {session.unread && (
                                  <span
                                    className="unread-dot"
                                    title="Unread"
                                    aria-hidden="true"
                                  />
                                )}
                                <span
                                  className={`sidebar-session-title ${session.unread ? "unread" : ""}`}
                                >
                                  {session.name}
                                </span>
                              </span>
                              <span className="sidebar-session-meta">
                                <span className={`agent-badge inline ${agent}`}>
                                  {agentShortLabel(agent)}
                                </span>
                                <span>{meta}</span>
                              </span>
                            </span>
                          </button>
                          {hasWorktreeReview(
                            props.reviewCounts.sessions[session.id],
                          ) && (
                            <button
                              type="button"
                              className="session-change-count"
                              disabled={props.disabled}
                              aria-label={`Review changes for ${session.name}`}
                              title={
                                props.reviewCounts.sessions[session.id]?.error
                                  ? `Could not count changes: ${props.reviewCounts.sessions[session.id].error}. Open Review changes for details.`
                                  : `Review ${props.reviewCounts.sessions[session.id]?.count ?? "…"} changed files in this session's separate worktree`
                              }
                              onClick={() => {
                                props.onLeaveSession();
                                props.onReviewSession(session);
                              }}
                            >
                              {props.reviewCounts.sessions[session.id]?.error
                                ? "!"
                                : (props.reviewCounts.sessions[session.id]
                                    ?.count ?? "…")}
                            </button>
                          )}
                          <div className="sidebar-session-trailing">
                            {attention === "waiting" ? (
                              <span
                                className="sidebar-session-badge attention-pill-waiting"
                                aria-hidden="true"
                              >
                                !
                              </span>
                            ) : attention === "done" ? (
                              <span
                                className="sidebar-session-badge attention-pill-done"
                                aria-hidden="true"
                              >
                                <Check size={12} strokeWidth={2.5} />
                              </span>
                            ) : session.pinned ? (
                              <span
                                className="sidebar-session-badge pinned-indicator"
                                title="Pinned session (right-click to unpin)"
                                aria-label="Pinned session"
                              >
                                <Pin size={12} />
                              </span>
                            ) : (
                              status === "idle" && (
                                <span
                                  className="sidebar-session-badge"
                                  aria-hidden="true"
                                >
                                  <Clock size={14} strokeWidth={1.75} />
                                </span>
                              )
                            )}
                            {!session.pinned && (
                              <button
                                type="button"
                                className="icon-button sidebar-session-close"
                                title={`Close ${session.name}`}
                                aria-label={`Close ${session.name}`}
                                onClick={() => {
                                  props.onLeaveSession();
                                  props.onCloseSession(session);
                                }}
                              >
                                <X size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {!sessions.length && !needle && (
                      <span className="sidebar-session-hint">
                        Click + beside {repo.name} to start a session
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!filtered.length && (
            <div className="sidebar-empty">
              {needle
                ? "No matching sessions"
                : "Add a repository to get started."}
            </div>
          )}
        </nav>
      )}
      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-resume-button"
          title="Browse & resume local Copilot and Claude sessions (Ctrl+Shift+R)"
          disabled={props.disabled || !props.selectedRepository}
          onClick={props.onResumeSession}
        >
          <History size={15} />
          <span>Resume session</span>
        </button>
        <button
          type="button"
          className="sidebar-add-repo-button"
          disabled={props.disabled || props.adding}
          onClick={props.onAddRepository}
        >
          <FolderPlus size={15} />
          <span>{props.adding ? "Opening repository…" : "Add repository"}</span>
        </button>
      </div>
      <div
        className={`sidebar-resize-handle ${resizing ? "active" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={props.width}
        tabIndex={0}
        title="Drag to resize · Double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => props.onResizeWidth(DEFAULT_SIDEBAR_WIDTH)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            props.onResizeWidth(
              clampSidebarWidth(props.width - 16, window.innerWidth),
            );
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            props.onResizeWidth(
              clampSidebarWidth(props.width + 16, window.innerWidth),
            );
          } else if (event.key === "Home") {
            event.preventDefault();
            props.onResizeWidth(DEFAULT_SIDEBAR_WIDTH);
          }
        }}
      />
    </aside>
  );
}
