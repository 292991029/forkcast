export type FileEntry = string | { encoding: "base64"; data: string; mode?: number };

export interface SandboxState {
  cwd: string;
  env: Record<string, string>;
  files: Record<string, FileEntry>;
  dirs?: string[];
}

export interface DirsDiff {
  add: string[];
  delete: string[];
}

export interface FsDiff {
  set: Record<string, FileEntry>;
  delete: string[];
  dirs?: DirsDiff;
}

export interface Checkpoint {
  id: string;
  timeSec: number;
  command: string;
  exitCode: number;
  cwd: string;
  env: Record<string, string>;
  fsDiff: FsDiff;
  label?: string;
  caption?: string;
}

export type CastEvent = [timeSec: number, type: "o" | "c", data: string];

export interface ChallengeCheck {
  label: string;
  command: string;
}

export interface CastChallenge {
  goal: string;
  verify: string;
  hint?: string;
  checks?: ChallengeCheck[];
}

/** Optional provenance. Branch playback never needs to fetch the parent. */
export interface BranchOrigin {
  parentId?: string;
  parentTitle: string;
  parentCreatedAt: string;
  parentTimeSec: number;
  parentCheckpointId?: string;
  capture: "pty-output";
}

export interface ForkCastMeta {
  id?: string;
  branch?: BranchOrigin;
  title: string;
  description?: string;
  cols: number;
  rows: number;
  adapter: string;
  runtime?: string;
  createdAt: string;
  author?: string;
  prompt?: string;
  challenge?: CastChallenge;
  suggestions?: string[];
}

export interface ForkCastFile {
  version: 1;
  meta: ForkCastMeta;
  initialState: SandboxState;
  checkpoints: Checkpoint[];
  events: CastEvent[];
}

export interface CastValidationLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxEventBytes?: number;
  maxCheckpoints: number;
  maxEvents: number;
}

const MAX_COLS = 1000;
const MAX_ROWS = 500;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const DEFAULT_VALIDATION_LIMITS: Readonly<CastValidationLimits> = {
  maxFiles: 500,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
  maxEventBytes: 10 * 1024 * 1024,
  maxCheckpoints: 1000,
  maxEvents: 100_000,
};

export type ValidationResult = { ok: true; cast: ForkCastFile } | { ok: false; errors: string[] };

const textEncoder = new TextEncoder();
const PARENT_TRAVERSAL_RE = /(^|\/)\.\.(\/|$)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isSafeAbsolutePosixPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.includes("\0") &&
    !PARENT_TRAVERSAL_RE.test(value)
  );
}

function isValidFileEntry(value: unknown): value is FileEntry {
  if (typeof value === "string") return true;
  if (!isPlainObject(value)) return false;
  if (value.encoding !== "base64" || typeof value.data !== "string") return false;
  if (!BASE64_RE.test(value.data)) return false;
  if (value.mode !== undefined && typeof value.mode !== "number") return false;
  return true;
}

function estimateFileEntryBytes(entry: FileEntry): number {
  if (typeof entry === "string") {
    return textEncoder.encode(entry).byteLength;
  }
  return Math.ceil((entry.data.length * 3) / 4);
}

function validateStringRecord(obj: unknown, label: string, errors: string[], isEnv = false): void {
  if (!isPlainObject(obj)) {
    errors.push(`${label} must be an object mapping strings to strings.`);
    return;
  }
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      errors.push(`${label} contains forbidden key "${key}".`);
      continue;
    }
    if (isEnv && (key.length === 0 || key.includes("=") || key.includes("\0"))) {
      errors.push(`${label} contains invalid environment variable name "${key}".`);
      continue;
    }
    if (typeof val !== "string") {
      errors.push(`${label}["${key}"] must be a string.`);
    }
  }
}

interface FileTracking {
  limits: CastValidationLimits;
  uniquePaths: Set<string>;
  totalBytes: number;
}

