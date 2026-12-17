// @vitest-environment happy-dom
import { act, createElement, useEffect, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type TerminalPane from "./TerminalPane";
import type { Repository, Session, SessionName } from "./types";
import type { Workspace } from "./workspace";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: vi.fn(),
  open: vi.fn(),
}));
const lifecycle = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("./TerminalPane", () => ({
  default: ({
    session,
    visible,
    onStateChange,
  }: ComponentProps<typeof TerminalPane>) => {
    useEffect(() => {
      lifecycle.start(session.id);
      onStateChange?.(session.id, "running");
      return () => {
        lifecycle.stop(session.id);
      };
    }, [session.id, session.repository]);
    return createElement("div", {
      hidden: !visible,
      "data-terminal": session.id,
    });
  },
}));
vi.mock("./ResponseActions", () => ({ default: () => null }));
vi.mock("./StatusBar", () => ({ default: () => null }));
vi.mock("./ReviewChanges", () => ({
  default: () => null,
  useReviewCounts: () => ({ repositories: {}, sessions: {} }),
}));

const repo: Repository = { path: "C:\\repo", name: "App" };
const otherRepo: Repository = { path: "C:\\other", name: "Other" };
const first: Session = {
  id: "one",
  repository: repo.path,
  name: "First",
  agent: "copilot",
  pinned: true,
  unread: true,
};
const second: Session = {
  ...first,
  id: "two",
  name: "Second",
  pinned: false,
  unread: true,
};
const hidden: Session = {
  ...first,
  id: "three",
  name: "Hidden",
  pinned: false,
  unread: true,
};
const other: Session = {
  ...first,
  id: "other",
  name: "Other",
  repository: otherRepo.path,
};
const storageKey = "agent-tarmac.workspace.v1";

