// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type ReviewChanges from "./ReviewChanges";
import type ResumeModal from "./ResumeModal";
import type TerminalPane from "./TerminalPane";
import type { Repository, Session } from "./types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: vi.fn(),
  open: vi.fn(),
}));
vi.mock("./TerminalPane", () => ({
  default: ({ session, visible }: ComponentProps<typeof TerminalPane>) =>
    createElement("div", { hidden: !visible, "data-terminal": session.id }),
}));
vi.mock("./ResponseActions", () => ({ default: () => null }));
vi.mock("./StatusBar", () => ({ default: () => null }));
vi.mock("./ReviewChanges", () => ({
  default: ({
    session,
    repository,
    visible,
    onClose,
  }: ComponentProps<typeof ReviewChanges>) =>
    createElement(
      "section",
      {
        hidden: !visible,
        "data-review-target": session?.id ?? `repository:${repository?.path}`,
      },
      createElement("button", { onClick: onClose }, "Close Review changes"),
    ),
  useReviewCounts: (repositories: Repository[], sessions: Session[]) => ({
    repositories: Object.fromEntries(
      repositories.map((repo) => [
        repo.path,
        { root: repo.path, count: 1, isRepository: true },
      ]),
    ),
    sessions: Object.fromEntries(
      sessions.map((session) => [
        session.id,
        { root: `C:\\worktrees\\${session.id}`, count: 1, isRepository: false },
      ]),
    ),
  }),
}));
vi.mock("./ResumeModal", () => ({
  default: ({ onResumeManual }: ComponentProps<typeof ResumeModal>) =>
    createElement(
      "button",
      {
        onClick: () =>
          onResumeManual("33333333-3333-4333-8333-333333333333", "copilot"),
      },
      "Resume discovered session",
    ),
}));

const repository: Repository = { path: "C:\\repo", name: "Repository" };
const first: Session = {
  id: "11111111-1111-4111-8111-111111111111",
  repository: repository.path,
  name: "First worktree",
  agent: "copilot",
};
const second: Session = {
  ...first,
  id: "22222222-2222-4222-8222-222222222222",
  name: "Second worktree",
};

describe("app review scope routing", () => {
  let host: HTMLDivElement;
  let root: Root;

  async function render(sessions = [first, second]) {
    localStorage.setItem(
      "agent-tarmac.workspace.v1",
      JSON.stringify({
        repositories: [repository],
        sessions,
        selectedRepository: repository.path,
        selectedSessionId: sessions[0]?.id ?? null,
      }),
    );
    await act(async () => root.render(createElement(App)));
  }
  async function click(selector: string) {
    const element = host.querySelector<HTMLButtonElement>(selector);
    if (!element) throw new Error(`Missing button: ${selector}`);
    await act(async () => element.click());
  }
  async function key(key: string, shiftKey = true) {
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          ctrlKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  }
  function visibleReview() {
    return host.querySelector("[data-review-target]:not([hidden])");
  }
  async function openRepository() {
    await click(".repository-change-count");
    expect(visibleReview()?.getAttribute("data-review-target")).toBe(
      `repository:${repository.path}`,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "open_repository") return repository;
      if (command === "get_session_names") return [];
      if (command === "set_app_theme") return;
      throw new Error(`Unexpected command: ${command}`);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each(["close", "button", "shortcut"])(
    "returns to the active session after repository review is dismissed via %s",
    async (dismiss) => {
      await render();
      await openRepository();
      if (dismiss === "close")
        await click("[data-review-target]:not([hidden]) button");
      else if (dismiss === "button") await click(".review-toggle");
      else await key("D");
      expect(visibleReview()).toBeNull();
      await key("D");
      expect(visibleReview()?.getAttribute("data-review-target")).toBe(
        first.id,
      );
    },
  );

  it.each([false, true])(
    "leaves repository review when cycling sessions with Ctrl+Tab (reverse: %s)",
    async (reverse) => {
      await render();
      await openRepository();
      await key("Tab", reverse);
      expect(visibleReview()).toBeNull();
      await key("D");
      expect(visibleReview()?.getAttribute("data-review-target")).toBe(
        second.id,
      );
    },
  );

  it.each(["new", "resume"])(
    "leaves repository review when selecting a %s session",
    async (flow) => {
      await render();
      await openRepository();
      if (flow === "new") await key("T");
      else {
        await key("R");
        const resume = [...host.querySelectorAll("button")].find(
          (button) => button.textContent === "Resume discovered session",
        )!;
        await act(async () => resume.click());
      }
      expect(visibleReview()).toBeNull();
      await key("D");
      const state = JSON.parse(
        localStorage.getItem("agent-tarmac.workspace.v1")!,
      );
      expect(state.selectedSessionId).not.toBe(first.id);
      expect(state.selectedSessionId).not.toBe(second.id);
      expect(visibleReview()?.getAttribute("data-review-target")).toBe(
        state.selectedSessionId,
      );
    },
  );

  it("can close and reopen repository review when no session exists", async () => {
    await render([]);
    await openRepository();
    await key("D");
    expect(visibleReview()).toBeNull();
    await key("D");
    expect(visibleReview()?.getAttribute("data-review-target")).toBe(
      `repository:${repository.path}`,
    );
  });

  it("keeps repository review open when reselecting its repository heading", async () => {
    await render();
    await openRepository();
    await click(".repository-select");
    expect(visibleReview()?.getAttribute("data-review-target")).toBe(
      `repository:${repository.path}`,
    );
  });
});
