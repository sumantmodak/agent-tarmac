import type {
  AgentKind,
  ContextTier,
  ReasoningEffort,
  Repository,
  Session,
  SessionName,
  SessionStatus,
  UiFont,
} from "./types";

export const EFFORT_LEVELS: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const COPILOT_MODELS: string[] = [
  "auto",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-luna",
  "gpt-5.3-codex",
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gemini-4-argon",
  "gemini-3.8-flash",
  "mai-code-2",
  "mai-code-2-flash",
  "mai-code-1.1-flash",
  "grok-4.7",
  "grok-4.6",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
];

export const CLAUDE_MODELS: string[] = [
  "sonnet",
  "opus",
  "haiku",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  );
}

export function isContextTier(value: unknown): value is ContextTier {
  return value === "default" || value === "long_context";
}

export function isSafeModelName(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 128 &&
    /^[A-Za-z0-9._:/-]+$/.test(trimmed)
  );
}

export const DEFAULT_AGENT: AgentKind = "terminal";

export const AGENTS: Array<{
  id: AgentKind;
  label: string;
  shortLabel: string;
  commandHint: string;
  resumable: boolean;
}> = [
  {
    id: "terminal",
    label: "Terminal",
    shortLabel: "Terminal",
    commandHint: "powershell",
    resumable: false,
  },
  {
    id: "copilot",
    label: "Copilot",
    shortLabel: "Copilot",
    commandHint: "copilot",
    resumable: true,
  },
  {
    id: "claude",
    label: "Claude",
    shortLabel: "Claude",
    commandHint: "claude",
    resumable: true,
  },
  {
    id: "agency",
    label: "Agency Copilot",
    shortLabel: "Agency Copilot",
    commandHint: "agency cp",
    resumable: true,
  },
];

export function isAgentKind(value: unknown): value is AgentKind {
  return (
    value === "agency" ||
    value === "copilot" ||
    value === "claude" ||
    value === "terminal"
  );
}

export function sessionAgent(session: Pick<Session, "agent">): AgentKind {
  return isAgentKind(session.agent) ? session.agent : "agency";
}

export function agentLabel(agent: AgentKind): string {
  return AGENTS.find((item) => item.id === agent)?.label ?? "Agency Copilot";
}

export function agentShortLabel(agent: AgentKind): string {
  return (
    AGENTS.find((item) => item.id === agent)?.shortLabel ?? "Agency Copilot"
  );
}

export const UI_FONTS: Array<{
  id: UiFont;
  label: string;
  description: string;
}> = [
  { id: "mono", label: "Cascadia Mono", description: "Default monospace" },
  { id: "mona", label: "Mona Sans", description: "GitHub humanist sans" },
  { id: "segoe", label: "Segoe UI", description: "Native Windows sans" },
  {
    id: "bahnschrift",
    label: "Bahnschrift",
    description: "Crisp geometric DIN",
  },
  { id: "sitka", label: "Sitka", description: "Editorial variable serif" },
];

export function isUiFont(value: string | null): value is UiFont {
  return (
    value === "mona" ||
    value === "segoe" ||
    value === "bahnschrift" ||
    value === "sitka" ||
    value === "mono"
  );
}

