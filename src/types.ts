export interface Repository {
  path: string;
  name: string;
  branch?: string;
  worktree?: string;
}

export interface FileChange {
  path: string;
  originalPath: string | null;
  index: string;
  worktree: string;
}

export interface GitStatus {
  branch: string;
  files: FileChange[];
}

export interface GitCommit {
  id: string;
  author: string;
  date: string;
  subject: string;
}

export type SessionStatus = "idle" | "starting" | "running" | "exited";

export type AgentActivity = "working" | "waiting" | "ready";

export type AttentionState = "working" | "waiting" | "done" | null;

export type AgentKind = "agency" | "copilot" | "claude" | "terminal";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type ContextTier = "default" | "long_context";

export type UiFont = "mona" | "segoe" | "bahnschrift" | "sitka" | "mono";

export interface Session {
  id: string;
  repository: string;
  name: string;
  agent?: AgentKind;
  pinned?: boolean;
  unread?: boolean;
  preferredModel?: string;
  preferredEffort?: ReasoningEffort;
  preferredContext?: ContextTier;
  customName?: string;
  branch?: string;
  cwd?: string;
  worktree?: string;
  model?: string;
  reasoningEffort?: string;
  sizeBytes?: number;
  turnCount?: number;
  lastPrompt?: string;
  inputTokens?: number;
  outputTokens?: number;
  contextTokens?: number;
  maxContextTokens?: number;
  aiCredits?: number;
  premiumRequests?: number;
  activity?: AgentActivity;
  activityDetail?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SessionName {
  id: string;
  name: string;
  userNamed?: boolean | null;
  branch?: string | null;
  cwd?: string | null;
  worktree?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  sizeBytes?: number | null;
  turnCount?: number | null;
  lastPrompt?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  contextTokens?: number | null;
  maxContextTokens?: number | null;
  aiCredits?: number | null;
  premiumRequests?: number | null;
  activity?: AgentActivity | null;
  activityDetail?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface DiscoveredSession {
  id: string;
  agent: AgentKind;
  name: string;
  lastPrompt?: string | null;
  model?: string | null;
  branch?: string | null;
  cwd?: string | null;
  worktree?: string | null;
  sizeBytes?: number | null;
  turnCount?: number | null;
  updatedAt?: string | null;
  matchesRepository: boolean;
}

export interface SystemStats {
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  memoryPercent: number | null;
  uptimeSecs: number | null;
}

export type AppTheme = "light" | "dark";

export type TerminalEvent =
  | { event: "output"; data: number[] }
  | { event: "exit"; code: number | null }
  | { event: "error"; message: string };
