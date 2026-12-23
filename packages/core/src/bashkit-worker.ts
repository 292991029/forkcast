import type { ExecResult, PtyOutput, PtySession, SandboxSession, VerifyResult } from "./adapter.js";
import { type BashkitAdapterOptions, BashkitWasmAdapter } from "./bashkit-adapter.js";
import type { FileEntry, SandboxState } from "./schema.js";

export type WorkerRequest =
  | { id: number; type: "configure"; options: Omit<BashkitAdapterOptions, "loadModule"> }
  | { id: number; type: "init" }
  | { id: number; type: "prefetch" }
  | { id: number; type: "createSession"; initialState: SandboxState }
  | { id: number; type: "sessionExecute"; handle: number; command: string }
  | { id: number; type: "sessionGetState"; handle: number }
  | { id: number; type: "sessionListDir"; handle: number; path: string }
  | { id: number; type: "sessionDispose"; handle: number }
  | {
      id: number;
      type: "createPtySession";
      initialState: SandboxState;
      size: { cols: number; rows: number };
    }
  | { id: number; type: "ptySend"; handle: number; data: string }
  | { id: number; type: "ptyResize"; handle: number; cols: number; rows: number }
  | { id: number; type: "ptyReadFiles"; handle: number }
  | { id: number; type: "ptyReadWorkspace"; handle: number }
  | { id: number; type: "ptyVerifyCommand"; handle: number; command: string }
  | { id: number; type: "ptyDispose"; handle: number };

export type WorkerResponse =
  | { id: number; ok: true; value?: unknown }
  | { id: number; ok: false; error: string }
  | { id: number; event: "progress"; status: string };

interface WorkerScopeLike {
  postMessage(message: WorkerResponse): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
}

const scope = globalThis as unknown as WorkerScopeLike;

let adapter = new BashkitWasmAdapter();
let nextHandle = 1;
const sessions = new Map<number, SandboxSession>();
const ptySessions = new Map<number, PtySession>();

async function handleRequest(msg: WorkerRequest): Promise<unknown> {
  switch (msg.type) {
    case "configure": {
      adapter = new BashkitWasmAdapter(msg.options);
      return undefined;
    }
    case "init": {
      await adapter.init((status) => {
        scope.postMessage({ id: msg.id, event: "progress", status });
      });
      return undefined;
    }
    case "prefetch": {
      await adapter.prefetch();
      return undefined;
    }
    case "createSession": {
      const session = await adapter.createSession(msg.initialState);
      const handle = nextHandle++;
      sessions.set(handle, session);
      return { handle };
    }
    case "sessionExecute": {
      const session = sessions.get(msg.handle);
      if (!session) throw new Error("SandboxSession not found in worker.");
      const res: ExecResult = await session.execute(msg.command);
      return res;
    }
    case "sessionGetState": {
      const session = sessions.get(msg.handle);
      if (!session) throw new Error("SandboxSession not found in worker.");
      const state: SandboxState = await session.getState();
      return state;
    }
    case "sessionListDir": {
      const session = sessions.get(msg.handle);
      if (!session) throw new Error("SandboxSession not found in worker.");
      return await session.listDir(msg.path);
    }
    case "sessionDispose": {
      const session = sessions.get(msg.handle);
      if (session) {
        session.dispose();
        sessions.delete(msg.handle);
      }
      return undefined;
    }
    case "createPtySession": {
      const pty = await adapter.createPtySession(msg.initialState, msg.size);
      const handle = nextHandle++;
      ptySessions.set(handle, pty);
      return { handle, isAlternateScreen: pty.isAlternateScreen() };
    }
    case "ptySend": {
      const pty = ptySessions.get(msg.handle);
      if (!pty) throw new Error("PtySession not found in worker.");
      const out: PtyOutput = await pty.send(msg.data);
      return { ...out, isAlternateScreen: pty.isAlternateScreen() };
    }
    case "ptyResize": {
      const pty = ptySessions.get(msg.handle);
      pty?.resize(msg.cols, msg.rows);
      return undefined;
    }
    case "ptyReadFiles": {
      const pty = ptySessions.get(msg.handle);
      if (!pty?.readFiles) return {} as Record<string, FileEntry>;
      return await pty.readFiles();
    }
    case "ptyReadWorkspace": {
      const pty = ptySessions.get(msg.handle);
      if (!pty?.readWorkspace) throw new Error("No active PTY workspace.");
      return pty.readWorkspace();
    }
    case "ptyVerifyCommand": {
      const pty = ptySessions.get(msg.handle);
      if (!pty?.verifyCommand) {
        return {
          passed: false,
          output: "PtySession not found in worker.",
          exitCode: 1,
        } as VerifyResult;
      }
      return await pty.verifyCommand(msg.command);
    }
    case "ptyDispose": {
      const pty = ptySessions.get(msg.handle);
      if (pty) {
        pty.dispose();
        ptySessions.delete(msg.handle);
      }
      return undefined;
    }
  }
}

scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  handleRequest(msg)
    .then((value) => {
      scope.postMessage({ id: msg.id, ok: true, value });
    })
    .catch((err) => {
      scope.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
};