export function syncSessionNames(
  workspace: Workspace,
  names: SessionName[],
): Workspace {
  const updates = new Map(names.map((item) => [item.id, item]));
  let changed = false;
  const sessions = workspace.sessions.map((session) => {
    const update = updates.get(session.id);
    if (!update) return session;
    const incomingName = update.name.trim();
    const nextCustomName =
      session.customName && update.userNamed ? undefined : session.customName;
    const nextName = nextCustomName
      ? nextCustomName
      : incomingName || session.name;
    const nextBranch = update.branch?.trim() || session.branch;
    const nextCwd = update.cwd?.trim() || session.cwd;
    const nextWorktree = update.worktree?.trim() || session.worktree;
    const nextModel = update.model?.trim() || session.model;
    const nextReasoningEffort =
      update.reasoningEffort?.trim() || session.reasoningEffort;
    const nextSizeBytes =
      typeof update.sizeBytes === "number" && update.sizeBytes >= 0
        ? update.sizeBytes
        : session.sizeBytes;
    const nextTurnCount =
      typeof update.turnCount === "number" && update.turnCount >= 0
        ? update.turnCount
        : session.turnCount;
    const nextLastPrompt = update.lastPrompt?.trim() || session.lastPrompt;
    const nextInputTokens =
      typeof update.inputTokens === "number" && update.inputTokens >= 0
        ? update.inputTokens
        : session.inputTokens;
    const nextOutputTokens =
      typeof update.outputTokens === "number" && update.outputTokens >= 0
        ? update.outputTokens
        : session.outputTokens;
    const nextContextTokens =
      typeof update.contextTokens === "number" && update.contextTokens >= 0
        ? update.contextTokens
        : session.contextTokens;
    const nextMaxContextTokens =
      typeof update.maxContextTokens === "number" && update.maxContextTokens > 0
        ? update.maxContextTokens
        : session.maxContextTokens;
    const nextAiCredits =
      typeof update.aiCredits === "number" && update.aiCredits >= 0
        ? update.aiCredits
        : session.aiCredits;
    const nextPremiumRequests =
      typeof update.premiumRequests === "number" && update.premiumRequests >= 0
        ? update.premiumRequests
        : session.premiumRequests;
    const nextActivity = update.activity ?? session.activity;
    const nextActivityDetail =
      update.activityDetail?.trim() || session.activityDetail;
    const nextCreatedAt = update.createdAt?.trim() || session.createdAt;
    const nextUpdatedAt = update.updatedAt?.trim() || session.updatedAt;
    if (
      nextName === session.name &&
      nextCustomName === session.customName &&
      nextBranch === session.branch &&
      nextCwd === session.cwd &&
      nextWorktree === session.worktree &&
      nextModel === session.model &&
      nextReasoningEffort === session.reasoningEffort &&
      nextSizeBytes === session.sizeBytes &&
      nextTurnCount === session.turnCount &&
      nextLastPrompt === session.lastPrompt &&
      nextInputTokens === session.inputTokens &&
      nextOutputTokens === session.outputTokens &&
      nextContextTokens === session.contextTokens &&
      nextMaxContextTokens === session.maxContextTokens &&
      nextAiCredits === session.aiCredits &&
      nextPremiumRequests === session.premiumRequests &&
      nextActivity === session.activity &&
      nextActivityDetail === session.activityDetail &&
      nextCreatedAt === session.createdAt &&
      nextUpdatedAt === session.updatedAt
    ) {
      return session;
    }
    changed = true;
    const next: Session = {
      ...session,
      name: nextName,
      ...(nextBranch ? { branch: nextBranch } : {}),
      ...(nextCwd ? { cwd: nextCwd } : {}),
      ...(nextWorktree ? { worktree: nextWorktree } : {}),
      ...(nextModel ? { model: nextModel } : {}),
      ...(nextReasoningEffort ? { reasoningEffort: nextReasoningEffort } : {}),
      ...(nextSizeBytes !== undefined ? { sizeBytes: nextSizeBytes } : {}),
      ...(nextTurnCount !== undefined ? { turnCount: nextTurnCount } : {}),
      ...(nextLastPrompt ? { lastPrompt: nextLastPrompt } : {}),
      ...(nextInputTokens !== undefined
        ? { inputTokens: nextInputTokens }
        : {}),
      ...(nextOutputTokens !== undefined
        ? { outputTokens: nextOutputTokens }
        : {}),
      ...(nextContextTokens !== undefined
        ? { contextTokens: nextContextTokens }
        : {}),
      ...(nextMaxContextTokens !== undefined
        ? { maxContextTokens: nextMaxContextTokens }
        : {}),
      ...(nextAiCredits !== undefined ? { aiCredits: nextAiCredits } : {}),
      ...(nextPremiumRequests !== undefined
        ? { premiumRequests: nextPremiumRequests }
        : {}),
      ...(nextActivity ? { activity: nextActivity } : {}),
      ...(nextActivityDetail ? { activityDetail: nextActivityDetail } : {}),
      ...(nextCreatedAt ? { createdAt: nextCreatedAt } : {}),
      ...(nextUpdatedAt ? { updatedAt: nextUpdatedAt } : {}),
    };
    if (nextCustomName) next.customName = nextCustomName;
    else delete next.customName;
    return next;
  });
  return changed ? { ...workspace, sessions } : workspace;
}

