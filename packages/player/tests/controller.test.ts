import type { ForkCastFile, SandboxAdapter, SandboxState } from "@forkcast/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerController, type TerminalSink } from "../src/controller.js";

function makeCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Mock cast",
      cols: 80,
      rows: 24,
      adapter: "mock",
      createdAt: "2026-12-23T07:00:00.000Z",
      prompt: "dev@fc:{cwd}$ ",
    },
    initialState: {
      cwd: "/workspace",
      env: { STAGE: "0" },
      files: { "/workspace/init.txt": "initial\n" },
    },
    checkpoints: [
      {
        id: "cp-1",
        timeSec: 2,
        command: "echo v1 > app.txt",
        exitCode: 0,
        cwd: "/workspace",
        env: { STAGE: "1" },
        fsDiff: { set: { "/workspace/app.txt": "v1\n" }, delete: [] },
      },
      {
        id: "cp-2",
        timeSec: 5,
        command: "rm init.txt",
        exitCode: 0,
        cwd: "/workspace/sub",
        env: { STAGE: "2" },
        fsDiff: { set: {}, delete: ["/workspace/init.txt"] },
      },
    ],
    events: [
      [0, "o", "$ "],
      [1, "o", "echo v1 > app.txt\r\n"],
      [2, "c", "cp-1"],
      [3, "o", "rm init.txt\r\n"],
      [5, "c", "cp-2"],
    ],
  };
}

function makeMockSink(): TerminalSink & { output: string; resetCount: number; clearCount: number } {
  const sink = {
    output: "",
    resetCount: 0,
    clearCount: 0,
    write(d: string) {
      sink.output += d;
    },
    reset() {
      sink.output = "";
      sink.resetCount += 1;
    },
    clear() {
      sink.output = "";
      sink.clearCount += 1;
    },
    focus() {},
  };
  return sink;
}

function makeMockAdapter() {
  const createdStates: SandboxState[] = [];
  let shouldFailInit = false;
  let lastFiles: Record<string, unknown> = {};

  const adapter: SandboxAdapter = {
    id: "mock",
    init: vi.fn(async () => {
      if (shouldFailInit) throw new Error("network offline");
    }),
    createSession: vi.fn(async (initialState) => {
      createdStates.push(structuredClone(initialState));
      lastFiles = structuredClone(initialState.files);
      return {
        execute: vi.fn(async (cmd: string) => {
          if (cmd.startsWith("rm -rf /workspace/*")) {
            lastFiles = {};
            return {
              stdout: "",
              stderr: "",
              exitCode: 0,
              cwd: initialState.cwd,
              env: initialState.env,
            };
          }
          if (cmd === "ls") {
            return {
              stdout: `${Object.keys(lastFiles).sort().join("\n")}\n`,
              stderr: "",
              exitCode: 0,
              cwd: initialState.cwd,
              env: initialState.env,
            };
          }
          return {
            stdout: `ran:${cmd}\n`,
            stderr: "",
            exitCode: 0,
            cwd: initialState.cwd,
            env: initialState.env,
          };
        }),
        getState: vi.fn(async () => ({
          ...initialState,
          files: structuredClone(lastFiles) as SandboxState["files"],
        })),
        listDir: vi.fn(async () => ["app.txt", "init.txt"]),
        dispose: vi.fn(),
      };
    }),
  };

  return {
    adapter,
    createdStates,
    setFailInit(v: boolean) {
      shouldFailInit = v;
    },
  };
}

