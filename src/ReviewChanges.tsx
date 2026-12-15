import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Copy, RefreshCw, X } from "lucide-react";
import type { Repository, Session } from "./types";
import { agentLabel, sessionAgent } from "./workspace";
import {
  isReviewDraft,
  readCodeSelection,
  reviewTarget,
  reviewStorageKey,
  selectedCode,
  selectionLabel,
} from "./review";
import type {
  CodeSelection,
  ReviewDraft,
  ReviewFile,
  ReviewSnapshot,
  ReviewSubject,
  ReviewCounts,
  ReviewCount,
} from "./review";

type Props = {
  visible: boolean;
  onClose: () => void;
} & (
  | { session: Session; repository?: never; onFocusCli: () => void }
  | { repository: Repository; session?: never; onFocusCli?: never }
);

interface SavedReview {
  drafts: Record<string, ReviewDraft>;
  activeDraft: string | null;
  width: number | null;
  filter: string;
  collapsed: string[];
}

interface CopyState {
  status: "checking" | "copying" | "copied" | "failed" | "cancelled";
  message: string;
  context?: string;
}

const comparisons = [
  { id: "staged", label: "Staged", baseline: "HEAD → index" },
  { id: "unstaged", label: "Unstaged", baseline: "Index → working tree" },
  { id: "untracked", label: "Untracked", baseline: "New files" },
  { id: "conflict", label: "Conflicts", baseline: "Unmerged files" },
];

function readSaved(subject: ReviewSubject): SavedReview & { error: string } {
  try {
    const raw = localStorage.getItem(reviewStorageKey(subject));
    if (raw) {
      const saved = JSON.parse(raw);
      if (
        saved.repository !==
          ("id" in subject ? subject.repository : subject.path) ||
        typeof saved.filter !== "string" ||
        !Array.isArray(saved.collapsed) ||
        !saved.collapsed.every((v: unknown) => typeof v === "string") ||
        !saved.drafts ||
        typeof saved.drafts !== "object" ||
        Array.isArray(saved.drafts) ||
        !Object.entries(saved.drafts).every(
          ([id, draft]) => isReviewDraft(draft) && draft.file.id === id,
        ) ||
        (saved.activeDraft != null &&
          (typeof saved.activeDraft !== "string" ||
            !Object.hasOwn(saved.drafts, saved.activeDraft))) ||
        (saved.width != null &&
          (typeof saved.width !== "number" ||
            !Number.isFinite(saved.width) ||
            saved.width <= 0))
      )
        throw new Error(
          "Stored review state is invalid or belongs to another repository.",
        );
      return {
        ...saved,
        width: saved.width ?? null,
        activeDraft:
          saved.activeDraft === undefined
            ? (Object.keys(saved.drafts)[0] ?? null)
            : saved.activeDraft,
        error: "",
      };
    }
  } catch (e) {
    return {
      drafts: {},
      activeDraft: null,
      width: null,
      filter: "all",
      collapsed: [],
      error: `Could not restore review drafts: ${String(e)}`,
    };
  }
  return {
    drafts: {},
    activeDraft: null,
    width: null,
    filter: "all",
    collapsed: [],
    error: "",
  };
}

export function useReviewCounts(
  repositories: Repository[],
  sessions: Session[],
  enabled: boolean,
) {
  const [counts, setCounts] = useState<ReviewCounts>({
    repositories: {},
    sessions: {},
  });
  const targets = JSON.stringify(
    [...repositories, ...sessions].map(reviewTarget),
  );
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const result: ReviewCounts = { repositories: {}, sessions: {} };
      const batch = JSON.parse(targets) as ReturnType<typeof reviewTarget>[];
      try {
        const counts = await invoke<ReviewCount[]>("review_change_counts", {
          targets: batch,
        });
        if (counts.length !== batch.length)
          throw new Error(
            "Review count response does not match the requested scopes.",
          );
        batch.forEach((target, index) => {
          const bucket =
            target.scope === "session" ? result.sessions : result.repositories;
          const key =
            target.scope === "session" ? target.id : target.repository;
          bucket[key] = counts[index];
        });
      } catch (e) {
        for (const target of batch) {
          const bucket =
            target.scope === "session" ? result.sessions : result.repositories;
          const key =
            target.scope === "session" ? target.id : target.repository;
          bucket[key] = { error: String(e) };
        }
      } finally {
        pending = false;
      }
      if (!disposed) setCounts(result);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [targets, enabled]);
  return counts;
}