function validateFileRecord(
  obj: unknown,
  label: string,
  errors: string[],
  tracking: FileTracking,
): void {
  if (!isPlainObject(obj)) {
    errors.push(`${label} must be an object mapping paths to FileEntry values.`);
    return;
  }
  const entries = Object.entries(obj);
  if (label === "initialState.files" && entries.length > tracking.limits.maxFiles) {
    errors.push(
      `${label} exceeds maxFiles limit (${entries.length} > ${tracking.limits.maxFiles}).`,
    );
  }
  for (const [path, entry] of entries) {
    if (FORBIDDEN_OBJECT_KEYS.has(path)) {
      errors.push(`${label} contains forbidden key "${path}".`);
      continue;
    }
    if (!isSafeAbsolutePosixPath(path)) {
      errors.push(
        `${label} path "${path}" must be a safe absolute POSIX path (no NUL bytes or ".." segments).`,
      );
    } else {
      tracking.uniquePaths.add(path);
    }
    if (!isValidFileEntry(entry)) {
      errors.push(`${label}["${path}"] must be a string or { encoding: "base64", data: string }.`);
    } else {
      const size = estimateFileEntryBytes(entry);
      if (size > tracking.limits.maxFileBytes) {
        errors.push(
          `${label}["${path}"] exceeds maxFileBytes limit (${size} > ${tracking.limits.maxFileBytes}).`,
        );
      }
      tracking.totalBytes += size;
    }
  }
}

export function validateCast(
  input: unknown,
  limitsOverride?: Partial<CastValidationLimits>,
): ValidationResult {
  return validateTimeline(input, limitsOverride);
}

interface TimelineCursor {
  checkpoints: number;
  events: number;
  eventBytes: number;
  checkpointIds: Set<string>;
  files: FileTracking;
}

