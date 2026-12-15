// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReviewChanges from "./ReviewChanges";
import {
  isReviewDraft,
  readCodeSelection,
  selectedCode,
  selectionLabel,
} from "./review";
import type { ReviewDraft, ReviewFile, ReviewSnapshot } from "./review";
import type { Repository, Session } from "./types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const first: Session = {
  id: "session-one",
  name: "Fix authentication",
  repository: "C:\\repo",
  agent: "copilot",
};
const second: Session = {
  ...first,
  id: "session-two",
  name: "Review authentication",
  agent: "claude",
};
const third: Session = {
  ...first,
  id: "session-three",
  repository: "C:\\other",
  name: "Other worktree",
};
const sharedRepository: Repository = {
  path: first.repository,
  name: "Shared repo",
};

function file(path: string, comparison = "unstaged"): ReviewFile {
  return {
    id: JSON.stringify([comparison, path]),
    path,
    originalPath: null,
    comparison,
    status: "M",
    fingerprint: `fingerprint-${path}`,
    notice: null,
    hunks: [
      {
        header: "@@ -1,2 +1,2 @@",
        rows: [
          { kind: "del", oldLine: 1, newLine: null, text: "const before = 1;" },
          { kind: "add", oldLine: null, newLine: 1, text: "const after = 2;" },
          { kind: "context", oldLine: 2, newLine: 2, text: "finish();" },
        ],
      },
    ],
  };
}
function snapshot(session: Session): ReviewSnapshot {
  return {
    sessionId: session.id,
    isRepository: false,
    root: session.repository,
    branch: "feature",
    head: "abcd",
    totalFiles: 2,
    files: [file("src/auth.ts"), file("src/auth.test.ts")],
    notice: null,
  };
}

