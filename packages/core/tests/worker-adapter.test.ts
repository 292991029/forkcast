import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { WorkerRequest, WorkerResponse } from "../src/bashkit-worker.js";
import { WorkerBashkitAdapter, type WorkerLike } from "../src/worker-adapter.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm",
);

describe("WorkerBashkitAdapter", () => {
  it("falls back transparently to in-thread BashkitWasmAdapter when Worker is unavailable", async () => {
    const adapter = new WorkerBashkitAdapter({
      wasmInput: readFileSync(wasmPath),
    });
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: { "/workspace/hi.txt": "fallback works\n" },
    });
    try {
      const res = await session.execute("cat hi.txt");
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe("fallback works");
    } finally {
      session.dispose();
    }
  });

  it("restarts a timed-out PTY from its last workspace checkpoint", async () => {
    const states: unknown[] = [];
    const workspace = { files: { "/workspace/a.txt": "ok" }, dirs: ["/workspace/empty"] };
    const adapter = new WorkerBashkitAdapter({
      commandTimeoutMs: 30,
      hardTimeoutBufferMs: 10,
      createWorker() {
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate() {},
          postMessage(payload) {
            const msg = payload as WorkerRequest;
            if (msg.type === "ptySend" && msg.data === "hang") return;
            let value: unknown;
            if (msg.type === "createPtySession") {
              states.push(structuredClone(msg.initialState));
              value = { handle: 1, isAlternateScreen: false };
            } else if (msg.type === "ptySend") {
              value = { output: "$ ", cwd: "/workspace/empty", exited: false };
            } else if (msg.type === "ptyReadWorkspace") {
              value = structuredClone(workspace);
            }
            queueMicrotask(() =>
              worker.onmessage?.({
                data: { id: msg.id, ok: true, value },
              } as MessageEvent<WorkerResponse>),
            );
          },
        };
        return worker;
      },
    });
    const pty = await adapter.createPtySession(
      { cwd: "/workspace", files: {}, env: { APP: "test" } },
      { cols: 80, rows: 20 },
    );
    await pty.send("mkdir empty && cd empty\r");
    await pty.readWorkspace!();
    expect((await pty.send("hang")).output).toMatch(/timed out/);
    expect(states).toHaveLength(2);
    expect(states[1]).toEqual({ ...workspace, cwd: "/workspace/empty", env: { APP: "test" } });
    pty.dispose();
  });

  it("falls back in-thread when ForkCastPlugin builtins are mounted", async () => {
    const createWorker = vi.fn();
    const adapter = new WorkerBashkitAdapter({
      wasmInput: readFileSync(wasmPath),
      createWorker,
      plugins: [
        {
          name: "inline-echo",
          builtins: {
            pingx: (ctx) => ({ stdout: `pong:${ctx.argv.join(",")}\n`, exitCode: 0 }),
          },
        },
      ],
    });
    await adapter.init();
    const session = await adapter.createSession({ cwd: "/workspace", env: {}, files: {} });
    try {
      const res = await session.execute("pingx a b");
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toBe("pong:a,b\n");
      expect(createWorker).not.toHaveBeenCalled();
    } finally {
      session.dispose();
    }
  });

  it("executes over RPC and terminates/re-hydrates worker on hard timeout", async () => {
    let workerCount = 0;
    let terminatedCount = 0;
    let hangNextExecute = false;
    const rehydratedStates: unknown[] = [];

    const createWorker = (): WorkerLike => {
      workerCount += 1;
      const myIndex = workerCount;
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate: vi.fn(() => {
          terminatedCount += 1;
        }),
        postMessage(raw: unknown) {
          const msg = raw as WorkerRequest;
          const reply = (res: WorkerResponse) => {
            queueMicrotask(() => {
              w.onmessage?.({ data: res } as MessageEvent<WorkerResponse>);
            });
          };
          if (msg.type === "configure" || msg.type === "init" || msg.type === "sessionDispose") {
            reply({ id: msg.id, ok: true });
            return;
          }
          if (msg.type === "createSession") {
            rehydratedStates.push({ worker: myIndex, cwd: msg.initialState.cwd });
            reply({ id: msg.id, ok: true, value: { handle: 1 } });
            return;
          }
          if (msg.type === "sessionExecute") {
            if (hangNextExecute) {
              hangNextExecute = false;
              return; // never reply to trigger hard timeout
            }
            reply({
              id: msg.id,
              ok: true,
              value: {
                stdout: `worker-${myIndex}:${msg.command}\n`,
                stderr: "",
                exitCode: 0,
                cwd: "/workspace",
                env: {},
              },
            });
          }
        },
      };
      return w;
    };

    const adapter = new WorkerBashkitAdapter({
      createWorker,
      commandTimeoutMs: 40,
      hardTimeoutBufferMs: 10,
    });
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: {},
    });

    const ok1 = await session.execute("echo one");
    expect(ok1.stdout.trim()).toBe("worker-1:echo one");

    hangNextExecute = true;
    const timedOut = await session.execute("sleep 999");
    expect(timedOut.exitCode).toBe(124);
    expect(timedOut.timedOut).toBe(true);
    expect(terminatedCount).toBe(1);
    expect(workerCount).toBe(2);
    expect(rehydratedStates).toHaveLength(2);

    const ok2 = await session.execute("echo recovered");
    expect(ok2.stdout.trim()).toBe("worker-2:echo recovered");
    session.dispose();
  });
});