function validateTimeline(
  input: unknown,
  limitsOverride?: Partial<CastValidationLimits>,
  cursor?: TimelineCursor,
): ValidationResult {
  const errors: string[] = [];
  const limits: CastValidationLimits = {
    ...DEFAULT_VALIDATION_LIMITS,
    ...limitsOverride,
  };
  const tracking: FileTracking = cursor?.files ?? {
    limits,
    uniquePaths: new Set<string>(),
    totalBytes: 0,
  };

  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Cast root must be a JSON object."] };
  }

  if (input.version !== 1) {
    errors.push(`Unsupported cast version: expected 1, got ${String(input.version)}.`);
  }

  if (!isPlainObject(input.meta)) {
    errors.push("meta must be an object.");
  } else {
    const meta = input.meta;
    if (typeof meta.title !== "string" || meta.title.trim().length === 0) {
      errors.push("meta.title must be a non-empty string.");
    }
    if (!isPositiveInteger(meta.cols) || meta.cols > MAX_COLS) {
      errors.push(`meta.cols must be a positive integer <= ${MAX_COLS}.`);
    }
    if (!isPositiveInteger(meta.rows) || meta.rows > MAX_ROWS) {
      errors.push(`meta.rows must be a positive integer <= ${MAX_ROWS}.`);
    }
    if (typeof meta.adapter !== "string" || meta.adapter.trim().length === 0) {
      errors.push("meta.adapter must be a non-empty string.");
    }
    if (
      typeof meta.createdAt !== "string" ||
      meta.createdAt.trim().length === 0 ||
      Number.isNaN(Date.parse(meta.createdAt))
    ) {
      errors.push("meta.createdAt must be a valid non-empty ISO string.");
    }
    if (meta.description !== undefined && typeof meta.description !== "string") {
      errors.push("meta.description must be a string.");
    }
    if (meta.author !== undefined && typeof meta.author !== "string") {
      errors.push("meta.author must be a string.");
    }
    if (meta.prompt !== undefined && typeof meta.prompt !== "string") {
      errors.push("meta.prompt must be a string.");
    }
    if (meta.id !== undefined && (typeof meta.id !== "string" || meta.id.trim().length === 0)) {
      errors.push("meta.id must be a non-empty string.");
    }
    if (
      meta.runtime !== undefined &&
      (typeof meta.runtime !== "string" || meta.runtime.trim().length === 0)
    ) {
      errors.push("meta.runtime must be a non-empty string.");
    }
    if (meta.branch !== undefined) {
      const b = meta.branch;
      if (
        !isPlainObject(b) ||
        (b.parentId !== undefined && (typeof b.parentId !== "string" || !b.parentId.trim())) ||
        typeof b.parentTitle !== "string" ||
        !b.parentTitle.trim() ||
        typeof b.parentCreatedAt !== "string" ||
        Number.isNaN(Date.parse(b.parentCreatedAt)) ||
        !isFiniteNonNegative(b.parentTimeSec) ||
        (b.parentCheckpointId !== undefined &&
          (typeof b.parentCheckpointId !== "string" || !b.parentCheckpointId.trim())) ||
        b.capture !== "pty-output"
      ) {
        errors.push("meta.branch must specify a valid PTY parent recording and fork time.");
      }
    }
    if (meta.challenge !== undefined) {
      if (!isPlainObject(meta.challenge)) {
        errors.push("meta.challenge must be an object with goal and verify strings.");
      } else {
        if (typeof meta.challenge.goal !== "string" || meta.challenge.goal.trim().length === 0) {
          errors.push("meta.challenge.goal must be a non-empty string.");
        }
        if (
          typeof meta.challenge.verify !== "string" ||
          meta.challenge.verify.trim().length === 0
        ) {
          errors.push("meta.challenge.verify must be a non-empty string.");
        }
        if (meta.challenge.hint !== undefined && typeof meta.challenge.hint !== "string") {
          errors.push("meta.challenge.hint must be a string.");
        }
        if (meta.challenge.checks !== undefined) {
          if (!Array.isArray(meta.challenge.checks) || meta.challenge.checks.length === 0) {
            errors.push("meta.challenge.checks must be a non-empty array of check objects.");
          } else if (meta.challenge.checks.length > 20) {
            errors.push(
              `meta.challenge.checks exceeds maximum length (${meta.challenge.checks.length} > 20).`,
            );
          } else {
            for (let i = 0; i < meta.challenge.checks.length; i++) {
              const check = meta.challenge.checks[i];
              if (
                !isPlainObject(check) ||
                typeof check.label !== "string" ||
                check.label.trim().length === 0 ||
                typeof check.command !== "string" ||
                check.command.trim().length === 0
              ) {
                errors.push(
                  `meta.challenge.checks[${i}] must have non-empty label and command strings.`,
                );
              }
            }
          }
        }
      }
    }
    if (meta.suggestions !== undefined) {
      if (!Array.isArray(meta.suggestions)) {
        errors.push("meta.suggestions must be an array of non-empty strings.");
      } else if (meta.suggestions.length > 20) {
        errors.push(`meta.suggestions exceeds maximum length (${meta.suggestions.length} > 20).`);
      } else {
        for (let i = 0; i < meta.suggestions.length; i++) {
          const item = meta.suggestions[i];
          if (typeof item !== "string" || item.trim().length === 0) {
            errors.push(`meta.suggestions[${i}] must be a non-empty string.`);
          }
        }
      }
    }
  }

  if (!isPlainObject(input.initialState)) {
    errors.push("initialState must be an object.");
  } else if (!cursor?.checkpoints) {
    const init = input.initialState;
    if (!isSafeAbsolutePosixPath(init.cwd)) {
      errors.push(
        'initialState.cwd must be a safe absolute POSIX path (no NUL bytes or ".." segments).',
      );
    }
    validateStringRecord(init.env, "initialState.env", errors, true);
    validateFileRecord(init.files, "initialState.files", errors, tracking);
    if (init.dirs !== undefined) {
      if (!Array.isArray(init.dirs)) {
        errors.push("initialState.dirs must be an array of safe absolute POSIX paths.");
      } else {
        for (let i = 0; i < init.dirs.length; i++) {
          const d = init.dirs[i];
          if (!isSafeAbsolutePosixPath(d)) {
            errors.push(
              `initialState.dirs[${i}] must be a safe absolute POSIX path (no NUL bytes or ".." segments).`,
            );
          }
        }
      }
    }
  }

  const checkpointIds = cursor?.checkpointIds ?? new Set<string>();
  if (!Array.isArray(input.checkpoints)) {
    errors.push("checkpoints must be an array.");
  } else {
    if (input.checkpoints.length > limits.maxCheckpoints) {
      errors.push(
        `checkpoints exceeds maxCheckpoints limit (${input.checkpoints.length} > ${limits.maxCheckpoints}).`,
      );
    }
    const start = cursor?.checkpoints ?? 0;
    let prevCpTime = start ? input.checkpoints[start - 1].timeSec : -Infinity;
    for (let i = start; i < input.checkpoints.length; i++) {
      const cp = input.checkpoints[i];
      const prefix = `checkpoints[${i}]`;
      if (!isPlainObject(cp)) {
        errors.push(`${prefix} must be an object.`);
        continue;
      }
      if (typeof cp.id !== "string" || cp.id.trim().length === 0) {
        errors.push(`${prefix}.id must be a non-empty string.`);
      } else if (checkpointIds.has(cp.id)) {
        errors.push(`${prefix}.id "${cp.id}" is duplicated.`);
      } else {
        checkpointIds.add(cp.id);
      }

      if (!isFiniteNonNegative(cp.timeSec)) {
        errors.push(`${prefix}.timeSec must be a non-negative finite number.`);
      } else {
        if (cp.timeSec < prevCpTime) {
          errors.push(
            `${prefix}.timeSec (${cp.timeSec}) must be >= previous checkpoint timeSec (${prevCpTime}).`,
          );
        }
        prevCpTime = cp.timeSec;
      }

      if (typeof cp.command !== "string") {
        errors.push(`${prefix}.command must be a string.`);
      }
      if (typeof cp.exitCode !== "number" || !Number.isInteger(cp.exitCode)) {
        errors.push(`${prefix}.exitCode must be an integer.`);
      }
      if (!isSafeAbsolutePosixPath(cp.cwd)) {
        errors.push(
          `${prefix}.cwd must be a safe absolute POSIX path (no NUL bytes or ".." segments).`,
        );
      }
      validateStringRecord(cp.env, `${prefix}.env`, errors, true);

      if (!isPlainObject(cp.fsDiff)) {
        errors.push(`${prefix}.fsDiff must be an object.`);
      } else {
        validateFileRecord(cp.fsDiff.set, `${prefix}.fsDiff.set`, errors, tracking);
        if (!Array.isArray(cp.fsDiff.delete)) {
          errors.push(`${prefix}.fsDiff.delete must be an array of strings.`);
        } else {
          for (let j = 0; j < cp.fsDiff.delete.length; j++) {
            const p = cp.fsDiff.delete[j];
            if (!isSafeAbsolutePosixPath(p)) {
              errors.push(
                `${prefix}.fsDiff.delete[${j}] must be a safe absolute POSIX path (no NUL bytes or ".." segments).`,
              );
            }
          }
        }
        if (cp.fsDiff.dirs !== undefined) {
          if (!isPlainObject(cp.fsDiff.dirs)) {
            errors.push(`${prefix}.fsDiff.dirs must be an object with add and delete arrays.`);
          } else {
            for (const key of ["add", "delete"] as const) {
              const arr = cp.fsDiff.dirs[key];
              if (!Array.isArray(arr)) {
                errors.push(`${prefix}.fsDiff.dirs.${key} must be an array of strings.`);
              } else {
                for (let j = 0; j < arr.length; j++) {
                  const p = arr[j];
                  if (!isSafeAbsolutePosixPath(p)) {
                    errors.push(
                      `${prefix}.fsDiff.dirs.${key}[${j}] must be a safe absolute POSIX path (no NUL bytes or ".." segments).`,
                    );
                  }
                }
              }
            }
          }
        }
      }
      if (cp.label !== undefined && typeof cp.label !== "string") {
        errors.push(`${prefix}.label must be a string.`);
      }
      if (cp.caption !== undefined && typeof cp.caption !== "string") {
        errors.push(`${prefix}.caption must be a string.`);
      }
    }
  }

  if (tracking.uniquePaths.size > limits.maxFiles) {
    errors.push(
      `Total unique file paths exceed maxFiles limit (${tracking.uniquePaths.size} > ${limits.maxFiles}).`,
    );
  }
  if (tracking.totalBytes > limits.maxTotalBytes) {
    errors.push(
      `Total file payload exceeds maxTotalBytes limit (${tracking.totalBytes} > ${limits.maxTotalBytes}).`,
    );
  }

  if (!Array.isArray(input.events)) {
    errors.push("events must be an array.");
  } else {
    if (input.events.length > limits.maxEvents) {
      errors.push(`events exceeds maxEvents limit (${input.events.length} > ${limits.maxEvents}).`);
    }
    const start = cursor?.events ?? 0;
    let prevTime = start ? input.events[start - 1][0] : -Infinity;
    const maxEventBytes = limits.maxEventBytes ?? DEFAULT_VALIDATION_LIMITS.maxEventBytes!;
    let eventBytes = cursor?.eventBytes ?? 0;
    for (let i = start; i < input.events.length; i++) {
      const ev = input.events[i];
      const prefix = `events[${i}]`;
      if (!Array.isArray(ev) || ev.length !== 3) {
        errors.push(`${prefix} must be a [timeSec, type, data] tuple.`);
        continue;
      }
      const [timeSec, type, data] = ev;
      if (!isFiniteNonNegative(timeSec)) {
        errors.push(`${prefix}[0] (timeSec) must be a non-negative finite number.`);
      } else {
        if (timeSec < prevTime) {
          errors.push(
            `${prefix}[0] (timeSec=${timeSec}) must be >= previous event timeSec (${prevTime}).`,
          );
        }
        prevTime = timeSec;
      }
      if (type !== "o" && type !== "c") {
        errors.push(`${prefix}[1] (type) must be "o" or "c".`);
      }
      if (typeof data !== "string") {
        errors.push(`${prefix}[2] (data) must be a string.`);
      } else {
        eventBytes += textEncoder.encode(data).byteLength;
        if (type === "c" && !checkpointIds.has(data)) {
          errors.push(`${prefix}[2] references unknown checkpoint id "${data}".`);
        }
      }
    }
    if (eventBytes > maxEventBytes) {
      errors.push(
        `Total event payload exceeds maxEventBytes limit (${eventBytes} > ${maxEventBytes}).`,
      );
    }
    if (cursor && errors.length === 0) {
      cursor.eventBytes = eventBytes;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, cast: input as unknown as ForkCastFile };
}

