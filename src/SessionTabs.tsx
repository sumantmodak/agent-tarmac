import { useEffect, useRef } from "react";
import {
  AlertCircle,
  Check,
  GitBranch,
  History,
  PanelLeft,
  Pin,
  Plus,
  X,
} from "lucide-react";
import type {
  AttentionState,
  Repository,
  Session,
  SessionStatus,
} from "./types";
import {
  agentShortLabel,
  formatRelativeTime,
  sessionAgent,
  sessionStatusLabel,
  shortSessionId,
} from "./workspace";
import { hasWorktreeReview, type ReviewCounts } from "./review";
import SessionFilter from "./SessionFilter";

interface Props {
  repository: Repository;
  sessions: Session[];
  unreadOnly: boolean;
  onChangeUnreadOnly: (unreadOnly: boolean) => void;
  onMarkRepositoryRead: (repo: Repository) => void;
  activeId?: string;
  statuses: Record<string, SessionStatus>;
  attentions: Record<string, AttentionState>;
  sidebarAutoHide: boolean;
  onRevealSidebar: () => void;
  onSelectSession: (session: Session) => void;
  onOpenNewSessionMenu: (repo: Repository, rect: DOMRect) => void;
  onResumeSession: () => void;
  onCloseSession: (session: Session) => void;
  reviewCounts: ReviewCounts;
  onReviewSession: (session: Session) => void;
  onHoverSession: (
    session: Session,
    repository: Repository,
    rect: DOMRect,
    placement: "right" | "bottom",
  ) => void;
  onLeaveSession: () => void;
  onContextMenuSession: (session: Session, x: number, y: number) => void;
}