export function copilotSessionId(value: string): string | null {
  const id = value.trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    id,
  )
    ? id
    : null;
}

export interface Workspace {
  repositories: Repository[];
  sessions: Session[];
  selectedRepository: string | null;
  selectedSessionId?: string | null;
}

export const EMPTY_WORKSPACE: Workspace = {
  repositories: [],
  sessions: [],
  selectedRepository: null,
  selectedSessionId: null,
};

export function readWorkspace(raw: string | null): Workspace {
  if (!raw) return EMPTY_WORKSPACE;
  try {
    const data = JSON.parse(raw) as Partial<Workspace>;
    const repositories = Array.isArray(data.repositories)
      ? data.repositories
          .filter(
            (r): r is Repository =>
              !!r && typeof r.path === "string" && typeof r.name === "string",
          )
          .map((r) => ({
            path: r.path,
            name: r.name,
            ...(typeof r.branch === "string" && r.branch.trim()
              ? { branch: r.branch.trim() }
              : {}),
            ...(typeof r.worktree === "string" && r.worktree.trim()
              ? { worktree: r.worktree.trim() }
              : {}),
          }))
      : [];
    const paths = new Set(repositories.map((r) => r.path));
    const ids = new Set<string>();
    const sessions = Array.isArray(data.sessions)
      ? data.sessions
          .filter((s): s is Session => {
            if (
              !s ||
              typeof s.id !== "string" ||
              typeof s.repository !== "string" ||
              typeof s.name !== "string" ||
              !paths.has(s.repository) ||
              ids.has(s.id)
            )
              return false;
            ids.add(s.id);
            return true;
          })
          .map((s) => ({
            id: s.id,
            repository: s.repository,
            name: s.name,
            ...(isAgentKind(s.agent) ? { agent: s.agent } : {}),
            ...(s.pinned === true ? { pinned: true } : {}),
            ...(s.unread === true ? { unread: true } : {}),
            ...(typeof s.preferredModel === "string" &&
            isSafeModelName(s.preferredModel)
              ? { preferredModel: s.preferredModel.trim() }
              : {}),
            ...(isReasoningEffort(s.preferredEffort)
              ? { preferredEffort: s.preferredEffort }
              : {}),
            ...(isContextTier(s.preferredContext)
              ? { preferredContext: s.preferredContext }
              : {}),
            ...(typeof s.customName === "string" && s.customName.trim()
              ? { customName: s.customName.trim() }
              : {}),
            ...(typeof s.branch === "string" && s.branch.trim()
              ? { branch: s.branch.trim() }
              : {}),
            ...(typeof s.cwd === "string" && s.cwd.trim()
              ? { cwd: s.cwd.trim() }
              : {}),
            ...(typeof s.worktree === "string" && s.worktree.trim()
              ? { worktree: s.worktree.trim() }
              : {}),
            ...(typeof s.model === "string" && s.model.trim()
              ? { model: s.model.trim() }
              : {}),
            ...(typeof s.reasoningEffort === "string" &&
            s.reasoningEffort.trim()
              ? { reasoningEffort: s.reasoningEffort.trim() }
              : {}),
            ...(typeof s.sizeBytes === "number" && s.sizeBytes >= 0
              ? { sizeBytes: s.sizeBytes }
              : {}),
            ...(typeof s.turnCount === "number" && s.turnCount >= 0
              ? { turnCount: s.turnCount }
              : {}),
            ...(typeof s.lastPrompt === "string" && s.lastPrompt.trim()
              ? { lastPrompt: s.lastPrompt.trim() }
              : {}),
            ...(typeof s.inputTokens === "number" && s.inputTokens >= 0
              ? { inputTokens: s.inputTokens }
              : {}),
            ...(typeof s.outputTokens === "number" && s.outputTokens >= 0
              ? { outputTokens: s.outputTokens }
              : {}),
            ...(typeof s.contextTokens === "number" && s.contextTokens >= 0
              ? { contextTokens: s.contextTokens }
              : {}),
            ...(typeof s.maxContextTokens === "number" && s.maxContextTokens > 0
              ? { maxContextTokens: s.maxContextTokens }
              : {}),
            ...(typeof s.aiCredits === "number" && s.aiCredits >= 0
              ? { aiCredits: s.aiCredits }
              : {}),
            ...(typeof s.premiumRequests === "number" && s.premiumRequests >= 0
              ? { premiumRequests: s.premiumRequests }
              : {}),
            ...(typeof s.createdAt === "string" && s.createdAt.trim()
              ? { createdAt: s.createdAt.trim() }
              : {}),
            ...(typeof s.updatedAt === "string" && s.updatedAt.trim()
              ? { updatedAt: s.updatedAt.trim() }
              : {}),
          }))
      : [];
    const selectedRepository = paths.has(data.selectedRepository ?? "")
      ? data.selectedRepository!
      : (repositories[0]?.path ?? null);
    const selectedSessionId =
      typeof data.selectedSessionId === "string" &&
      ids.has(data.selectedSessionId)
        ? data.selectedSessionId
        : null;
    return {
      repositories,
      sessions,
      selectedRepository,
      selectedSessionId,
    };
  } catch {
    return EMPTY_WORKSPACE;
  }
}

