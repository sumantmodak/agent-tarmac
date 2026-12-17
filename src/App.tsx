import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  Copy,
  FolderPlus,
  GitBranch,
  Mail,
  MailOpen,
  PanelLeft,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import TerminalPane from "./TerminalPane";
import ResponseActions from "./ResponseActions";
import ReviewChanges, { useReviewCounts } from "./ReviewChanges";
import { reviewKey } from "./review";
import SessionSidebar from "./SessionSidebar";
import SessionTabs from "./SessionTabs";
import SessionHoverCard from "./SessionHoverCard";
import StatusBar from "./StatusBar";
import ResumeModal from "./ResumeModal";
import type { HoveredSessionTarget } from "./SessionHoverCard";
import type {
  AgentActivity,
  AgentKind,
  AppTheme,
  AttentionState,
  ContextTier,
  DiscoveredSession,
  ReasoningEffort,
  Repository,
  Session,
  SessionName,
  SessionStatus,
  UiFont,
} from "./types";
import {
  adjacentSession,
  agentLabel,
  AGENTS,
  clampSidebarWidth,
  DEFAULT_AGENT,
  DEFAULT_SIDEBAR_WIDTH,
  defaultSessionId,
  EMPTY_WORKSPACE,
  formatBytes,
  formatRelativeTime,
  isAgentKind,
  isUiFont,
  readWorkspace,
  reorderSessionInRepository,
  repositoryKey,
  sessionAgent,
  setSessionsUnread,
  shortSessionId,
  syncSessionNames,
  togglePinSession,
} from "./workspace";
import type { Workspace } from "./workspace";

const STORAGE_KEY = "agent-tarmac.workspace.v1";
const LEGACY_STORAGE_KEY = "agency-shell.workspace.v1";
const THEME_STORAGE_KEY = "agent-tarmac.theme";
const LEGACY_THEME_STORAGE_KEY = "agency-shell.theme";
const FONT_STORAGE_KEY = "agent-tarmac.font";
const AUTOHIDE_STORAGE_KEY = "agent-tarmac.sidebar-autohide";
const LEGACY_AUTOHIDE_STORAGE_KEY = "agency-shell.sidebar-autohide";
const SIDEBAR_WIDTH_STORAGE_KEY = "agent-tarmac.sidebar-width";
const desktop = isTauri();

function initialState() {
  let workspace = EMPTY_WORKSPACE;
  try {
    workspace = readWorkspace(
      localStorage.getItem(STORAGE_KEY) ??
        localStorage.getItem(LEGACY_STORAGE_KEY),
    );
  } catch {
    workspace = EMPTY_WORKSPACE;
  }
  const initialSessionId = defaultSessionId(workspace);
  const initialSession = initialSessionId
    ? workspace.sessions.find((s) => s.id === initialSessionId)
    : undefined;
  return {
    workspace: initialSession
      ? {
          ...workspace,
          selectedRepository: initialSession.repository,
          selectedSessionId: initialSession.id,
        }
      : workspace,
    defaultSessionId: initialSession?.id ?? null,
    activeSessions: initialSession
      ? { [initialSession.repository]: initialSession.id }
      : ({} as Record<string, string>),
  };
}

