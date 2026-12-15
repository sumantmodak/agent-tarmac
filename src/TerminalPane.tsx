import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { RotateCcw } from "lucide-react";
import type { AppTheme, Session, SessionStatus, TerminalEvent } from "./types";
import { sessionAgent } from "./workspace";
import "@xterm/xterm/css/xterm.css";

interface Props {
  session: Session;
  visible: boolean;
  theme: AppTheme;
  restartToken?: number;
  focusToken?: number;
  onStateChange?: (id: string, status: Exclude<SessionStatus, "idle">) => void;
}

function terminalTheme(theme: AppTheme) {
  return theme === "light"
    ? {
        background: "#ffffff",
        foreground: "#1f2328",
        cursor: "#1f2328",
        selectionBackground: "#0969da33",
        black: "#24292f",
        red: "#cf222e",
        green: "#1a7f37",
        yellow: "#9a6700",
        blue: "#0969da",
        magenta: "#8250df",
        cyan: "#1b7c83",
        white: "#6e7781",
        brightBlack: "#57606a",
        brightWhite: "#1f2328",
      }
    : {
        background: "#0d1117",
        foreground: "#e6edf3",
        cursor: "#e6edf3",
        selectionBackground: "#388bfd44",
        black: "#484f58",
        red: "#ff7b72",
        green: "#7ee787",
        yellow: "#d29922",
        blue: "#79c0ff",
        magenta: "#d2a8ff",
        cyan: "#a5d6ff",
        white: "#e6edf3",
        brightBlack: "#8b949e",
        brightWhite: "#ffffff",
      };
}

export default function TerminalPane({
  session,
  visible,
  theme,
  restartToken = 0,
  focusToken = 0,
  onStateChange,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  const themeRef = useRef(theme);
  const sessionRef = useRef(session);
  const onStateChangeRef = useRef(onStateChange);
  themeRef.current = theme;
  sessionRef.current = session;
  onStateChangeRef.current = onStateChange;
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<"starting" | "running" | "exited">(
    "starting",
  );
  const [error, setError] = useState("");

  useEffect(() => {
    onStateChangeRef.current?.(session.id, state);
  }, [session.id, state]);

  useEffect(() => {
    if (!container.current) return;
    const processId = `${session.id}:${crypto.randomUUID()}`;
    let disposed = false;
    let ready = false;
    let writes = Promise.resolve();
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: '"Cascadia Mono", Consolas, monospace',
      fontSize: 16,
      fontWeight: "normal",
      fontWeightBold: "bold",
      lineHeight: 1,
      scrollback: 5000,
      allowProposedApi: false,
      theme: terminalTheme(themeRef.current),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container.current);
    term.attachCustomKeyEventHandler((event) => {
      if (event.ctrlKey && event.key === "Tab") return false;
      if (
        event.ctrlKey &&
        event.shiftKey &&
        (event.key.toLowerCase() === "t" ||
          event.key.toLowerCase() === "b" ||
          event.key.toLowerCase() === "r")
      ) {
        return false;
      }
      return true;
    });
    terminal.current = term;
    fitAddon.current = fit;
    setState("starting");
    setError("");

    const resize = () => {
      if (
        disposed ||
        !container.current?.clientWidth ||
        !container.current.clientHeight
      )
        return;
      fit.fit();
      if (ready)
        void invoke("resize_session", {
          id: processId,
          cols: term.cols,
          rows: term.rows,
        }).catch(() => {});
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container.current);
    const events = new Channel<TerminalEvent>();
    events.onmessage = (event) => {
      if (disposed) return;
      if (event.event === "output") term.write(new Uint8Array(event.data));
      if (event.event === "error") setError(event.message);
      if (event.event === "exit") {
        ready = false;
        setState("exited");
        term.writeln(
          `\r\n\x1b[90m[Session ended${event.code !== null ? `: ${event.code}` : ""}]\x1b[0m`,
        );
      }
    };

    const input = term.onData((data) => {
      if (!ready) return;
      // Serialize input so separate IPC calls cannot reorder pasted or typed text.
      writes = writes
        .then(async () => {
          for (let offset = 0; offset < data.length; offset += 4096) {
            if (disposed || !ready) return;
            await invoke("write_session", {
              id: processId,
              data: data.slice(offset, offset + 4096),
            });
          }
        })
        .catch((e: unknown) => {
          if (!disposed) setError(String(e));
        });
    });

    const currentSession = sessionRef.current;
    void invoke("create_session", {
      id: processId,
      repository: currentSession.repository,
      conversationId: currentSession.id,
      agent: sessionAgent(currentSession),
      model: currentSession.preferredModel ?? null,
      effort: currentSession.preferredEffort ?? null,
      contextTier: currentSession.preferredContext ?? null,
      cols: term.cols,
      rows: term.rows,
      events,
    })
      .then(async () => {
        if (disposed) {
          await invoke("close_session", { id: processId });
          return;
        }
        ready = true;
        setState("running");
        resize();
      })
      .catch((e: unknown) => {
        if (!disposed) {
          setState("exited");
          setError(String(e));
        }
      });

    return () => {
      disposed = true;
      ready = false;
      observer.disconnect();
      input.dispose();
      term.dispose();
      terminal.current = null;
      fitAddon.current = null;
      void invoke("close_session", { id: processId }).catch(() => {});
    };
  }, [session.id, session.repository, generation, restartToken]);

  useEffect(() => {
    if (!terminal.current) return;
    terminal.current.options.theme = terminalTheme(theme);
  }, [theme, generation]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      fitAddon.current?.fit();
      terminal.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, generation, focusToken]);

  return (
    <div className="terminal-instance" hidden={!visible}>
      {state !== "running" && (
        <div className="terminal-context" role="status">
          <span>{state === "starting" ? "Starting…" : "Session ended"}</span>
          {state === "exited" && (
            <button
              className="text-button"
              onClick={() => setGeneration((g) => g + 1)}
            >
              <RotateCcw size={12} /> Restart
            </button>
          )}
        </div>
      )}
      {error && (
        <div className="terminal-error" role="alert">
          {error}
        </div>
      )}
      <div
        className="terminal-surface"
        onContextMenu={(event) => {
          event.preventDefault();
        }}
      >
        <div className="terminal-viewport" ref={container} />
      </div>
    </div>
  );
}
