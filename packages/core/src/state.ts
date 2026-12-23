import type {
  Checkpoint,
  DirsDiff,
  FileEntry,
  ForkCastFile,
  FsDiff,
  SandboxState,
} from "./schema.js";

export function normalizePath(inputPath: string): string {
  const isAbs = inputPath.startsWith("/");
  const rawParts = inputPath.split("/");
  const parts: string[] = [];

  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0) {
        parts.pop();
      }
      continue;
    }
    parts.push(part);
  }

  const joined = parts.join("/");
  if (isAbs || joined.length === 0) {
    return `/${joined}`;
  }
  return joined;
}

export function cloneFileEntry(entry: FileEntry): FileEntry {
  if (typeof entry === "string") return entry;
  return entry.mode !== undefined
    ? { encoding: "base64", data: entry.data, mode: entry.mode }
    : { encoding: "base64", data: entry.data };
}

export function fileEntriesEqual(a: FileEntry, b: FileEntry): boolean {
  if (typeof a === "string" && typeof b === "string") {
    return a === b;
  }
  if (typeof a === "object" && typeof b === "object") {
    return a.encoding === b.encoding && a.data === b.data && a.mode === b.mode;
  }
  return false;
}

export function diffFiles(
  prev: Record<string, FileEntry>,
  next: Record<string, FileEntry>
): FsDiff {
  const normalizedPrev = new Map<string, FileEntry>();
  for (const [k, v] of Object.entries(prev)) {
    normalizedPrev.set(normalizePath(k), v);
  }

  const normalizedNext = new Map<string, FileEntry>();
  for (const [k, v] of Object.entries(next)) {
    normalizedNext.set(normalizePath(k), v);
  }

  const set: Record<string, FileEntry> = {};
  const del: string[] = [];

  for (const [path, entry] of normalizedNext.entries()) {
    const old = normalizedPrev.get(path);
    if (old === undefined || !fileEntriesEqual(old, entry)) {
      set[path] = cloneFileEntry(entry);
    }
  }

  for (const path of normalizedPrev.keys()) {
    if (!normalizedNext.has(path)) {
      del.push(path);
    }
  }

  del.sort();
  return { set, delete: del };
}

export function diffDirs(
  prev: readonly string[] = [],
  next: readonly string[] = []
): DirsDiff {
  const prevSet = new Set(prev.map(normalizePath));
  const nextSet = new Set(next.map(normalizePath));
  const add: string[] = [];
  const del: string[] = [];

  for (const d of nextSet) {
    if (!prevSet.has(d)) add.push(d);
  }
  for (const d of prevSet) {
    if (!nextSet.has(d)) del.push(d);
  }

  add.sort();
  del.sort();
  return { add, delete: del };
}

export function applyDirsDiff(
  base: readonly string[] = [],
  diff?: DirsDiff
): string[] {
  const set = new Set(base.map(normalizePath));
  if (diff) {
    for (const d of diff.delete) set.delete(normalizePath(d));
    for (const d of diff.add) set.add(normalizePath(d));
  }
  return Array.from(set).sort();
}

export function applyFsDiff(
  base: Record<string, FileEntry>,
  diff: FsDiff
): Record<string, FileEntry> {
  const result: Record<string, FileEntry> = {};
  for (const [k, v] of Object.entries(base)) {
    result[normalizePath(k)] = cloneFileEntry(v);
  }

  for (const path of diff.delete) {
    delete result[normalizePath(path)];
  }

  for (const [path, entry] of Object.entries(diff.set)) {
    result[normalizePath(path)] = cloneFileEntry(entry);
  }

  return result;
}

export function findCheckpointAt(
  cast: ForkCastFile,
  timeSec: number
): { index: number; checkpoint: Checkpoint | null } {
  let index = -1;
  for (let i = 0; i < cast.checkpoints.length; i++) {
    if (cast.checkpoints[i].timeSec <= timeSec) {
      index = i;
    } else {
      break;
    }
  }
  return {
    index,
    checkpoint: index >= 0 ? cast.checkpoints[index] : null,
  };
}

export function reconstructStateAt(
  cast: ForkCastFile,
  timeSec: number
): {
  state: SandboxState;
  checkpoint: Checkpoint | null;
  checkpointIndex: number;
  historyCommands: string[];
} {
  let files: Record<string, FileEntry> = {};
  for (const [k, v] of Object.entries(cast.initialState.files)) {
    files[normalizePath(k)] = cloneFileEntry(v);
  }

  let cwd = normalizePath(cast.initialState.cwd);
  let env: Record<string, string> = { ...cast.initialState.env };
  const trackDirs =
    cast.initialState.dirs !== undefined ||
    cast.checkpoints.some((cp) => cp.fsDiff.dirs !== undefined);
  let dirs = trackDirs ? applyDirsDiff(cast.initialState.dirs ?? []) : undefined;
  const historyCommands: string[] = [];

  const { index, checkpoint } = findCheckpointAt(cast, timeSec);
  for (let i = 0; i <= index; i++) {
    const cp = cast.checkpoints[i];
    files = applyFsDiff(files, cp.fsDiff);
    if (trackDirs) {
      dirs = applyDirsDiff(dirs ?? [], cp.fsDiff.dirs);
    }
    cwd = normalizePath(cp.cwd);
    env = { ...cp.env };
    historyCommands.push(cp.command);
  }

  return {
    state: dirs !== undefined ? { cwd, env, files, dirs } : { cwd, env, files },
    checkpoint,
    checkpointIndex: index,
    historyCommands,
  };
}
