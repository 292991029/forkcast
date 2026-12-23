import { diffFiles, type FileEntry, type ForkCastFile, reconstructStateAt } from "@forkcast/core";

type Line = { kind: "add" | "remove" | "same"; text: string };

// Bound the LCS table and DOM size even for large imported recordings.
function lines(before: string | undefined, after: string | undefined): Line[] | null {
  const left = before?.split("\n") ?? [];
  const right = after?.split("\n") ?? [];
  if (left.length + right.length > 1800 || left.length * right.length > 300_000) return null;
  const matrix = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      matrix[i][j] =
        left[i] === right[j]
          ? 1 + matrix[i + 1][j + 1]
          : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
    }
  }
  const result: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && left[i] === right[j]) {
      result.push({ kind: "same", text: left[i++] });
      j++;
    } else if (i < left.length && (j >= right.length || matrix[i + 1][j] >= matrix[i][j + 1])) {
      result.push({ kind: "remove", text: left[i++] });
    } else {
      result.push({ kind: "add", text: right[j++] });
    }
  }
  return result;
}

function describe(entry?: FileEntry): string {
  if (entry === undefined) return "(absent)";
  if (typeof entry === "string") return entry || "(empty)";
  const padding = entry.data.endsWith("==") ? 2 : entry.data.endsWith("=") ? 1 : 0;
  return `Binary · ${Math.max(0, Math.floor(entry.data.length * 0.75) - padding)} bytes`;
}

function showFile(target: HTMLElement, before?: FileEntry, after?: FileEntry) {
  const diff =
    typeof before !== "object" && typeof after !== "object" ? lines(before, after) : null;
  if (!diff) {
    target.textContent = `Original frame\n${describe(before)}\n\nBranch\n${describe(after)}`;
    return;
  }
  for (const { kind, text } of diff) {
    const line = document.createElement("span");
    line.className = `diff-${kind}`;
    const sign = kind === "add" ? "+" : kind === "remove" ? "−" : " ";
    line.textContent = `${sign} ${text}\n`;
    target.appendChild(line);
  }
}

export function renderBranchDiff(target: HTMLElement, cast: ForkCastFile): void {
  const initial = cast.initialState.files;
  const final = reconstructStateAt(cast, Number.POSITIVE_INFINITY).state.files;
  const diff = diffFiles(initial, final);
  const paths = [...Object.keys(diff.set), ...diff.delete].sort();
  target.replaceChildren();
  if (!paths.length) {
    target.textContent = "The files match the original frame. Terminal output is still recorded.";
    return;
  }
  for (const path of paths) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    const status =
      initial[path] === undefined ? "Added" : final[path] === undefined ? "Deleted" : "Modified";
    summary.textContent = `${status}   ${path}`;
    const code = document.createElement("pre");
    code.className = "code-block diff-body";
    details.append(summary, code);
    details.addEventListener("toggle", () => {
      if (details.open && !code.hasChildNodes()) showFile(code, initial[path], final[path]);
    });
    details.open = paths.length === 1;
    target.appendChild(details);
  }
}
