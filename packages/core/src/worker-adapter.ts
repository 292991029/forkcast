import type {
  ExecResult,
  PtyOutput,
  PtySession,
  SandboxAdapter,
  SandboxSession,
  VerifyResult,
} from "./adapter.js";
import { type BashkitAdapterOptions, BashkitWasmAdapter } from "./bashkit-adapter.js";
import type { WorkerRequest, WorkerResponse } from "./bashkit-worker.js";
import type { FileEntry, SandboxState } from "./schema.js";

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export interface WorkerBashkitAdapterOptions extends BashkitAdapterOptions {
  createWorker?: () => WorkerLike;
  workerUrl?: string | URL;
  hardTimeoutBufferMs?: number;
  initTimeoutMs?: number;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 5000;
const DEFAULT_HARD_TIMEOUT_BUFFER_MS = 1500;
const DEFAULT_INIT_TIMEOUT_MS = 30_000;

type WorkerRequestPayload = WorkerRequest extends infer T
  ? T extends WorkerRequest
    ? Omit<T, "id">
    : never
  : never;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (status: string) => void;
  timer?: ReturnType<typeof setTimeout>;
}

function serializeOptions(
  options: WorkerBashkitAdapterOptions,
): Omit<BashkitAdapterOptions, "loadModule"> {
  const out: Omit<BashkitAdapterOptions, "loadModule"> = {};
  if (options.workspaceRoot !== undefined) out.workspaceRoot = options.workspaceRoot;
  if (options.commandTimeoutMs !== undefined) out.commandTimeoutMs = options.commandTimeoutMs;
  if (options.maxLoopIterations !== undefined) out.maxLoopIterations = options.maxLoopIterations;
  if (options.maxCommands !== undefined) out.maxCommands = options.maxCommands;
  if (options.maxMemory !== undefined) out.maxMemory = options.maxMemory;
  if (options.maxOutputBytes !== undefined) out.maxOutputBytes = options.maxOutputBytes;
  if (typeof options.wasmInput === "string") out.wasmInput = options.wasmInput;
  else if (options.wasmInput instanceof URL) out.wasmInput = options.wasmInput.href;
  return out;
}

function cloneState(state: SandboxState): SandboxState {
  const cloned: SandboxState = {
    cwd: state.cwd,
    env: { ...state.env },
    files: structuredClone(state.files),
  };
  if (state.dirs !== undefined) cloned.dirs = [...state.dirs];
  return cloned;
}

export class WorkerBashkitAdapter implements SandboxAdapter {
  readonly id = "bashkit-wasm";
  private readonly options: WorkerBashkitAdapterOptions;
  private readonly commandTimeoutMs: number;
  private readonly hardTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private fallback: BashkitWasmAdapter | null = null;
  private worker: WorkerLike | null = null;
  private workerBlobUrl: string | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(options: WorkerBashkitAdapterOptions = {}) {
    this.options = options;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.hardTimeoutMs =
      this.commandTimeoutMs + (options.hardTimeoutBufferMs ?? DEFAULT_HARD_TIMEOUT_BUFFER_MS);
    this.initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
  }

  private getFallback(): BashkitWasmAdapter {
    if (!this.fallback) {
      this.fallback = new BashkitWasmAdapter(this.options);
    }
    return this.fallback;
  }

  private revokeWorkerBlobUrl(): void {
    if (!this.workerBlobUrl) return;
    const old = this.workerBlobUrl;
    this.workerBlobUrl = null;
    try {
      URL.revokeObjectURL(old);
    } catch {
      // ignore revoke errors
    }
  }

  private spawnBlobShimWorker(targetHref: string): WorkerLike {
    const shim = `import ${JSON.stringify(targetHref)};\n`;
    const blobUrl = URL.createObjectURL(new Blob([shim], { type: "application/javascript" }));
    this.workerBlobUrl = blobUrl;
    try {
      const worker = new Worker(blobUrl, { type: "module" });
      return this.attachWorker(worker);
    } catch (err) {
      this.revokeWorkerBlobUrl();
      throw err;
    }
  }

  private spawnWorker(): WorkerLike | null {
    // JS plugin callbacks and custom loaders cannot be cloned over postMessage.
    if (this.options.loadModule || (this.options.plugins && this.options.plugins.length > 0)) {
      return null;
    }
    if (this.options.createWorker) {
      try {
        return this.attachWorker(this.options.createWorker());
      } catch {
        return null;
      }
    }
    if (typeof Worker === "undefined") {
      return null;
    }
    try {
      const workerSpec = "./bashkit-worker.js";
      const targetUrl = this.options.workerUrl
        ? new URL(String(this.options.workerUrl), import.meta.url)
        : new URL(/* @vite-ignore */ workerSpec, import.meta.url);
      const pageOrigin = (globalThis as { location?: { origin?: string } }).location?.origin;
      const isCrossOrigin =
        typeof pageOrigin === "string" && pageOrigin !== "null" && targetUrl.origin !== pageOrigin;

      if (isCrossOrigin) {
        return this.spawnBlobShimWorker(targetUrl.href);
      }

      try {
        const worker = new Worker(targetUrl, { type: "module" });
        return this.attachWorker(worker);
      } catch (err) {
        const isSecurityError =
          (err instanceof DOMException && err.name === "SecurityError") ||
          (err instanceof Error && err.name === "SecurityError");
        if (isSecurityError) {
          return this.spawnBlobShimWorker(targetUrl.href);
        }
        throw err;
      }
    } catch {
      return null;
    }
  }

