import type {
  ExecResult,
  SandboxAdapter,
  SandboxSession,
} from "./adapter.js";
import {
  MAX_OUTPUT_BYTES,
  detectUnsupportedTuiCommand,
  formatTuiUnsupportedMessage,
  truncateOutput,
} from "./adapter.js";
import type { FileEntry, SandboxState } from "./schema.js";
import { normalizePath } from "./state.js";

export interface BashkitAdapterOptions {
  workspaceRoot?: string;
  commandTimeoutMs?: number;
  maxLoopIterations?: number;
  maxCommands?: number;
  maxOutputBytes?: number;
  /** Optional custom WASM binary/URL passed directly to `initBashkit(wasmInput)`. */
  wasmInput?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module;
  /** Optional override loader for testing or custom bundling. */
  loadModule?: () => Promise<BashkitModuleLike>;
}

interface BashkitFsHandle {
  readFile(path: string): string;
  readFileBytes(path: string): Uint8Array;
  writeFile(path: string, content: string): void;
  writeFileBytes(path: string, content: Uint8Array): void;
  exists(path: string): boolean;
  mkdir(path: string): void;
  remove(path: string): void;
  ls(path: string): string[];
  free?: () => void;
}

interface BashkitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  stdoutBytes?: Uint8Array;
  stderrBytes?: Uint8Array;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
}

interface BashkitInstance {
  execute(command: string, options?: { capture?: number }): Promise<BashkitExecResult>;
  fs(): BashkitFsHandle;
  free?: () => void;
}

export interface BashkitModuleLike {
  initBashkit(
    input?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module
  ): Promise<void>;
  Bash: new (options?: {
    cwd?: string;
    env?: Record<string, string>;
    maxCommands?: number;
    maxLoopIterations?: number;
    timeoutMs?: number;
    files?: Record<string, string>;
  }) => BashkitInstance;
}

const DEFAULT_WORKSPACE_ROOT = "/workspace";
const DEFAULT_COMMAND_TIMEOUT_MS = 5000;
const DEFAULT_MAX_LOOP_ITERATIONS = 5000;
const DEFAULT_MAX_COMMANDS = 5000;

const IGNORED_ENV_KEYS = new Set([
  "_",
  "SHLVL",
  "OLDPWD",
  "PWD",
  "RANDOM",
  "SECONDS",
  "LINENO",
  "BASH_COMMAND",
  "PIPESTATUS",
]);

function parentDir(filePath: string): string {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf("/");
  if (idx <= 0) return "/";
  return norm.slice(0, idx);
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = globalThis.atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return globalThis.btoa(bin);
}

function isProbablyText(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return false;
  }
  return true;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function bytesToFileEntry(bytes: Uint8Array): FileEntry {
  if (isProbablyText(bytes)) {
    try {
      return utf8Decoder.decode(bytes);
    } catch {
      // fall through to base64
    }
  }
  return { encoding: "base64", data: bytesToBase64(bytes) };
}

function parseNullDelimitedEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  const entries = raw.split("\0");
  for (const item of entries) {
    if (!item) continue;
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const key = item.slice(0, eq);
    if (IGNORED_ENV_KEYS.has(key)) continue;
    env[key] = item.slice(eq + 1);
  }
  return env;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

let cachedDefaultModulePromise: Promise<BashkitModuleLike> | null = null;

async function loadBashkitModule(
  wasmInput?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module
): Promise<BashkitModuleLike> {
  if (!cachedDefaultModulePromise) {
    cachedDefaultModulePromise = (async () => {
      const mod = (await import("@everruns/bashkit-wasm")) as unknown as BashkitModuleLike;
      await mod.initBashkit(wasmInput);
      return mod;
    })().catch((err) => {
      cachedDefaultModulePromise = null;
      throw err;
    });
  }
  return cachedDefaultModulePromise;
}

