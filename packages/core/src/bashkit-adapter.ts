import type {
  ExecResult,
  ForkCastPlugin,
  PluginBuiltin,
  PtyOutput,
  PtySession,
  SandboxAdapter,
  SandboxSession,
  VerifyResult,
} from "./adapter.js";
import {
  detectUnsupportedTuiCommand,
  formatTuiUnsupportedMessage,
  MAX_OUTPUT_BYTES,
  truncateOutput,
} from "./adapter.js";
import type { FileEntry, SandboxState } from "./schema.js";
import { normalizePath } from "./state.js";

export interface BashkitAdapterOptions {
  workspaceRoot?: string;
  commandTimeoutMs?: number;
  maxLoopIterations?: number;
  maxCommands?: number;
  maxMemory?: number;
  maxOutputBytes?: number;
  /** Optional mountable plugins providing custom shell builtins. */
  plugins?: ForkCastPlugin[];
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

interface BashkitTerminalStatus {
  status: "idle" | "exited";
  exitCode?: number;
}

interface BashkitTerminalInstance {
  send(input: string): number;
  runUntilIdle(): Promise<BashkitTerminalStatus>;
  takeOutput(): Uint8Array;
  resize(rows: number, cols: number): void;
  isAlternateScreen(): boolean;
  readonly exitCode: number | undefined;
  fs(): BashkitFsHandle;
  free?: () => void;
}

interface BashkitCommonOptions {
  cwd?: string;
  env?: Record<string, string>;
  maxCommands?: number;
  maxLoopIterations?: number;
  timeoutMs?: number;
  maxMemory?: number;
  files?: Record<string, string>;
  customBuiltins?: Record<string, PluginBuiltin>;
}

export interface BashkitModuleLike {
  initBashkit(
    input?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  ): Promise<void>;
  Bash: new (options?: BashkitCommonOptions) => BashkitInstance;
  Terminal?: new (
    options?: BashkitCommonOptions & { rows?: number; cols?: number },
  ) => BashkitTerminalInstance;
}

const DEFAULT_WORKSPACE_ROOT = "/workspace";
const DEFAULT_COMMAND_TIMEOUT_MS = 5000;
const DEFAULT_MAX_LOOP_ITERATIONS = 5000;
const DEFAULT_MAX_COMMANDS = 5000;
const DEFAULT_MAX_MEMORY = 64 * 1024 * 1024;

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
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return globalThis.btoa(parts.join(""));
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

function joinPath(dir: string, name: string): string {
  if (dir === "/") return `/${name}`;
  return `${dir}/${name}`;
}

function hydrateVfs(
  fs: BashkitFsHandle,
  workspaceRoot: string,
  startCwd: string,
  initialState: SandboxState,
): void {
  fs.mkdir(workspaceRoot);
  if (startCwd !== "/") {
    fs.mkdir(startCwd);
  }
  if (initialState.dirs) {
    for (const rawDir of initialState.dirs) {
      const normDir = normalizePath(rawDir);
      if (normDir !== "/") {
        fs.mkdir(normDir);
      }
    }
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
}

function commandMayMutateEnv(command: string): boolean {
  return /\b(export|unset|declare|typeset|source|\.)\b/.test(command);
}

function isDirInVfs(fs: BashkitFsHandle, fullPath: string): boolean {
  try {
    fs.ls(fullPath);
    return true;
  } catch {
    return false;
  }
}

const MAX_WALK_DEPTH = 32;
const MAX_WALK_ENTRIES = 5000;

function walkWorkspaceVfs(
  fs: BashkitFsHandle,
  root: string,
): { files: Record<string, FileEntry>; dirs: string[] } {
  const files: Record<string, FileEntry> = {};
  const dirs: string[] = [];
  if (!fs.exists(root)) {
    return { files, dirs };
  }

  const visitedDirs = new Set<string>([normalizePath(root)]);
  let visitedCount = 0;

  const visit = (dirPath: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH || visitedCount >= MAX_WALK_ENTRIES) return;
    let entries: string[];
    try {
      entries = fs.ls(dirPath);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === "." || name === "..") continue;
      if (visitedCount >= MAX_WALK_ENTRIES) return;
      const fullPath = normalizePath(joinPath(dirPath, name));
      if (isDirInVfs(fs, fullPath)) {
        if (visitedDirs.has(fullPath) || depth >= MAX_WALK_DEPTH) continue;
        visitedDirs.add(fullPath);
        visitedCount += 1;
        dirs.push(fullPath);
        visit(fullPath, depth + 1);
      } else {
        visitedCount += 1;
        try {
          const bytes = fs.readFileBytes(fullPath);
          files[fullPath] = bytesToFileEntry(bytes);
        } catch {
          // ignore unreadable entries
        }
      }
    }
  };