describe("manual unread reminders", () => {
  let host: HTMLDivElement;
  let root: Root;
  let focused: boolean;
  let metadata: SessionName[];
  function saved(): Workspace {
    return JSON.parse(localStorage.getItem(storageKey)!);
  }
  function unread(id: string) {
    return Boolean(
      saved().sessions.find((session) => session.id === id)?.unread,
    );
  }
  function element(selector: string): HTMLElement {
    const result = host.querySelector<HTMLElement>(selector);
    if (!result) throw new Error(`Missing ${selector}`);
    return result;
  }
  async function click(selector: string) {
    await act(async () => element(selector).click());
  }
  async function button(text: string) {
    const target = [...host.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === text,
    );
    if (!target) throw new Error(`Missing button ${text}`);
    await act(async () => target.click());
  }
  async function render(sessions = [first, second, hidden, other]) {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        repositories: [repo, otherRepo],
        sessions,
        selectedRepository: repo.path,
        selectedSessionId: first.id,
      }),
    );
    await act(async () => root.render(createElement(App)));
  }
  async function key(
    target: EventTarget,
    key: string,
    ctrlKey = false,
    shiftKey = false,
  ) {
    await act(async () =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          ctrlKey,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  }
  async function menu(
    surface: "sidebar" | "horizontal",
    id: string,
    keyboard = false,
  ) {
    const target = element(
      surface === "sidebar"
        ? `[data-session-id="${id}"] .sidebar-session`
        : `.horizontal-tab-trigger[aria-label^="${saved().sessions.find((session) => session.id === id)!.name},"]`,
    );
    if (keyboard) {
      await act(async () => target.focus());
      await key(target, "F10", false, true);
    } else {
      await act(async () =>
        target.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        ),
      );
    }
  }
  async function refresh() {
    await act(async () => window.dispatchEvent(new Event("focus")));
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    focused = true;
    metadata = [];
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    localStorage.clear();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "open_repository")
        return (args as { path: string }).path === repo.path ? repo : otherRepo;
      if (command === "get_session_names") return metadata;
      if (command === "set_app_theme" || command === "close_session") return;
      throw new Error(`Unexpected command ${command}`);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["sidebar", "horizontal"] as const)(
    "marks inactive sessions without navigation or process changes from the %s context menu",
    async (surface) => {
      await render();
      const before = saved();
      await menu(surface, second.id);
      await button("Mark as read");
      expect(saved()).toEqual({
        ...before,
        sessions: before.sessions.map((session) =>
          session.id === second.id ? { ...session, unread: false } : session,
        ),
      });
      await menu(surface, second.id, true);
      expect(document.activeElement?.textContent?.trim()).toBe(
        "Mark as unread",
      );
      await button("Mark as unread");
      expect(saved()).toEqual(before);
      expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith(first.id);
      expect(lifecycle.stop).not.toHaveBeenCalled();
      expect(
        vi.mocked(invoke).mock.calls.map(([command]) => command),
      ).not.toContain("rename_session");
    },
  );

  it.each(["sidebar", "horizontal", "keyboard"] as const)(
    "keeps an active manual reminder until focused leave-and-revisit using %s",
    async (surface) => {
      await render();
      await menu("sidebar", first.id);
      await button("Mark as read");
      await menu("horizontal", first.id);
      await button("Mark as unread");
      await click('.sidebar-session[aria-label="First, unread"]');
      await click('.horizontal-tab-trigger[aria-label="First, unread"]');
      await refresh();
      expect(unread(first.id)).toBe(true);
      if (surface === "keyboard") {
        await key(window, "Tab", true);
        await key(window, "Tab", true, true);
      } else {
        const prefix =
          surface === "sidebar"
            ? ".sidebar-session"
            : ".horizontal-tab-trigger";
        await click(`${prefix}[aria-label="Second, unread"]`);
        expect(unread(second.id)).toBe(false);
        await click(`${prefix}[aria-label="First, unread"]`);
      }
      expect(unread(first.id)).toBe(false);
      expect(saved().selectedSessionId).toBe(first.id);
    },
  );

  it("never clears on restore, background selection, refocus, hover or metadata/output updates", async () => {
    await render();
    expect(unread(first.id)).toBe(true);
    focused = false;
    await click('.sidebar-session[aria-label="Second, unread"]');
    expect(unread(second.id)).toBe(true);
    focused = true;
    await refresh();
    await act(async () =>
      element('[data-session-id="two"]').dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true }),
      ),
    );
    metadata = [
      {
        id: second.id,
        name: second.name,
        activity: "waiting",
        activityDetail: "Needs input",
        turnCount: 2,
      },
    ];
    await refresh();
    expect(unread(second.id)).toBe(true);
    expect(
      element('[data-session-id="two"] .attention-icon.waiting'),
    ).toBeTruthy();
    await menu("sidebar", second.id);
    await button("Mark as read");
    expect(
      element('[data-session-id="two"] .attention-icon.waiting'),
    ).toBeTruthy();
    expect(
      saved().sessions.find((session) => session.id === second.id)?.activity,
    ).toBe("waiting");
    await menu("sidebar", second.id);
    await button("Mark as unread");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    expect(unread(second.id)).toBe(true);
    expect(saved().selectedSessionId).toBe(second.id);
  });

  it("shows separate unread and waiting indicators with accessible labels in both themes and surfaces", async () => {
    await render();
    metadata = [{ id: first.id, name: first.name, activity: "waiting" }];
    await refresh();
    for (const selector of [".sidebar-session", ".horizontal-tab-trigger"]) {
      expect(
        element(`${selector}[aria-label="First, unread"] .unread-dot`).title,
      ).toBe("Unread");
      expect(
        element(
          `${selector}[aria-label="First, unread"] .attention-icon.waiting`,
        ),
      ).toBeTruthy();
    }
    expect(document.documentElement.dataset.theme).toBe("light");
    await click('[aria-label="Switch to dark theme"]');
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(host.querySelectorAll(".unread-dot")).toHaveLength(7);
    await menu("sidebar", second.id, true);
    await key(document.activeElement!, "End");
    expect(document.activeElement?.textContent?.trim()).toBe("Close session");
    await key(document.activeElement!, "Home");
    expect(document.activeElement?.textContent?.trim()).toBe("Mark as read");
    await key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(
      element('[data-session-id="two"] .sidebar-session'),
    );
    expect(saved().selectedSessionId).toBe(first.id);
  });

  it("counts and clears every repository reminder even while collapsed and search/unread filtered", async () => {
    await render();
    await button("Unread sessions");
    const input = element('[aria-label="Search sessions"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, "First");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll("[data-session-id]")).toHaveLength(1);
    expect(element(".sidebar .repository-unread-count").textContent).toBe("3");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[aria-label="Collapse App sessions"]');
    expect(host.querySelector('[data-session-id="one"]')).toBeNull();
    const before = saved();
    await click(".sidebar .repository-unread-count");
    expect(
      saved()
        .sessions.filter((session) => session.repository === repo.path)
        .every((session) => !session.unread),
    ).toBe(true);
    expect(unread(other.id)).toBe(true);
    expect(saved().selectedSessionId).toBe(before.selectedSessionId);
    expect(saved().sessions.map((session) => session.id)).toEqual(
      before.sessions.map((session) => session.id),
    );
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith(first.id);
    expect(lifecycle.stop).not.toHaveBeenCalled();
    expect(
      host.querySelector(".horizontal-tabs-repo .repository-unread-count"),
    ).toBeNull();
  });

  it("keeps the selected terminal mounted and active after its row disappears, and exposes an empty/all state with hidden sidebar", async () => {
    await render([{ ...first, unread: false }, second]);
    await button("Unread sessions");
    await click('.sidebar-session[aria-label="Second, unread"]');
    expect(unread(second.id)).toBe(false);
    expect(saved().selectedSessionId).toBe(second.id);
    expect(host.querySelectorAll("[data-session-id]")).toHaveLength(0);
    expect(host.querySelectorAll(".horizontal-tab")).toHaveLength(0);
    expect(element(`[data-terminal="${second.id}"]`).hidden).toBe(false);
    expect(element(`[data-terminal="${first.id}"]`).hidden).toBe(true);
    expect(lifecycle.stop).not.toHaveBeenCalled();
    expect(lifecycle.start.mock.calls).toEqual([[first.id], [second.id]]);
    expect(host.textContent).toContain("No unread sessions");
    await key(window, "b", true, true);
    await click(
      '.horizontal-tabs-bar .session-filter button[aria-pressed="false"]',
    );
    expect(host.querySelectorAll(".horizontal-tab")).toHaveLength(2);
    expect(element(`[data-terminal="${second.id}"]`).hidden).toBe(false);
    expect(lifecycle.start.mock.calls).toEqual([[first.id], [second.id]]);
  });

  it("creates read sessions without clearing the previous active reminder", async () => {
    await render();
    await key(window, "T", true, true);
    const newSession = saved().sessions.at(-1)!;
    expect(Boolean(newSession.unread)).toBe(false);
    expect(unread(first.id)).toBe(true);
  });

  it("keeps rename input focus when leaving the keyboard context menu", async () => {
    await render();
    await menu("sidebar", second.id, true);
    await button("Rename");
    expect(document.activeElement).toBe(element("#rename-input"));
    expect(saved().selectedSessionId).toBe(first.id);
  });

  it("restores the original focus after opening consecutive session context menus", async () => {
    await render();
    await menu("sidebar", first.id, true);
    await menu("horizontal", second.id);
    expect(element(".context-menu").getAttribute("aria-label")).toBe(
      "Actions for Second",
    );
    await key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(
      element('[data-session-id="one"] .sidebar-session'),
    );
    expect(saved().selectedSessionId).toBe(first.id);
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith(first.id);
  });

  it("clears the visible fallback session on repository revisit after closing its remembered session", async () => {
    vi.mocked(confirm).mockResolvedValue(true);
    await render();
    await menu("sidebar", first.id);
    await button("Close session");
    expect(saved().sessions.some((session) => session.id === first.id)).toBe(
      false,
    );
    await act(async () =>
      host.querySelectorAll<HTMLButtonElement>(".repository-select")[1].click(),
    );
    expect(unread(second.id)).toBe(true);
    await click(".repository-select");
    expect(saved().selectedSessionId).toBe(second.id);
    expect(unread(second.id)).toBe(false);
    expect(
      element(
        '.horizontal-tab-trigger[aria-label="Second, read"]',
      ).getAttribute("aria-selected"),
    ).toBe("true");
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith(first.id);
    expect(invoke).toHaveBeenCalledWith("close_session", { id: first.id });
  });

  it("uses focused read transitions across repository selection without starting dormant processes", async () => {
    await render();
    await act(async () => {
      const buttons =
        host.querySelectorAll<HTMLButtonElement>(".repository-select");
      buttons[1].click();
    });
    expect(unread(other.id)).toBe(false);
    expect(unread(first.id)).toBe(true);
    await click(".repository-select");
    expect(unread(first.id)).toBe(false);
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith(first.id);
  });

  it("does not acknowledge background done attention when a reminder is changed or bulk-cleared", async () => {
    await render();
    await click('.sidebar-session[aria-label="Second, unread"]');
    await click('.sidebar-session[aria-label="First, unread"]');
    metadata = [{ id: second.id, name: second.name, activity: "working" }];
    await refresh();
    metadata = [{ id: second.id, name: second.name, activity: "ready" }];
    await refresh();
    expect(
      element('[data-session-id="two"] .attention-icon.done'),
    ).toBeTruthy();
    await menu("sidebar", second.id);
    await button("Mark as unread");
    expect(
      element('[data-session-id="two"] .attention-icon.done'),
    ).toBeTruthy();
    await click(".sidebar .repository-unread-count");
    expect(unread(second.id)).toBe(false);
    expect(
      element('[data-session-id="two"] .attention-icon.done'),
    ).toBeTruthy();
    expect(saved().selectedSessionId).toBe(first.id);
  });
});