export function defaultSessionId(workspace: Workspace): string | null {
  if (!workspace.sessions.length) return null;
  if (workspace.selectedSessionId) {
    const saved = workspace.sessions.find(
      (s) => s.id === workspace.selectedSessionId,
    );
    if (saved) return saved.id;
  }
  const repoPath =
    workspace.selectedRepository ?? workspace.repositories[0]?.path ?? null;
  if (repoPath) {
    const repoSession = workspace.sessions.find(
      (s) => s.repository === repoPath,
    );
    if (repoSession) return repoSession.id;
  }
  return workspace.sessions[0]?.id ?? null;
}

export function setSessionsUnread(
  workspace: Workspace,
  repository: string,
  unread: boolean,
  sessionId?: string,
): Workspace {
  let changed = false;
  const sessions = workspace.sessions.map((session) => {
    if (
      session.repository !== repository ||
      (sessionId !== undefined && session.id !== sessionId) ||
      Boolean(session.unread) === unread
    )
      return session;
    changed = true;
    return { ...session, unread };
  });
  return changed ? { ...workspace, sessions } : workspace;
}

export function shortSessionId(id: string): string {
  return id.slice(0, 8);
}

export function sessionStatusLabel(status: SessionStatus): string {
  switch (status) {
    case "running":
      return "Live";
    case "starting":
      return "Starting";
    case "exited":
      return "Ended";
    case "idle":
      return "Idle";
  }
}

export function formatRelativeTime(
  iso?: string | null,
  now: number = Date.now(),
): string | null {
  if (!iso) return null;
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return null;
  const diffSeconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSeconds < 60) return "just now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function formatTokens(count?: number | null): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0)
    return null;
  if (count < 1000) return `${Math.round(count)}`;
  const k = count / 1000;
  if (k < 1000) return `${k < 10 ? k.toFixed(1) : Math.round(k)}K`;
  const m = k / 1000;
  return `${m < 10 ? m.toFixed(2) : m.toFixed(1)}M`;
}

