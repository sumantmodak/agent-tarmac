import {
  Clock,
  Coins,
  Cpu,
  FolderGit2,
  Gauge,
  GitBranch,
  GitFork,
  HardDrive,
  Hash,
  Layers,
  MessageSquare,
  Terminal,
} from "lucide-react";
import type {
  AttentionState,
  Repository,
  Session,
  SessionStatus,
} from "./types";
import {
  agentLabel,
  formatBytes,
  formatCredits,
  formatRelativeTime,
  formatTokens,
  sessionAgent,
  sessionStatusLabel,
} from "./workspace";

export interface HoveredSessionTarget {
  session: Session;
  repository?: Repository;
  status: SessionStatus;
  attention?: AttentionState;
  rect: DOMRect;
  placement: "right" | "bottom";
}

function formatAbsolute(iso?: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function SessionHoverCard({
  target,
}: {
  target: HoveredSessionTarget;
}) {
  const { session, repository, status, attention, rect, placement } = target;
  const agent = sessionAgent(session);
  const statusBadgeText =
    attention === "waiting"
      ? (session.activityDetail ?? "Waiting for you")
      : attention === "working"
        ? (session.activityDetail ?? "Working…")
        : attention === "done"
          ? "Finished turn"
          : sessionStatusLabel(status);
  const statusClass = attention ?? status;
  const branch = session.branch ?? repository?.branch;
  const worktree = session.worktree ?? repository?.worktree;
  const size = formatBytes(session.sizeBytes);
  const inTok = formatTokens(session.inputTokens);
  const outTok = formatTokens(session.outputTokens);
  const ctxTok = formatTokens(session.contextTokens);
  const maxCtxTok = formatTokens(session.maxContextTokens);
  const ctxPct =
    session.contextTokens != null &&
    session.maxContextTokens != null &&
    session.maxContextTokens > 0
      ? Math.min(
          100,
          Math.round((session.contextTokens / session.maxContextTokens) * 100),
        )
      : null;
  const credits = formatCredits(session.aiCredits);
  const updatedRel = formatRelativeTime(session.updatedAt ?? session.createdAt);
  const updatedAbs = formatAbsolute(session.updatedAt ?? session.createdAt);
  const createdAbs = formatAbsolute(session.createdAt);

  const cardWidth = 340;
  const estimatedHeight = session.lastPrompt ? 340 : 280;
  const pad = 12;

  let left = placement === "right" ? rect.right + 10 : rect.left;
  let top = placement === "right" ? rect.top : rect.bottom + 8;

  if (left + cardWidth > window.innerWidth - pad) {
    left = Math.max(pad, window.innerWidth - cardWidth - pad);
  }
  if (top + estimatedHeight > window.innerHeight - pad) {
    top = Math.max(pad, window.innerHeight - estimatedHeight - pad);
  }

  return (
    <div
      className="session-hover-card"
      role="tooltip"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="hover-card-header">
        <span className={`status-dot ${statusClass}`} aria-hidden="true" />
        <strong className="hover-card-title">{session.name}</strong>
        <span className={`hover-card-status ${statusClass}`}>
          {statusBadgeText}
        </span>
      </div>

      {session.lastPrompt && (
        <div className="hover-card-prompt">
          <span className="hover-card-prompt-label">Last prompt</span>
          <p>{session.lastPrompt}</p>
        </div>
      )}

      <dl className="hover-card-grid">
        <div className="hover-card-row">
          <dt>
            <Terminal size={12} /> Agent
          </dt>
          <dd>
            <span className={`agent-badge ${agent}`}>{agentLabel(agent)}</span>
          </dd>
        </div>
        {session.model && (
          <div className="hover-card-row">
            <dt>
              <Cpu size={12} /> Model
            </dt>
            <dd>
              <code>{session.model}</code>
              {session.reasoningEffort && (
                <span className="effort-pill">{session.reasoningEffort}</span>
              )}
            </dd>
          </div>
        )}
        {(credits || session.premiumRequests != null) && (
          <div className="hover-card-row">
            <dt>
              <Coins size={12} /> AI Credits
            </dt>
            <dd>
              {[
                credits,
                session.premiumRequests != null
                  ? `${session.premiumRequests} prem`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
        )}
        {(inTok || outTok) && (
          <div className="hover-card-row">
            <dt>
              <Layers size={12} /> Tokens
            </dt>
            <dd>
              {[inTok ? `${inTok} in` : null, outTok ? `${outTok} out` : null]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
        )}
        {(ctxTok || session.preferredContext === "long_context") && (
          <div className="hover-card-row">
            <dt>
              <Gauge size={12} /> Context
            </dt>
            <dd>
              {ctxTok
                ? maxCtxTok
                  ? `${ctxTok} / ${maxCtxTok}${ctxPct !== null ? ` (${ctxPct}%)` : ""}`
                  : ctxTok
                : "Default"}
              {session.preferredContext === "long_context" && (
                <span className="context-tier-pill">long</span>
              )}
            </dd>
          </div>
        )}
        {(size || typeof session.turnCount === "number") && (
          <div className="hover-card-row">
            <dt>
              {size ? <HardDrive size={12} /> : <MessageSquare size={12} />}
              {size && typeof session.turnCount === "number"
                ? "Size"
                : size
                  ? "Size"
                  : "Prompts"}
            </dt>
            <dd>
              {[
                size,
                typeof session.turnCount === "number"
                  ? `${session.turnCount} ${session.turnCount === 1 ? "turn" : "turns"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
        )}
        {repository && (
          <div className="hover-card-row">
            <dt>
              <FolderGit2 size={12} /> Repo
            </dt>
            <dd>{repository.name}</dd>
          </div>
        )}
        {branch && (
          <div className="hover-card-row">
            <dt>
              <GitBranch size={12} /> Branch
            </dt>
            <dd>
              <code>{branch}</code>
            </dd>
          </div>
        )}
        {worktree && (
          <div className="hover-card-row">
            <dt>
              <GitFork size={12} /> Worktree
            </dt>
            <dd>
              <code>{worktree}</code>
            </dd>
          </div>
        )}
        {(updatedRel || updatedAbs) && (
          <div className="hover-card-row">
            <dt>
              <Clock size={12} /> Updated
            </dt>
            <dd>{[updatedRel, updatedAbs].filter(Boolean).join(" · ")}</dd>
          </div>
        )}
        {createdAbs && createdAbs !== updatedAbs && (
          <div className="hover-card-row">
            <dt>
              <Clock size={12} /> Created
            </dt>
            <dd>{createdAbs}</dd>
          </div>
        )}
        <div className="hover-card-row">
          <dt>
            <Hash size={12} /> Session ID
          </dt>
          <dd>
            <code className="hover-card-id">{session.id}</code>
          </dd>
        </div>
      </dl>

      {session.cwd && (
        <div className="hover-card-cwd" title={session.cwd}>
          {session.cwd}
        </div>
      )}
    </div>
  );
}
