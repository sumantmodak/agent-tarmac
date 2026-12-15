import type { Repository, Session } from "./types";
import { repositoryKey, sessionAgent } from "./workspace";

export interface ReviewRow {
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface ReviewHunk {
  header: string;
  rows: ReviewRow[];
}

export interface ReviewFile {
  id: string;
  path: string;
  originalPath: string | null;
  comparison: string;
  status: string;
  fingerprint: string;
  hunks: ReviewHunk[];
  notice: string | null;
}

export interface ReviewSnapshot {
  sessionId: string | null;
  isRepository: boolean;
  root: string;
  branch: string;
  head: string;
  files: ReviewFile[];
  totalFiles: number;
  notice: string | null;
}

export interface CodeSelection {
  hunk: number;
  startRow: number;
  endRow: number;
  startColumn: number;
  endColumn: number;
}

export interface ReviewDraft {
  file: ReviewFile;
  root: string;
  selection: CodeSelection;
  text: string;
}

export type ReviewSubject = Repository | Session;

export interface ReviewCount {
  count?: number;
  root?: string;
  isRepository?: boolean;
  error?: string;
}

export interface ReviewCounts {
  repositories: Record<string, ReviewCount>;
  sessions: Record<string, ReviewCount>;
}

export function reviewTarget(subject: ReviewSubject) {
  return "id" in subject
    ? {
        scope: "session" as const,
        id: subject.id,
        repository: subject.repository,
        agent: sessionAgent(subject),
      }
    : { scope: "repository" as const, repository: subject.path };
}

export function reviewKey(subject: ReviewSubject) {
  return "id" in subject
    ? `session:${sessionAgent(subject)}:${subject.id}`
    : `repository:${repositoryKey(subject.path)}`;
}

export function reviewStorageKey(subject: ReviewSubject) {
  return "id" in subject
    ? `agent-tarmac.review.v1:${sessionAgent(subject)}:${subject.id}`
    : `agent-tarmac.review.repository.v1:${repositoryKey(subject.path)}`;
}

export function hasWorktreeReview(count: ReviewCount | undefined) {
  return count?.isRepository === false || !!count?.error;
}

export function selectedCode(hunk: ReviewHunk, selection: CodeSelection) {
  return hunk.rows
    .slice(selection.startRow, selection.endRow + 1)
    .map((row, i, rows) =>
      row.text.slice(
        i === 0 ? selection.startColumn : 0,
        i === rows.length - 1 ? selection.endColumn : row.text.length,
      ),
    )
    .join("\n");
}

export function selectionLabel(draft: ReviewDraft) {
  const { selection, file } = draft;
  const rows = file.hunks[selection.hunk].rows.slice(
    selection.startRow,
    selection.endRow + 1,
  );
  const range = (side: "oldLine" | "newLine") => {
    const numbers = rows.flatMap((row) =>
      row[side] === null ? [] : [row[side]],
    );
    return numbers.length
      ? `${numbers[0]}-${numbers[numbers.length - 1]}`
      : "none";
  };
  return `old ${range("oldLine")} / new ${range("newLine")} · columns ${selection.startColumn}-${selection.endColumn} (UTF-16, end exclusive)`;
}

// Read the browser's ordered Range, not pointer coordinates or toggled line rows.
export function readCodeSelection(
  editor: HTMLElement,
  hunk: number,
  selection = window.getSelection(),
): CodeSelection | null {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (
    !editor.contains(range.startContainer) ||
    !editor.contains(range.endContainer)
  )
    return null;
  const segments: { row: number; start: number; end: number }[] = [];
  for (const code of editor.querySelectorAll<HTMLElement>("[data-code-row]")) {
    if (!range.intersectsNode(code)) continue;
    const offset = (node: Node, position: number, fallback: number) => {
      if (!code.contains(node)) return fallback;
      const prefix = document.createRange();
      prefix.selectNodeContents(code);
      prefix.setEnd(node, position);
      return prefix.toString().length;
    };
    const start = offset(range.startContainer, range.startOffset, 0);
    const end = offset(
      range.endContainer,
      range.endOffset,
      code.textContent?.length ?? 0,
    );
    // Zero-width endpoints still matter: an end at the next row's column 0
    // selects the preceding newline, and a start at EOL selects a leading one.
    if (
      end > start ||
      segments.length > 0 ||
      code.contains(range.startContainer)
    ) {
      segments.push({ row: Number(code.dataset.codeRow), start, end });
    }
  }
  if (
    !segments.length ||
    (segments.length === 1 && segments[0].start >= segments[0].end)
  )
    return null;
  return {
    hunk,
    startRow: segments[0].row,
    endRow: segments[segments.length - 1].row,
    startColumn: segments[0].start,
    endColumn: segments[segments.length - 1].end,
  };
}

export function isReviewDraft(value: unknown): value is ReviewDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<ReviewDraft>;
  const file = draft.file;
  const selection = draft.selection;
  if (
    typeof draft.text !== "string" ||
    typeof draft.root !== "string" ||
    !file ||
    !selection ||
    !["id", "path", "comparison", "status", "fingerprint"].every(
      (key) => typeof file[key as keyof ReviewFile] === "string",
    ) ||
    !Array.isArray(file.hunks) ||
    !Object.values(selection).every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    ) ||
    !["hunk", "startRow", "endRow", "startColumn", "endColumn"].every(
      (key) => typeof selection[key as keyof CodeSelection] === "number",
    )
  )
    return false;
  const hunk = file.hunks[selection.hunk];
  if (
    !hunk ||
    !Array.isArray(hunk.rows) ||
    !hunk.rows.every(
      (r) =>
        r &&
        typeof r.text === "string" &&
        ["context", "add", "del"].includes(r.kind) &&
        [r.oldLine, r.newLine].every(
          (n) => n === null || (Number.isSafeInteger(n) && n > 0),
        ),
    )
  )
    return false;
  return (
    selection.startRow <= selection.endRow &&
    !!hunk.rows[selection.endRow] &&
    selection.startColumn <= hunk.rows[selection.startRow].text.length &&
    selection.endColumn <= hunk.rows[selection.endRow].text.length &&
    (selection.startRow !== selection.endRow ||
      selection.startColumn < selection.endColumn)
  );
}