function jsonBytes(value: unknown): number {
  return textEncoder.encode(JSON.stringify(value)).length;
}

function addedBytes(items: unknown[], start: number): number {
  // The outer array brackets are already included in the empty timeline.
  if (start === items.length) return 0;
  return jsonBytes(items.slice(start)) - 2 + (start ? 1 : 0);
}

/** For a recorder's append-only timeline. Imports must always use validateCast. */
export function createTimelineGuard(
  maxBytes: number,
  limits: CastValidationLimits = DEFAULT_VALIDATION_LIMITS,
) {
  const cursor: TimelineCursor = {
    checkpoints: 0,
    events: 0,
    eventBytes: 0,
    checkpointIds: new Set(),
    files: { limits, uniquePaths: new Set(), totalBytes: 0 },
  };
  let fixedBytes: number | undefined;
  let timelineBytes = 0;
  let stopped = false;
  return (cast: ForkCastFile): number => {
    if (stopped) throw new Error("This recording has reached a validation limit.");
    stopped = true;
    const check = validateTimeline(cast, limits, cursor);
    if (!check.ok) throw new Error(check.errors[0]);
    // Metadata may be renamed between steps. Keep the initial state cost constant.
    fixedBytes ??= jsonBytes({ ...cast, meta: null, events: [], checkpoints: [] }) - 4;
    timelineBytes += addedBytes(cast.events, cursor.events);
    timelineBytes += addedBytes(cast.checkpoints, cursor.checkpoints);
    const total = fixedBytes + jsonBytes(cast.meta) + timelineBytes;
    if (total > maxBytes) throw new Error(`Recording exceeds ${maxBytes} bytes.`);
    cursor.events = cast.events.length;
    cursor.checkpoints = cast.checkpoints.length;
    stopped = false;
    return total;
  };
}