export default function SessionTabs({
  repository,
  sessions,
  unreadOnly,
  onChangeUnreadOnly,
  onMarkRepositoryRead,
  activeId,
  statuses,
  attentions,
  sidebarAutoHide,
  onRevealSidebar,
  onSelectSession,
  onOpenNewSessionMenu,
  onResumeSession,
  onCloseSession,
  reviewCounts,
  onReviewSession,
  onHoverSession,
  onLeaveSession,
  onContextMenuSession,
}: Props) {
  const stripRef = useRef<HTMLDivElement>(null);
  const visibleSessions = unreadOnly
    ? sessions.filter((session) => session.unread)
    : sessions;
  const unreadCount = sessions.filter((session) => session.unread).length;

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      if (strip.scrollWidth <= strip.clientWidth) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        strip.scrollLeft += event.deltaY;
        onLeaveSession();
      }
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, [onLeaveSession]);

  useEffect(() => {
    if (!activeId || !stripRef.current) return;
    const activeEl = stripRef.current.querySelector<HTMLElement>(
      ".horizontal-tab.active",
    );
    activeEl?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "smooth",
    });
  }, [activeId]);

  return (
    <header className="horizontal-tabs-bar">
      {sidebarAutoHide && (
        <button
          type="button"
          className="icon-button sidebar-reveal-button"
          title="Show sidebar (Ctrl+Shift+B to pin)"
          aria-label="Show sidebar"
          onMouseEnter={onRevealSidebar}
          onClick={onRevealSidebar}
        >
          <PanelLeft size={16} />
        </button>
      )}
      {sidebarAutoHide && (
        <SessionFilter unreadOnly={unreadOnly} onChange={onChangeUnreadOnly} />
      )}
      <div
        ref={stripRef}
        className="horizontal-tabs-strip"
        role="tablist"
        aria-label={`${repository.name} sessions`}
      >
        {unreadOnly && !visibleSessions.length && (
          <span className="unread-empty" role="status">
            No unread sessions
          </span>
        )}
        {visibleSessions.map((session) => {
          const status = statuses[session.id] ?? "idle";
          const attention = attentions[session.id] ?? null;
          const agent = sessionAgent(session);
          const isActive = session.id === activeId;
          const branch = session.branch ?? repository.branch;
          const relative = formatRelativeTime(
            session.updatedAt ?? session.createdAt,
          );
          const primaryStatus =
            attention === "waiting"
              ? (session.activityDetail ?? "Needs input")
              : attention === "working"
                ? (session.activityDetail ?? "Working…")
                : attention === "done"
                  ? "Done"
                  : sessionStatusLabel(status);
          const metaParts = [
            primaryStatus,
            shortSessionId(session.id),
            attention ? null : (relative ?? branch),
          ].filter(Boolean);

          return (
            <div
              key={session.id}
              className={`horizontal-tab ${isActive ? "active" : ""} ${session.pinned ? "pinned" : ""} ${attention ? `attention-${attention}` : ""}`}
              onContextMenu={(event) => {
                event.preventDefault();
                onLeaveSession();
                onContextMenuSession(session, event.clientX, event.clientY);
              }}
              onMouseEnter={(event) =>
                onHoverSession(
                  session,
                  repository,
                  event.currentTarget.getBoundingClientRect(),
                  "bottom",
                )
              }
              onMouseLeave={onLeaveSession}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={`${session.name}, ${session.unread ? "unread" : "read"}`}
                aria-description={`${agentShortLabel(agent)}, ${primaryStatus}`}
                aria-haspopup="menu"
                aria-keyshortcuts="Shift+F10"
                className="horizontal-tab-trigger"
                onKeyDown={(event) => {
                  if (
                    event.key === "ContextMenu" ||
                    (event.shiftKey && event.key === "F10")
                  ) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    onLeaveSession();
                    onContextMenuSession(session, rect.left, rect.bottom);
                  }
                }}
                onFocus={(event) =>
                  onHoverSession(
                    session,
                    repository,
                    event.currentTarget.getBoundingClientRect(),
                    "bottom",
                  )
                }
                onBlur={onLeaveSession}
                onClick={() => {
                  onLeaveSession();
                  onSelectSession(session);
                }}
              >
                {attention === "waiting" ? (
                  <span
                    className="attention-icon waiting"
                    title={session.activityDetail ?? "Waiting for your input"}
                    aria-hidden="true"
                  >
                    <AlertCircle size={13} />
                  </span>
                ) : attention === "done" ? (
                  <span
                    className="attention-icon done"
                    title="Finished turn"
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
                <span className="horizontal-tab-text">
                  <span className="session-title-line">
                    {session.unread && (
                      <span
                        className="unread-dot"
                        title="Unread"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className={`horizontal-tab-title ${session.unread ? "unread" : ""}`}
                    >
                      {session.name}
                    </span>
                  </span>
                  <span className="horizontal-tab-meta">
                    <span className={`agent-badge inline ${agent}`}>
                      {agentShortLabel(agent)}
                    </span>
                    <span>{metaParts.join(" · ")}</span>
                  </span>
                </span>
              </button>
              {hasWorktreeReview(reviewCounts.sessions[session.id]) && (
                <button
                  type="button"
                  className="session-change-count"
                  aria-label={`Review worktree changes for ${session.name}`}
                  title={
                    reviewCounts.sessions[session.id]?.error
                      ? `Could not count changes: ${reviewCounts.sessions[session.id].error}`
                      : `Review ${reviewCounts.sessions[session.id]?.count ?? "…"} changed files in this session's separate worktree`
                  }
                  onClick={() => {
                    onLeaveSession();
                    onReviewSession(session);
                  }}
                >
                  {reviewCounts.sessions[session.id]?.error
                    ? "!"
                    : reviewCounts.sessions[session.id]?.count}
                </button>
              )}
              {session.pinned ? (
                <span
                  className="horizontal-tab-pin"
                  title="Pinned session (right-click to unpin)"
                  aria-label="Pinned session"
                >
                  <Pin size={12} />
                </span>
              ) : (
                <button
                  type="button"
                  className="icon-button horizontal-tab-close"
                  title={`Close ${session.name}`}
                  aria-label={`Close ${session.name}`}
                  onClick={() => {
                    onLeaveSession();
                    onCloseSession(session);
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="icon-button horizontal-tab-add"
          title={`New session in ${repository.name} (Ctrl+Shift+T)`}
          aria-label={`New session in ${repository.name}`}
          aria-haspopup="menu"
          onClick={(event) =>
            onOpenNewSessionMenu(
              repository,
              event.currentTarget.getBoundingClientRect(),
            )
          }
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          className="horizontal-tab-resume"
          title="Browse & resume local sessions (Ctrl+Shift+R)"
          onClick={onResumeSession}
        >
          <History size={13} />
          <span>Resume</span>
        </button>
      </div>
      <div className="horizontal-tabs-repo" title={repository.path}>
        <span className="horizontal-tabs-repo-name">{repository.name}</span>
        {unreadCount > 0 && (
          <button
            type="button"
            className="repository-unread-count"
            aria-label={`Mark repository as read: ${repository.name} (${unreadCount} unread)`}
            title={`${unreadCount} unread. Mark repository as read`}
            onClick={() => onMarkRepositoryRead(repository)}
          >
            {unreadCount}
          </button>
        )}
        {repository.branch && (
          <span className="branch-pill">
            <GitBranch size={11} />
            <span>{repository.branch}</span>
          </span>
        )}
      </div>
    </header>
  );
}
