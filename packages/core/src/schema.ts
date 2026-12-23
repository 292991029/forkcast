export type FileEntry =
  | string
  | { encoding: "base64"; data: string; mode?: number };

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
}

export type CastEvent = [timeSec: number, type: "o" | "c", data: string];

export interface CastChallenge {
  goal: string;
  verify: string;
  hint?: string;
}

export interface ForkCastMeta {
  title: string;
  description?: string;
  cols: number;
  rows: number;
  adapter: string;
  createdAt: string;
  author?: string;
  prompt?: string;
  challenge?: CastChallenge;
}

export interface ForkCastFile {
  version: 1;
  meta: ForkCastMeta;
  initialState: SandboxState;
  checkpoints: Checkpoint[];
  events: CastEvent[];
}

export type ValidationResult =
  | { ok: true; cast: ForkCastFile }
  | { ok: false; errors: string[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isValidFileEntry(value: unknown): value is FileEntry {
  if (typeof value === "string") return true;
  if (!isPlainObject(value)) return false;
  if (value.encoding !== "base64" || typeof value.data !== "string") return false;
  if (value.mode !== undefined && typeof value.mode !== "number") return false;
  return true;
}

function validateStringRecord(
  obj: unknown,
  label: string,
  errors: string[]
): void {
  if (!isPlainObject(obj)) {
    errors.push(`${label} must be an object mapping strings to strings.`);
    return;
  }
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val !== "string") {
      errors.push(`${label}["${key}"] must be a string.`);
    }
  }
}

function validateFileRecord(
  obj: unknown,
  label: string,
  errors: string[]
): void {
  if (!isPlainObject(obj)) {
    errors.push(`${label} must be an object mapping paths to FileEntry values.`);
    return;
  }
  for (const [path, entry] of Object.entries(obj)) {
    if (!path.startsWith("/")) {
      errors.push(`${label} path "${path}" must be an absolute POSIX path.`);
    }
    if (!isValidFileEntry(entry)) {
      errors.push(`${label}["${path}"] must be a string or { encoding: "base64", data: string }.`);
    }
  }
}

export function validateCast(input: unknown): ValidationResult {
  const errors: string[] = [];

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
    if (!isPositiveInteger(meta.cols)) {
      errors.push("meta.cols must be a positive integer.");
    }
    if (!isPositiveInteger(meta.rows)) {
      errors.push("meta.rows must be a positive integer.");
    }
    if (typeof meta.adapter !== "string" || meta.adapter.trim().length === 0) {
      errors.push("meta.adapter must be a non-empty string.");
    }
    if (typeof meta.createdAt !== "string" || meta.createdAt.trim().length === 0) {
      errors.push("meta.createdAt must be a non-empty ISO string.");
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
    if (meta.challenge !== undefined) {
      if (!isPlainObject(meta.challenge)) {
        errors.push("meta.challenge must be an object with goal and verify strings.");
      } else {
        if (typeof meta.challenge.goal !== "string" || meta.challenge.goal.trim().length === 0) {
          errors.push("meta.challenge.goal must be a non-empty string.");
        }
        if (typeof meta.challenge.verify !== "string" || meta.challenge.verify.trim().length === 0) {
          errors.push("meta.challenge.verify must be a non-empty string.");
        }
        if (meta.challenge.hint !== undefined && typeof meta.challenge.hint !== "string") {
          errors.push("meta.challenge.hint must be a string.");
        }
      }
    }
  }

  if (!isPlainObject(input.initialState)) {
    errors.push("initialState must be an object.");
  } else {
    const init = input.initialState;
    if (typeof init.cwd !== "string" || !init.cwd.startsWith("/")) {
      errors.push("initialState.cwd must be an absolute POSIX path.");
    }
    validateStringRecord(init.env, "initialState.env", errors);
    validateFileRecord(init.files, "initialState.files", errors);
    if (init.dirs !== undefined) {
      if (!Array.isArray(init.dirs)) {
        errors.push("initialState.dirs must be an array of absolute POSIX paths.");
      } else {
        for (let i = 0; i < init.dirs.length; i++) {
          const d = init.dirs[i];
          if (typeof d !== "string" || !d.startsWith("/")) {
            errors.push(`initialState.dirs[${i}] must be an absolute POSIX path.`);
          }
        }
      }
    }
  }

  const checkpointIds = new Set<string>();
  if (!Array.isArray(input.checkpoints)) {
    errors.push("checkpoints must be an array.");
  } else {
    let prevCpTime = -Infinity;
    for (let i = 0; i < input.checkpoints.length; i++) {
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
          errors.push(`${prefix}.timeSec (${cp.timeSec}) must be >= previous checkpoint timeSec (${prevCpTime}).`);
        }
        prevCpTime = cp.timeSec;
      }

      if (typeof cp.command !== "string") {
        errors.push(`${prefix}.command must be a string.`);
      }
      if (typeof cp.exitCode !== "number" || !Number.isInteger(cp.exitCode)) {
        errors.push(`${prefix}.exitCode must be an integer.`);
      }
      if (typeof cp.cwd !== "string" || !cp.cwd.startsWith("/")) {
        errors.push(`${prefix}.cwd must be an absolute POSIX path.`);
      }
      validateStringRecord(cp.env, `${prefix}.env`, errors);

      if (!isPlainObject(cp.fsDiff)) {
        errors.push(`${prefix}.fsDiff must be an object.`);
      } else {
        validateFileRecord(cp.fsDiff.set, `${prefix}.fsDiff.set`, errors);
        if (!Array.isArray(cp.fsDiff.delete)) {
          errors.push(`${prefix}.fsDiff.delete must be an array of strings.`);
        } else {
          for (let j = 0; j < cp.fsDiff.delete.length; j++) {
            const p = cp.fsDiff.delete[j];
            if (typeof p !== "string" || !p.startsWith("/")) {
              errors.push(`${prefix}.fsDiff.delete[${j}] must be an absolute POSIX path.`);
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
                  if (typeof p !== "string" || !p.startsWith("/")) {
                    errors.push(`${prefix}.fsDiff.dirs.${key}[${j}] must be an absolute POSIX path.`);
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
    }
  }

  if (!Array.isArray(input.events)) {
    errors.push("events must be an array.");
  } else {
    let prevTime = -Infinity;
    for (let i = 0; i < input.events.length; i++) {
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
          errors.push(`${prefix}[0] (timeSec=${timeSec}) must be >= previous event timeSec (${prevTime}).`);
        }
        prevTime = timeSec;
      }
      if (type !== "o" && type !== "c") {
        errors.push(`${prefix}[1] (type) must be "o" or "c".`);
      }
      if (typeof data !== "string") {
        errors.push(`${prefix}[2] (data) must be a string.`);
      } else if (type === "c" && !checkpointIds.has(data)) {
        errors.push(`${prefix}[2] references unknown checkpoint id "${data}".`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, cast: input as unknown as ForkCastFile };
}