export default function ReviewChanges({
  session,
  repository,
  visible,
  onClose,
  onFocusCli,
}: Props) {
  const subject = session ?? repository;
  const repositoryPath = session ? session.repository : repository.path;
  const storage = reviewStorageKey(subject);
  const [saved] = useState(() => readSaved(subject));
  const [drafts, setDrafts] = useState(saved.drafts);
  const [activeDraftId, setActiveDraftId] = useState(saved.activeDraft);
  const [composerState, setComposerState] = useState<
    "idle" | "open" | "hidden"
  >("idle");
  const [width, setWidth] = useState(saved.width);
  const [persistedWidth, setPersistedWidth] = useState(saved.width);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [resizing, setResizing] = useState(false);
  const [filter, setFilter] = useState(saved.filter);
  const [collapsed, setCollapsed] = useState(() => new Set(saved.collapsed));
  const [storageError, setStorageError] = useState("");
  const [snapshot, setSnapshot] = useState<ReviewSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [copies, setCopies] = useState<Record<string, CopyState>>({});
  const requests = useRef(new Map<string, number>());
  const generation = useRef(0);
  const alive = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const finishResize = useRef<(() => void) | null>(null);
  const finishSelection = useRef<(() => void) | null>(null);
  const target = JSON.stringify(reviewTarget(subject));

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
      requests.current.clear();
    };
  }, []);

  useEffect(() => {
    if (
      saved.error &&
      drafts === saved.drafts &&
      activeDraftId === saved.activeDraft &&
      persistedWidth === saved.width &&
      filter === saved.filter &&
      collapsed.size === saved.collapsed.length
    )
      return;
    try {
      localStorage.setItem(
        storage,
        JSON.stringify({
          repository: repositoryPath,
          drafts,
          activeDraft: activeDraftId,
          width: persistedWidth,
          filter,
          collapsed: [...collapsed],
        }),
      );
      setStorageError("");
    } catch (e) {
      setStorageError(
        `Drafts are kept in memory only; local storage failed: ${String(e)}`,
      );
    }
  }, [
    drafts,
    activeDraftId,
    persistedWidth,
    filter,
    collapsed,
    storage,
    repositoryPath,
  ]);

  useEffect(() => {
    if (!visible || !panel.current?.parentElement) return;
    const container = panel.current.parentElement;
    const measure = () =>
      setAvailableWidth(container.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => {
      observer.disconnect();
      finishResize.current?.();
      finishSelection.current?.();
    };
  }, [visible]);

  const maxWidth = Math.max(0, availableWidth - 180);
  const minWidth = Math.min(340, maxWidth);
  const clampWidth = (value: number) =>
    Math.min(maxWidth, Math.max(minWidth, value));
  const paneWidth = clampWidth(width ?? availableWidth * 0.56);
  const updateWidth = (value: number | null) => {
    setWidth(value);
    setPersistedWidth(value);
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !visible || !panel.current) return;
    event.preventDefault();
    finishResize.current?.();
    const startX = event.clientX;
    const startWidth = panel.current.getBoundingClientRect().width;
    const pointerId = event.pointerId;
    let preferredWidth = width;
    setResizing(true);
    document.body.classList.add("resizing-review");
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      preferredWidth = clampWidth(startWidth + startX - moveEvent.clientX);
      setWidth(preferredWidth);
    };
    const finish = () => {
      setResizing(false);
      setPersistedWidth(preferredWidth);
      document.body.classList.remove("resizing-review");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", finish);
      finishResize.current = null;
    };
    const release = (releaseEvent: PointerEvent) => {
      if (releaseEvent.pointerId === pointerId) finish();
    };
    finishResize.current = finish;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", finish);
  };

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setError("");
    try {
      const result = await invoke<ReviewSnapshot>("review_changes", {
        target: JSON.parse(target),
      });
      if (!alive.current || request !== generation.current) return;
      setSnapshot(result);
    } catch (e) {
      if (alive.current && request === generation.current)
        setError(`Could not read changes: ${String(e)}`);
    } finally {
      if (alive.current && request === generation.current) setLoading(false);
    }
  }, [target]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    if (scroll.current) scroll.current.scrollTop = scrollTop.current;
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [visible, refresh]);

  const busy = (id: string) =>
    copies[id]?.status === "checking" || copies[id]?.status === "copying";
  const choose = (
    file: ReviewFile,
    selection: CodeSelection,
  ): ReviewDraft | undefined => {
    if (!snapshot) return;
    setActiveDraftId(file.id);
    if (composerState === "idle") setComposerState("open");
    const draft = drafts[file.id];
    if (
      activeDraftId === file.id &&
      draft?.root === snapshot.root &&
      draft.file.fingerprint === file.fingerprint &&
      JSON.stringify(draft.selection) === JSON.stringify(selection)
    )
      return draft;
    setComposerState("open");
    const nextDraft = {
      file,
      root: snapshot.root,
      selection,
      text: "",
    };
    requests.current.set(file.id, (requests.current.get(file.id) ?? 0) + 1);
    setDrafts((previous) => ({
      ...previous,
      [file.id]: nextDraft,
    }));
    setCopies((previous) => {
      const next = { ...previous };
      if (previous[file.id]?.status === "copying") {
        next[file.id] = {
          status: "cancelled",
          message:
            "Selection changed. Clipboard copying had already started for the previous context; copy the new selection before pasting.",
        };
      } else {
        delete next[file.id];
      }
      return next;
    });
    return nextDraft;
  };

  const startSelection = (
    event: ReactPointerEvent<HTMLDivElement>,
    file: ReviewFile,
    hunkIndex: number,
  ) => {
    if (event.button !== 0 || !visible) return;
    finishSelection.current?.();
    const editor = event.currentTarget;
    const pointerId = event.pointerId;
    const finish = () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", finish);
      finishSelection.current = null;
    };
    const release = (releaseEvent: PointerEvent) => {
      if (releaseEvent.pointerId !== pointerId) return;
      finish();
      const selected = readCodeSelection(editor, hunkIndex);
      if (selected) {
        setComposerState("open");
        choose(file, selected);
      }
    };
    const cancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) finish();
    };
    finishSelection.current = finish;
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", finish);
  };

  const isStale = (
    draft: ReviewDraft,
    currentFile = snapshot?.files.find((file) => file.id === draft.file.id),
  ) =>
    !snapshot ||
    snapshot.root !== draft.root ||
    !currentFile ||
    currentFile.fingerprint !== draft.file.fingerprint;

  const copy = async (id: string, draft = drafts[id]) => {
    if (!visible || !draft || busy(id) || loading || error || isStale(draft))
      return;
    const request = (requests.current.get(id) ?? 0) + 1;
    requests.current.set(id, request);
    const current = () => alive.current && requests.current.get(id) === request;
    const update = (state: CopyState) => {
      if (current()) setCopies((previous) => ({ ...previous, [id]: state }));
    };
    update({
      status: "checking",
      message: "Validating the original file and baseline…",
    });
    let context: string | undefined;
    try {
      context = await invoke<string>("prepare_review_feedback", {
        feedback: {
          target: JSON.parse(target),
          root: draft.root,
          fileId: id,
          fingerprint: draft.file.fingerprint,
          selection: draft.selection,
          comment: draft.text,
        },
      });
      if (!current()) return;
      update({ status: "copying", message: "Copying context…" });
      if (!navigator.clipboard)
        throw new Error(
          "Clipboard unavailable. Select and copy the validated context below.",
        );
      await navigator.clipboard.writeText(context);
      update({
        status: "copied",
        message: "Context copied to clipboard.",
        context,
      });
    } catch (e) {
      update({
        status: "failed",
        message: `Could not copy context: ${String(e)}`,
        context,
      });
    }
  };

  const copyShortcut = (
    event: KeyboardEvent<HTMLElement>,
    getDraft: () => ReviewDraft | undefined,
  ) => {
    if (
      !visible ||
      !event.ctrlKey ||
      !event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.key.toLowerCase() !== "c"
    )
      return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !event.nativeEvent.isComposing) {
      const draft = getDraft();
      if (draft) {
        setActiveDraftId(draft.file.id);
        setComposerState("open");
        void copy(draft.file.id, draft);
      }
    }
    return true;
  };

  const composer = (draft: ReviewDraft) => {
    const id = draft.file.id;
    const state = copies[id];
    const stale = snapshot && isStale(draft);
    return (
      <section
        className="review-comment"
        key={id}
        aria-label={`Comment on ${draft.file.path}`}
        onKeyDown={(event) => {
          copyShortcut(event, () => draft);
        }}
      >
        <div className="review-comment-heading">
          <strong>Selected context for CLI</strong>
          <button
            type="button"
            className="icon-button"
            aria-label="Hide comment composer"
            title="Hide without discarding this draft"
            onClick={() => setComposerState("hidden")}
          >
            <X size={14} />
          </button>
        </div>
        <div className="review-comment-context">
          <div className="review-meta">
            {draft.file.path} · {draft.file.comparison}
            <br />
            {selectionLabel(draft)}
          </div>
          <details className="review-context">
            <summary>Original selected code</summary>
            <pre>
              {selectedCode(
                draft.file.hunks[draft.selection.hunk],
                draft.selection,
              )}
            </pre>
          </details>
          {stale && (
            <p className="review-warning" role="status">
              Selected context changed. Refresh and select code again before
              copying.
            </p>
          )}
          <div
            className="review-meta review-comment-target"
            title={session?.id ?? repositoryPath}
          >
            {session ? "Session:" : "Repository:"}{" "}
            <strong>
              {session
                ? `${agentLabel(sessionAgent(session))} / ${session.name}`
                : repository.name}
            </strong>
            {" · "}
            <code>{session?.id ?? repositoryPath}</code>
          </div>
          {state && (
            <div
              role={state.status === "failed" ? "alert" : "status"}
              className={`review-delivery ${state.status}`}
            >
              {state.message}
            </div>
          )}
          {state?.status === "checking" && (
            <button
              className="text-button"
              onClick={() => {
                requests.current.set(id, (requests.current.get(id) ?? 0) + 1);
                setCopies((previous) => ({
                  ...previous,
                  [id]: {
                    status: "cancelled",
                    message: "Copy cancelled. Draft retained.",
                  },
                }));
              }}
            >
              Cancel copy
            </button>
          )}
          {state?.context && (
            <details
              className="review-context"
              open={state.status === "failed"}
            >
              <summary>
                {state.status === "copied"
                  ? "Copied context"
                  : "Context for manual copying"}
              </summary>
              <pre tabIndex={0}>{state.context}</pre>
            </details>
          )}
          <button
            className="text-button review-discard"
            disabled={busy(id)}
            onClick={() => {
              setActiveDraftId(
                Object.keys(drafts).find((key) => key !== id) ?? null,
              );
              setDrafts((previous) => {
                const next = { ...previous };
                delete next[id];
                return next;
              });
              setCopies((previous) => {
                const next = { ...previous };
                delete next[id];
                return next;
              });
            }}
          >
            Discard draft
          </button>
        </div>
        <textarea
          aria-label={`Feedback on ${draft.file.path} (${draft.file.comparison}) for ${subject.name}`}
          placeholder="Optional instructions for the CLI..."
          value={draft.text}
          disabled={busy(id)}
          onChange={(event) => {
            const text = event.target.value;
            setDrafts((previous) => ({
              ...previous,
              [id]: { ...previous[id], text },
            }));
            setCopies((previous) => {
              const next = { ...previous };
              delete next[id];
              return next;
            });
          }}
        />
        <div className="review-comment-footer">
          <button
            type="button"
            className="secondary-button review-copy-context"
            aria-label="Copy context for CLI"
            aria-keyshortcuts="Control+Shift+C"
            title="Copy selected code, diff context, and your comment to paste into your CLI."
            disabled={busy(id) || !!stale || loading || !!error}
            onClick={() => void copy(id)}
          >
            <Copy size={13} />
            <span>{busy(id) ? "Working…" : "Copy context for CLI"}</span>
            <kbd>Ctrl+Shift+C</kbd>
          </button>
          {session && (
            <button
              type="button"
              className="secondary-button"
              disabled={!state?.context}
              title="Focus only; clipboard text is not pasted or submitted."
              onClick={onFocusCli}
            >
              Focus original{" "}
              {sessionAgent(session) === "terminal" ? "terminal" : "CLI"}
            </button>
          )}
        </div>
      </section>
    );
  };

  const files = snapshot?.files ?? [];
  const groups = comparisons
    .map((comparison) => ({
      ...comparison,
      files: files.filter((file) => file.comparison === comparison.id),
    }))
    .filter((group) => group.id !== "conflict" || group.files.length > 0);
  const orphaned = Object.values(drafts).filter(
    (d) => !files.some((f) => f.id === d.file.id),
  );
  const filterMissing =
    filter !== "all" && !files.some((file) => file.id === filter);
  const activeDraft = activeDraftId ? drafts[activeDraftId] : undefined;
  return (
    <section
      className="review-panel"
      ref={panel}
      style={{ flexBasis: availableWidth ? paneWidth : (width ?? "56%") }}
      hidden={!visible}
      aria-label={
        session
          ? `Review changes for ${session.name}`
          : `Repository changes for ${repository.name}`
      }
    >
      <div
        className={`review-resize-handle ${resizing ? "active" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Review changes"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={paneWidth}
        tabIndex={0}
        title="Drag to resize · Double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => updateWidth(null)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            updateWidth(
              clampWidth(paneWidth + (event.key === "ArrowLeft" ? 16 : -16)),
            );
          } else if (event.key === "Home") {
            event.preventDefault();
            updateWidth(null);
          }
        }}
      />
      <header className="review-header">
        <strong>
          {!session || snapshot?.isRepository
            ? "Repository changes"
            : "Review changes"}
          {snapshot ? ` (${snapshot.totalFiles})` : ""}
        </strong>
        <div>
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh changes"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Close Review changes"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </header>
      <div
        className="review-scroll"
        ref={scroll}
        onScroll={(event) => {
          scrollTop.current = event.currentTarget.scrollTop;
        }}
      >
        <div className="review-scope">
          {!session || snapshot?.isRepository ? (
            <strong>Shared checkout</strong>
          ) : (
            <>
              <strong>{session.name}</strong> ·{" "}
              {agentLabel(sessionAgent(session))}
            </>
          )}
          {session && (
            <>
              <br />
              <code>{session.id}</code>
            </>
          )}
          <br />
          {snapshot && (
            <>
              <code>{snapshot.root}</code>
              <br />
              {snapshot.branch} · HEAD {snapshot.head.slice(0, 12)}
              <br />
            </>
          )}
          {!session || snapshot?.isRepository
            ? "These are repository changes shared by sessions using this checkout."
            : "Scope uses this session's recorded worktree. Shell directory changes are not tracked."}
        </div>
        <p className="review-meta">
          Select code, add an optional comment, and copy the selection with its
          diff context to paste into your CLI.
        </p>
        {saved.error && (
          <p className="review-error" role="alert">
            {saved.error}
          </p>
        )}
        {storageError && (
          <p className="review-error" role="alert">
            {storageError}
          </p>
        )}
        {error && (
          <p className="review-error" role="alert">
            {error} Previous content, if shown, is not current.
          </p>
        )}
        {loading && (
          <p role="status" className="review-meta">
            Reading {session ? "session worktree" : "repository checkout"}…
          </p>
        )}
        {snapshot?.notice && (
          <p className="review-warning">{snapshot.notice}</p>
        )}
        <nav className="review-files" aria-label="Changed file filters">
          <button
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            All files ({snapshot?.totalFiles ?? "…"})
          </button>
          {groups.map((group) => (
            <div className="review-file-group" key={group.id}>
              <strong className={`review-group-label ${group.id}`}>
                {group.label} ({snapshot ? group.files.length : "…"})
              </strong>
              <div>
                {group.files.map((file) => (
                  <button
                    key={file.id}
                    aria-pressed={filter === file.id}
                    onClick={() => {
                      setFilter(file.id);
                      setActiveDraftId(drafts[file.id] ? file.id : null);
                      setComposerState(drafts[file.id] ? "open" : "idle");
                    }}
                  >
                    {file.status} {file.path} · {file.comparison}
                    {drafts[file.id]?.text ? " · draft" : ""}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <p className="review-meta">
          Drag across code or use Shift+Arrow. Gutters are excluded from copy.
          Select within one hunk, or comment on the whole hunk.
        </p>
        {filterMissing && (
          <p className="review-warning">
            The filtered file is no longer in these changes. Choose All files;
            saved drafts remain available.
          </p>
        )}
        {!loading && snapshot && !files.length && (
          <p className="review-empty">
            No local changes in this{" "}
            {session ? "session worktree" : "repository checkout"}.
          </p>
        )}
        {groups.map((group) => {
          const visibleFiles = group.files.filter(
            (file) => filter === "all" || filter === file.id,
          );
          if (!visibleFiles.length) return null;
          return (
            <section
              className="review-change-group"
              aria-label={
                group.id === "conflict" ? group.label : `${group.label} changes`
              }
              key={group.id}
            >
              <h3 className={`review-group-heading ${group.id}`}>
                <span>
                  {group.label} ({visibleFiles.length})
                </span>
                <small>{group.baseline}</small>
              </h3>
              {visibleFiles.map((file) => {
                const draft = drafts[file.id];
                const closed = collapsed.has(file.id);
                return (
                  <article className="review-file" key={file.id}>
                    <button
                      type="button"
                      className="review-file-heading"
                      aria-expanded={!closed}
                      onClick={() =>
                        setCollapsed((previous) => {
                          const next = new Set(previous);
                          if (next.has(file.id)) next.delete(file.id);
                          else next.add(file.id);
                          return next;
                        })
                      }
                    >
                      {closed ? (
                        <ChevronRight size={13} />
                      ) : (
                        <ChevronDown size={13} />
                      )}
                      <span>
                        <strong>
                          {file.status} {file.path}
                        </strong>
                        {file.originalPath && (
                          <>
                            <br />
                            from {file.originalPath}
                          </>
                        )}
                        <br />
                        <small>
                          <span
                            className={`review-comparison-label ${group.id}`}
                          >
                            {group.label}
                          </span>
                          {draft?.text ? " · comment draft" : ""}
                        </small>
                      </span>
                    </button>
                    <div hidden={closed}>
                      {file.notice && (
                        <p className="review-warning">{file.notice}</p>
                      )}
                      {file.hunks.map((hunk, hunkIndex) => (
                        <div key={hunkIndex}>
                          <div className="review-hunk">
                            <code>{hunk.header}</code>
                            <button
                              type="button"
                              disabled={
                                !hunk.rows.length ||
                                (hunk.rows.length === 1 && !hunk.rows[0].text)
                              }
                              title={
                                !hunk.rows.length ||
                                (hunk.rows.length === 1 && !hunk.rows[0].text)
                                  ? "This hunk has no selectable code text."
                                  : undefined
                              }
                              onClick={() => {
                                if (
                                  !hunk.rows.length ||
                                  (hunk.rows.length === 1 && !hunk.rows[0].text)
                                )
                                  return;
                                setComposerState("open");
                                choose(file, {
                                  hunk: hunkIndex,
                                  startRow: 0,
                                  endRow: hunk.rows.length - 1,
                                  startColumn: 0,
                                  endColumn:
                                    hunk.rows[hunk.rows.length - 1].text.length,
                                });
                              }}
                            >
                              Comment on hunk
                            </button>
                          </div>
                          <div
                            className="review-code"
                            ref={(element) => {
                              if (!element) return;
                              const prevent = (event: InputEvent) =>
                                event.preventDefault();
                              element.addEventListener("beforeinput", prevent);
                              return () =>
                                element.removeEventListener(
                                  "beforeinput",
                                  prevent,
                                );
                            }}
                            role="textbox"
                            aria-label={`Read-only ${file.comparison} diff for ${file.path}`}
                            aria-readonly="true"
                            aria-multiline="true"
                            contentEditable
                            suppressContentEditableWarning
                            spellCheck={false}
                            onPaste={(event) => event.preventDefault()}
                            onCut={(event) => event.preventDefault()}
                            onDrop={(event) => event.preventDefault()}
                            onKeyDown={(event) => {
                              if (
                                copyShortcut(event, () => {
                                  const selected = readCodeSelection(
                                    event.currentTarget,
                                    hunkIndex,
                                  );
                                  return selected
                                    ? choose(file, selected)
                                    : drafts[file.id]?.selection.hunk ===
                                        hunkIndex
                                      ? drafts[file.id]
                                      : undefined;
                                })
                              )
                                return;
                              if (
                                ["Backspace", "Delete", "Enter"].includes(
                                  event.key,
                                ) ||
                                (!event.ctrlKey &&
                                  !event.metaKey &&
                                  event.key.length === 1) ||
                                ((event.ctrlKey || event.metaKey) &&
                                  ["b", "i", "u", "z", "y"].includes(
                                    event.key.toLowerCase(),
                                  ))
                              )
                                event.preventDefault();
                            }}
                            onPointerDown={(event) =>
                              startSelection(event, file, hunkIndex)
                            }
                            onClick={(event) => {
                              if (
                                composerState !== "idle" &&
                                (!readCodeSelection(
                                  event.currentTarget,
                                  hunkIndex,
                                ) ||
                                  (event.target instanceof Element &&
                                    event.target.closest(
                                      ".review-gutter, .review-sign",
                                    )))
                              )
                                setComposerState("hidden");
                            }}
                            onKeyUp={(event) => {
                              const selected = readCodeSelection(
                                event.currentTarget,
                                hunkIndex,
                              );
                              if (selected) choose(file, selected);
                            }}
                            onCopy={(event) => {
                              const selected = readCodeSelection(
                                event.currentTarget,
                                hunkIndex,
                              );
                              if (!selected) return;
                              event.preventDefault();
                              event.clipboardData.setData(
                                "text/plain",
                                selectedCode(hunk, selected),
                              );
                            }}
                          >
                            {hunk.rows.map((row, index) => (
                              <div
                                className={`review-line ${row.kind}`}
                                key={index}
                              >
                                <span
                                  className="review-gutter"
                                  contentEditable={false}
                                  aria-hidden="true"
                                >
                                  {row.oldLine ?? ""}
                                </span>
                                <span
                                  className="review-gutter"
                                  contentEditable={false}
                                  aria-hidden="true"
                                >
                                  {row.newLine ?? ""}
                                </span>
                                <span
                                  className="review-sign"
                                  contentEditable={false}
                                  aria-hidden="true"
                                >
                                  {row.kind === "add"
                                    ? "+"
                                    : row.kind === "del"
                                      ? "-"
                                      : " "}
                                </span>
                                <span
                                  data-code-row={index}
                                  className="review-code-text"
                                >
                                  {row.text}
                                </span>
                              </div>
                            ))}
                          </div>
                          <p className="review-meta review-shortcuts">
                            <kbd>Ctrl+C</kbd> copies selected text ·{" "}
                            <kbd>Ctrl+Shift+C</kbd> copies context and comment.
                          </p>
                        </div>
                      ))}
                    </div>
                  </article>
                );
              })}
            </section>
          );
        })}
        {!!orphaned.length && (
          <h3 className="review-meta">
            Saved drafts for changes no longer listed
          </h3>
        )}
        {!!orphaned.length && (
          <div className="review-files">
            {orphaned.map((draft) => (
              <button
                type="button"
                key={draft.file.id}
                onClick={() => {
                  setActiveDraftId(draft.file.id);
                  setComposerState("open");
                }}
              >
                Edit saved draft for {draft.file.path} ({draft.file.comparison})
              </button>
            ))}
          </div>
        )}
      </div>
      {activeDraft &&
        composerState !== "idle" &&
        (composerState === "hidden" ? (
          <button
            type="button"
            className="secondary-button review-comment-reopen"
            onClick={() => setComposerState("open")}
          >
            Comment on selection
          </button>
        ) : (
          composer(activeDraft)
        ))}
    </section>
  );
}
