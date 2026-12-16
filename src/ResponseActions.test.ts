// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResponseActions from "./ResponseActions";
import type { AgentActivity, AgentKind, Session } from "./types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));

describe("response action strip", () => {
  let container: HTMLDivElement;
  let root: Root;
  let available: boolean;
  let transcriptRevision: string | null;
  const markdown = "# Answer\n\n```ts\n  code();\n```\n";
  const onError = vi.fn();
  const writeText = vi.fn();
  const session: Session = {
    id: "688aaf8b-c831-4d61-9adc-51fbc6dc6b46",
    repository: "C:\\dev\\app",
    name: "Example session",
    agent: "copilot",
    activity: "ready",
  };

  async function render(changes: Partial<Session> = {}) {
    const current = { ...session, ...changes };
    await act(async () => {
      root.render(
        createElement(ResponseActions, {
          session: current,
          onError,
        }),
      );
    });
  }

  function shortcut(
    target: EventTarget = window,
    changes: KeyboardEventInit = {},
  ) {
    const event = new KeyboardEvent("keydown", {
      key: "M",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...changes,
    });
    target.dispatchEvent(event);
    return event;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.mocked(isTauri).mockReturnValue(true);
    writeText.mockResolvedValue(undefined);
    available = true;
    transcriptRevision = "revision-1";
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "is_session_response_ready") return available;
      if (command === "get_claude_response_status")
        return { ready: available, revision: transcriptRevision };
      if (command === "get_session_markdown") return markdown;
      throw new Error(`Unexpected command: ${command}`);
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the strip mounted and enables copying only for a completed response", async () => {
    available = false;
    await render();
    const strip = container.firstElementChild;
    expect(strip).not.toBeNull();
    expect(container.textContent).toContain("No completed response");
    expect(container.querySelector("button")?.disabled).toBe(true);
    await act(async () => container.querySelector("button")!.click());
    expect(writeText).not.toHaveBeenCalled();
    available = true;
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(container.firstElementChild).toBe(strip);
    expect(container.querySelector("button")?.disabled).toBe(false);
    expect(container.textContent).toContain("Copilot");
    expect(container.textContent).toContain("Response ready");
    expect(container.querySelector("button > span")?.textContent).toBe(
      "Copy response as Markdown",
    );
    expect(container.querySelector("button > kbd")?.textContent).toBe(
      "Ctrl+Shift+M",
    );
    available = false;
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(container.firstElementChild).toBe(strip);
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(container.querySelector("button > kbd")?.textContent).toBe(
      "Ctrl+Shift+M",
    );
    expect(container.textContent).toContain("No completed response");
  });

  it.each<AgentActivity>(["working", "waiting"])(
    "keeps the strip visible but disables copying while the agent is %s",
    async (activity) => {
      await render();
      const strip = container.firstElementChild;
      expect(container.querySelector("button")?.disabled).toBe(false);
      await render({ activity });
      expect(container.firstElementChild).toBe(strip);
      expect(container.querySelector("button")?.disabled).toBe(true);
      expect(container.textContent).toContain(
        activity === "working" ? "Working…" : "Waiting for input",
      );
      vi.mocked(invoke).mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(invoke).not.toHaveBeenCalled();
      await render();
      expect(invoke).toHaveBeenCalledWith("is_session_response_ready", {
        id: session.id,
        agent: "copilot",
      });
      expect(container.firstElementChild).toBe(strip);
      expect(container.querySelector("button")?.disabled).toBe(false);
    },
  );

  it.each<AgentKind>(["terminal"])(
    "keeps the strip visible without querying unsupported %s sessions",
    async (agent) => {
      await render({ agent });
      expect(
        container.querySelector('[aria-label="Response actions"]'),
      ).not.toBeNull();
      expect(container.querySelector("button")?.disabled).toBe(true);
      expect(container.textContent).toContain("Response copying unavailable");
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it("stays hidden in a browser-only preview", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await render();
    expect(container.textContent).toBe("");
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each<AgentKind>(["copilot", "agency", "claude"])(
    "copies original %s Markdown and shows confirmation without moving the strip",
    async (agent) => {
      await render({ agent });
      const strip = container.firstElementChild;
      await act(async () => container.querySelector("button")!.click());
      expect(invoke).toHaveBeenCalledWith("get_session_markdown", {
        id: session.id,
        agent,
        ...(agent === "claude" ? { expectedRevision: "revision-1" } : {}),
      });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown);
      expect(container.querySelector("button > span")?.textContent).toBe(
        "Copied",
      );
      expect(container.querySelector("button > kbd")?.textContent).toBe(
        "Ctrl+Shift+M",
      );
      expect(container.firstElementChild).toBe(strip);
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(container.querySelector("button > span")?.textContent).toBe(
        "Copy response as Markdown",
      );
    },
  );

  it("captures the shortcut before a focused terminal can consume or forward it", async () => {
    await render({ agent: "agency" });
    const terminal = document.createElement("textarea");
    container.append(terminal);
    const terminalKey = vi.fn((event: Event) => event.stopPropagation());
    terminal.addEventListener("keydown", terminalKey);
    terminal.focus();
    let event!: KeyboardEvent;
    await act(async () => {
      event = shortcut(terminal);
    });
    expect(document.activeElement).toBe(terminal);
    expect(event.defaultPrevented).toBe(true);
    expect(terminalKey).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("get_session_markdown", {
      id: session.id,
      agent: "agency",
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown);
    expect(container.querySelector("button > span")?.textContent).toBe(
      "Copied",
    );
    expect(container.querySelector("button")?.title).toContain("Ctrl+Shift+M");
    expect(
      container.querySelector("button")?.getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Shift+M");
  });

  it.each<Partial<Session>>([
    { activity: "working" },
    { activity: "waiting" },
    { agent: "terminal" },
  ])("passes through the shortcut when unavailable: %j", async (changes) => {
    await render(changes);
    expect(shortcut().defaultPrevented).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith(
      "get_session_markdown",
      expect.anything(),
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("passes through the shortcut without a response or desktop runtime", async () => {
    available = false;
    await render();
    expect(shortcut().defaultPrevented).toBe(false);
    vi.mocked(isTauri).mockReturnValue(false);
    await render();
    expect(shortcut().defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each<KeyboardEventInit>([
    { key: "c", shiftKey: false },
    { key: "C" },
    { key: "t" },
    { key: "b" },
    { key: "r" },
    { key: "d" },
    { key: "Tab" },
    { ctrlKey: false },
    { shiftKey: false },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
  ])("leaves other keys and modifiers unchanged: %j", async (changes) => {
    await render();
    expect(shortcut(window, changes).defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("shares the in-flight guard between button, rapid keydowns, and key repeats", async () => {
    await render();
    let resolve!: (text: string) => void;
    vi.mocked(invoke)
      .mockClear()
      .mockReturnValueOnce(
        new Promise<string>((done) => {
          resolve = done;
        }),
      );
    await act(async () => {
      shortcut();
      shortcut();
      shortcut(window, { repeat: true });
      container.querySelector("button")!.click();
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("get_session_markdown", {
      id: session.id,
      agent: "copilot",
    });
    await act(async () => resolve(markdown));
    await act(async () => {
      shortcut(window, { repeat: true });
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("targets only the selected session and discards its predecessor's pending copy", async () => {
    await render();
    let resolve!: (text: string) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      }),
    );
    await act(async () => {
      shortcut();
    });
    const id = "f981c394-9ddb-4efb-810a-61575b63e185";
    await render({ id, agent: "agency" });
    await act(async () => resolve("old response"));
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => {
      shortcut();
    });
    expect(invoke).toHaveBeenLastCalledWith("get_session_markdown", {
      id,
      agent: "agency",
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown);
  });

  it.each(["new turn", "availability refresh"])(
    "allows a fresh copy after %s before the stale request finishes",
    async (transition) => {
      await render();
      let resolveOld!: (text: string) => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise<string>((done) => {
          resolveOld = done;
        }),
      );
      await act(async () => {
        shortcut();
      });
      if (transition === "new turn") {
        await render({ activity: "working" });
        await render();
      } else {
        available = false;
        await act(async () => vi.advanceTimersByTimeAsync(1500));
        available = true;
        await act(async () => vi.advanceTimersByTimeAsync(1500));
      }
      expect(container.querySelector("button")?.disabled).toBe(false);
      let resolveNew!: (text: string) => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise<string>((done) => {
          resolveNew = done;
        }),
      );
      await act(async () => container.querySelector("button")!.click());
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === "get_session_markdown"),
      ).toHaveLength(2);
      await act(async () => resolveOld("stale response"));
      expect(writeText).not.toHaveBeenCalled();
      await act(async () => {
        shortcut();
      });
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === "get_session_markdown"),
      ).toHaveLength(2);
      await act(async () => resolveNew("new response"));
      expect(writeText).toHaveBeenCalledExactlyOnceWith("new response");
      expect(container.querySelector("button > span")?.textContent).toBe(
        "Copied",
      );
    },
  );

  it.each(["working", "unavailable", "unmounted"])(
    "discards a pending shortcut copy after becoming %s",
    async (state) => {
      await render();
      let resolve!: (text: string) => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise<string>((done) => {
          resolve = done;
        }),
      );
      await act(async () => {
        shortcut();
      });
      if (state === "working") await render({ activity: "working" });
      else if (state === "unavailable") {
        available = false;
        await act(async () => vi.advanceTimersByTimeAsync(1500));
      } else {
        await act(async () => root.render(null));
      }
      await act(async () => resolve(markdown));
      expect(writeText).not.toHaveBeenCalled();
      expect(shortcut().defaultPrevented).toBe(false);
    },
  );

  it("uses the same clipboard error reporting and allows a shortcut retry", async () => {
    await render();
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    await act(async () => {
      shortcut();
    });
    expect(onError).toHaveBeenLastCalledWith(
      "Could not copy Markdown: Error: Permission denied",
    );
    expect(container.querySelector("button > span")?.textContent).not.toBe(
      "Copied",
    );
    await act(async () => {
      shortcut();
    });
    expect(container.querySelector("button > span")?.textContent).toBe(
      "Copied",
    );
  });

  it("does not copy an old response if a new turn starts during the request", async () => {
    await render();
    let resolve!: (text: string) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      }),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector("button")?.disabled).toBe(true);
    await render({ activity: "working" });
    await act(async () => resolve(markdown));
    expect(writeText).not.toHaveBeenCalled();
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(container.textContent).toContain("Working…");
  });

  it("ignores readiness results from a previously selected session", async () => {
    let resolve!: (ready: boolean) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    await render();
    available = false;
    await render({ id: "f981c394-9ddb-4efb-810a-61575b63e185" });
    await act(async () => resolve(true));
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(container.textContent).toContain("No completed response");
  });

  it("reports polling failures once and never exposes a stale copy action", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("Cannot read transcript"));
    await render();
    await act(async () => vi.advanceTimersByTimeAsync(4500));
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      "Could not check response availability: Error: Cannot read transcript",
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports clipboard failures instead of claiming the response was copied", async () => {
    await render();
    writeText.mockRejectedValue(new Error("Permission denied"));
    await act(async () => container.querySelector("button")!.click());
    expect(onError).toHaveBeenLastCalledWith(
      "Could not copy Markdown: Error: Permission denied",
    );
    expect(container.querySelector("button > span")?.textContent).toBe(
      "Copy response as Markdown",
    );
  });

  it.each<AgentActivity>(["working", "waiting"])(
    "keeps Claude actions visible but disabled while %s",
    async (activity) => {
      await render({ agent: "claude" });
      const strip = container.firstElementChild;
      await render({ agent: "claude", activity });
      expect(container.firstElementChild).toBe(strip);
      expect(container.querySelector("button")?.disabled).toBe(true);
      vi.mocked(invoke).mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(invoke).not.toHaveBeenCalled();
      expect(shortcut().defaultPrevented).toBe(false);
    },
  );

  it.each([
    "session switch",
    "working",
    "waiting",
    "turn count",
    "transcript size",
    "timestamp",
    "unavailable",
    "revision",
    "unmounted",
  ])("discards a pending Claude copy after %s", async (transition) => {
    await render({ agent: "claude" });
    let resolve!: (text: string) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      }),
    );
    await act(async () => {
      shortcut();
    });
    if (transition === "session switch")
      await render({ id: "another-session", agent: "claude" });
    else if (transition === "working" || transition === "waiting")
      await render({ agent: "claude", activity: transition });
    else if (transition === "turn count")
      await render({ agent: "claude", turnCount: 2 });
    else if (transition === "transcript size")
      await render({ agent: "claude", sizeBytes: 1234 });
    else if (transition === "timestamp")
      await render({ agent: "claude", updatedAt: "2026-12-17T00:00:00Z" });
    else if (transition === "unmounted")
      await act(async () => root.render(null));
    else {
      if (transition === "unavailable") available = false;
      else transcriptRevision = "revision-2";
      await act(async () => vi.advanceTimersByTimeAsync(1500));
    }
    await act(async () => resolve("stale answer"));
    expect(writeText).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Copied");
  });

  it("ignores old Claude readiness after metadata changes without an activity transition", async () => {
    let resolve!: (value: { ready: boolean; revision: string }) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await render({ agent: "claude", turnCount: 1 });
    available = false;
    await render({ agent: "claude", turnCount: 2 });
    await act(async () => resolve({ ready: true, revision: "old" }));
    expect(container.querySelector("button")?.disabled).toBe(true);
  });

  it("does not enable Claude copying without a completed snapshot revision", async () => {
    transcriptRevision = null;
    await render({ agent: "claude" });
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(shortcut().defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each(["new turn", "new completed response"])(
    "revalidates Claude before writing the clipboard after a %s",
    async (transition) => {
      await render({ agent: "claude" });
      vi.mocked(invoke)
        .mockResolvedValueOnce(markdown)
        .mockResolvedValueOnce({
          ready: transition === "new completed response",
          revision: "revision-2",
        });
      await act(async () => container.querySelector("button")!.click());
      expect(writeText).not.toHaveBeenCalled();
      expect(container.querySelector("button")?.disabled).toBe(true);
      expect(onError).toHaveBeenLastCalledWith(
        "Could not copy Markdown: Error: The session transcript changed. Wait for the latest response and try again.",
      );
    },
  );

  it("discards a Claude revalidation result after switching sessions", async () => {
    await render({ agent: "claude" });
    let resolve!: (value: { ready: boolean; revision: string }) => void;
    vi.mocked(invoke)
      .mockResolvedValueOnce(markdown)
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
    await act(async () => container.querySelector("button")!.click());
    await render({ agent: "claude", id: "another-session" });
    await act(async () => resolve({ ready: true, revision: "revision-1" }));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports Claude transcript, blank-response, and clipboard failures without claiming success", async () => {
    await render({ agent: "claude" });
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Transcript changed"));
    await act(async () => container.querySelector("button")!.click());
    expect(onError).toHaveBeenLastCalledWith(
      "Could not copy Markdown: Error: Transcript changed",
    );
    expect(writeText).not.toHaveBeenCalled();
    vi.mocked(invoke).mockResolvedValueOnce(" \r\n\t");
    await act(async () => container.querySelector("button")!.click());
    expect(onError).toHaveBeenLastCalledWith(
      "Could not copy Markdown: Error: No completed assistant response is available.",
    );
    expect(writeText).not.toHaveBeenCalled();
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    await act(async () => {
      shortcut();
    });
    expect(onError).toHaveBeenLastCalledWith(
      "Could not copy Markdown: Error: Permission denied",
    );
    expect(container.textContent).not.toContain("Copied");
  });

  it("surfaces Claude availability failures once and recovers after the transcript is readable", async () => {
    vi.mocked(invoke).mockRejectedValue(
      new Error("Cannot read Claude transcript"),
    );
    await render({ agent: "claude" });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      "Could not check response availability: Error: Cannot read Claude transcript",
    );
    expect(container.querySelector("button")?.disabled).toBe(true);
    vi.mocked(invoke).mockResolvedValue({ ready: true, revision: "recovered" });
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(container.querySelector("button")?.disabled).toBe(false);
  });
});