  private attachWorker(worker: WorkerLike): WorkerLike {
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return;
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      if ("event" in msg) {
        entry.onProgress?.(msg.status);
        return;
      }
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error));
    };
    worker.onerror = (ev: ErrorEvent) => {
      if (this.worker !== worker) return;
      const err = new Error(ev.message || "Bashkit worker error.");
      const deadWorker = this.worker;
      this.revokeWorkerBlobUrl();
      this.worker = null;
      this.initialized = false;
      this.initPromise = null;
      this.rejectAllPending(err);
      try {
        deadWorker?.terminate();
      } catch {
        // ignore terminate errors
      }
    };
    return worker;
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private terminateWorker(): void {
    this.revokeWorkerBlobUrl();
    this.initPromise = null;
    if (!this.worker) return;
    const old = this.worker;
    this.worker = null;
    this.initialized = false;
    this.rejectAllPending(new Error("Sandbox worker was terminated."));
    try {
      old.terminate();
    } catch {
      // ignore terminate errors
    }
  }

  dispose(): void {
    this.terminateWorker();
  }

  private rpc<T>(
    payload: WorkerRequestPayload,
    options?: { onProgress?: (status: string) => void; timeoutMs?: number },
  ): Promise<T> {
    if (!this.worker) {
      return Promise.reject(new Error("Worker is not active."));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: PendingCall = {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress: options?.onProgress,
      };
      if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          const timeoutErr = new Error("Execution timed out; sandbox worker was restarted.");
          timeoutErr.name = "WorkerTimeoutError";
          reject(timeoutErr);
        }, options.timeoutMs);
      }
      this.pending.set(id, entry);
      this.worker!.postMessage({ ...payload, id });
    });
  }

  private async ensureWorkerReady(onProgress?: (status: string) => void): Promise<boolean> {
    if (this.fallback) {
      await this.fallback.init(onProgress);
      return false;
    }
    if (!this.worker) {
      const spawned = this.spawnWorker();
      if (!spawned) {
        await this.getFallback().init(onProgress);
        return false;
      }
      this.worker = spawned;
    }
    if (!this.initialized) {
      try {
        await this.rpc(
          { type: "configure", options: serializeOptions(this.options) },
          { timeoutMs: this.initTimeoutMs },
        );
        await this.rpc({ type: "init" }, { onProgress, timeoutMs: this.initTimeoutMs });
        this.initialized = true;
        this.revokeWorkerBlobUrl();
      } catch {
        // Fall back transparently to in-thread BashkitWasmAdapter on worker load failure
        this.terminateWorker();
        await this.getFallback().init(onProgress);
        return false;
      }
    }
    return true;
  }

  isUsingFallback(): boolean {
    return this.fallback !== null;
  }

  async prefetch(): Promise<void> {
    if (this.initialized || this.fallback) return;
    try {
      await this.init();
    } catch {
      this.initPromise = null;
    }
  }

  async init(onProgress?: (status: string) => void): Promise<void> {
    if (this.initialized || this.fallback) return;
    if (!this.initPromise) {
      this.initPromise = this.ensureWorkerReady(onProgress)
        .then(() => undefined)
        .catch((err) => {
          this.initPromise = null;
          throw err;
        });
    }
    await this.initPromise;
  }

  async createSession(initialState: SandboxState): Promise<SandboxSession> {
    await this.init();
    if (this.fallback || !this.worker) {
      return this.getFallback().createSession(initialState);
    }

    let lastState = cloneState(initialState);
    let { handle } = await this.rpc<{ handle: number }>({
      type: "createSession",
      initialState: lastState,
    });
    let disposed = false;

    const restartSession = async (): Promise<void> => {
      this.terminateWorker();
      const ok = await this.ensureWorkerReady();
      if (!ok || !this.worker) {
        throw new Error("Could not restart sandbox worker.");
      }
      const created = await this.rpc<{ handle: number }>({
        type: "createSession",
        initialState: lastState,
      });
      handle = created.handle;
    };

    return {
      execute: async (command: string): Promise<ExecResult> => {
        if (disposed) throw new Error("SandboxSession has already been disposed.");
        try {
          const res = await this.rpc<ExecResult>(
            { type: "sessionExecute", handle, command },
            { timeoutMs: this.hardTimeoutMs },
          );
          lastState = {
            ...lastState,
            cwd: res.cwd,
            env: { ...res.env },
          };
          return res;
        } catch (err) {
          if (err instanceof Error && err.name === "WorkerTimeoutError") {
            await restartSession().catch(() => {});
            return {
              stdout: "",
              stderr: "Execution timed out; sandbox worker was restarted.\n",
              exitCode: 124,
              cwd: lastState.cwd,
              env: { ...lastState.env },
              timedOut: true,
            };
          }
          throw err;
        }
      },
      getState: async (): Promise<SandboxState> => {
        if (disposed) throw new Error("SandboxSession has already been disposed.");
        try {
          const st = await this.rpc<SandboxState>(
            { type: "sessionGetState", handle },
            { timeoutMs: this.hardTimeoutMs },
          );
          lastState = cloneState(st);
          return st;
        } catch (err) {
          if (err instanceof Error && err.name === "WorkerTimeoutError") {
            await restartSession().catch(() => {});
          }
          throw err;
        }
      },
      listDir: async (path: string): Promise<string[]> => {
        if (disposed) throw new Error("SandboxSession has already been disposed.");
        return this.rpc<string[]>({ type: "sessionListDir", handle, path });
      },
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        void this.rpc({ type: "sessionDispose", handle }).catch(() => {});
      },
    };
  }

  async createPtySession(
    initialState: SandboxState,
    size: { cols: number; rows: number },
  ): Promise<PtySession> {
    await this.init();
    if (this.fallback || !this.worker) {
      return this.getFallback().createPtySession(initialState, size);
    }

    const baseState = cloneState(initialState);
    let currentCwd = baseState.cwd;
    let currentSize = { ...size };
    let created = await this.rpc<{ handle: number; isAlternateScreen: boolean }>({
      type: "createPtySession",
      initialState: baseState,
      size: currentSize,
    });
    let handle = created.handle;
    let altScreen = created.isAlternateScreen;
    let disposed = false;

    const restartPty = async (): Promise<void> => {
      this.terminateWorker();
      const ok = await this.ensureWorkerReady();
      if (!ok || !this.worker) return;
      created = await this.rpc<{ handle: number; isAlternateScreen: boolean }>({
        type: "createPtySession",
        initialState: baseState,
        size: currentSize,
      });
      handle = created.handle;
      altScreen = created.isAlternateScreen;
    };

    return {
      send: async (data: string): Promise<PtyOutput> => {
        if (disposed) return { output: "", exited: true, exitCode: 0 };
        try {
          const out = await this.rpc<PtyOutput & { isAlternateScreen: boolean }>(
            { type: "ptySend", handle, data },
            { timeoutMs: this.hardTimeoutMs },
          );
          altScreen = Boolean(out.isAlternateScreen);
          if (out.cwd) currentCwd = out.cwd;
          return {
            output: out.output,
            exited: out.exited,
            exitCode: out.exitCode,
            cwd: out.cwd,
          };
        } catch (err) {
          if (err instanceof Error && err.name === "WorkerTimeoutError") {
            await restartPty().catch(() => {});
            return {
              output: "\r\n\x1b[31mExecution timed out; sandbox worker was restarted.\x1b[0m\r\n",
              exited: false,
            };
          }
          throw err;
        }
      },
      resize: (cols: number, rows: number): void => {
        if (disposed) return;
        currentSize = { cols, rows };
        void this.rpc({ type: "ptyResize", handle, cols, rows }).catch(() => {});
      },
      isAlternateScreen: (): boolean => {
        if (disposed) return false;
        return altScreen;
      },
      readFiles: async (): Promise<Record<string, FileEntry>> => {
        if (disposed) return {};
        return this.rpc<Record<string, FileEntry>>({ type: "ptyReadFiles", handle });
      },
      readWorkspace: async () => {
        if (disposed) throw new Error("PTY session has already been disposed.");
        try {
          const snapshot = await this.rpc<{ files: Record<string, FileEntry>; dirs: string[] }>(
            {
              type: "ptyReadWorkspace",
              handle,
            },
            { timeoutMs: this.hardTimeoutMs },
          );
          // A hard timeout restarts the PTY at the last completed checkpoint.
          Object.assign(baseState, structuredClone(snapshot), { cwd: currentCwd });
          return snapshot;
        } catch (err) {
          if (err instanceof Error && err.name === "WorkerTimeoutError") {
            await restartPty().catch(() => {});
          }
          throw err;
        }
      },
      verifyCommand: async (command: string): Promise<VerifyResult> => {
        if (disposed) {
          return { passed: false, output: "Session disposed.", exitCode: 1 };
        }
        try {
          return await this.rpc<VerifyResult>(
            { type: "ptyVerifyCommand", handle, command },
            { timeoutMs: this.hardTimeoutMs },
          );
        } catch (err) {
          if (err instanceof Error && err.name === "WorkerTimeoutError") {
            await restartPty().catch(() => {});
          }
          throw err;
        }
      },
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        void this.rpc({ type: "ptyDispose", handle }).catch(() => {});
      },
    };
  }
}