describe("PlayerController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never calls adapter.init() during load() and play()", () => {
    const sink = makeMockSink();
    const { adapter } = makeMockAdapter();
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    ctrl.play();
    vi.advanceTimersByTime(2500);
    expect(adapter.init).not.toHaveBeenCalled();
    expect(ctrl.state.mode).toBe("PLAYING");
  });

  it("restores checkpoint 0 (not 1) on mid-command takeover, keeps screen intact, and pre-seeds history", async () => {
    const sink = makeMockSink();
    const { adapter, createdStates } = makeMockAdapter();
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    ctrl.seek(3.5);
    const resetsBefore = sink.resetCount;

    await ctrl.takeOver();
    expect(adapter.init).toHaveBeenCalledTimes(1);
    expect(ctrl.state.mode).toBe("LIVE_TAKEOVER");
    expect(sink.resetCount).toBe(resetsBefore);
    expect(sink.output).toContain("Live WASM Sandbox");
    expect(createdStates[0].files).toEqual({
      "/workspace/init.txt": "initial\n",
      "/workspace/app.txt": "v1\n",
    });

    // Built-in history should include cp-1 command
    await ctrl.handleTerminalInput("history\r");
    expect(sink.output).toContain("echo v1 > app.txt");

    // Destructive command + resetFrame restores checkpoint files
    await ctrl.handleTerminalInput("rm -rf /workspace/*\r");
    await ctrl.resetFrame();
    expect(createdStates[1].files).toEqual({
      "/workspace/init.txt": "initial\n",
      "/workspace/app.txt": "v1\n",
    });

    // Built-in help/clear and exit returning to cast strictly at 3.5s
    await ctrl.handleTerminalInput("help\r");
    expect(sink.output).toContain("ForkCast Live WASM Sandbox");
    await ctrl.handleTerminalInput("clear\r");
    expect(sink.clearCount).toBe(1);

    await ctrl.handleTerminalInput("exit\r");
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(sink.output).toBe("$ echo v1 > app.txt\r\nrm init.txt\r\n");
  });

  it("falls back to PAUSED with errorMessage on adapter.init failure and allows retry", async () => {
    const sink = makeMockSink();
    const { adapter, setFailInit } = makeMockAdapter();
    setFailInit(true);
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    ctrl.seek(2);

    await ctrl.takeOver();
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(ctrl.state.errorMessage).toContain("network offline");

    // Passive playback still works
    ctrl.play();
    expect(ctrl.state.mode).toBe("PLAYING");
    ctrl.pause();

    // Retry takeover after recovery
    setFailInit(false);
    await ctrl.takeOver();
    expect(ctrl.state.mode).toBe("LIVE_TAKEOVER");
    expect(ctrl.state.errorMessage).toBeNull();
  });

  it("cancels stale takeOver() when returnToCast() or load() happens mid-init", async () => {
    const sink = makeMockSink();
    let resolveInit!: () => void;
    const disposeSpy = vi.fn();
    const adapter: SandboxAdapter = {
      id: "slow",
      init: () =>
        new Promise<void>((res) => {
          resolveInit = res;
        }),
      createSession: vi.fn(async (s) => ({
        execute: vi.fn(async () => ({
          stdout: "",
          stderr: "",
          exitCode: 0,
          cwd: s.cwd,
          env: s.env,
        })),
        getState: vi.fn(async () => s),
        listDir: vi.fn(async () => []),
        dispose: disposeSpy,
      })),
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    const p = ctrl.takeOver();
    expect(ctrl.state.mode).toBe("LOADING_SANDBOX");

    // User cancels before init finishes
    ctrl.returnToCast();
    expect(ctrl.state.mode).toBe("PAUSED");

    resolveInit();
    await p;
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(adapter.createSession).not.toHaveBeenCalled();
  });

  it("supports native PtySession takeover, runInTakeOver(), and auto exit", async () => {
    const sink = makeMockSink();
    const ptyDispose = vi.fn();
    const sent: string[] = [];
    const adapter: SandboxAdapter = {
      id: "pty-mock",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async (data: string) => {
          sent.push(data);
          if (data === "") return { output: "$ ", exited: false };
          if (data.trim() === "exit") return { output: "logout\r\n", exited: true, exitCode: 0 };
          return { output: `pty:${data}\r\n$ `, exited: false };
        }),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        dispose: ptyDispose,
      })),
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    await ctrl.runInTakeOver("ls");
    expect(ctrl.state.mode).toBe("LIVE_TAKEOVER");
    expect(ctrl.state.isPtyMode).toBe(true);
    expect(sent).toEqual(["", "ls\r"]);
    expect(sink.output).toContain("pty:ls");

    await ctrl.handleTerminalInput("exit\r");
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(ptyDispose).toHaveBeenCalledTimes(1);
  });

  it("renders a poster frame in IDLE and replays from 0:00 on play()", () => {
    const sink = makeMockSink();
    const { adapter } = makeMockAdapter();
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast(), { posterTimeSec: "auto" });

    expect(ctrl.state.mode).toBe("IDLE");
    expect(ctrl.state.hasPoster).toBe(true);
    expect(sink.output).toContain("echo v1 > app.txt");

    ctrl.play();
    expect(ctrl.state.mode).toBe("PLAYING");
    expect(ctrl.state.hasPoster).toBe(false);
    expect(ctrl.state.currentTime).toBe(0);
  });

  it("lists workspace files with diff status across replay checkpoints", async () => {
    const sink = makeMockSink();
    const { adapter } = makeMockAdapter();
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());

    ctrl.seek(2); // cp-1 added app.txt
    const atCp1 = await ctrl.getWorkspaceFiles();
    expect(atCp1.find((f) => f.path === "/workspace/app.txt")?.status).toBe("added");
    expect(atCp1.find((f) => f.path === "/workspace/init.txt")?.status).toBe("unchanged");

    ctrl.seek(5); // cp-2 deleted init.txt
    const atCp2 = await ctrl.getWorkspaceFiles();
    expect(atCp2.find((f) => f.path === "/workspace/init.txt")?.status).toBe("deleted");
    expect(atCp2.find((f) => f.path === "/workspace/app.txt")?.status).toBe("unchanged");
  });

  it("supports optional challenge verification and startAtSec + autoTakeOver deep links", async () => {
    const sink = makeMockSink();
    let passedFlag = false;
    const adapter: SandboxAdapter = {
      id: "pty-challenge",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async () => ({ output: "$ ", exited: false })),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        readFiles: async () => ({ "/workspace/app.txt": passedFlag ? "ok\n" : "nope\n" }),
        verifyCommand: async () =>
          passedFlag
            ? { passed: true, output: "All checks passed", exitCode: 0 }
            : { passed: false, output: "Expected ok", exitCode: 1 },
        dispose: vi.fn(),
      })),
    };

    const cast = makeCast();
    cast.meta.challenge = {
      goal: "Write ok to app.txt",
      verify: "grep -q ok /workspace/app.txt",
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(cast, { startAtSec: 2, autoTakeOver: true });
    await vi.waitFor(() => expect(ctrl.state.mode).toBe("LIVE_TAKEOVER"));
    expect(ctrl.state.currentTime).toBe(2);

    await ctrl.checkChallenge();
    expect(ctrl.state.challengeStatus).toBe("failed");

    passedFlag = true;
    await ctrl.checkChallenge();
    expect(ctrl.state.challengeStatus).toBe("passed");
    expect(ctrl.state.challengeMessage).toBe("All checks passed");

    await ctrl.resetFrame();
    expect(ctrl.state.challengeStatus).toBe("idle");
  });

  it("exposes activeCaption during replay and clears it in LIVE_TAKEOVER", async () => {
    const sink = makeMockSink();
    const { adapter } = makeMockAdapter();
    const cast = makeCast();
    cast.checkpoints[0].caption = "Step 1 narration";
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(cast);
    ctrl.seek(2);
    expect(ctrl.state.activeCaption).toBe("Step 1 narration");

    await ctrl.takeOver();
    expect(ctrl.state.activeCaption).toBeNull();
  });

  it("serializes concurrent PTY handleTerminalInput() calls strictly in FIFO order", async () => {
    const sink = makeMockSink();
    const order: string[] = [];
    const resolvers: Array<() => void> = [];
    const adapter: SandboxAdapter = {
      id: "pty-queue",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn((data: string) => {
          order.push(`start:${data}`);
          if (data === "") {
            order.push(`end:${data}`);
            return Promise.resolve({ output: "$ ", exited: false });
          }
          return new Promise((resolve) => {
            resolvers.push(() => {
              order.push(`end:${data}`);
              resolve({ output: `[${data}]`, exited: false });
            });
          });
        }),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        dispose: vi.fn(),
      })),
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    await ctrl.takeOver();

    const p1 = ctrl.handleTerminalInput("first");
    const p2 = ctrl.handleTerminalInput("second");
    await Promise.resolve();
    expect(order).toEqual(["start:", "end:", "start:first"]);

    resolvers.shift()?.();
    await p1;
    await Promise.resolve();
    expect(order).toEqual(["start:", "end:", "start:first", "end:first", "start:second"]);

    resolvers.shift()?.();
    await p2;
    expect(order).toEqual([
      "start:",
      "end:",
      "start:first",
      "end:first",
      "start:second",
      "end:second",
    ]);
  });

  it("exits alternate screen before resetFrame() and returnToCast()", async () => {
    const writes: string[] = [];
    const sink: TerminalSink = {
      write: (d) => writes.push(d),
      reset: () => writes.push("<RESET>"),
      clear: () => writes.push("<CLEAR>"),
      focus: () => {},
    };
    const adapter: SandboxAdapter = {
      id: "pty-alt",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async () => ({ output: "", exited: false })),
        resize: vi.fn(),
        isAlternateScreen: () => true,
        dispose: vi.fn(),
      })),
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    await ctrl.takeOver();

    writes.length = 0;
    await ctrl.resetFrame();
    expect(writes[0]).toBe("\x1b[?1049l\x1b[0m");
    expect(writes.some((w) => w.includes("Reset to checkpoint state"))).toBe(true);

    writes.length = 0;
    ctrl.returnToCast();
    expect(writes[0]).toBe("\x1b[?1049l\x1b[0m");
    expect(writes[1]).toBe("<RESET>");
  });

  it("tracks activeCheckpointIndex during replay seek() and syncs PTY cwd", async () => {
    const sink = makeMockSink();
    const adapter: SandboxAdapter = {
      id: "pty-cwd",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async (data: string) => ({
          output: "",
          exited: false,
          cwd: data.includes("cd /workspace/sub") ? "/workspace/sub" : "/workspace",
        })),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        dispose: vi.fn(),
      })),
    };

    const snapshots: string[] = [];
    const ctrl = new PlayerController(sink, adapter, (snap) => {
      snapshots.push(snap.cwd);
    });
    ctrl.load(makeCast());
    expect(ctrl.state.activeCheckpointIndex).toBe(-1);

    ctrl.seek(2.5);
    expect(ctrl.state.activeCheckpointIndex).toBe(0);
    ctrl.seek(5);
    expect(ctrl.state.activeCheckpointIndex).toBe(1);

    await ctrl.takeOver();
    expect(ctrl.state.cwd).toBe("/workspace/sub");

    ctrl.seek(0);
    await ctrl.takeOver();
    await ctrl.handleTerminalInput("cd /workspace/sub\r");
    expect(ctrl.state.cwd).toBe("/workspace/sub");
    expect(snapshots).toContain("/workspace/sub");
  });

  it("prefills commands without pressing Enter and exports live state", async () => {
    const sink = makeMockSink();
    const sent: string[] = [];
    const adapter: SandboxAdapter = {
      id: "pty-prefill",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async (initialState) => ({
        send: vi.fn(async (data: string) => {
          sent.push(data);
          return { output: data, exited: false, cwd: initialState.cwd };
        }),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        readWorkspace: async () => ({
          files: { "/workspace/saved.txt": "hello\n" },
          dirs: ["/workspace/sub"],
        }),
        dispose: vi.fn(),
      })),
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    expect(await ctrl.exportLiveState()).toBeNull();

    await ctrl.prefillInTakeOver("echo hello");
    expect(ctrl.state.mode).toBe("LIVE_TAKEOVER");
    expect(sent).toEqual(["", "echo hello"]);

    const exported = await ctrl.exportLiveState();
    expect(exported?.files).toEqual({ "/workspace/saved.txt": "hello\n" });
    expect(exported?.dirs).toEqual(["/workspace/sub"]);

    // Verify takeOver(overrideState) hydrates custom state
    ctrl.returnToCast();
    await ctrl.takeOver({
      cwd: "/workspace/custom",
      env: {},
      files: { "/workspace/custom/a.txt": "1" },
    });
    expect(ctrl.state.cwd).toBe("/workspace/custom");
  });

  it("evaluates multi-check challenge checklists with per-check results", async () => {
    const sink = makeMockSink();
    const adapter: SandboxAdapter = {
      id: "pty-checks",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async () => ({ output: "$ ", exited: false })),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        verifyCommand: vi.fn(async (cmd: string) => ({
          passed: cmd === "check-a",
          output: cmd === "check-a" ? "ok" : "missing b",
          exitCode: cmd === "check-a" ? 0 : 1,
        })),
        dispose: vi.fn(),
      })),
    };

    const cast = makeCast();
    cast.meta.challenge = {
      goal: "Pass both checks",
      verify: "check-a && check-b",
      checks: [
        { label: "Has A", command: "check-a" },
        { label: "Has B", command: "check-b" },
      ],
    };

    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(cast);
    const result = await ctrl.checkChallenge();
    expect(result?.passed).toBe(false);
    expect(result?.output).toBe("1/2 checks passed");
    expect(ctrl.state.challengeChecks).toEqual([
      { label: "Has A", passed: true, output: "ok", exitCode: 0 },
      { label: "Has B", passed: false, output: "missing b", exitCode: 1 },
    ]);
  });

  it("caches replay fileCount per checkpoint and cancels LOADING_SANDBOX on seek()", async () => {
    const sink = makeMockSink();
    let resolveInit!: () => void;
    const adapter: SandboxAdapter = {
      id: "slow-seek",
      init: () =>
        new Promise<void>((res) => {
          resolveInit = res;
        }),
      createSession: vi.fn(),
    };
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    expect(ctrl.state.fileCount).toBe(1);
    ctrl.seek(2.5);
    expect(ctrl.state.fileCount).toBe(2);
    ctrl.seek(5);
    expect(ctrl.state.fileCount).toBe(1);

    const p = ctrl.takeOver();
    expect(ctrl.state.mode).toBe("LOADING_SANDBOX");
    ctrl.seek(1);
    expect(ctrl.state.mode).toBe("PAUSED");
    resolveInit();
    await p;
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(adapter.createSession).not.toHaveBeenCalled();
  });

  it("stays out of LIVE_TAKEOVER if PTY boot send('') fails", async () => {
    const sink = makeMockSink();
    const dispose = vi.fn();
    const adapter: SandboxAdapter = {
      id: "pty-boot-fail",
      init: vi.fn(async () => {}),
      createSession: vi.fn(),
      createPtySession: vi.fn(async () => ({
        send: vi.fn(async () => {
          throw new Error("boot failed");
        }),
        resize: vi.fn(),
        isAlternateScreen: () => false,
        dispose,
      })),
    };
    const ctrl = new PlayerController(sink, adapter, () => {});
    ctrl.load(makeCast());
    await ctrl.takeOver();
    expect(ctrl.state.mode).toBe("PAUSED");
    expect(ctrl.state.errorMessage).toContain("boot failed");
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
