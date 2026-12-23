import type { CastEvent, Checkpoint, ForkCastFile, SandboxState } from "./schema.js";
import { normalizePath } from "./state.js";

export interface ImportAsciinemaOptions {
  title?: string;
  description?: string;
  author?: string;
  prompt?: string;
  initialState?: SandboxState;
  adapterId?: string;
}

interface AsciinemaHeader {
  version: number;
  width?: number;
  height?: number;
  cols?: number;
  rows?: number;
  term?: {
    cols?: number;
    rows?: number;
  };
  title?: string;
  timestamp?: number;
}

export function importAsciinemaV2(
  ndjson: string,
  options: ImportAsciinemaOptions = {},
): ForkCastFile {
  const lines = ndjson
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  if (lines.length === 0) {
    throw new Error("Asciinema cast input is empty.");
  }

  let header: AsciinemaHeader;
  try {
    header = JSON.parse(lines[0]) as AsciinemaHeader;
  } catch (err) {
    throw new Error(
      `Invalid asciinema header JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!header || typeof header !== "object" || (header.version !== 2 && header.version !== 3)) {
    throw new Error(
      `Unsupported asciinema format: expected version 2 or 3 header, got ${String(header?.version)}.`,
    );
  }

  const isV3 = header.version === 3;

  const cols =
    typeof header.width === "number" && header.width > 0
      ? Math.round(header.width)
      : typeof header.term?.cols === "number" && header.term.cols > 0
        ? Math.round(header.term.cols)
        : typeof header.cols === "number" && header.cols > 0
          ? Math.round(header.cols)
          : 80;
  const rows =
    typeof header.height === "number" && header.height > 0
      ? Math.round(header.height)
      : typeof header.term?.rows === "number" && header.term.rows > 0
        ? Math.round(header.term.rows)
        : typeof header.rows === "number" && header.rows > 0
          ? Math.round(header.rows)
          : 24;

  const initialState: SandboxState = options.initialState
    ? {
        cwd: normalizePath(options.initialState.cwd || "/workspace"),
        env: { ...options.initialState.env },
        files: structuredClone(options.initialState.files),
        ...(options.initialState.dirs !== undefined
          ? { dirs: [...options.initialState.dirs].map(normalizePath).sort() }
          : {}),
      }
    : {
        cwd: "/workspace",
        env: {},
        files: {},
      };

  const events: CastEvent[] = [];
  const checkpoints: Checkpoint[] = [];
  let lastTime = 0;
  let accumTime = 0;
  let markerCount = 0;

  for (let i = 1; i < lines.length; i++) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length < 3) continue;
    const [rawTime, type, data] = parsed;
    if (typeof rawTime !== "number" || !Number.isFinite(rawTime)) continue;

    let absTime: number;
    if (isV3) {
      accumTime += Math.max(0, rawTime);
      absTime = accumTime;
    } else {
      absTime = rawTime;
    }

    const clamped = Math.max(lastTime, Math.max(0, Math.round(absTime * 1000) / 1000));

    if (type === "o") {
      if (typeof data !== "string" || data.length === 0) continue;
      lastTime = clamped;
      events.push([clamped, "o", data]);
    } else if (type === "m") {
      markerCount += 1;
      const id = `marker-${markerCount}`;
      const label =
        typeof data === "string" && data.trim().length > 0 ? data.trim() : `Marker ${markerCount}`;
      lastTime = clamped;
      checkpoints.push({
        id,
        timeSec: clamped,
        command: "",
        exitCode: 0,
        cwd: initialState.cwd,
        env: { ...initialState.env },
        fsDiff: { set: {}, delete: [] },
        label,
      });
      events.push([clamped, "c", id]);
    }
  }

  const title = options.title?.trim() || header.title?.trim() || "Imported asciinema Recording";

  const MAX_DATE_MS = 8.64e15;
  const timestampMs =
    typeof header.timestamp === "number" && Number.isFinite(header.timestamp)
      ? header.timestamp * 1000
      : Number.NaN;
  const createdAt =
    Number.isFinite(timestampMs) && Math.abs(timestampMs) <= MAX_DATE_MS
      ? new Date(timestampMs).toISOString()
      : new Date().toISOString();

  return {
    version: 1,
    meta: {
      title,
      ...(options.description !== undefined ? { description: options.description } : {}),
      cols,
      rows,
      adapter: options.adapterId ?? "bashkit-wasm",
      createdAt,
      ...(options.author !== undefined ? { author: options.author } : {}),
      ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
    },
    initialState,
    checkpoints,
    events,
  };
}
