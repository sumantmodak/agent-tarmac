import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Check, Copy } from "lucide-react";
import type { Session } from "./types";
import { agentShortLabel, sessionAgent } from "./workspace";

interface Props {
  session: Session;
  onError: (message: string) => void;
}

interface ClaudeResponseStatus {
  ready: boolean;
  revision: string | null;
}

export default function ResponseActions({ session, onError }: Props) {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<"idle" | "copying" | "copied">("idle");
  const generation = useRef(0);
  const copying = useRef<number | null>(null);
  const revision = useRef<string | null>(null);
  const agent = sessionAgent(session);
  const supported = agent !== "terminal";
  const working =
    session.activity === "working" || session.activity === "waiting";
  const desktop = isTauri();
  const transcriptVersion =
    agent === "claude"
      ? `${session.turnCount}:${session.updatedAt}:${session.sizeBytes}`
      : "";

  useLayoutEffect(() => {
    generation.current += 1;
    revision.current = null;
    setReady(false);
    setStatus("idle");
    if (!desktop || !supported || working) return;
    let disposed = false;
    let pending = false;
    let lastError = "";
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const result =
          agent === "claude"
            ? await invoke<ClaudeResponseStatus>("get_claude_response_status", {
                id: session.id,
              })
            : {
                ready: await invoke<boolean>("is_session_response_ready", {
                  id: session.id,
                  agent,
                }),
                revision: null,
              };
        if (disposed) return;
        const available =
          result.ready &&
          (agent !== "claude" || typeof result.revision === "string");
        if (!available || revision.current !== result.revision) {
          generation.current += 1;
          setStatus("idle");
        }
        revision.current = result.revision;
        setReady(available);
        lastError = "";
      } catch (error) {
        if (disposed) return;
        generation.current += 1;
        setReady(false);
        setStatus("idle");
        const message = `Could not check response availability: ${String(error)}`;
        if (message !== lastError) onError(message);
        lastError = message;
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      generation.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [
    session.id,
    agent,
    supported,
    working,
    desktop,
    transcriptVersion,
    onError,
  ]);

  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const canCopy = desktop && supported && !working && ready;
  const responseLabel = !supported
    ? "Response copying unavailable"
    : session.activity === "working"
      ? "Working…"
      : session.activity === "waiting"
        ? "Waiting for input"
        : ready
          ? "Response ready"
          : "No completed response";

  const copy = useCallback(async () => {
    if (!canCopy || copying.current === generation.current) return;
    const request = generation.current;
    const expectedRevision = revision.current;
    copying.current = request;
    setStatus("copying");
    onError("");
    try {
      if (!navigator.clipboard)
        throw new Error("Clipboard access is unavailable.");
      const markdown = await invoke<string>("get_session_markdown", {
        id: session.id,
        agent,
        ...(agent === "claude" ? { expectedRevision } : {}),
      });
      if (request !== generation.current) return;
      if (!markdown.trim())
        throw new Error("No completed assistant response is available.");
      if (agent === "claude") {
        const latest = await invoke<ClaudeResponseStatus>(
          "get_claude_response_status",
          { id: session.id },
        );
        if (request !== generation.current) return;
        if (!latest.ready || latest.revision !== expectedRevision) {
          setReady(false);
          throw new Error(
            "The session transcript changed. Wait for the latest response and try again.",
          );
        }
      }
      await navigator.clipboard.writeText(markdown);
      if (request === generation.current) setStatus("copied");
    } catch (error) {
      if (request !== generation.current) return;
      setStatus("idle");
      onError(`Could not copy Markdown: ${String(error)}`);
    } finally {
      if (copying.current === request) copying.current = null;
    }
  }, [canCopy, session.id, agent, onError]);

  useEffect(() => {
    if (!canCopy) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !event.ctrlKey ||
        !event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.key.toLowerCase() !== "m"
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void copy();
    };
    // Capture before xterm can consume or forward the keystroke.
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [canCopy, copy]);

  if (!desktop) return null;

  return (
    <div
      className="terminal-response-actions"
      role="group"
      aria-label="Response actions"
    >
      <div className="terminal-response-info">
        <span className={`agent-badge ${agent}`}>{agentShortLabel(agent)}</span>
        <span className="terminal-response-ready">
          <span
            className={`status-dot${canCopy ? " running" : ""}`}
            aria-hidden="true"
          />
          {responseLabel}
        </span>
      </div>
      <button
        type="button"
        className={`terminal-response-copy${status === "copied" ? " copied" : ""}`}
        aria-label="Copy response as Markdown"
        aria-keyshortcuts="Control+Shift+M"
        title={
          canCopy
            ? "Copy latest response as Markdown (Ctrl+Shift+M)"
            : responseLabel
        }
        disabled={!canCopy || status === "copying"}
        onClick={() => void copy()}
      >
        {status === "copied" ? <Check size={14} /> : <Copy size={14} />}
        <span aria-live="polite">
          {status === "copied"
            ? "Copied"
            : status === "copying"
              ? "Copying…"
              : "Copy response as Markdown"}
        </span>
        <kbd>Ctrl+Shift+M</kbd>
      </button>
    </div>
  );
}