export function formatCredits(credits?: number | null): string | null {
  if (typeof credits !== "number" || !Number.isFinite(credits) || credits < 0)
    return null;
  if (credits < 10) return `${credits.toFixed(2)} AIU`;
  if (credits < 1000) return `${credits.toFixed(1)} AIU`;
  return `${Math.round(credits).toLocaleString()} AIU`;
}

export function formatBytes(bytes?: number | null): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0)
    return null;
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export const DEFAULT_SIDEBAR_WIDTH = 280;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 520;

export function clampSidebarWidth(
  width: number,
  viewportWidth?: number,
): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  const max =
    typeof viewportWidth === "number" && viewportWidth > 0
      ? Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth * 0.5)),
        )
      : MAX_SIDEBAR_WIDTH;
  return Math.round(Math.min(max, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

export function adjacentSession(
  sessions: Session[],
  activeId: string | undefined,
  direction: 1 | -1,
): Session | null {
  if (sessions.length < 2) return null;
  const currentIndex = activeId
    ? sessions.findIndex((session) => session.id === activeId)
    : -1;
  const startIndex = currentIndex === -1 ? 0 : currentIndex;
  const nextIndex =
    (startIndex + direction + sessions.length) % sessions.length;
  return sessions[nextIndex] ?? null;
}

export function togglePinSession(sessions: Session[], id: string): Session[] {
  const target = sessions.find((s) => s.id === id);
  if (!target) return sessions;
  const repoPath = target.repository;
  const nextPinned = !target.pinned;
  const repoIndices: number[] = [];
  const repoSessions: Session[] = [];
  sessions.forEach((session, index) => {
    if (session.repository === repoPath) {
      repoIndices.push(index);
      if (session.id === id) {
        const updated: Session = { ...session };
        if (nextPinned) updated.pinned = true;
        else delete updated.pinned;
        repoSessions.push(updated);
      } else {
        repoSessions.push(session);
      }
    }
  });
  const pinnedGroup = repoSessions.filter((s) => s.pinned);
  const unpinnedGroup = repoSessions.filter((s) => !s.pinned);
  const reordered = [...pinnedGroup, ...unpinnedGroup];
  const result = [...sessions];
  repoIndices.forEach((slot, idx) => {
    result[slot] = reordered[idx];
  });
  return result;
}

export function reorderSessionInRepository(
  sessions: Session[],
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): Session[] {
  if (sourceId === targetId) return sessions;
  const source = sessions.find((s) => s.id === sourceId);
  const target = sessions.find((s) => s.id === targetId);
  if (
    !source ||
    !target ||
    source.repository !== target.repository ||
    Boolean(source.pinned) !== Boolean(target.pinned)
  ) {
    return sessions;
  }
  const repoPath = source.repository;
  const repoIndices: number[] = [];
  const repoSessions: Session[] = [];
  sessions.forEach((session, index) => {
    if (session.repository === repoPath) {
      repoIndices.push(index);
      repoSessions.push(session);
    }
  });
  const fromIdx = repoSessions.findIndex((s) => s.id === sourceId);
  if (fromIdx === -1) return sessions;
  const withoutSource = repoSessions.filter((s) => s.id !== sourceId);
  const targetIdx = withoutSource.findIndex((s) => s.id === targetId);
  if (targetIdx === -1) return sessions;
  const insertAt = position === "before" ? targetIdx : targetIdx + 1;
  withoutSource.splice(insertAt, 0, source);

  const unchanged = withoutSource.every(
    (item, idx) => item.id === repoSessions[idx]?.id,
  );
  if (unchanged) return sessions;

  const result = [...sessions];
  repoIndices.forEach((slot, idx) => {
    result[slot] = withoutSource[idx];
  });
  return result;
}

export function repositoryKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
