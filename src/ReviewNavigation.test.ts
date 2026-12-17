// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SessionSidebar from "./SessionSidebar";
import SessionTabs from "./SessionTabs";
import { useReviewCounts } from "./ReviewChanges";
import type { ReviewCount, ReviewCounts } from "./review";
import type { Repository, Session } from "./types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const repository: Repository = {
  name: "App",
  path: "C:\\repo",
  branch: "main",
};
const shared: Session = {
  id: "shared",
  name: "Shared session",
  repository: repository.path,
  agent: "copilot",
};
const sharedOther: Session = {
  ...shared,
  id: "shared-other",
  name: "Another shared session",
  agent: "claude",
};
const isolated: Session = {
  ...shared,
  id: "isolated",
  name: "Separate worktree",
};
const unknown: Session = {
  ...shared,
  id: "unknown",
  name: "Unavailable scope",
};
const sessions = [shared, sharedOther, isolated, unknown];

describe("repository and worktree review navigation", () => {
  let host: HTMLDivElement;
  let root: Root;
  let results: Record<string, ReviewCount>;
  const onReviewSession = vi.fn();
  const onReviewRepository = vi.fn();
  let latest: ReviewCounts;

  function Navigation() {
    const counts = useReviewCounts([repository], sessions, true);
    latest = counts;
    const common = {
      sessions,
      unreadOnly: false,
      onChangeUnreadOnly: vi.fn(),
      onMarkRepositoryRead: vi.fn(),
      statuses: {},
      attentions: {},
      onReviewSession,
      reviewCounts: counts,
      onSelectSession: vi.fn(),
      onOpenNewSessionMenu: vi.fn(),
      onResumeSession: vi.fn(),
      onCloseSession: vi.fn(),
      onHoverSession: vi.fn(),
      onLeaveSession: vi.fn(),
      onContextMenuSession: vi.fn(),
    };
    const sidebar: ComponentProps<typeof SessionSidebar> = {
      ...common,
      repositories: [repository],
      waitingCount: 0,
      workingCount: 0,
      doneCount: 0,
      onJumpToAttention: vi.fn(),
      disabled: false,
      adding: false,
      theme: "dark",
      font: "mono",
      width: 320,
      autoHide: false,
      revealed: true,
      onToggleTheme: vi.fn(),
      onChangeFont: vi.fn(),
      onResizeWidth: vi.fn(),
      onToggleAutoHide: vi.fn(),
      onAddRepository: vi.fn(),
      onSelectRepository: vi.fn(),
      onReviewRepository,
      onReorderSession: vi.fn(),
      onRemoveRepository: vi.fn(),
      defaultAgent: "copilot",
    };
    return createElement(
      "div",
      {},
      createElement(SessionSidebar, sidebar),
      createElement(SessionTabs, {
        ...common,
        repository,
        sidebarAutoHide: false,
        onRevealSidebar: vi.fn(),
      }),
    );
  }

  async function render() {
    await act(async () => root.render(createElement(Navigation)));
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    results = {
      [repository.path]: {
        count: 1,
        root: repository.path,
        isRepository: true,
      },
      [shared.id]: { count: 1, root: repository.path, isRepository: true },
      [sharedOther.id]: { count: 1, root: repository.path, isRepository: true },
      [isolated.id]: {
        count: 3,
        root: "C:\\worktrees\\feature",
        isRepository: false,
      },
    };
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      expect(command).toBe("review_change_counts");
      const { targets } = args as {
        targets: { id?: string; repository: string }[];
      };
      return targets.map(
        (target) =>
          results[target.id ?? target.repository] ?? {
            error: "Recorded directory unavailable",
          },
      );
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

  it("shows shared changes once on the repository and separate worktrees on both session tab layouts", async () => {
    await render();
    const repoCount = host.querySelector<HTMLButtonElement>(
      ".repository-change-count",
    )!;
    expect(repoCount.textContent).toBe("1");
    expect(
      host.querySelector(`[aria-label="Review changes for ${shared.name}"]`),
    ).toBeNull();
    expect(
      host.querySelector(
        `[aria-label="Review worktree changes for ${sharedOther.name}"]`,
      ),
    ).toBeNull();
    const ownCount = host.querySelector<HTMLButtonElement>(
      `[aria-label="Review changes for ${isolated.name}"]`,
    )!;
    const horizontalCount = host.querySelector<HTMLButtonElement>(
      `[aria-label="Review worktree changes for ${isolated.name}"]`,
    )!;
    expect(ownCount.textContent).toBe("3");
    expect(horizontalCount.textContent).toBe("3");
    expect(
      ownCount.parentElement?.querySelector(".sidebar-session-close"),
    ).not.toBeNull();
    expect(
      host.querySelector(`[aria-label="Review changes for ${unknown.name}"]`)
        ?.textContent,
    ).toBe("!");
    await act(async () => repoCount.click());
    expect(onReviewRepository).toHaveBeenCalledExactlyOnceWith(repository);
    expect(onReviewSession).not.toHaveBeenCalled();
    await act(async () => horizontalCount.click());
    expect(onReviewSession).toHaveBeenCalledExactlyOnceWith(isolated);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("review_change_counts", {
      targets: [
        { scope: "repository", repository: repository.path },
        ...sessions.map((session) => ({
          scope: "session",
          id: session.id,
          repository: session.repository,
          agent: session.agent,
        })),
      ],
    });
  });

  it("updates badge placement when a session's actual worktree changes and does not infer scope from branch labels", async () => {
    await render();
    results[isolated.id] = { ...results[repository.path] };
    results[shared.id] = {
      count: 2,
      root: "C:\\worktrees\\other",
      isRepository: false,
    };
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(
      host.querySelector(`[aria-label="Review changes for ${isolated.name}"]`),
    ).toBeNull();
    expect(
      host.querySelector(
        `[aria-label="Review worktree changes for ${shared.name}"]`,
      )?.textContent,
    ).toBe("2");
    expect(latest.repositories[repository.path].count).toBe(1);
  });

  it("does not overlap pending batches and retries after a batch failure", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    await render();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("Count worker unavailable")));
    expect(latest.repositories[repository.path].error).toContain(
      "Count worker unavailable",
    );
    expect(latest.sessions[shared.id].error).toContain(
      "Count worker unavailable",
    );
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(latest.repositories[repository.path].count).toBe(1);
    expect(latest.sessions[isolated.id].count).toBe(3);
  });

  it("does not assign counts from a mismatched batch response", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await render();
    expect(latest.sessions[shared.id].error).toContain("does not match");
    expect(latest.repositories[repository.path].count).toBeUndefined();
  });
});
