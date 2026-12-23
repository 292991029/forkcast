import type { CastEvent, ForkCastFile, SandboxState } from "./schema.js";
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
  title?: string;
  timestamp?: number;
}

export function importAsciinemaV2(
  ndjson: string,
  options: ImportAsciinemaOptions = {}
): ForkCastFile {
  const lines = ndjson
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error("Asciinema cast input is empty.");
  }

  let header: AsciinemaHeader;
  try {
    header = JSON.parse(lines[0]) as AsciinemaHeader;
  } catch (err) {
    throw new Error(
      `Invalid asciinema v2 header JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!header || typeof header !== "object" || header.version !== 2) {
    throw new Error(
      `Unsupported asciinema format: expected version 2 header, got ${String(header?.version)}.`
    );
  }

  const cols =
    typeof header.width === "number" && header.width > 0
      ? Math.round(header.width)
      : typeof header.cols === "number" && header.cols > 0
        ? Math.round(header.cols)
        : 80;
  const rows =
    typeof header.height === "number" && header.height > 0
      ? Math.round(header.height)
      : typeof header.rows === "number" && header.rows > 0
        ? Math.round(header.rows)
        : 24;

  const events: CastEvent[] = [];
  let lastTime = 0;

  for (let i = 1; i < lines.length; i++) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length < 3) continue;
    const [rawTime, type, data] = parsed;
    if (type !== "o" || typeof rawTime !== "number" || !Number.isFinite(rawTime)) {
      continue;
    }
    if (typeof data !== "string" || data.length === 0) continue;
    const clamped = Math.max(lastTime, Math.max(0, Math.round(rawTime * 1000) / 1000));
    lastTime = clamped;
    events.push([clamped, "o", data]);
  }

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

  const title =
    options.title?.trim() ||
    header.title?.trim() ||
    "Imported asciinema Recording";

  const createdAt =
    typeof header.timestamp === "number" && Number.isFinite(header.timestamp)
      ? new Date(header.timestamp * 1000).toISOString()
      : new Date().toISOString();

  return {
    version: 1,
    meta: {
      title,
      ...(options.description !== undefined
        ? { description: options.description }
        : {}),
      cols,
      rows,
      adapter: options.adapterId ?? "bashkit-wasm",
      createdAt,
      ...(options.author !== undefined ? { author: options.author } : {}),
      ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
    },
    initialState,
    checkpoints: [],
    events,
  };
}
