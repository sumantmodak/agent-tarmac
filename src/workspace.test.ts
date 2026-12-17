import { describe, expect, it } from "vitest";
import {
  adjacentSession,
  clampSidebarWidth,
  copilotSessionId,
  DEFAULT_SIDEBAR_WIDTH,
  defaultSessionId,
  EMPTY_WORKSPACE,
  formatBytes,
  formatCredits,
  formatRelativeTime,
  formatTokens,
  isAgentKind,
  isSafeModelName,
  isUiFont,
  readWorkspace,
  reorderSessionInRepository,
  repositoryKey,
  sessionAgent,
  setSessionsUnread,
  syncSessionNames,
  togglePinSession,
} from "./workspace";

describe("workspace restoration", () => {
  const repo = { name: "app", path: "C:\\dev\\app" };

  it("recovers from invalid or obsolete saved state", () => {
    expect(readWorkspace("{")).toEqual(EMPTY_WORKSPACE);
    expect(readWorkspace("null")).toEqual(EMPTY_WORKSPACE);
    expect(readWorkspace('{"repositories":[null,{}]}')).toEqual(
      EMPTY_WORKSPACE,
    );
  });

  describe("resuming a Copilot conversation", () => {
    it("normalizes pasted IDs and rejects invalid IDs without launching a shell", () => {
      expect(copilotSessionId("  54CE7861-0F34-49E7-A519-465F88C88FB6\n")).toBe(
        "54ce7861-0f34-49e7-a519-465f88c88fb6",
      );
      expect(copilotSessionId("last-session")).toBeNull();
      expect(
        copilotSessionId("54ce7861-0f34-19e7-a519-465f88c88fb6"),
      ).toBeNull();
      expect(
        copilotSessionId("54ce7861-0f34-49e7-a519-465f88c88fb6; exit"),
      ).toBeNull();
    });

    describe("Copilot conversation names", () => {
      it("uses the actual session name and metadata without replacing tab identities", () => {
        const workspace = {
          ...EMPTY_WORKSPACE,
          sessions: [{ id: "one", repository: "repo", name: "Agency 1" }],
        };
        const updated = syncSessionNames(workspace, [
          {
            id: "one",
            name: "Fix login",
            branch: "main",
            cwd: "C:\\dev\\app",
            model: "gemini-4-neon",
            sizeBytes: 24576,
            turnCount: 4,
            updatedAt: "2026-12-12T09:10:47.317Z",
          },
        ]);
        expect(updated.sessions).toEqual([
          {
            ...workspace.sessions[0],
            name: "Fix login",
            branch: "main",
            cwd: "C:\\dev\\app",
            model: "gemini-4-neon",
            sizeBytes: 24576,
            turnCount: 4,
            updatedAt: "2026-12-12T09:10:47.317Z",
          },
        ]);
        expect(
          syncSessionNames(updated, [{ id: "one", name: "Review login" }])
            .sessions[0].name,
        ).toBe("Review login");
        expect(
          syncSessionNames(updated, [
            { id: "one", name: " " },
            { id: "missing", name: "Other" },
          ]),
        ).toBe(updated);
        expect(
          syncSessionNames(updated, [{ id: "one", name: "Fix login" }]),
        ).toBe(updated);

        const locallyRenamed = {
          ...EMPTY_WORKSPACE,
          sessions: [
            {
              id: "one",
              repository: "repo",
              name: "My draft",
              customName: "My draft",
            },
          ],
        };
        expect(
          syncSessionNames(locallyRenamed, [
            { id: "one", name: "Auto summary", userNamed: false },
          ]).sessions[0].name,
        ).toBe("My draft");
        expect(
          syncSessionNames(locallyRenamed, [
            { id: "one", name: "Explicit CLI rename", userNamed: true },
          ]).sessions[0],
        ).toEqual({
          id: "one",
          repository: "repo",
          name: "Explicit CLI rename",
        });
      });
    });
  });

  it("restores only unique sessions whose repositories still exist", () => {
    const session = { id: "one", name: "Agency 1", repository: repo.path };
    expect(
      readWorkspace(
        JSON.stringify({
          repositories: [repo],
          selectedRepository: "missing",
          selectedSessionId: "one",
          sessions: [
            session,
            session,
            { ...session, id: "two", repository: "removed" },
          ],
        }),
      ),
    ).toEqual({
      repositories: [repo],
      selectedRepository: repo.path,
      selectedSessionId: "one",
      sessions: [session],
    });
  });

  it("selects a single default session to resume on launch", () => {
    const secondRepo = { name: "api", path: "C:\\dev\\api" };
    const workspace = {
      repositories: [repo, secondRepo],
      selectedRepository: secondRepo.path,
      selectedSessionId: null,
      sessions: [
        { id: "s1", name: "First", repository: repo.path },
        { id: "s2", name: "Second", repository: secondRepo.path },
        { id: "s3", name: "Third", repository: secondRepo.path },
      ],
    };
    expect(defaultSessionId(workspace)).toBe("s2");
    expect(defaultSessionId({ ...workspace, selectedSessionId: "s3" })).toBe(
      "s3",
    );
    expect(defaultSessionId(EMPTY_WORKSPACE)).toBeNull();
  });

  it("round-trips unread reminders while old, invalid and read values default to read", () => {
    const restored = readWorkspace(
      JSON.stringify({
        repositories: [repo],
        selectedRepository: repo.path,
        selectedSessionId: "unread",
        sessions: [
          { id: "legacy", repository: repo.path, name: "Old session" },
          {
            id: "unread",
            repository: repo.path,
            name: "Reminder",
            unread: true,
            pinned: true,
          },
          { id: "read", repository: repo.path, name: "Read", unread: false },
          {
            id: "invalid",
            repository: repo.path,
            name: "Invalid",
            unread: "true",
          },
        ],
      }),
    );
    expect(restored.sessions.map((session) => Boolean(session.unread))).toEqual(
      [false, true, false, false],
    );
    expect(readWorkspace(JSON.stringify(restored))).toEqual(restored);
    expect(defaultSessionId(restored)).toBe("unread");
    const unpinned = togglePinSession(restored.sessions, "unread");
    const reordered = reorderSessionInRepository(
      unpinned,
      "unread",
      "legacy",
      "before",
    );
    expect(reordered.find((session) => session.id === "unread")?.unread).toBe(
      true,
    );
    expect(
      syncSessionNames(restored, [
        { id: "unread", name: "New title", activity: "waiting" },
      ]).sessions[1].unread,
    ).toBe(true);
  });

  it("changes only reminder metadata for the exact session/repository and supports repository-wide clearing", () => {
    const workspace = {
      ...EMPTY_WORKSPACE,
      sessions: [
        {
          id: "one",
          repository: repo.path,
          name: "First",
          pinned: true,
          activity: "waiting" as const,
          model: "auto",
        },
        { id: "two", repository: repo.path, name: "Second", unread: true },
        { id: "other", repository: "other", name: "Other", unread: true },
      ],
    };
    const marked = setSessionsUnread(workspace, repo.path, true, "one");
    expect(marked.sessions).toEqual([
      { ...workspace.sessions[0], unread: true },
      ...workspace.sessions.slice(1),
    ]);
    expect(marked.selectedRepository).toBe(workspace.selectedRepository);
    expect(setSessionsUnread(marked, repo.path, true, "one")).toBe(marked);
    expect(setSessionsUnread(marked, "wrong-repo", false, "one")).toBe(marked);
    const cleared = setSessionsUnread(marked, repo.path, false);
    expect(cleared.sessions).toEqual([
      { ...workspace.sessions[0], unread: false },
      { ...workspace.sessions[1], unread: false },
      workspace.sessions[2],
    ]);
  });

  it("formats compact relative timestamps and byte sizes for session hover info", () => {
    const now = Date.parse("2026-12-12T10:00:00Z");
    expect(formatRelativeTime("2026-12-12T09:59:45Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-12T09:42:00Z", now)).toBe("18m ago");
    expect(formatRelativeTime("2026-12-12T07:00:00Z", now)).toBe("3h ago");
    expect(formatRelativeTime("not-a-date", now)).toBeNull();
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(2_333_922)).toBe("2.2 MB");
    expect(formatBytes(null)).toBeNull();
    expect(formatTokens(850)).toBe("850");
    expect(formatTokens(12_400)).toBe("12K");
    expect(formatTokens(1_450_000)).toBe("1.45M");
    expect(formatCredits(4.25)).toBe("4.25 AIU");
    expect(formatCredits(713.66)).toBe("713.7 AIU");
    expect(formatCredits(null)).toBeNull();
    expect(isUiFont("mona")).toBe(true);
    expect(isUiFont("sitka")).toBe(true);
    expect(isUiFont("unknown")).toBe(false);
  });

  it("preserves session agent provider and defaults legacy sessions to agency", () => {
    const restored = readWorkspace(
      JSON.stringify({
        repositories: [repo],
        selectedRepository: repo.path,
        sessions: [
          { id: "s1", name: "Legacy", repository: repo.path },
          { id: "s2", name: "Claude", repository: repo.path, agent: "claude" },
          {
            id: "s3",
            name: "Copilot",
            repository: repo.path,
            agent: "copilot",
          },
          {
            id: "s4",
            name: "Shell",
            repository: repo.path,
            agent: "terminal",
          },
        ],
      }),
    );
    expect(sessionAgent(restored.sessions[0])).toBe("agency");
    expect(sessionAgent(restored.sessions[1])).toBe("claude");
    expect(sessionAgent(restored.sessions[2])).toBe("copilot");
    expect(sessionAgent(restored.sessions[3])).toBe("terminal");
    expect(isAgentKind("claude")).toBe(true);
    expect(isAgentKind("terminal")).toBe(true);
    expect(isAgentKind("other")).toBe(false);
    expect(isSafeModelName("gemini-4-neon")).toBe(true);
    expect(isSafeModelName("claude-sonnet-4-6")).toBe(true);
    expect(isSafeModelName("bad; rm -rf")).toBe(false);
  });

  it("cycles sessions forward and backward with wrap-around within a repository", () => {
    const list = [
      { id: "s1", name: "One", repository: repo.path },
      { id: "s2", name: "Two", repository: repo.path },
      { id: "s3", name: "Three", repository: repo.path },
    ];
    expect(adjacentSession(list, "s1", 1)?.id).toBe("s2");
    expect(adjacentSession(list, "s2", 1)?.id).toBe("s3");
    expect(adjacentSession(list, "s3", 1)?.id).toBe("s1");
    expect(adjacentSession(list, "s1", -1)?.id).toBe("s3");
    expect(adjacentSession(list, "s3", -1)?.id).toBe("s2");
    expect(adjacentSession([list[0]], "s1", 1)).toBeNull();
  });

  it("reorders sessions within the same repository without moving other repos", () => {
    const otherRepo = { name: "api", path: "C:\\dev\\api" };
    const list = [
      { id: "a1", name: "A1", repository: repo.path },
      { id: "b1", name: "B1", repository: otherRepo.path },
      { id: "a2", name: "A2", repository: repo.path },
      { id: "a3", name: "A3", repository: repo.path },
    ];
    // Move a1 after a3 -> [a2, b1, a3, a1]
    expect(
      reorderSessionInRepository(list, "a1", "a3", "after").map((s) => s.id),
    ).toEqual(["a2", "b1", "a3", "a1"]);
    // Move a3 before a1 -> [a3, b1, a1, a2]
    expect(
      reorderSessionInRepository(list, "a3", "a1", "before").map((s) => s.id),
    ).toEqual(["a3", "b1", "a1", "a2"]);
    // Cross-repo move is ignored
    expect(reorderSessionInRepository(list, "a1", "b1", "before")).toBe(list);
    // No-op move preserves reference
    expect(reorderSessionInRepository(list, "a1", "a2", "before")).toBe(list);

    // Pinning moves session to top of its repo and keeps pinned/unpinned drag groups separate
    const pinned = togglePinSession(list, "a3");
    expect(pinned.map((s) => s.id)).toEqual(["a3", "b1", "a1", "a2"]);
    expect(pinned[0].pinned).toBe(true);
    expect(reorderSessionInRepository(pinned, "a3", "a2", "after")).toBe(
      pinned,
    );
    const unpinned = togglePinSession(pinned, "a3");
    expect(unpinned.map((s) => s.id)).toEqual(["a3", "b1", "a1", "a2"]);
    expect(unpinned[0].pinned).toBeUndefined();
  });

  it("clamps sidebar width within bounds and viewport limits", () => {
    expect(clampSidebarWidth(120)).toBe(200);
    expect(clampSidebarWidth(700)).toBe(520);
    expect(clampSidebarWidth(480, 900)).toBe(450);
    expect(clampSidebarWidth(Number.NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("compares Windows repository paths without case or separator differences", () => {
    expect(repositoryKey("C:\\Dev\\App\\")).toBe(repositoryKey("c:/dev/app"));
  });
});