export class BashkitWasmAdapter implements SandboxAdapter {
  readonly id = "bashkit-wasm";
  private readonly workspaceRoot: string;
  private readonly commandTimeoutMs: number;
  private readonly maxLoopIterations: number;
  private readonly maxCommands: number;
  private readonly maxOutputBytes: number;
  private readonly wasmInput?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module;
  private readonly customLoader?: () => Promise<BashkitModuleLike>;
  private modulePromise: Promise<BashkitModuleLike> | null = null;
  private module: BashkitModuleLike | null = null;

  constructor(options: BashkitAdapterOptions = {}) {
    this.workspaceRoot = normalizePath(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.maxLoopIterations = options.maxLoopIterations ?? DEFAULT_MAX_LOOP_ITERATIONS;
    this.maxCommands = options.maxCommands ?? DEFAULT_MAX_COMMANDS;
    this.maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    this.wasmInput = options.wasmInput;
    this.customLoader = options.loadModule;
  }

  async init(onProgress?: (status: string) => void): Promise<void> {
    if (this.module) return;
    if (!this.modulePromise) {
      onProgress?.("Loading Bashkit WASM runtime…");
      const loader = this.customLoader
        ? this.customLoader()
        : loadBashkitModule(this.wasmInput);
      this.modulePromise = loader
        .then((mod) => {
          this.module = mod;
          onProgress?.("WASM runtime ready");
          return mod;
        })
        .catch((err) => {
          this.modulePromise = null;
          throw err;
        });
    }
    await this.modulePromise;
  }

  async createSession(initialState: SandboxState): Promise<SandboxSession> {
    if (!this.module) {
      await this.init();
    }
    const mod = this.module!;
    const bash = this.buildInstance(mod, initialState);

    let currentCwd = normalizePath(initialState.cwd || this.workspaceRoot);
    let currentEnv: Record<string, string> = { ...initialState.env };
    let disposed = false;

    const assertAlive = () => {
      if (disposed) {
        throw new Error("SandboxSession has already been disposed.");
      }
    };

    const readCwdAndEnv = async (): Promise<{ cwd: string; env: Record<string, string> }> => {
      try {
        const probe = await bash.execute(
          `printf '%s\\0' "$PWD"; env -0 2>/dev/null || printenv | tr '\\n' '\\0'`
        );
        if (probe.exitCode === 0 && probe.stdout.length > 0) {
          const firstNull = probe.stdout.indexOf("\0");
          if (firstNull >= 0) {
            const cwdRaw = probe.stdout.slice(0, firstNull).trim();
            const envRaw = probe.stdout.slice(firstNull + 1);
            return {
              cwd: cwdRaw.startsWith("/") ? normalizePath(cwdRaw) : currentCwd,
              env: parseNullDelimitedEnv(envRaw),
            };
          }
        }
      } catch {
        // fall back to last known cwd/env
      }
      return { cwd: currentCwd, env: { ...currentEnv } };
    };

    const readWorkspaceFiles = async (): Promise<Record<string, FileEntry>> => {
      const files: Record<string, FileEntry> = {};
      const fs = bash.fs();
      try {
        if (!fs.exists(this.workspaceRoot)) {
          return files;
        }
        const findRes = await bash.execute(
          `find ${shellQuote(this.workspaceRoot)} -type f 2>/dev/null | sort`
        );
        if (findRes.exitCode !== 0 || !findRes.stdout.trim()) {
          return files;
        }
        const paths = findRes.stdout
          .split(/\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean);
        for (const rawPath of paths) {
          const norm = normalizePath(rawPath);
          try {
            const bytes = fs.readFileBytes(norm);
            files[norm] = bytesToFileEntry(bytes);
          } catch {
            // ignore unreadable entries
          }
        }
      } finally {
        fs.free?.();
      }
      return files;
    };

    return {
      execute: async (command: string): Promise<ExecResult> => {
        assertAlive();

        const tuiCmd = detectUnsupportedTuiCommand(command);
        if (tuiCmd) {
          return {
            stdout: "",
            stderr: `${formatTuiUnsupportedMessage(tuiCmd)}\n`,
            exitCode: 1,
            cwd: currentCwd,
            env: { ...currentEnv },
          };
        }

        const trimmed = command.trim();
        if (trimmed.length === 0) {
          return {
            stdout: "",
            stderr: "",
            exitCode: 0,
            cwd: currentCwd,
            env: { ...currentEnv },
          };
        }

        let res: BashkitExecResult;
        try {
          res = await bash.execute(command);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const timedOut = /limit|timeout|deadline|exceeded/i.test(msg);
          const stderrOut = timedOut
            ? `Execution aborted: ${msg}\n`
            : `${msg}\n`;
          return {
            stdout: "",
            stderr: stderrOut,
            exitCode: timedOut ? 124 : 1,
            cwd: currentCwd,
            env: { ...currentEnv },
            timedOut,
          };
        }

        const stdoutTrunc = truncateOutput(res.stdout ?? "", this.maxOutputBytes);
        const stderrTrunc = truncateOutput(res.stderr ?? "", this.maxOutputBytes);
        const meta = await readCwdAndEnv();
        currentCwd = meta.cwd;
        currentEnv = meta.env;

        return {
          stdout: stdoutTrunc.text,
          stderr: stderrTrunc.text,
          exitCode: res.exitCode ?? 0,
          cwd: currentCwd,
          env: { ...currentEnv },
          truncated:
            stdoutTrunc.truncated ||
            stderrTrunc.truncated ||
            Boolean(res.stdoutTruncated) ||
            Boolean(res.stderrTruncated),
        };
      },

      getState: async (): Promise<SandboxState> => {
        assertAlive();
        const meta = await readCwdAndEnv();
        currentCwd = meta.cwd;
        currentEnv = meta.env;
        const files = await readWorkspaceFiles();
        return {
          cwd: currentCwd,
          env: { ...currentEnv },
          files,
        };
      },

      listDir: async (targetPath: string): Promise<string[]> => {
        assertAlive();
        const resolved = targetPath.startsWith("/")
          ? normalizePath(targetPath)
          : normalizePath(`${currentCwd}/${targetPath}`);
        const fs = bash.fs();
        try {
          if (!fs.exists(resolved)) return [];
          const names = fs.ls(resolved);
          // Identify directories by probing with a fast test -d loop
          const dirRes = await bash.execute(
            `for e in ${shellQuote(resolved)}/* ${shellQuote(resolved)}/.*; do ` +
              `b="$(basename "$e")"; ` +
              `[ "$b" = "." ] || [ "$b" = ".." ] || [ "$b" = "*" ] || [ "$b" = ".*" ] && continue; ` +
              `[ -d "$e" ] && printf '%s/\\n' "$b"; done 2>/dev/null || true`
          );
          const dirSet = new Set(
            dirRes.stdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.endsWith("/"))
              .map((line) => line.slice(0, -1))
          );
          return names
            .map((name) => (dirSet.has(name) ? `${name}/` : name))
            .sort((a, b) => a.localeCompare(b));
        } catch {
          return [];
        } finally {
          fs.free?.();
        }
      },

      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        bash.free?.();
      },
    };
  }

  private buildInstance(
    mod: BashkitModuleLike,
    initialState: SandboxState
  ): BashkitInstance {
    const startCwd = normalizePath(initialState.cwd || this.workspaceRoot);
    const bash = new mod.Bash({
      cwd: startCwd,
      env: { ...initialState.env },
      maxCommands: this.maxCommands,
      maxLoopIterations: this.maxLoopIterations,
      timeoutMs: this.commandTimeoutMs,
    });

    const fs = bash.fs();
    try {
      fs.mkdir(this.workspaceRoot);
      if (startCwd !== "/") {
        fs.mkdir(startCwd);
      }
      for (const [rawPath, entry] of Object.entries(initialState.files)) {
        const normPath = normalizePath(rawPath);
        const dir = parentDir(normPath);
        if (dir !== "/") {
          fs.mkdir(dir);
        }
        if (typeof entry === "string") {
          fs.writeFile(normPath, entry);
        } else {
          fs.writeFileBytes(normPath, base64ToBytes(entry.data));
        }
      }
    } finally {
      fs.free?.();
    }

    return bash;
  }
}