describe("session-bound review panel", () => {
  let host: HTMLDivElement;
  let root: Root;
  let states: Record<string, ReviewSnapshot>;
  const writeText = vi.fn();
  const focusCli = vi.fn();
  const scrollIntoView = vi.fn();

  async function render(active = first.id) {
    await act(async () => {
      root.render(
        createElement(
          "div",
          {},
          ...[first, second, third].map((session) =>
            createElement(ReviewChanges, {
              key: session.id,
              session,
              visible: session.id === active,
              onClose: vi.fn(),
              onFocusCli: () => focusCli(session),
            }),
          ),
          createElement(ReviewChanges, {
            key: "repository",
            repository: sharedRepository,
            visible: active === sharedRepository.path,
            onClose: vi.fn(),
          }),
        ),
      );
    });
  }
  function panel(id = first.id) {
    return host.querySelector<HTMLElement>(
      id === sharedRepository.path
        ? `[aria-label="Repository changes for ${sharedRepository.name}"]`
        : `[aria-label="Review changes for ${[first, second, third].find((s) => s.id === id)!.name}"]`,
    )!;
  }
  function button(label: string, element: HTMLElement = panel()) {
    const result = [
      ...element.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (b) => b.textContent === label || b.getAttribute("aria-label") === label,
    );
    if (!result) throw new Error(`Missing button: ${label}`);
    return result;
  }
  async function click(label: string, element = panel()) {
    await act(async () => button(label, element).click());
  }
  async function edit(text: string, element = panel()) {
    await act(async () => {
      const input = element.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function draft(text = "Please retry once", id = first.id) {
    const element = panel(id);
    await click("Comment on hunk", element);
    await edit(text, element);
  }

  async function select(
    row: number,
    start: number,
    end: number,
    notify = true,
  ) {
    await act(async () => {
      const editor = panel().querySelector<HTMLElement>(".review-code")!;
      if (notify)
        editor.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 7,
            bubbles: true,
          }),
        );
      const text = editor.querySelectorAll("[data-code-row]")[row].firstChild!;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      if (notify)
        editor.dispatchEvent(
          new PointerEvent("pointerup", { pointerId: 7, bubbles: true }),
        );
    });
  }

  async function shortcut(
    element: HTMLElement,
    options: KeyboardEventInit = {},
  ) {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "C",
      ctrlKey: true,
      shiftKey: true,
      ...options,
    });
    await act(async () => {
      element.dispatchEvent(event);
    });
    return event;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    writeText.mockResolvedValue(undefined);
    states = Object.fromEntries(
      [first, second, third].map((s) => [s.id, snapshot(s)]),
    );
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "review_changes") {
        const target = (args as { target: { id?: string } }).target;
        return target.id
          ? states[target.id]
          : { ...states[first.id], sessionId: null, isRepository: true };
      }
      if (command === "prepare_review_feedback")
        return "Validated original-session context";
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
    window.getSelection()?.removeAllRanges();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resizes from the left edge with drag, keyboard steps and reset while preserving the draft and scroll", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          this.classList.contains("review-panel") ? 560 : 1000,
          600,
        );
      },
    );
    await render();
    await draft();
    const scroll = panel().querySelector<HTMLElement>(".review-scroll")!;
    scroll.scrollTop = 320;
    const handle = panel().querySelector<HTMLElement>(
      '[aria-label="Resize Review changes"]',
    )!;
    const drag = async (x: number) =>
      act(async () => {
        window.dispatchEvent(
          new PointerEvent("pointermove", { pointerId: 1, clientX: x }),
        );
      });
    await act(async () => {
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          button: 2,
          pointerId: 1,
          clientX: 700,
          bubbles: true,
        }),
      );
    });
    expect(document.body.classList.contains("resizing-review")).toBe(false);
    await act(async () => {
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          button: 0,
          pointerId: 1,
          clientX: 700,
          bubbles: true,
        }),
      );
    });
    expect(document.body.classList.contains("resizing-review")).toBe(true);
    await drag(600);
    expect(panel().style.flexBasis).toBe("660px");
    await drag(-1000);
    expect(panel().style.flexBasis).toBe("820px");
    await drag(2000);
    expect(panel().style.flexBasis).toBe("340px");
    await act(async () =>
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 })),
    );
    expect(document.body.classList.contains("resizing-review")).toBe(false);
    const key = async (key: string) =>
      act(async () => {
        handle.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });
    await key("ArrowLeft");
    expect(panel().style.flexBasis).toBe("356px");
    await key("ArrowRight");
    expect(panel().style.flexBasis).toBe("340px");
    await key("Home");
    expect(panel().style.flexBasis).toBe("560px");
    await key("ArrowLeft");
    await act(async () =>
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    expect(panel().style.flexBasis).toBe("560px");
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
    expect(scroll.scrollTop).toBe(320);
    expect(handle.getAttribute("aria-valuemin")).toBe("340");
    expect(handle.getAttribute("aria-valuemax")).toBe("820");
  });

  it("restores review-specific widths and adapts to container changes without overwriting the preferred width", async () => {
    let containerWidth = 1000;
    let measure = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          measure = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, containerWidth, 600),
    );
    await render();
    const handle = panel().querySelector<HTMLElement>(
      '[aria-label="Resize Review changes"]',
    )!;
    await act(async () =>
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      ),
    );
    expect(panel().style.flexBasis).toBe("576px");
    containerWidth = 460;
    await act(async () => measure());
    expect(panel().style.flexBasis).toBe("280px");
    expect(handle.getAttribute("aria-valuemax")).toBe("280");
    containerWidth = 1000;
    await act(async () => measure());
    expect(panel().style.flexBasis).toBe("576px");
    await render(second.id);
    expect(panel(second.id).style.flexBasis).toBe("560px");
    await render(first.id);
    expect(panel().style.flexBasis).toBe("576px");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(panel().style.flexBasis).toBe("576px");
  });

  it("persists a dragged width only when the resize finishes", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          this.classList.contains("review-panel") ? 560 : 1000,
          600,
        );
      },
    );
    await render();
    await draft();
    const key = "agent-tarmac.review.v1:copilot:session-one";
    const before = localStorage.getItem(key);
    const handle = panel().querySelector<HTMLElement>(
      '[aria-label="Resize Review changes"]',
    )!;
    await act(async () =>
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          button: 0,
          pointerId: 1,
          clientX: 700,
          bubbles: true,
        }),
      ),
    );
    for (const clientX of [690, 650, 600]) {
      await act(async () =>
        window.dispatchEvent(
          new PointerEvent("pointermove", { pointerId: 1, clientX }),
        ),
      );
      expect(localStorage.getItem(key)).toBe(before);
    }
    expect(panel().style.flexBasis).toBe("660px");
    await act(async () =>
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 })),
    );
    expect(JSON.parse(localStorage.getItem(key)!).width).toBe(660);
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
  });

  it("cleans up an interrupted resize on blur, pointer cancellation, hide and unmount", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 1000, 600),
    );
    await render();
    const begin = async () =>
      act(async () => {
        panel()
          .querySelector<HTMLElement>('[aria-label="Resize Review changes"]')!
          .dispatchEvent(
            new PointerEvent("pointerdown", {
              button: 0,
              pointerId: 1,
              clientX: 700,
              bubbles: true,
            }),
          );
      });
    await begin();
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(document.body.classList.contains("resizing-review")).toBe(false);
    await begin();
    await act(async () =>
      window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })),
    );
    expect(document.body.classList.contains("resizing-review")).toBe(false);
    await begin();
    await render(second.id);
    expect(document.body.classList.contains("resizing-review")).toBe(false);
    const width = panel().style.flexBasis;
    await act(async () =>
      window.dispatchEvent(
        new PointerEvent("pointermove", { pointerId: 1, clientX: 0 }),
      ),
    );
    expect(panel().style.flexBasis).toBe(width);
    await render(first.id);
    await begin();
    await act(async () => root.unmount());
    root = createRoot(host);
    expect(document.body.classList.contains("resizing-review")).toBe(false);
  });

  it("defaults to all continuous file diffs, filters and collapses independently without losing drafts", async () => {
    await render();
    expect(panel().querySelectorAll(".review-file")).toHaveLength(2);
    expect(button("All files (2)").getAttribute("aria-pressed")).toBe("true");
    expect(
      [...panel().querySelectorAll(".review-group-label")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Staged (0)", "Unstaged (2)", "Untracked (0)"]);
    expect(panel().textContent).toContain(
      "Select code, add an optional comment",
    );
    expect(
      panel().querySelector(".review-code")?.getAttribute("contenteditable"),
    ).toBe("true");
    expect(panel().querySelector(".review-line button")).toBeNull();
    expect(panel().querySelector(".review-comment")).toBeNull();
    expect(panel().querySelector(".review-comment-reopen")).toBeNull();
    await draft();
    expect(panel().textContent).not.toContain("Instructions are optional.");
    await click("M src/auth.test.ts · unstaged");
    expect(panel().querySelectorAll(".review-file")).toHaveLength(1);
    await click("All files (2)");
    expect(panel().querySelector("textarea")).toBeNull();
    await click("M src/auth.ts · unstaged · draft");
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
    await click("All files (2)");
    await act(async () =>
      panel().querySelector<HTMLButtonElement>(".review-file-heading")!.click(),
    );
    expect(
      panel()
        .querySelector(".review-file-heading")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    await act(async () =>
      panel().querySelector<HTMLButtonElement>(".review-file-heading")!.click(),
    );
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
  });

  it("groups comparisons with counts and baselines while keeping a partially staged file's drafts independent", async () => {
    const conflict = file("conflict.ts", "conflict");
    conflict.hunks = [];
    conflict.notice = "Resolve the conflict before line-based review.";
    states[first.id] = {
      ...snapshot(first),
      totalFiles: 3,
      files: [
        file("src/auth.ts", "unstaged"),
        file("new.ts", "untracked"),
        conflict,
        file("src/auth.ts", "staged"),
      ],
    };
    await render();
    expect(button("All files (3)").getAttribute("aria-pressed")).toBe("true");
    expect(
      [...panel().querySelectorAll(".review-group-label")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Staged (1)", "Unstaged (1)", "Untracked (1)", "Conflicts (1)"]);
    const groups = [
      ...panel().querySelectorAll<HTMLElement>(".review-change-group"),
    ];
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Staged changes",
      "Unstaged changes",
      "Untracked changes",
      "Conflicts",
    ]);
    expect(
      groups.map(
        (group) =>
          group.querySelector(".review-group-heading small")?.textContent,
      ),
    ).toEqual([
      "HEAD → index",
      "Index → working tree",
      "New files",
      "Unmerged files",
    ]);
    for (const [index, label] of [
      "Staged",
      "Unstaged",
      "Untracked",
      "Conflicts",
    ].entries()) {
      expect(groups[index].querySelectorAll(".review-file")).toHaveLength(1);
      expect(
        groups[index].querySelector(".review-comparison-label")?.textContent,
      ).toBe(label);
    }
    expect(groups[3].querySelector(".review-warning")?.textContent).toContain(
      "Resolve the conflict",
    );
    await draft("Review the staged edit");
    await click("M src/auth.ts · unstaged");
    expect(panel().querySelectorAll(".review-change-group")).toHaveLength(1);
    expect(
      panel().querySelector(".review-change-group")?.getAttribute("aria-label"),
    ).toBe("Unstaged changes");
    expect(panel().querySelector("textarea")).toBeNull();
    await draft("Review the unstaged edit");
    await click("M src/auth.ts · staged · draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Review the staged edit",
    );
    await click("All files (3)");
    expect(panel().querySelectorAll("textarea")).toHaveLength(1);
    expect(panel().querySelector(".review-comment select")).toBeNull();
    await click("M src/auth.ts · unstaged · draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Review the unstaged edit",
    );
    await shortcut(panel().querySelector("textarea")!);
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        fileId: file("src/auth.ts", "unstaged").id,
        comment: "Review the unstaged edit",
      }),
    });
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(panel().querySelector(".review-comment")).toBeNull();
    await click("M src/auth.ts · unstaged · draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Review the unstaged edit",
    );
    await click("M src/auth.ts · staged · draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Review the staged edit",
    );
    await click("Discard draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Review the unstaged edit",
    );
  });

  it("keeps drafts separate for sessions sharing a worktree and for another repository", async () => {
    await render();
    await draft("First agent's comment");
    await render(second.id);
    expect(panel(second.id).querySelector("textarea")).toBeNull();
    await draft("Second agent's comment", second.id);
    await render(third.id);
    expect(panel(third.id).textContent).toContain("C:\\other");
    await draft("Different repository", third.id);
    await render(first.id);
    expect(panel().querySelector("textarea")?.value).toBe(
      "First agent's comment",
    );
    expect(panel(second.id).querySelector("textarea")?.value).toBe(
      "Second agent's comment",
    );
    expect(panel(third.id).querySelector("textarea")?.value).toBe(
      "Different repository",
    );
    expect(panel(second.id).hidden).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("write_session", expect.anything());
  });

  it("reviews and copies repository context without claiming a session and preserves existing session drafts", async () => {
    await render();
    await draft("Existing session draft");
    await render(sharedRepository.path);
    const repositoryPanel = panel(sharedRepository.path);
    expect(
      repositoryPanel.querySelector(".review-header")?.textContent,
    ).toContain("Repository changes (2)");
    expect(
      repositoryPanel.querySelector(".review-scope")?.textContent,
    ).toContain("Shared checkout");
    expect(repositoryPanel.querySelector("textarea")).toBeNull();
    await draft("Shared repository draft", sharedRepository.path);
    expect(
      repositoryPanel.querySelector(".review-comment-target")?.textContent,
    ).toContain("Repository: Shared repo");
    expect(repositoryPanel.textContent).not.toContain("Focus original");
    expect(repositoryPanel.textContent).not.toContain(first.id);
    await click("Copy context for CLI", repositoryPanel);
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        target: { scope: "repository", repository: sharedRepository.path },
        root: sharedRepository.path,
        comment: "Shared repository draft",
      }),
    });
    await render(first.id);
    expect(panel().querySelector("textarea")?.value).toBe(
      "Existing session draft",
    );
    expect(panel().querySelector(".review-delivery")).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(sharedRepository.path);
    expect(
      panel(sharedRepository.path).querySelector(".review-comment"),
    ).toBeNull();
    await click(
      "M src/auth.ts · unstaged · draft",
      panel(sharedRepository.path),
    );
    expect(panel(sharedRepository.path).querySelector("textarea")?.value).toBe(
      "Shared repository draft",
    );
    await render(first.id);
    expect(panel().querySelector(".review-comment")).toBeNull();
    await click("M src/auth.ts · unstaged · draft");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Existing session draft",
    );
  });

  it("clearly labels session-bound reviews of a shared checkout without replacing session draft identity", async () => {
    states[first.id].isRepository = true;
    await render();
    expect(panel().querySelector(".review-header")?.textContent).toContain(
      "Repository changes",
    );
    expect(panel().querySelector(".review-scope")?.textContent).toContain(
      "shared by sessions",
    );
    await draft();
    expect(
      panel().querySelector(".review-comment-target")?.textContent,
    ).toContain("Session:");
    await click("Copy context for CLI");
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        target: {
          scope: "session",
          id: first.id,
          repository: first.repository,
          agent: first.agent,
        },
      }),
    });
  });

  it("restores filters after remount but opens saved drafts only on an explicit file action", async () => {
    await render();
    await draft();
    await click("M src/auth.ts · unstaged · draft");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(panel().querySelectorAll(".review-file")).toHaveLength(1);
    expect(panel().querySelector(".review-comment")).toBeNull();
    expect(panel().querySelector(".review-comment-reopen")).toBeNull();
    await click("M src/auth.ts · unstaged · draft");
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
  });

  it.each([false, true])(
    "keeps a restored draft dormant through initial browsing and refresh (legacy state: %s)",
    async (legacy) => {
      await render();
      await select(1, 6, 11);
      await edit("Saved selection comment");
      await click("Copy context for CLI");
      await act(async () => root.unmount());
      if (legacy) {
        const key = "agent-tarmac.review.v1:copilot:session-one";
        const saved = JSON.parse(localStorage.getItem(key)!);
        delete saved.activeDraft;
        localStorage.setItem(key, JSON.stringify(saved));
      }
      window.getSelection()!.removeAllRanges();
      root = createRoot(host);
      await render();
      await click("Refresh changes");
      await click("All files (2)");
      await act(async () =>
        panel().querySelector<HTMLElement>(".review-code")!.click(),
      );
      await render(second.id);
      await render(first.id);
      expect(panel().querySelector(".review-comment")).toBeNull();
      expect(panel().querySelector(".review-comment-reopen")).toBeNull();
      await select(1, 6, 11);
      expect(panel().querySelector("textarea")?.value).toBe(
        "Saved selection comment",
      );
      expect(panel().querySelector(".review-delivery")).toBeNull();
      await select(2, 0, 6);
      expect(panel().querySelector("textarea")?.value).toBe("");
    },
  );

  it("floats selected context and allows copying without instructions before explicitly focusing its original CLI", async () => {
    await render();
    await click("Comment on hunk");
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(panel().querySelector(".review-comment")?.parentElement).toBe(
      panel(),
    );
    expect(panel().querySelector("textarea")?.placeholder).toContain(
      "Optional",
    );
    expect(button("Copy context for CLI").disabled).toBe(false);
    expect(
      button("Copy context for CLI").getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Shift+C");
    expect(
      button("Copy context for CLI").querySelector("kbd")?.textContent,
    ).toBe("Ctrl+Shift+C");
    expect(button("Copy context for CLI").title).toBe(
      "Copy selected code, diff context, and your comment to paste into your CLI.",
    );
    expect(panel().querySelector(".review-shortcuts")?.textContent).toBe(
      "Ctrl+C copies selected text · Ctrl+Shift+C copies context and comment.",
    );
    expect(button("Focus original CLI").disabled).toBe(true);
    await click("Copy context for CLI");
    expect(invoke).toHaveBeenCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        comment: "",
        target: {
          scope: "session",
          id: first.id,
          repository: first.repository,
          agent: "copilot",
        },
      }),
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "Validated original-session context",
    );
    expect(focusCli).not.toHaveBeenCalled();
    await click("Focus original CLI");
    expect(focusCli).toHaveBeenCalledExactlyOnceWith(first);
    expect(invoke).not.toHaveBeenCalledWith("write_session", expect.anything());
  });

  it("keeps the composer outside a long diff without scrolling or disturbing its native selection", async () => {
    states[first.id].files[0].hunks[0].rows = Array.from(
      { length: 200 },
      (_, index) => ({
        kind: "add",
        oldLine: null,
        newLine: index + 1,
        text: `const value${index} = ${index};`,
      }),
    );
    await render();
    const scroll = panel().querySelector<HTMLElement>(".review-scroll")!;
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    scroll.scrollTop = 620;
    await select(20, 6, 13);
    expect(scroll.querySelector(".review-comment")).toBeNull();
    expect(scroll.querySelector("textarea")).toBeNull();
    expect(panel().querySelector(".review-comment")?.parentElement).toBe(
      panel(),
    );
    expect(panel().querySelector(".review-code")).toBe(editor);
    expect(window.getSelection()?.toString()).toBe("value20");
    expect(scroll.scrollTop).toBe(620);
    expect(scrollIntoView).not.toHaveBeenCalled();
    await edit("Only this selection");
    await click("Copy context for CLI");
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        selection: {
          hunk: 0,
          startRow: 20,
          endRow: 20,
          startColumn: 6,
          endColumn: 13,
        },
        comment: "Only this selection",
      }),
    });
  });

  it("copies the current native selection with the shortcut before selection state updates, clearing a previous selection's comment", async () => {
    await render();
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    await select(1, 6, 11, false);
    expect(panel().querySelector("textarea")).toBeNull();
    expect((await shortcut(editor)).defaultPrevented).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        fileId: file("src/auth.ts").id,
        selection: {
          hunk: 0,
          startRow: 1,
          endRow: 1,
          startColumn: 6,
          endColumn: 11,
        },
        comment: "",
      }),
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "Validated original-session context",
    );
    await edit("Comment for previous selection");
    await select(2, 0, 6, false);
    await shortcut(editor);
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        selection: {
          hunk: 0,
          startRow: 2,
          endRow: 2,
          startColumn: 0,
          endColumn: 6,
        },
        comment: "",
      }),
    });
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "finish",
    );
  });

  it("hides and reopens the same draft without losing its comment, but clears it and copy state on different lines", async () => {
    await render();
    await select(1, 6, 11);
    await edit("Comment for after");
    await click("Copy context for CLI");
    await select(1, 6, 11);
    expect(panel().querySelector("textarea")?.value).toBe("Comment for after");
    expect(panel().querySelector(".review-delivery.copied")).not.toBeNull();
    await click("Hide comment composer");
    expect(panel().querySelector(".review-comment")).toBeNull();
    await click("Comment on selection");
    expect(panel().querySelector("textarea")?.value).toBe("Comment for after");
    await click("Hide comment composer");
    await select(2, 0, 6);
    expect(panel().querySelector("textarea")?.value).toBe("");
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "finish",
    );
    expect(panel().querySelector(".review-delivery")).toBeNull();
    expect(panel().querySelector(".review-comment-reopen")).toBeNull();
  });

  it("hides on code or gutter clicks without discarding the draft and reopens only for selection or context-copy actions", async () => {
    await render();
    await select(1, 6, 11);
    await edit("Keep until a new selection");
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    await act(async () => {
      window.getSelection()!.removeAllRanges();
      editor.click();
    });
    expect(panel().querySelector(".review-comment")).toBeNull();
    await click("Comment on selection");
    expect(panel().querySelector("textarea")?.value).toBe(
      "Keep until a new selection",
    );
    await select(1, 6, 11);
    await act(async () => {
      editor.querySelector<HTMLElement>(".review-gutter")!.click();
      editor.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Control", bubbles: true }),
      );
    });
    expect(panel().querySelector(".review-comment")).toBeNull();
    await shortcut(editor);
    expect(panel().querySelector("textarea")?.value).toBe(
      "Keep until a new selection",
    );
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "Validated original-session context",
    );
    await act(async () => {
      window.getSelection()!.removeAllRanges();
      editor.click();
    });
    await select(2, 0, 6, false);
    await act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: "ArrowRight",
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(panel().querySelector("textarea")?.value).toBe("");
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "finish",
    );
  });

  it("keeps ordinary copying text-only and does not intercept terminal keys or another file's shortcut", async () => {
    await render();
    await select(1, 6, 11);
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    expect(
      (await shortcut(editor, { shiftKey: false, key: "c" })).defaultPrevented,
    ).toBe(false);
    const setData = vi.fn();
    const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copyEvent, "clipboardData", { value: { setData } });
    await act(async () => {
      editor.dispatchEvent(copyEvent);
    });
    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "after");
    expect(writeText).not.toHaveBeenCalled();
    // A terminal is a sibling, never part of a review shortcut's event path.
    const terminal = document.createElement("textarea");
    host.append(terminal);
    expect((await shortcut(terminal)).defaultPrevented).toBe(false);
    const otherEditor =
      panel().querySelectorAll<HTMLElement>(".review-code")[1];
    await shortcut(otherEditor);
    await render(second.id);
    expect((await shortcut(editor)).defaultPrevented).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith(
      "prepare_review_feedback",
      expect.anything(),
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("runs repository comment shortcuts through validation once and blocks stale drafts and refresh errors", async () => {
    await render(sharedRepository.path);
    const element = panel(sharedRepository.path);
    await draft("Repository instructions", sharedRepository.path);
    const input = element.querySelector("textarea")!;
    let resolve!: (value: string) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    await shortcut(input, { repeat: true });
    expect(invoke).not.toHaveBeenCalledWith(
      "prepare_review_feedback",
      expect.anything(),
    );
    await shortcut(input);
    await shortcut(input);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([command]) => command === "prepare_review_feedback",
        ),
    ).toHaveLength(1);
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        target: { scope: "repository", repository: sharedRepository.path },
        comment: "Repository instructions",
      }),
    });
    await act(async () => resolve("Validated repository context"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "Validated repository context",
    );
    states[first.id] = structuredClone(states[first.id]);
    states[first.id].files[0].fingerprint = "changed";
    await click("Refresh changes", element);
    await shortcut(input);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([command]) => command === "prepare_review_feedback",
        ),
    ).toHaveLength(1);
    await click("Comment on hunk", element);
    vi.mocked(invoke).mockRejectedValueOnce("Repository unavailable");
    await click("Refresh changes", element);
    await shortcut(input);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it("restores scroll position without reading hidden panel layout during cleanup", async () => {
    await render();
    const element = panel().querySelector<HTMLDivElement>(".review-scroll")!;
    let position = 300;
    Object.defineProperty(element, "scrollTop", {
      get: () => (panel().hidden ? 0 : position),
      set: (value: number) => {
        position = value;
      },
    });
    await act(async () => element.dispatchEvent(new Event("scroll")));
    await render(second.id);
    await render(first.id);
    expect(element.scrollTop).toBe(300);
  });

  it("validates and copies only the original session/file while switching sessions during the request", async () => {
    await render();
    await draft();
    let resolve!: (value: string) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    await shortcut(panel().querySelector("textarea")!);
    expect(panel().textContent).toContain("Validating");
    await render(second.id);
    await act(async () =>
      resolve("Session: session-one\nFile: src/auth.ts\nPlease retry once"),
    );
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "Session: session-one\nFile: src/auth.ts\nPlease retry once",
    );
    expect(invoke).toHaveBeenCalledWith("prepare_review_feedback", {
      feedback: {
        target: {
          scope: "session",
          id: first.id,
          repository: first.repository,
          agent: "copilot",
        },
        root: first.repository,
        fileId: file("src/auth.ts").id,
        fingerprint: "fingerprint-src/auth.ts",
        selection: {
          hunk: 0,
          startRow: 0,
          endRow: 2,
          startColumn: 0,
          endColumn: 9,
        },
        comment: "Please retry once",
      },
    });
    expect(panel().textContent).toContain("Context copied to clipboard.");
    expect(panel(second.id).textContent).not.toContain(
      "Context copied to clipboard.",
    );
    expect(focusCli).not.toHaveBeenCalled();
    await render(first.id);
    await click("Focus original CLI");
    expect(focusCli).toHaveBeenCalledExactlyOnceWith(first);
    expect(invoke).not.toHaveBeenCalledWith("write_session", expect.anything());
  });

  it("cancels validation without copying or clearing the draft", async () => {
    await render();
    await draft();
    let resolve!: (value: string) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    await click("Copy context for CLI");
    await click("Cancel copy");
    await act(async () => resolve("cancelled context"));
    expect(writeText).not.toHaveBeenCalled();
    expect(panel().textContent).toContain("Copy cancelled");
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
  });

  it("rejects stale context and immediately adopts a fresh selection without confirmation", async () => {
    await render();
    await draft();
    vi.mocked(invoke).mockRejectedValueOnce(
      "Selected file or baseline changed",
    );
    await click("Copy context for CLI");
    expect(writeText).not.toHaveBeenCalled();
    expect(panel().textContent).toContain("Could not copy context");
    states[first.id] = structuredClone(states[first.id]);
    states[first.id].files[0].fingerprint = "changed";
    await click("Refresh changes");
    expect(button("Copy context for CLI").disabled).toBe(true);
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
    await click("Comment on hunk");
    expect(panel().querySelector('[role="dialog"]')).toBeNull();
    expect(button("Copy context for CLI").disabled).toBe(false);
    expect(panel().querySelector("textarea")?.value).toBe("");
  });

  it("always uses the newest partial-line selection while clearing instructions and prior copied context", async () => {
    await render();
    await draft();
    await click("Copy context for CLI");
    await select(1, 6, 11);
    expect(panel().querySelector('[role="dialog"]')).toBeNull();
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "after",
    );
    expect(panel().querySelector("textarea")?.value).toBe("");
    expect(panel().querySelector(".review-delivery.copied")).toBeNull();
    await click("Copy context for CLI");
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        selection: {
          hunk: 0,
          startRow: 1,
          endRow: 1,
          startColumn: 6,
          endColumn: 11,
        },
        comment: "",
      }),
    });
    await select(2, 0, 6);
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "finish",
    );
    expect(panel().querySelector('[role="dialog"]')).toBeNull();
  });

  it("captures a selection released outside the diff and replaces the previous draft", async () => {
    await render();
    await draft();
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    await act(async () =>
      editor.dispatchEvent(
        new PointerEvent("pointerdown", {
          button: 0,
          pointerId: 7,
          bubbles: true,
        }),
      ),
    );
    await select(1, 6, 11, false);
    await act(async () =>
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 8 })),
    );
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
    await act(async () =>
      document.body.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 7, bubbles: true }),
      ),
    );
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "after",
    );
    expect(panel().querySelector("textarea")?.value).toBe("");
    await click("Copy context for CLI");
    expect(invoke).toHaveBeenLastCalledWith("prepare_review_feedback", {
      feedback: expect.objectContaining({
        selection: {
          hunk: 0,
          startRow: 1,
          endRow: 1,
          startColumn: 6,
          endColumn: 11,
        },
        comment: "",
      }),
    });
  });

  it.each(["pointercancel", "blur", "hide", "unmount"])(
    "cleans up an unfinished selection on %s",
    async (finish) => {
      await render();
      const editor = panel().querySelector<HTMLElement>(".review-code")!;
      await act(async () =>
        editor.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 7,
            bubbles: true,
          }),
        ),
      );
      await select(1, 6, 11, false);
      if (finish === "hide") await render(second.id);
      else if (finish === "unmount") {
        await act(async () => root.unmount());
        root = createRoot(host);
      } else {
        await act(async () =>
          window.dispatchEvent(new PointerEvent(finish, { pointerId: 7 })),
        );
      }
      await act(async () =>
        window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7 })),
      );
      if (finish === "unmount") await render();
      expect(panel().querySelector(".review-comment")).toBeNull();
    },
  );

  it("blocks modified deletion/enter keys and native editing beforeinput without blocking navigation or copy", async () => {
    await render();
    const editor = panel().querySelector<HTMLElement>(".review-code")!;
    for (const key of ["Backspace", "Delete", "Enter"]) {
      for (const modifiers of [
        {},
        { ctrlKey: true },
        { metaKey: true },
        { ctrlKey: true, shiftKey: true },
      ]) {
        const event = new KeyboardEvent("keydown", {
          key,
          ...modifiers,
          bubbles: true,
          cancelable: true,
        });
        await act(async () => editor.dispatchEvent(event));
        expect(event.defaultPrevented).toBe(true);
      }
    }
    for (const inputType of [
      "deleteWordBackward",
      "deleteWordForward",
      "insertFromPaste",
      "insertCompositionText",
      "historyUndo",
    ]) {
      const event = new InputEvent("beforeinput", {
        inputType,
        data: "replacement",
        bubbles: true,
        cancelable: true,
      });
      await act(async () => editor.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
    }
    for (const options of [
      { key: "ArrowRight", shiftKey: true },
      { key: "c", ctrlKey: true },
    ]) {
      const event = new KeyboardEvent("keydown", {
        ...options,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => editor.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
    }
    expect(editor.querySelector("[data-code-row]")?.textContent).toBe(
      "const before = 1;",
    );
  });

  it.each([0, 1])(
    "disables whole-hunk comments for %s empty-text rows",
    async (rows) => {
      states[first.id].files[0].hunks[0].rows = rows
        ? [{ kind: "add", oldLine: null, newLine: 1, text: "" }]
        : [];
      await render();
      const action = button("Comment on hunk");
      expect(action.disabled).toBe(true);
      expect(action.title).toContain("no selectable code text");
      await act(async () => action.click());
      expect(panel().querySelector(".review-comment")).toBeNull();
    },
  );

  it("replaces selection during pending validation without copying the previous context", async () => {
    await render();
    await draft();
    let resolve!: (value: string) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    await click("Copy context for CLI");
    await select(1, 6, 11);
    await act(async () => resolve("Previous selection"));
    expect(writeText).not.toHaveBeenCalled();
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "after",
    );
    expect(button("Copy context for CLI").disabled).toBe(false);
    expect(panel().querySelector("textarea")?.value).toBe("");
  });

  it("adopts a new selection while a prior clipboard write finishes without claiming the new context was copied", async () => {
    await render();
    await draft();
    let resolve!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    await click("Copy context for CLI");
    await select(1, 6, 11);
    await act(async () => resolve());
    expect(panel().querySelector(".review-context pre")?.textContent).toBe(
      "after",
    );
    expect(panel().textContent).toContain(
      "copy the new selection before pasting",
    );
    expect(panel().querySelector(".review-delivery.copied")).toBeNull();
    expect(button("Copy context for CLI").disabled).toBe(false);
  });

  it("preserves orphaned drafts and shows metadata fallbacks and refresh failures honestly", async () => {
    await render();
    await draft();
    states[first.id] = {
      ...states[first.id],
      files: [
        {
          ...file("binary.bin"),
          hunks: [],
          notice: "Binary file: metadata only.",
        },
      ],
      totalFiles: 1,
    };
    await click("Refresh changes");
    expect(panel().textContent).toContain("Binary file: metadata only.");
    expect(panel().textContent).toContain(
      "Saved drafts for changes no longer listed",
    );
    expect(button("Copy context for CLI").disabled).toBe(true);
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
    vi.mocked(invoke).mockRejectedValueOnce("Repository unavailable");
    await click("Refresh changes");
    expect(panel().textContent).toContain(
      "Previous content, if shown, is not current",
    );
  });

  it("shows manual context after clipboard denial without claiming copy success", async () => {
    await render();
    await draft();
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    await click("Copy context for CLI");
    expect(panel().textContent).toContain("Could not copy context");
    expect(panel().textContent).toContain("Validated original-session context");
    expect(panel().textContent).not.toContain("Context copied to clipboard.");
    expect(panel().querySelector("textarea")?.value).toBe("Please retry once");
  });

  it("reports invalid stored drafts without overwriting them on initialization", async () => {
    localStorage.setItem(
      "agent-tarmac.review.v1:copilot:session-one",
      "{broken",
    );
    await render();
    expect(panel().textContent).toContain("Could not restore review drafts");
    expect(
      localStorage.getItem("agent-tarmac.review.v1:copilot:session-one"),
    ).toBe("{broken");
  });

  it.each([
    { drafts: [], activeDraft: null },
    { drafts: "invalid", activeDraft: null },
    { drafts: {}, activeDraft: "toString" },
    { drafts: {}, activeDraft: "__proto__" },
  ])("rejects malformed or inherited stored drafts: %j", async (invalid) => {
    const key = "agent-tarmac.review.v1:copilot:session-one";
    const raw = JSON.stringify({
      repository: first.repository,
      filter: "all",
      collapsed: [],
      ...invalid,
    });
    localStorage.setItem(key, raw);
    await render();
    expect(panel().textContent).toContain("Could not restore review drafts");
    expect(localStorage.getItem(key)).toBe(raw);
  });
});