  visit(normalizePath(root), 0);
  dirs.sort();
  return { files, dirs };
}

const MISSING_COMMON_CMD_RE =
  /(?:^|[\r\n])(?:bash:\s*)?(?:line \d+:\s*)?(python3?|pip3?|node|npm|npx|pnpm|git|docker|kubectl|curl|wget|ssh|cargo|go|rustc):\s*command not found/i;

export function formatSandboxError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const protocol = (globalThis as { location?: { protocol?: string } }).location?.protocol;
  if (protocol === "file:" && /fetch|cors|network|failed to load|url/i.test(msg)) {
    return `${msg} — Local file:// pages block WASM/ES module loading. Serve this folder over HTTP/HTTPS (for example: npx serve).`;
  }
  if (
    /wasm-unsafe-eval|content security policy|\bcsp\b|unsafe-eval|compile\(|instantiate\(/i.test(
      msg,
    )
  ) {
    return `${msg} — WebAssembly execution appears blocked by Content Security Policy (CSP). Ask the site host to allow 'wasm-unsafe-eval' in script-src.`;
  }
  if (/failed to fetch|networkerror|cors|http\s*404|404\b/i.test(msg)) {
    return `${msg} — Could not fetch the WASM sandbox assets. Check your network/CORS policy or host the embed/ directory on the same origin.`;
  }
  return msg;
}

export function appendMissingCommandHint(
  text: string,
  customBuiltins?: Record<string, PluginBuiltin>,
): string {
  if (!text) return text;
  const match = MISSING_COMMON_CMD_RE.exec(text);
  if (!match) return text;
  const cmd = match[1].toLowerCase();
  if (customBuiltins && Object.keys(customBuiltins).some((k) => k.toLowerCase() === cmd)) {
    return text;
  }
  const sep = text.endsWith("\n") ? "" : "\r\n";
  return `${text}${sep}\x1b[2m[forkcast] '${match[1]}' is not built into the offline POSIX WASM sandbox (available: bash, jq, awk, sed, grep, find, vi, less).\x1b[0m\r\n`;
}

let cachedDefaultModulePromise: Promise<BashkitModuleLike> | null = null;

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function wrapWasmProgressResponse(res: Response, onProgress: (status: string) => void): Response {
  if (!res.ok || !res.body) return res;
  const contentLength = Number(res.headers.get("content-length") || 0);
  const contentType = res.headers.get("content-type");
  const reader = res.body.getReader();
  let loaded = 0;
  let lastReport = 0;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          onProgress("Compiling WASM sandbox…");
          controller.close();
          return;
        }
        loaded += value.byteLength;
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (now - lastReport >= 120) {
          lastReport = now;
          if (contentLength > 0 && loaded <= contentLength) {
            const pct = Math.min(99, Math.round((loaded / contentLength) * 100));
            onProgress(`Downloading WASM sandbox… ${pct}% (${formatMb(loaded)} MB)`);
          } else {
            onProgress(`Downloading WASM sandbox… ${formatMb(loaded)} MB`);
          }
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  const headers = new Headers(res.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  if (contentType) {
    headers.set("content-type", contentType);
  }
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function loadBashkitModule(
  wasmInput?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  onProgress?: (status: string) => void,
): Promise<BashkitModuleLike> {
  if (!cachedDefaultModulePromise) {
    cachedDefaultModulePromise = (async () => {
      const mod = (await import("@everruns/bashkit-wasm")) as unknown as BashkitModuleLike;
      const canWrapFetch =
        (wasmInput === undefined || typeof wasmInput === "string" || wasmInput instanceof URL) &&
        typeof onProgress === "function" &&
        typeof globalThis.fetch === "function";

      if (!canWrapFetch) {
        await mod.initBashkit(wasmInput);
        return mod;
      }

      const originalFetch = globalThis.fetch;
      let restored = false;
      const restoreFetch = () => {
        if (!restored) {
          restored = true;
          globalThis.fetch = originalFetch;
        }
      };

      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (!/\.wasm(?:$|\?)/i.test(urlStr)) {
          return originalFetch(input, init);
        }
        restoreFetch();
        const res = await originalFetch(input, init);
        return wrapWasmProgressResponse(res, onProgress);
      };

      try {
        await mod.initBashkit(wasmInput);
      } finally {
        restoreFetch();
      }
      return mod;
    })().catch((err) => {
      cachedDefaultModulePromise = null;
      throw err;
    });
  }
  return cachedDefaultModulePromise;
}

const OSC7_RE = /\x1b\]7;file:\/\/localhost([^\x07\x1b]+)\x07/g;

function extractAndStripOsc7(raw: string): { text: string; cwd?: string } {
  let cwd: string | undefined;
  const text = raw.replace(OSC7_RE, (_match, rawPath: string) => {
    if (typeof rawPath === "string" && rawPath.startsWith("/")) {
      cwd = normalizePath(rawPath);
    }
    return "";
  });
  return cwd !== undefined ? { text, cwd } : { text };
}

export class BashkitWasmAdapter implements SandboxAdapter {
  readonly id = "bashkit-wasm";
  private readonly workspaceRoot: string;
  private readonly commandTimeoutMs: number;
  private readonly maxLoopIterations: number;
  private readonly maxCommands: number;
  private readonly maxMemory: number;
  private readonly maxOutputBytes: number;
  private readonly customBuiltins?: Record<string, PluginBuiltin>;
  private readonly wasmInput?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module;
  private readonly customLoader?: () => Promise<BashkitModuleLike>;
  private modulePromise: Promise<BashkitModuleLike> | null = null;
  private module: BashkitModuleLike | null = null;

  constructor(options: BashkitAdapterOptions = {}) {
    this.workspaceRoot = normalizePath(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.maxLoopIterations = options.maxLoopIterations ?? DEFAULT_MAX_LOOP_ITERATIONS;
    this.maxCommands = options.maxCommands ?? DEFAULT_MAX_COMMANDS;
    this.maxMemory = options.maxMemory ?? DEFAULT_MAX_MEMORY;
    this.maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    if (options.plugins && options.plugins.length > 0) {
      const merged: Record<string, PluginBuiltin> = {};
      for (const plugin of options.plugins) {
        if (plugin.builtins) {
          Object.assign(merged, plugin.builtins);
        }
      }
      if (Object.keys(merged).length > 0) {
        this.customBuiltins = merged;
      }
    }
    this.wasmInput = options.wasmInput;
    this.customLoader = options.loadModule;
  }

  async prefetch(): Promise<void> {
    if (this.module) return;
    try {
      await this.init();
    } catch {
      // Background hover prefetch must never surface errors or poison future retries
      this.modulePromise = null;
    }
  }

  async init(onProgress?: (status: string) => void): Promise<void> {
    if (this.module) return;
    if (!this.modulePromise) {
      onProgress?.("Loading Bashkit WASM runtime…");
      const loader = this.customLoader
        ? this.customLoader()
        : loadBashkitModule(this.wasmInput, onProgress);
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

    const readCwdOnly = async (): Promise<string> => {
      try {
        const probe = await bash.execute(`printf '%s' "$PWD"`);
        if (probe.exitCode === 0 && probe.stdout.startsWith("/")) {
          return normalizePath(probe.stdout);
        }
      } catch {
        // fall back to last known cwd
      }
      return currentCwd;
    };

    const readCwdAndEnv = async (): Promise<{ cwd: string; env: Record<string, string> }> => {
      try {
        const probe = await bash.execute(
          `printf '%s\\0' "$PWD"; env -0 2>/dev/null || printenv | tr '\\n' '\\0'`,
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

    const readWorkspaceState = (): { files: Record<string, FileEntry>; dirs: string[] } => {
      const fs = bash.fs();
      try {
        return walkWorkspaceVfs(fs, this.workspaceRoot);
      } finally {
        fs.free?.();
      }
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
          const stderrOut = timedOut ? `Execution aborted: ${msg}\n` : `${msg}\n`;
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
        const stderrWithHint = appendMissingCommandHint(res.stderr ?? "", this.customBuiltins);
        const stderrTrunc = truncateOutput(stderrWithHint, this.maxOutputBytes);
        if (commandMayMutateEnv(command)) {
          const meta = await readCwdAndEnv();
          currentCwd = meta.cwd;
          currentEnv = meta.env;
        } else {
          currentCwd = await readCwdOnly();
        }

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
        const { files, dirs } = readWorkspaceState();
        return {
          cwd: currentCwd,
          env: { ...currentEnv },
          files,
          dirs,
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
          return names
            .filter((name) => name !== "." && name !== "..")
            .map((name) => {
              const full = normalizePath(joinPath(resolved, name));
              return isDirInVfs(fs, full) ? `${name}/` : name;
            })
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

  async createPtySession(
    initialState: SandboxState,
    size: { cols: number; rows: number },
  ): Promise<PtySession> {
    if (!this.module) {
      await this.init();
    }
    const mod = this.module!;
    if (!mod.Terminal) {
      throw new Error("Terminal PTY is not exported by this @everruns/bashkit-wasm build.");
    }

    const startCwd = normalizePath(initialState.cwd || this.workspaceRoot);
    const ptyEnv: Record<string, string> = { ...initialState.env };
    if (ptyEnv.PS1 === undefined) {
      ptyEnv.PS1 = "\x1b]7;file://localhost\\w\x07$ ";
    }
    const term = new mod.Terminal({
      cwd: startCwd,
      env: ptyEnv,
      rows: Math.max(2, size.rows),
      cols: Math.max(2, size.cols),
      maxCommands: this.maxCommands,
      maxLoopIterations: this.maxLoopIterations,
      timeoutMs: this.commandTimeoutMs,
      maxMemory: this.maxMemory,
      ...(this.customBuiltins ? { customBuiltins: this.customBuiltins } : {}),
    });

    const fs = term.fs();
    try {
      hydrateVfs(fs, this.workspaceRoot, startCwd, initialState);
    } finally {
      fs.free?.();
    }

    const decoder = new TextDecoder("utf-8", { fatal: false });
    let disposed = false;

    // Boot shell to idle prompt and discard startup prompt from first takeOutput if caller prints divider
    await term.runUntilIdle();
    const initialBytes = term.takeOutput();
    const initialParsed = extractAndStripOsc7(decoder.decode(initialBytes, { stream: true }));
    const initialOutput = initialParsed.text;
    let lastCwd = initialParsed.cwd ?? startCwd;

    const readWorkspace = async () => {
      if (disposed) throw new Error("PTY session has already been disposed.");
      const handle = term.fs();
      try {
        return walkWorkspaceVfs(handle, this.workspaceRoot);
      } finally {
        handle.free?.();
      }
    };

    let firstSend = true;
    return {
      send: async (data: string): Promise<PtyOutput> => {
        if (disposed) {
          return { output: "", exited: true, exitCode: 0 };
        }
        term.send(data);
        const status = await term.runUntilIdle();
        const rawParsed = extractAndStripOsc7(decoder.decode(term.takeOutput(), { stream: true }));
        if (rawParsed.cwd !== undefined) {
          lastCwd = rawParsed.cwd;
        }
        const prefix = firstSend && !data ? initialOutput : "";
        firstSend = false;
        const outputText = term.isAlternateScreen()
          ? rawParsed.text
          : appendMissingCommandHint(rawParsed.text, this.customBuiltins);
        return {
          output: prefix + outputText,
          exited: status.status === "exited",
          exitCode: status.status === "exited" ? status.exitCode : undefined,
          cwd: lastCwd,
        };
      },
      resize: (cols: number, rows: number): void => {
        if (disposed) return;
        term.resize(Math.max(2, rows), Math.max(2, cols));
      },
      isAlternateScreen: (): boolean => {
        if (disposed) return false;
        return term.isAlternateScreen();
      },
      readWorkspace,
      readFiles: async () => (disposed ? {} : (await readWorkspace()).files),
      verifyCommand: async (command: string): Promise<VerifyResult> => {
        if (disposed) {
          return { passed: false, output: "Session disposed.", exitCode: 1 };
        }
        const snapshot = await readWorkspace();
        const checker = this.buildInstance(mod, {
          cwd: startCwd,
          env: { ...initialState.env },
          files: snapshot.files,
          dirs: snapshot.dirs,
        });
        try {
          const res = await checker.execute(command);
          const output = (res.stdout || res.stderr || "").trim();
          return {
            passed: (res.exitCode ?? 1) === 0,
            output,
            exitCode: res.exitCode ?? 1,
          };
        } catch (err) {
          return {
            passed: false,
            output: err instanceof Error ? err.message : String(err),
            exitCode: 1,
          };
        } finally {
          checker.free?.();
        }
      },
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        term.free?.();
      },
    };
  }

  private buildInstance(mod: BashkitModuleLike, initialState: SandboxState): BashkitInstance {
    const startCwd = normalizePath(initialState.cwd || this.workspaceRoot);
    const bash = new mod.Bash({
      cwd: startCwd,
      env: { ...initialState.env },
      maxCommands: this.maxCommands,
      maxLoopIterations: this.maxLoopIterations,
      timeoutMs: this.commandTimeoutMs,
      maxMemory: this.maxMemory,
      ...(this.customBuiltins ? { customBuiltins: this.customBuiltins } : {}),
    });

    const fs = bash.fs();
    try {
      hydrateVfs(fs, this.workspaceRoot, startCwd, initialState);
    } finally {
      fs.free?.();
    }

    return bash;
  }
}