export default function App() {
  const [boot] = useState(initialState);
  const [workspace, setWorkspace] = useState<Workspace>(boot.workspace);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [launchMenu, setLaunchMenu] = useState<{
    repo: Repository;
    x: number;
    y: number;
  } | null>(null);
  const launchMenuRef = useRef<HTMLDivElement>(null);
  const [activeSessions, setActiveSessions] = useState<Record<string, string>>(
    boot.activeSessions,
  );
  // Resume only the single default session on startup; other saved sessions stay idle until clicked.
  const [startedSessionIds, setStartedSessionIds] = useState<Set<string>>(
    () => new Set(boot.defaultSessionId ? [boot.defaultSessionId] : []),
  );
  const [sessionStatuses, setSessionStatuses] = useState<
    Record<string, SessionStatus>
  >(() =>
    boot.defaultSessionId ? { [boot.defaultSessionId]: "starting" } : {},
  );
  const [restartTokens, setRestartTokens] = useState<Record<string, number>>(
    {},
  );
  const [unseenDoneIds, setUnseenDoneIds] = useState<Set<string>>(
    () => new Set(),
  );
  const prevActivityRef = useRef<Record<string, AgentActivity | undefined>>({});
  const [theme, setTheme] = useState<AppTheme>(() => {
    try {
      const saved =
        localStorage.getItem(THEME_STORAGE_KEY) ??
        localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch {}
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  });
  const [font, setFont] = useState<UiFont>(() => {
    try {
      const saved = localStorage.getItem(FONT_STORAGE_KEY);
      if (isUiFont(saved)) return saved;
    } catch {}
    return "mono";
  });
  const [sidebarAutoHide, setSidebarAutoHide] = useState<boolean>(() => {
    try {
      const saved =
        localStorage.getItem(AUTOHIDE_STORAGE_KEY) ??
        localStorage.getItem(LEGACY_AUTOHIDE_STORAGE_KEY);
      return saved === "true";
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
      if (saved > 0) return clampSidebarWidth(saved);
    } catch {}
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const [sidebarRevealed, setSidebarRevealed] = useState(false);
  const [hoveredSession, setHoveredSession] =
    useState<HoveredSessionTarget | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    session: Session;
    x: number;
    y: number;
  } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    session: Session;
    value: string;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuOrigin = useRef<HTMLElement | null>(null);
  const sidebarHideTimer = useRef<number | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const sidebarFocusInside = useRef(false);
  const sidebarResizing = useRef(false);
  const startedCountRef = useRef(startedSessionIds.size);
  const closing = useRef(false);
  startedCountRef.current = startedSessionIds.size;

  const repository = workspace.repositories.find(
    (r) => r.path === workspace.selectedRepository,
  );
  const sessions = workspace.sessions.filter(
    (s) => s.repository === repository?.path,
  );
  const activeSession =
    sessions.find((s) => s.id === activeSessions[repository?.path ?? ""]) ??
    sessions[0];
  const [reviewPanels, setReviewPanels] = useState<Record<string, boolean>>({});
  const [repositoryReviews, setRepositoryReviews] = useState<
    Record<string, boolean>
  >({});
  const [terminalFocus, setTerminalFocus] = useState({ id: "", token: 0 });
  const reviewCounts = useReviewCounts(
    workspace.repositories,
    workspace.sessions,
    desktop,
  );
  const repositoryReview =
    !!repository && (repositoryReviews[repository.path] || !activeSession);
  const activeReviewKey =
    repositoryReview && repository ? reviewKey(repository) : activeSession?.id;
  const activeReviewCount =
    repositoryReview && repository
      ? reviewCounts.repositories[repository.path]
      : activeSession
        ? reviewCounts.sessions[activeSession.id]
        : undefined;
  const toggleReview = useCallback(() => {
    if (!activeReviewKey) return;
    if (repository && repositoryReview && reviewPanels[activeReviewKey])
      setRepositoryReviews((previous) => ({
        ...previous,
        [repository.path]: false,
      }));
    setReviewPanels((previous) => ({
      ...previous,
      [activeReviewKey]: !previous[activeReviewKey],
    }));
  }, [activeReviewKey, repository, repositoryReview, reviewPanels]);
  const sessionQueryKey = workspace.sessions
    .map((session) => `${session.id}:${sessionAgent(session)}`)
    .join(",");
  const repoPaths = workspace.repositories.map((repo) => repo.path).join("\n");

  const effectiveStatuses = useMemo(() => {
    const result: Record<string, SessionStatus> = {};
    for (const session of workspace.sessions) {
      result[session.id] = startedSessionIds.has(session.id)
        ? (sessionStatuses[session.id] ?? "starting")
        : "idle";
    }
    return result;
  }, [workspace.sessions, startedSessionIds, sessionStatuses]);

  // Mark background sessions as unseen "done" when they finish a working/waiting turn.
  useEffect(() => {
    const prev = prevActivityRef.current;
    const nextPrev: Record<string, AgentActivity | undefined> = {};
    const newlyDone: string[] = [];
    const clearDone: string[] = [];

    for (const session of workspace.sessions) {
      const isLiveAgent =
        effectiveStatuses[session.id] === "running" &&
        sessionAgent(session) !== "terminal";
      const current = isLiveAgent ? session.activity : undefined;
      const previous = prev[session.id];
      if (
        isLiveAgent &&
        (previous === "working" || previous === "waiting") &&
        current === "ready" &&
        session.id !== activeSession?.id
      ) {
        newlyDone.push(session.id);
      }
      if (current === "working" || current === "waiting" || !isLiveAgent) {
        clearDone.push(session.id);
      }
      nextPrev[session.id] = current;
    }
    prevActivityRef.current = nextPrev;

    if (newlyDone.length || clearDone.length) {
      setUnseenDoneIds((previous) => {
        let changed = false;
        const next = new Set(previous);
        for (const id of clearDone) {
          if (next.delete(id)) changed = true;
        }
        for (const id of newlyDone) {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }
  }, [workspace.sessions, effectiveStatuses, activeSession?.id]);

  // Clear unseen "done" checkmark once the user views that session.
  useEffect(() => {
    const id = activeSession?.id;
    if (!id) return;
    setUnseenDoneIds((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  }, [activeSession?.id]);

  const attentionStates = useMemo(() => {
    const result: Record<string, AttentionState> = {};
    for (const session of workspace.sessions) {
      if (
        effectiveStatuses[session.id] !== "running" ||
        sessionAgent(session) === "terminal"
      ) {
        result[session.id] = null;
        continue;
      }
      if (session.activity === "waiting") {
        result[session.id] = "waiting";
      } else if (session.activity === "working") {
        result[session.id] = "working";
      } else if (unseenDoneIds.has(session.id)) {
        result[session.id] = "done";
      } else {
        result[session.id] = null;
      }
    }
    return result;
  }, [workspace.sessions, effectiveStatuses, unseenDoneIds]);

  const waitingCount = useMemo(
    () =>
      Object.values(attentionStates).filter((state) => state === "waiting")
        .length,
    [attentionStates],
  );
  const workingCount = useMemo(
    () =>
      Object.values(attentionStates).filter((state) => state === "working")
        .length,
    [attentionStates],
  );
  const doneCount = useMemo(
    () =>
      Object.values(attentionStates).filter((state) => state === "done").length,
    [attentionStates],
  );

  const handleTerminalStateChange = useCallback(
    (id: string, status: Exclude<SessionStatus, "idle">) => {
      setSessionStatuses((previous) =>
        previous[id] === status ? previous : { ...previous, [id]: status },
      );
    },
    [],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
    if (desktop) {
      void invoke("set_app_theme", { theme }).catch(() => {});
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.font = font;
    try {
      localStorage.setItem(FONT_STORAGE_KEY, font);
    } catch {}
  }, [font]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTOHIDE_STORAGE_KEY, String(sidebarAutoHide));
    } catch {}
    if (!sidebarAutoHide) {
      setSidebarRevealed(false);
    }
  }, [sidebarAutoHide]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {}
  }, [sidebarWidth]);

  useEffect(() => {
    const onWindowResize = () => {
      setSidebarWidth((current) =>
        clampSidebarWidth(current, window.innerWidth),
      );
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  const cancelSidebarHide = useCallback(() => {
    if (sidebarHideTimer.current !== null) {
      window.clearTimeout(sidebarHideTimer.current);
      sidebarHideTimer.current = null;
    }
  }, []);

  const revealSidebar = useCallback(() => {
    cancelSidebarHide();
    if (sidebarAutoHide) setSidebarRevealed(true);
  }, [cancelSidebarHide, sidebarAutoHide]);

  const scheduleSidebarHide = useCallback(() => {
    cancelSidebarHide();
    if (
      !sidebarAutoHide ||
      sidebarFocusInside.current ||
      sidebarResizing.current
    )
      return;
    sidebarHideTimer.current = window.setTimeout(() => {
      setSidebarRevealed(false);
      sidebarHideTimer.current = null;
    }, 200);
  }, [cancelSidebarHide, sidebarAutoHide]);

  const handleHoverSession = useCallback(
    (
      session: Session,
      repo: Repository,
      rect: DOMRect,
      placement: "right" | "bottom",
    ) => {
      if (hoverTimer.current !== null) {
        window.clearTimeout(hoverTimer.current);
      }
      const status = effectiveStatuses[session.id] ?? "idle";
      const attention = attentionStates[session.id] ?? null;
      hoverTimer.current = window.setTimeout(() => {
        setHoveredSession({
          session,
          repository: repo,
          status,
          attention,
          rect,
          placement,
        });
        hoverTimer.current = null;
      }, 150);
    },
    [effectiveStatuses, attentionStates],
  );

  const handleLeaveSession = useCallback(() => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    setHoveredSession(null);
  }, []);

  useEffect(() => {
    if (!launchMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!launchMenuRef.current?.contains(event.target as Node)) {
        setLaunchMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLaunchMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [launchMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const menu = contextMenuRef.current;
    if (menu) {
      menu.style.left = `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`;
      menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    }
    const onPointerDown = (event: MouseEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      if (
        document.activeElement === document.body &&
        contextMenuOrigin.current?.isConnected
      )
        contextMenuOrigin.current.focus();
    };
  }, [contextMenu]);

  const handleContextMenuSession = useCallback(
    (session: Session, x: number, y: number) => {
      if (!contextMenuRef.current?.contains(document.activeElement)) {
        contextMenuOrigin.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      }
      setHoveredSession(null);
      setContextMenu({ session, x, y });
    },
    [],
  );

  const commitRename = async (session: Session, rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed) {
      setError("Enter a session name.");
      return;
    }
    let persistedToWorkspaceYaml = false;
    if (desktop) {
      try {
        persistedToWorkspaceYaml = await invoke<boolean>("rename_session", {
          id: session.id,
          name: trimmed,
          agent: sessionAgent(session),
        });
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    setWorkspace((previous) => ({
      ...previous,
      sessions: previous.sessions.map((item) => {
        if (item.id !== session.id) return item;
        const next: Session = { ...item, name: trimmed };
        if (persistedToWorkspaceYaml) delete next.customName;
        else next.customName = trimmed;
        return next;
      }),
    }));
    setError("");
    setRenameTarget(null);
  };

  useEffect(() => {
    return () => {
      if (sidebarHideTimer.current !== null)
        window.clearTimeout(sidebarHideTimer.current);
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!desktop || !repoPaths) return;
    let disposed = false;
    const refreshBranches = async () => {
      const paths = repoPaths.split("\n").filter(Boolean);
      const updates = await Promise.all(
        paths.map(async (path) => {
          try {
            return await invoke<Repository>("open_repository", { path });
          } catch {
            return null;
          }
        }),
      );
      if (disposed) return;
      const byPath = new Map(
        updates
          .filter((repo): repo is Repository => !!repo)
          .map((repo) => [repositoryKey(repo.path), repo]),
      );
      if (!byPath.size) return;
      setWorkspace((previous) => {
        let changed = false;
        const repositories = previous.repositories.map((repo) => {
          const info = byPath.get(repositoryKey(repo.path));
          if (!info) return repo;
          const nextBranch = info.branch ?? repo.branch;
          const nextWorktree = info.worktree ?? repo.worktree;
          if (nextBranch === repo.branch && nextWorktree === repo.worktree)
            return repo;
          changed = true;
          return {
            ...repo,
            ...(nextBranch ? { branch: nextBranch } : {}),
            ...(nextWorktree ? { worktree: nextWorktree } : {}),
          };
        });
        return changed ? { ...previous, repositories } : previous;
      });
    };
    void refreshBranches();
    return () => {
      disposed = true;
    };
  }, [repoPaths]);

  useEffect(() => {
    if (!desktop || !sessionQueryKey) return;
    let disposed = false;
    let pending = false;
    const queries = sessionQueryKey.split(",").map((entry) => {
      const [id, agent] = entry.split(":");
      return { id, agent: isAgentKind(agent) ? agent : "agency" };
    });
    const sync = async () => {
      if (pending) return;
      pending = true;
      try {
        const names = await invoke<SessionName[]>("get_session_names", {
          sessions: queries,
        });
        if (!disposed)
          setWorkspace((previous) => syncSessionNames(previous, names));
      } catch {
        // A missing/unwritten metadata file must not interrupt a running terminal.
      } finally {
        pending = false;
      }
    };
    void sync();
    const interval = setInterval(() => void sync(), 1500);
    window.addEventListener("focus", sync);
    return () => {
      disposed = true;
      clearInterval(interval);
      window.removeEventListener("focus", sync);
    };
  }, [sessionQueryKey]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
    } catch {
      setError(
        "Workspace settings could not be saved. Check available disk space.",
      );
    }
  }, [workspace]);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const listener = getCurrentWindow().onCloseRequested(async (event) => {
      if (!startedCountRef.current) return;
      if (closing.current) {
        event.preventDefault();
        return;
      }
      closing.current = true;
      try {
        const approved = await confirm(
          "Close AgentTarmac and stop its running terminals? Your Copilot conversations are saved and will be available when you reopen the app.",
          { title: "Close AgentTarmac?", kind: "warning" },
        );
        if (!approved) event.preventDefault();
      } catch (e) {
        event.preventDefault();
        setError(String(e));
      } finally {
        closing.current = false;
      }
    });
    void listener.then((unlisten) => {
      if (disposed) unlisten();
    });
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten());
    };
  }, []);

  const startSession = useCallback((id: string) => {
    setStartedSessionIds((previous) => {
      if (previous.has(id)) return previous;
      const next = new Set(previous);
      next.add(id);
      return next;
    });
    setSessionStatuses((previous) =>
      previous[id] ? previous : { ...previous, [id]: "starting" },
    );
  }, []);

  const selectSession = useCallback(
    (session: Session) => {
      const markRead = document.hasFocus() && activeSession?.id !== session.id;
      setRepositoryReviews((previous) => ({
        ...previous,
        [session.repository]: false,
      }));
      setWorkspace((previous) => ({
        ...(markRead
          ? setSessionsUnread(previous, session.repository, false, session.id)
          : previous),
        selectedRepository: session.repository,
        selectedSessionId: session.id,
      }));
      setActiveSessions((previous) => ({
        ...previous,
        [session.repository]: session.id,
      }));
    },
    [activeSession?.id],
  );

  const selectAndResumeSession = useCallback(
    (session: Session) => {
      selectSession(session);
      startSession(session.id);
    },
    [selectSession, startSession],
  );

  const markRepositoryRead = useCallback((repo: Repository) => {
    setWorkspace((previous) => setSessionsUnread(previous, repo.path, false));
  }, []);

  const reviewSession = (session: Session) => {
    selectAndResumeSession(session);
    setReviewPanels((previous) => ({ ...previous, [session.id]: true }));
    if (sidebarAutoHide) setSidebarRevealed(false);
  };

  const reviewRepository = (repo: Repository) => {
    setWorkspace((previous) => ({
      ...previous,
      selectedRepository: repo.path,
      selectedSessionId:
        activeSessions[repo.path] ??
        workspace.sessions.find((session) => session.repository === repo.path)
          ?.id ??
        null,
    }));
    setRepositoryReviews((previous) => ({ ...previous, [repo.path]: true }));
    setReviewPanels((previous) => ({ ...previous, [reviewKey(repo)]: true }));
    if (sidebarAutoHide) setSidebarRevealed(false);
  };

  const jumpToAttention = useCallback(
    (target: "waiting" | "done") => {
      const matching = workspace.sessions.filter(
        (session) => attentionStates[session.id] === target,
      );
      if (!matching.length) return;
      const currentIdx = matching.findIndex(
        (session) => session.id === activeSession?.id,
      );
      const next = matching[(currentIdx + 1) % matching.length];
      if (next) selectAndResumeSession(next);
    },
    [
      workspace.sessions,
      attentionStates,
      activeSession?.id,
      selectAndResumeSession,
    ],
  );

  const addSession = useCallback(
    (
      repo: Repository,
      agent: AgentKind,
      conversationId?: string,
      prefill?: Partial<Session>,
    ) => {
      const now = new Date().toISOString();
      const session: Session = {
        id: conversationId ?? crypto.randomUUID(),
        repository: repo.path,
        agent,
        name:
          prefill?.name ||
          (conversationId
            ? `Resuming ${agentLabel(agent)}…`
            : `New ${agentLabel(agent)}`),
        ...(repo.branch ? { branch: repo.branch } : {}),
        ...(repo.worktree ? { worktree: repo.worktree } : {}),
        createdAt: now,
        updatedAt: now,
        ...prefill,
      };
      setRepositoryReviews((previous) => ({
        ...previous,
        [repo.path]: false,
      }));
      setWorkspace((previous) => ({
        ...previous,
        selectedRepository: repo.path,
        selectedSessionId: session.id,
        sessions: [...previous.sessions, session],
      }));
      setActiveSessions((previous) => ({
        ...previous,
        [repo.path]: session.id,
      }));
      startSession(session.id);
    },
    [startSession],
  );

  const existingSessionIdSet = useMemo(
    () => new Set(workspace.sessions.map((session) => session.id)),
    [workspace.sessions],
  );

  const handleResumeDiscovered = useCallback(
    (discovered: DiscoveredSession, chosenAgent: AgentKind) => {
      if (!repository) return;
      const existing = workspace.sessions.find(
        (session) => session.id === discovered.id,
      );
      if (existing) {
        selectAndResumeSession(existing);
      } else {
        addSession(repository, chosenAgent, discovered.id, {
          name: discovered.name,
          ...(discovered.lastPrompt
            ? { lastPrompt: discovered.lastPrompt }
            : {}),
          ...(discovered.model ? { model: discovered.model } : {}),
          ...(discovered.branch ? { branch: discovered.branch } : {}),
          ...(discovered.cwd ? { cwd: discovered.cwd } : {}),
          ...(discovered.worktree ? { worktree: discovered.worktree } : {}),
          ...(typeof discovered.sizeBytes === "number"
            ? { sizeBytes: discovered.sizeBytes }
            : {}),
          ...(typeof discovered.turnCount === "number"
            ? { turnCount: discovered.turnCount }
            : {}),
          ...(discovered.updatedAt ? { updatedAt: discovered.updatedAt } : {}),
        });
      }
      setError("");
      setResumeOpen(false);
    },
    [repository, workspace.sessions, selectAndResumeSession, addSession],
  );

  const knownModels = useMemo(() => {
    const models = new Set<string>();
    for (const s of workspace.sessions) {
      if (s.model && s.model.toLowerCase() !== "none") models.add(s.model);
      if (s.preferredModel) models.add(s.preferredModel);
    }
    return [...models];
  }, [workspace.sessions]);

  const sendLiveSlashCommand = useCallback(async (id: string, cmd: string) => {
    try {
      await invoke("write_session", { id, data: cmd });
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      await invoke("write_session", { id, data: "\r" });
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const handleSelectModel = useCallback(
    (session: Session, model: string) => {
      setWorkspace((previous) => ({
        ...previous,
        sessions: previous.sessions.map((item) =>
          item.id === session.id
            ? { ...item, preferredModel: model, model }
            : item,
        ),
      }));
      if (desktop && effectiveStatuses[session.id] === "running") {
        void sendLiveSlashCommand(session.id, `/model ${model}`);
      }
    },
    [effectiveStatuses, sendLiveSlashCommand],
  );

  const handleSelectEffort = useCallback(
    (session: Session, effort: ReasoningEffort) => {
      const agent = sessionAgent(session);
      setWorkspace((previous) => ({
        ...previous,
        sessions: previous.sessions.map((item) =>
          item.id === session.id
            ? { ...item, preferredEffort: effort, reasoningEffort: effort }
            : item,
        ),
      }));
      if (!desktop || effectiveStatuses[session.id] !== "running") return;
      if (agent === "claude") {
        void sendLiveSlashCommand(session.id, `/effort ${effort}`);
      } else if (agent === "copilot" || agent === "agency") {
        setRestartTokens((previous) => ({
          ...previous,
          [session.id]: (previous[session.id] ?? 0) + 1,
        }));
      }
    },
    [effectiveStatuses, sendLiveSlashCommand],
  );

  const handleSelectContextTier = useCallback(
    (session: Session, tier: ContextTier) => {
      setWorkspace((previous) => ({
        ...previous,
        sessions: previous.sessions.map((item) =>
          item.id === session.id ? { ...item, preferredContext: tier } : item,
        ),
      }));
      if (desktop && effectiveStatuses[session.id] === "running") {
        setRestartTokens((previous) => ({
          ...previous,
          [session.id]: (previous[session.id] ?? 0) + 1,
        }));
      }
    },
    [effectiveStatuses],
  );

  const handleReattachSession = useCallback((session: Session) => {
    setRestartTokens((previous) => ({
      ...previous,
      [session.id]: (previous[session.id] ?? 0) + 1,
    }));
  }, []);

  const handleOpenLiveModelPicker = useCallback(
    (session: Session) => {
      if (desktop && effectiveStatuses[session.id] === "running") {
        void sendLiveSlashCommand(session.id, "/model");
      }
    },
    [effectiveStatuses, sendLiveSlashCommand],
  );

  const handleCompactContext = useCallback(
    (session: Session) => {
      if (desktop && effectiveStatuses[session.id] === "running") {
        void sendLiveSlashCommand(session.id, "/compact");
      }
    },
    [effectiveStatuses, sendLiveSlashCommand],
  );

  const handleResumeManual = useCallback(
    (id: string, agent: AgentKind) => {
      if (!repository) return;
      const existing = workspace.sessions.find((session) => session.id === id);
      if (existing) {
        selectAndResumeSession(existing);
      } else {
        addSession(repository, agent, id);
      }
      setError("");
      setResumeOpen(false);
    },
    [repository, workspace.sessions, selectAndResumeSession, addSession],
  );

  const openNewSessionMenu = useCallback((repo: Repository, rect: DOMRect) => {
    setHoveredSession(null);
    setContextMenu(null);
    setLaunchMenu({
      repo,
      x: Math.min(rect.left, window.innerWidth - 236),
      y: Math.min(rect.bottom + 6, window.innerHeight - 236),
    });
  }, []);

  const addRepository = async () => {
    setAdding(true);
    setError("");
    try {
      const path = await open({
        directory: true,
        multiple: false,
        title: "Choose a local Git repository",
      });
      if (typeof path !== "string") return;
      const repo = await invoke<Repository>("open_repository", { path });
      const existing = workspace.repositories.find(
        (r) => repositoryKey(r.path) === repositoryKey(repo.path),
      );
      if (existing) {
        setWorkspace((previous) => ({
          ...previous,
          selectedRepository: existing.path,
        }));
        return;
      }
      setWorkspace((previous) => ({
        ...previous,
        repositories: [...previous.repositories, repo],
        selectedRepository: repo.path,
      }));
      addSession(repo, DEFAULT_AGENT);
    } catch (e) {
      setError(String(e));
    } finally {
      setAdding(false);
    }
  };

  const pauseSession = async (session: Session) => {
    try {
      if (!startedSessionIds.has(session.id)) return;
      if (desktop) {
        await invoke("close_session", { id: session.id });
      }
      setStartedSessionIds((previous) => {
        if (!previous.has(session.id)) return previous;
        const next = new Set(previous);
        next.delete(session.id);
        return next;
      });
      setSessionStatuses((previous) => {
        if (!(session.id in previous)) return previous;
        const next = { ...previous };
        delete next[session.id];
        return next;
      });
      setUnseenDoneIds((previous) => {
        if (!previous.has(session.id)) return previous;
        const next = new Set(previous);
        next.delete(session.id);
        return next;
      });
      delete prevActivityRef.current[session.id];
    } catch (e) {
      setError(String(e));
    }
  };

  const closeSession = async (session: Session) => {
    try {
      const isStarted = startedSessionIds.has(session.id);
      if (
        !(await confirm(
          isStarted
            ? `Close "${session.name}"? Its running command will stop. The Copilot conversation stays saved and can be reopened using its session ID: ${session.id}`
            : `Remove "${session.name}" from this workspace? The Copilot conversation stays saved and can be reopened using its session ID: ${session.id}`,
          { title: "Close terminal session?", kind: "warning" },
        ))
      )
        return;
      if (isStarted) {
        await invoke("close_session", { id: session.id });
      }
      setStartedSessionIds((previous) => {
        if (!previous.has(session.id)) return previous;
        const next = new Set(previous);
        next.delete(session.id);
        return next;
      });
      setSessionStatuses((previous) => {
        if (!(session.id in previous)) return previous;
        const next = { ...previous };
        delete next[session.id];
        return next;
      });
      setWorkspace((previous) => {
        const remaining = previous.sessions.filter((s) => s.id !== session.id);
        const nextForRepo = remaining.find(
          (s) => s.repository === session.repository,
        );
        return {
          ...previous,
          sessions: remaining,
          selectedSessionId:
            previous.selectedSessionId === session.id
              ? (nextForRepo?.id ?? remaining[0]?.id ?? null)
              : previous.selectedSessionId,
        };
      });
      setActiveSessions((previous) => {
        if (previous[session.repository] !== session.id) return previous;
        const next = { ...previous };
        delete next[session.repository];
        return next;
      });
    } catch (e) {
      setError(String(e));
    }
  };

  const removeRepository = async (repo: Repository) => {
    try {
      if (
        !(await confirm(
          `Remove "${repo.name}" from the workspace and stop its terminals? Files on disk will not be deleted.`,
          { title: "Remove repository?", kind: "warning" },
        ))
      )
        return;
      const repoSessions = workspace.sessions.filter(
        (s) => s.repository === repo.path,
      );
      await Promise.all(
        repoSessions
          .filter((s) => startedSessionIds.has(s.id))
          .map((s) => invoke("close_session", { id: s.id })),
      );
      const removedIds = new Set(repoSessions.map((s) => s.id));
      setStartedSessionIds((previous) => {
        const next = new Set(previous);
        for (const id of removedIds) next.delete(id);
        return next;
      });
      setSessionStatuses((previous) => {
        const next = { ...previous };
        for (const id of removedIds) delete next[id];
        return next;
      });
      setWorkspace((previous) => {
        const repositories = previous.repositories.filter(
          (r) => r.path !== repo.path,
        );
        const remaining = previous.sessions.filter(
          (s) => s.repository !== repo.path,
        );
        const selectedRepository =
          previous.selectedRepository === repo.path
            ? (repositories[0]?.path ?? null)
            : previous.selectedRepository;
        const selectedSessionId =
          previous.selectedSessionId &&
          removedIds.has(previous.selectedSessionId)
            ? (remaining.find((s) => s.repository === selectedRepository)?.id ??
              remaining[0]?.id ??
              null)
            : previous.selectedSessionId;
        return {
          repositories,
          sessions: remaining,
          selectedRepository,
          selectedSessionId,
        };
      });
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.isComposing &&
        event.key.toLowerCase() === "d" &&
        activeReviewKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleReview();
        return;
      }
      if (
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        event.key === "Tab"
      ) {
        const next = adjacentSession(
          sessions,
          activeSession?.id,
          event.shiftKey ? -1 : 1,
        );
        if (next) {
          event.preventDefault();
          event.stopPropagation();
          setHoveredSession(null);
          setContextMenu(null);
          setLaunchMenu(null);
          selectSession(next);
        }
        return;
      }
      if (event.ctrlKey && event.shiftKey) {
        const key = event.key.toLowerCase();
        if (key === "t" && repository && desktop) {
          event.preventDefault();
          addSession(repository, DEFAULT_AGENT);
        } else if (key === "r" && repository && desktop) {
          event.preventDefault();
          setResumeOpen(true);
        } else if (key === "b") {
          event.preventDefault();
          setSidebarAutoHide((previous) => !previous);
        }
      }
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [
    repository,
    addSession,
    sessions,
    activeSession?.id,
    activeReviewKey,
    toggleReview,
    selectSession,
  ]);

  const activeSessionStarted = activeSession
    ? startedSessionIds.has(activeSession.id)
    : false;
  const activeRelativeTime = activeSession
    ? formatRelativeTime(activeSession.updatedAt ?? activeSession.createdAt)
    : null;
  const activeSize = activeSession
    ? formatBytes(activeSession.sizeBytes)
    : null;
  const activeBranch = activeSession?.branch ?? repository?.branch;
  const liveCount = Object.values(effectiveStatuses).filter(
    (status) => status === "running" || status === "starting",
  ).length;
  const idleCount = Object.values(effectiveStatuses).filter(
    (status) => status === "idle",
  ).length;

  return (
    <div className="app">
      {!desktop && (
        <div className="preview-banner">
          Browser preview only. Launch the desktop app with{" "}
          <code>npm run tauri dev</code> to use interactive terminals.
        </div>
      )}
      {error && (
        <div className="global-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="icon-button"
            title="Dismiss error"
            onClick={() => setError("")}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="workspace">
        {sidebarAutoHide && !sidebarRevealed && (
          <div
            className="sidebar-edge-trigger"
            aria-hidden="true"
            onMouseEnter={revealSidebar}
          />
        )}
        <SessionSidebar
          repositories={workspace.repositories}
          sessions={workspace.sessions}
          unreadOnly={unreadOnly}
          onChangeUnreadOnly={setUnreadOnly}
          onMarkRepositoryRead={markRepositoryRead}
          statuses={effectiveStatuses}
          attentions={attentionStates}
          waitingCount={waitingCount}
          workingCount={workingCount}
          doneCount={doneCount}
          onJumpToAttention={jumpToAttention}
          activeId={activeSession?.id}
          selectedRepository={repository?.path}
          disabled={!desktop}
          adding={adding}
          theme={theme}
          font={font}
          width={sidebarWidth}
          autoHide={sidebarAutoHide}
          revealed={sidebarRevealed}
          onToggleTheme={() =>
            setTheme((previous) => (previous === "dark" ? "light" : "dark"))
          }
          onChangeFont={setFont}
          onResizeWidth={setSidebarWidth}
          onResizingChange={(active) => {
            sidebarResizing.current = active;
            if (active) cancelSidebarHide();
          }}
          onToggleAutoHide={() => setSidebarAutoHide((previous) => !previous)}
          onAddRepository={() => void addRepository()}
          defaultAgent={DEFAULT_AGENT}
          onOpenNewSessionMenu={openNewSessionMenu}
          onCloseSession={(session) => void closeSession(session)}
          onResumeSession={() => setResumeOpen(true)}
          onSelectRepository={(repo) => {
            const repoSessionId =
              workspace.sessions.find(
                (session) =>
                  session.repository === repo.path &&
                  session.id === activeSessions[repo.path],
              )?.id ??
              workspace.sessions.find((s) => s.repository === repo.path)?.id ??
              null;
            const markRead =
              document.hasFocus() && activeSession?.id !== repoSessionId;
            setWorkspace((previous) => ({
              ...(markRead && repoSessionId
                ? setSessionsUnread(previous, repo.path, false, repoSessionId)
                : previous),
              selectedRepository: repo.path,
              selectedSessionId: repoSessionId,
            }));
          }}
          onSelectSession={(session) => {
            selectAndResumeSession(session);
            if (sidebarAutoHide) setSidebarRevealed(false);
          }}
          reviewCounts={reviewCounts}
          onReviewSession={reviewSession}
          onReviewRepository={reviewRepository}
          onReorderSession={(sourceId, targetId, position) => {
            setWorkspace((previous) => {
              const sessions = reorderSessionInRepository(
                previous.sessions,
                sourceId,
                targetId,
                position,
              );
              return sessions === previous.sessions
                ? previous
                : { ...previous, sessions };
            });
          }}
          onRemoveRepository={(repo) => void removeRepository(repo)}
          onHoverSession={handleHoverSession}
          onLeaveSession={handleLeaveSession}
          onContextMenuSession={handleContextMenuSession}
          onSidebarMouseEnter={revealSidebar}
          onSidebarMouseLeave={scheduleSidebarHide}
          onSidebarFocusCapture={() => {
            sidebarFocusInside.current = true;
            revealSidebar();
          }}
          onSidebarBlurCapture={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              sidebarFocusInside.current = false;
              scheduleSidebarHide();
            }
          }}
        />
        {repository && desktop ? (
          <main className="terminal-workspace">
            <SessionTabs
              repository={repository}
              sessions={sessions}
              unreadOnly={unreadOnly}
              onChangeUnreadOnly={setUnreadOnly}
              onMarkRepositoryRead={markRepositoryRead}
              activeId={activeSession?.id}
              statuses={effectiveStatuses}
              attentions={attentionStates}
              sidebarAutoHide={sidebarAutoHide}
              onRevealSidebar={revealSidebar}
              onSelectSession={selectAndResumeSession}
              onOpenNewSessionMenu={openNewSessionMenu}
              onResumeSession={() => setResumeOpen(true)}
              onCloseSession={(session) => void closeSession(session)}
              reviewCounts={reviewCounts}
              onReviewSession={reviewSession}
              onHoverSession={handleHoverSession}
              onLeaveSession={handleLeaveSession}
              onContextMenuSession={handleContextMenuSession}
            />
            <div className="session-action-strip">
              {activeSession && (
                <ResponseActions
                  key={`${activeSession.id}:${sessionAgent(activeSession)}`}
                  session={activeSession}
                  onError={setError}
                />
              )}
              <button
                type="button"
                className={`review-toggle ${activeReviewKey && reviewPanels[activeReviewKey] ? "active" : ""}`}
                aria-pressed={
                  !!activeReviewKey && !!reviewPanels[activeReviewKey]
                }
                aria-keyshortcuts="Control+Shift+D"
                title={`${
                  repositoryReview || activeReviewCount?.isRepository
                    ? "Review repository changes shared by sessions using this checkout"
                    : "Review this session's worktree changes"
                } (Ctrl+Shift+D)`}
                onClick={toggleReview}
              >
                <span>
                  Review changes
                  {activeReviewCount?.count !== undefined
                    ? ` (${activeReviewCount.count})`
                    : ""}
                </span>
                <kbd>Ctrl+Shift+D</kbd>
              </button>
            </div>
            <div className="session-workarea">
              <div className="terminal-body">
                {workspace.sessions
                  .filter((session) => startedSessionIds.has(session.id))
                  .map((session) => (
                    <TerminalPane
                      key={session.id}
                      session={session}
                      visible={session.id === activeSession?.id}
                      theme={theme}
                      restartToken={restartTokens[session.id] ?? 0}
                      focusToken={
                        terminalFocus.id === session.id
                          ? terminalFocus.token
                          : 0
                      }
                      onStateChange={handleTerminalStateChange}
                    />
                  ))}
                {activeSession && !activeSessionStarted && (
                  <div className="dormant-session">
                    <span className="dormant-eyebrow">Saved session</span>
                    <h2>{activeSession.name}</h2>
                    <div className="dormant-meta">
                      <span
                        className={`agent-badge ${sessionAgent(activeSession)}`}
                      >
                        {agentLabel(sessionAgent(activeSession))}
                      </span>
                      <span>{repository.name}</span>
                      {activeBranch && (
                        <span className="dormant-meta-chip">
                          <GitBranch size={12} />
                          {activeBranch}
                        </span>
                      )}
                      {activeSession.model && (
                        <code>{activeSession.model}</code>
                      )}
                      {activeSize && <span>{activeSize}</span>}
                      <code title={activeSession.id}>
                        {shortSessionId(activeSession.id)}
                      </code>
                      {activeRelativeTime && <span>{activeRelativeTime}</span>}
                    </div>
                    <p>
                      This session is paused to save memory. Resume it anytime
                      to pick up where you left off.
                    </p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => startSession(activeSession.id)}
                    >
                      <Play size={14} /> Resume session
                    </button>
                  </div>
                )}
                {!sessions.length && (
                  <div className="empty-terminals">
                    <h2>No sessions in {repository.name}</h2>
                    <p>
                      Click <strong>+</strong> beside {repository.name} or
                      launch an agent below.
                    </p>
                    <div className="empty-agent-actions">
                      {AGENTS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={
                            item.id === DEFAULT_AGENT
                              ? "primary-button"
                              : "secondary-button"
                          }
                          onClick={() => addSession(repository, item.id)}
                        >
                          <Plus size={14} /> {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {workspace.sessions
                .filter((session) => session.id in reviewPanels)
                .map((session) => (
                  <ReviewChanges
                    key={`${session.id}:${sessionAgent(session)}`}
                    session={session}
                    onFocusCli={() => {
                      selectAndResumeSession(session);
                      setTerminalFocus((previous) => ({
                        id: session.id,
                        token: previous.token + 1,
                      }));
                    }}
                    visible={
                      !repositoryReview &&
                      session.id === activeSession?.id &&
                      !!reviewPanels[session.id]
                    }
                    onClose={() =>
                      setReviewPanels((previous) => ({
                        ...previous,
                        [session.id]: false,
                      }))
                    }
                  />
                ))}
              {workspace.repositories
                .filter((repo) => reviewKey(repo) in reviewPanels)
                .map((repo) => (
                  <ReviewChanges
                    key={reviewKey(repo)}
                    repository={repo}
                    visible={
                      repositoryReview &&
                      repo.path === repository.path &&
                      !!reviewPanels[reviewKey(repo)]
                    }
                    onClose={() => {
                      setReviewPanels((previous) => ({
                        ...previous,
                        [reviewKey(repo)]: false,
                      }));
                      setRepositoryReviews((previous) => ({
                        ...previous,
                        [repo.path]: false,
                      }));
                    }}
                  />
                ))}
            </div>
          </main>
        ) : (
          <main className="welcome">
            {sidebarAutoHide && (
              <button
                type="button"
                className="icon-button welcome-sidebar-button"
                title="Show sidebar (Ctrl+Shift+B to pin)"
                aria-label="Show sidebar"
                onClick={revealSidebar}
              >
                <PanelLeft size={16} />
              </button>
            )}
            <h1>Open a repository</h1>
            <p>Choose a local Git repository to start working.</p>
            <button
              type="button"
              className="primary-button"
              disabled={!desktop || adding}
              onClick={() => void addRepository()}
            >
              <FolderPlus size={17} />
              Open repository
            </button>
          </main>
        )}
      </div>
      <StatusBar
        desktop={desktop}
        liveCount={liveCount}
        idleCount={idleCount}
        waitingCount={waitingCount}
        workingCount={workingCount}
        doneCount={doneCount}
        onJumpToAttention={jumpToAttention}
        activeSession={activeSession}
        knownModels={knownModels}
        activeBranch={activeBranch}
        activeStatus={
          activeSession ? effectiveStatuses[activeSession.id] : undefined
        }
        onSelectModel={handleSelectModel}
        onSelectEffort={handleSelectEffort}
        onSelectContextTier={handleSelectContextTier}
        onCompactContext={handleCompactContext}
        onOpenLiveModelPicker={handleOpenLiveModelPicker}
        onReattachSession={handleReattachSession}
      />
      {hoveredSession && !contextMenu && !launchMenu && (
        <SessionHoverCard target={hoveredSession} />
      )}
      {launchMenu && (
        <div
          ref={launchMenuRef}
          className="agent-launch-menu"
          role="menu"
          aria-label={`Launch agent in ${launchMenu.repo.name}`}
          style={{
            left: `${launchMenu.x}px`,
            top: `${launchMenu.y}px`,
          }}
        >
          <div className="agent-launch-heading">
            New session in {launchMenu.repo.name}
          </div>
          {AGENTS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="agent-launch-item"
              onClick={() => {
                const targetRepo = launchMenu.repo;
                setLaunchMenu(null);
                addSession(targetRepo, item.id);
                if (sidebarAutoHide) setSidebarRevealed(false);
              }}
            >
              <span className={`agent-dot ${item.id}`} aria-hidden="true" />
              <span className="agent-launch-text">
                <span className="agent-launch-label">{item.label}</span>
                <span className="agent-launch-cmd">{item.commandHint}</span>
              </span>
              {item.id === DEFAULT_AGENT && (
                <Check size={13} className="agent-launch-default" />
              )}
            </button>
          ))}
        </div>
      )}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="context-menu"
          role="menu"
          aria-label={`Actions for ${contextMenu.session.name}`}
          onKeyDown={(event) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
              return;
            event.preventDefault();
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="menuitem"]',
              ),
            ];
            const index = items.findIndex(
              (item) => item === document.activeElement,
            );
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : (index +
                      (event.key === "ArrowUp" ? -1 : 1) +
                      items.length) %
                    items.length;
            items[next]?.focus();
          }}
          style={{
            left: `${Math.min(contextMenu.x, window.innerWidth - 204)}px`,
            top: `${Math.min(contextMenu.y, window.innerHeight - 245)}px`,
          }}
        >
          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const target = contextMenu.session;
              setContextMenu(null);
              setWorkspace((previous) => {
                const current = previous.sessions.find(
                  (session) =>
                    session.id === target.id &&
                    session.repository === target.repository,
                );
                return current
                  ? setSessionsUnread(
                      previous,
                      current.repository,
                      !current.unread,
                      current.id,
                    )
                  : previous;
              });
            }}
          >
            {contextMenu.session.unread ? (
              <MailOpen size={13} />
            ) : (
              <Mail size={13} />
            )}
            {contextMenu.session.unread ? "Mark as read" : "Mark as unread"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const target = contextMenu.session;
              setContextMenu(null);
              setRenameTarget({ session: target, value: target.name });
            }}
          >
            <Pencil size={13} /> Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const id = contextMenu.session.id;
              setContextMenu(null);
              setWorkspace((previous) => ({
                ...previous,
                sessions: togglePinSession(previous.sessions, id),
              }));
            }}
          >
            {contextMenu.session.pinned ? (
              <>
                <PinOff size={13} /> Unpin session
              </>
            ) : (
              <>
                <Pin size={13} /> Pin session
              </>
            )}
          </button>
          {(effectiveStatuses[contextMenu.session.id] ?? "idle") === "idle" && (
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                const target = contextMenu.session;
                setContextMenu(null);
                selectAndResumeSession(target);
              }}
            >
              <Play size={13} /> Resume session
            </button>
          )}
          {(effectiveStatuses[contextMenu.session.id] ?? "idle") !== "idle" && (
            <>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                title="Stop terminal process to free RAM while keeping this session in the list"
                onClick={() => {
                  const target = contextMenu.session;
                  setContextMenu(null);
                  void pauseSession(target);
                }}
              >
                <Pause size={13} /> Pause session
              </button>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.session;
                  setContextMenu(null);
                  selectAndResumeSession(target);
                  handleReattachSession(target);
                }}
              >
                <RotateCw size={13} /> Restart session
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const id = contextMenu.session.id;
              setContextMenu(null);
              void navigator.clipboard?.writeText(id).catch(() => {});
            }}
          >
            <Copy size={13} /> Copy session ID
          </button>
          <div className="context-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="context-menu-item danger"
            onClick={() => {
              const target = contextMenu.session;
              setContextMenu(null);
              void closeSession(target);
            }}
          >
            <X size={13} /> Close session
          </button>
        </div>
      )}
      {renameTarget && (
        <div
          className="modal-backdrop"
          onKeyDown={(event) => {
            if (event.key === "Escape") setRenameTarget(null);
          }}
        >
          <form
            className="session-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-title"
            onSubmit={(event) => {
              event.preventDefault();
              void commitRename(renameTarget.session, renameTarget.value);
            }}
          >
            <h2 id="rename-title">Rename session</h2>
            <p>
              Updates the session title in AgentTarmac and in Copilot&apos;s
              saved workspace metadata.
            </p>
            <label htmlFor="rename-input">Session name</label>
            <input
              id="rename-input"
              autoFocus
              value={renameTarget.value}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) =>
                setRenameTarget((previous) =>
                  previous
                    ? { ...previous, value: event.target.value }
                    : previous,
                )
              }
              placeholder="e.g. Fix auth retries"
            />
            <div className="session-actions">
              <button
                type="button"
                className="text-button"
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </button>
              <button
                className="primary-button"
                disabled={!renameTarget.value.trim()}
              >
                <Pencil size={13} /> Save name
              </button>
            </div>
          </form>
        </div>
      )}
      {resumeOpen && repository && (
        <ResumeModal
          repository={repository}
          existingSessionIds={existingSessionIdSet}
          onClose={() => setResumeOpen(false)}
          onResumeDiscovered={handleResumeDiscovered}
          onResumeManual={handleResumeManual}
          onError={setError}
        />
      )}
    </div>
  );
}