describe("native code text selection", () => {
  afterEach(() => {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  });
  const hunk = {
    header: "@@",
    rows: [
      {
        kind: "del" as const,
        oldLine: 12,
        newLine: null,
        text: "const before = 1;",
      },
      { kind: "add" as const, oldLine: null, newLine: 12, text: "" },
      {
        kind: "add" as const,
        oldLine: null,
        newLine: 13,
        text: "const after = 2;",
      },
    ],
  };

  it("captures multi-line partial selection and copies no gutters or diff signs", () => {
    const editor = document.createElement("div");
    hunk.rows.forEach((row, i) => {
      const line = document.createElement("div");
      const gutter = document.createElement("span");
      gutter.textContent = `${i + 12} + `;
      const code = document.createElement("span");
      code.dataset.codeRow = String(i);
      code.textContent = row.text;
      line.append(gutter, code);
      editor.append(line);
    });
    document.body.append(editor);
    const codes = editor.querySelectorAll("[data-code-row]");
    const range = document.createRange();
    range.setStart(codes[0].firstChild!, 6);
    range.setEnd(codes[2].firstChild!, 11);
    const browserSelection = window.getSelection()!;
    browserSelection.removeAllRanges();
    browserSelection.addRange(range);
    const selected = readCodeSelection(editor, 0)!;
    expect(selected).toEqual({
      hunk: 0,
      startRow: 0,
      endRow: 2,
      startColumn: 6,
      endColumn: 11,
    });
    expect(selectedCode(hunk, selected)).toBe("before = 1;\n\nconst after");
    const draft: ReviewDraft = {
      file: { ...file("selected.ts"), hunks: [hunk] },
      root: "C:\\repo",
      selection: selected,
      text: "comment",
    };
    expect(selectionLabel(draft)).toContain("old 12-12 / new 12-13");
    expect(isReviewDraft(draft)).toBe(true);
    expect(
      isReviewDraft({ ...draft, selection: { ...selected, endRow: 99 } }),
    ).toBe(false);
    expect(readCodeSelection(document.createElement("div"), 0)).toBeNull();
    range.setStart(codes[0].firstChild!, hunk.rows[0].text.length);
    range.setEnd(codes[2].firstChild!, 0);
    browserSelection.removeAllRanges();
    browserSelection.addRange(range);
    expect(selectedCode(hunk, readCodeSelection(editor, 0)!)).toBe("\n\n");
  });

  it("rejects empty-row DOM ranges and zero-length stored drafts while retaining newline selections", () => {
    const editor = document.createElement("div");
    const line = document.createElement("div");
    const code = document.createElement("span");
    code.dataset.codeRow = "0";
    line.append(code);
    editor.append(line);
    document.body.append(editor);
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(line, 1);
    const selection = window.getSelection()!;
    selection.addRange(range);
    expect(selection.isCollapsed).toBe(false);
    expect(readCodeSelection(editor, 0)).toBeNull();
    const emptyFile = file("blank.txt");
    emptyFile.hunks[0].rows = [
      { kind: "add", text: "", oldLine: null, newLine: 1 },
    ];
    const draft: ReviewDraft = {
      file: emptyFile,
      root: first.repository,
      text: "comment",
      selection: {
        hunk: 0,
        startRow: 0,
        endRow: 0,
        startColumn: 0,
        endColumn: 0,
      },
    };
    expect(isReviewDraft(draft)).toBe(false);
    emptyFile.hunks[0].rows.push({
      kind: "add",
      text: "",
      oldLine: null,
      newLine: 2,
    });
    draft.selection.endRow = 1;
    expect(isReviewDraft(draft)).toBe(true);
    expect(selectedCode(emptyFile.hunks[0], draft.selection)).toBe("\n");
  });
});
