import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_OUTPUT_BYTES } from "../src/adapter.js";
import { BashkitWasmAdapter } from "../src/bashkit-adapter.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm",
);

function createNodeAdapter(extra?: { maxCommands?: number; maxLoopIterations?: number }) {
  return new BashkitWasmAdapter({
    wasmInput: readFileSync(wasmPath),
    ...extra,
  });
}

describe("BashkitWasmAdapter", () => {
  it("does not trigger loader until init() is called", async () => {
    const loadModule = vi.fn();
    const adapter = new BashkitWasmAdapter({ loadModule });
    expect(loadModule).not.toHaveBeenCalled();
    expect(adapter.id).toBe("bashkit-wasm");
  });

  it("hydrates nested files with spaces, runs POSIX tools, and snapshots only /workspace", async () => {
    const adapter = createNodeAdapter();
    await adapter.init();

    const session = await adapter.createSession({
      cwd: "/workspace",
      env: { APP_MODE: "staging" },
      files: {
        "/workspace/my dir/data.json": JSON.stringify([
          { service: "api", status: 500 },
          { service: "api", status: 200 },
          { service: "auth", status: 500 },
        ]),
        "/workspace/rows.txt": "err\nok\nerr\nwarn\n",
      },
    });

    try {
      const envRes = await session.execute('echo "$PWD|$APP_MODE"');
      expect(envRes.exitCode).toBe(0);
      expect(envRes.stdout.trim()).toBe("/workspace|staging");

      const jqRes = await session.execute(
        `jq -r '.[] | select(.status == 500) | .service' "/workspace/my dir/data.json" | sort | uniq -c`,
      );
      expect(jqRes.exitCode).toBe(0);
      expect(jqRes.stdout).toContain("1 api");
      expect(jqRes.stdout).toContain("1 auth");

      const awkRes = await session.execute(`printf "a 10\\nb 25\\n" | awk '{s+=$2} END {print s}'`);
      expect(awkRes.exitCode).toBe(0);
      expect(awkRes.stdout.trim()).toBe("35");

      const sedRes = await session.execute(
        `sed 's/err/ERR/g' /workspace/rows.txt | grep ERR | sort | uniq -c`,
      );
      expect(sedRes.exitCode).toBe(0);
      expect(sedRes.stdout).toContain("2 ERR");

      const modRes = await session.execute(
        `echo "updated" > "/workspace/my dir/new note.txt" && rm /workspace/rows.txt && export AFTER=yes`,
      );
      expect(modRes.exitCode).toBe(0);

      const state = await session.getState();
      expect(state.env.AFTER).toBe("yes");
      expect(state.files["/workspace/rows.txt"]).toBeUndefined();
      expect(state.files["/workspace/my dir/new note.txt"]).toBe("updated\n");
      expect(Object.keys(state.files).every((p) => p.startsWith("/workspace/"))).toBe(true);

      const entries = await session.listDir("/workspace");
      expect(entries).toEqual(["my dir/"]);
    } finally {
      session.dispose();
    }
  });

  it("intercepts unsupported TUI commands without hanging", async () => {
    const adapter = createNodeAdapter();
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: { "/workspace/notes.txt": "hello\n" },
    });
    try {
      const res = await session.execute("vim notes.txt");
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("full-screen PTY");
    } finally {
      session.dispose();
    }
  });

  it("truncates output exceeding 256 KB", async () => {
    const adapter = createNodeAdapter();
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: {},
    });
    try {
      const res = await session.execute(`seq 1 80000`);
      expect(res.truncated).toBe(true);
      expect(res.stdout).toContain("[output truncated at 256 KB]");
      expect(new TextEncoder().encode(res.stdout).byteLength).toBeLessThan(MAX_OUTPUT_BYTES + 200);
    } finally {
      session.dispose();
    }
  });

  it("aborts runaway infinite loops cleanly and keeps the session usable", async () => {
    const adapter = createNodeAdapter({ maxCommands: 150, maxLoopIterations: 150 });
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: {},
    });
    try {
      const loopRes = await session.execute("while true; do :; done");
      expect(loopRes.exitCode).not.toBe(0);
      expect(loopRes.timedOut).toBe(true);

      const nextRes = await session.execute("echo ok");
      expect(nextRes.exitCode).toBe(0);
      expect(nextRes.stdout.trim()).toBe("ok");
    } finally {
      session.dispose();
    }
  });

  it("preserves empty directories via pure VFS walk", async () => {
    const adapter = createNodeAdapter();
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      dirs: ["/workspace/empty-seed"],
      files: {},
    });
    try {
      await session.execute("mkdir -p /workspace/new-empty");
      const s1 = await session.getState();
      expect(s1.dirs).toContain("/workspace/empty-seed");
      expect(s1.dirs).toContain("/workspace/new-empty");

      await session.execute("rmdir /workspace/empty-seed");
      const s2 = await session.getState();
      expect(s2.dirs).not.toContain("/workspace/empty-seed");
      expect(s2.dirs).toContain("/workspace/new-empty");
    } finally {
      session.dispose();
    }
  });

  it("supports native PTY sessions including full-screen vi and clean exit", async () => {
    const adapter = createNodeAdapter();
    await adapter.init();
    const pty = await adapter.createPtySession(
      {
        cwd: "/workspace",
        env: { FOO: "bar" },
        files: { "/workspace/hi.txt": "hello pty\n" },
      },
      { cols: 80, rows: 22 },
    );
    try {
      const catOut = await pty.send("cat /workspace/hi.txt\r");
      expect(catOut.output).toContain("hello pty");
      expect(catOut.exited).toBe(false);
      expect(catOut.cwd).toBe("/workspace");
      expect(catOut.output).not.toContain("\x1b]7;");

      const cdOut = await pty.send("mkdir -p /workspace/sub && cd /workspace/sub\r");
      expect(cdOut.cwd).toBe("/workspace/sub");
      expect(cdOut.output).not.toContain("\x1b]7;");
      await pty.send("cd /workspace\r");

      // Non-intrusive readFiles() & verifyCommand()
      await pty.send("echo solved > /workspace/answer.txt\r");
      const files = await pty.readFiles!();
      expect(files["/workspace/answer.txt"]).toBe("solved\n");

      const pass = await pty.verifyCommand!("grep -q solved /workspace/answer.txt && echo OK");
      expect(pass.passed).toBe(true);
      expect(pass.output).toBe("OK");

      const fail = await pty.verifyCommand!("grep -q nope /workspace/answer.txt");
      expect(fail.passed).toBe(false);

      await pty.send("vi /workspace/hi.txt\r");
      expect(pty.isAlternateScreen()).toBe(true);

      await pty.send(":q!\r");
      expect(pty.isAlternateScreen()).toBe(false);

      const exitOut = await pty.send("exit\r");
      expect(exitOut.exited).toBe(true);
      expect(exitOut.exitCode).toBe(0);
    } finally {
      pty.dispose();
    }
  });

  it("allows prefetch() failure without poisoning later init() retries", async () => {
    let attempts = 0;
    const adapter = new BashkitWasmAdapter({
      loadModule: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("transient failure");
        return {
          initBashkit: async () => {},
          Bash: class {
            async execute() {
              return { stdout: "", stderr: "", exitCode: 0 };
            }
            fs() {
              return {
                readFile: () => "",
                readFileBytes: () => new Uint8Array(),
                writeFile: () => {},
                writeFileBytes: () => {},
                exists: () => false,
                mkdir: () => {},
                remove: () => {},
                ls: () => [],
              };
            }
          },
        };
      },
    });

    await expect(adapter.prefetch()).resolves.toBeUndefined();
    await expect(adapter.init()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it("mounts ForkCastPlugin custom builtins into both Bash and Terminal PTY", async () => {
    const adapter = new BashkitWasmAdapter({
      wasmInput: readFileSync(wasmPath),
      plugins: [
        {
          name: "greet-plugin",
          builtins: {
            greet: (ctx) => ({
              stdout: `HELLO ${ctx.argv.join(" ")}\n`,
              exitCode: 0,
            }),
          },
        },
      ],
    });
    await adapter.init();

    const session = await adapter.createSession({ cwd: "/workspace", env: {}, files: {} });
    try {
      const res = await session.execute("greet fork cast");
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toBe("HELLO fork cast\n");
    } finally {
      session.dispose();
    }

    const pty = await adapter.createPtySession(
      { cwd: "/workspace", env: {}, files: {} },
      { cols: 80, rows: 20 },
    );
    try {
      const out = await pty.send("greet pty\r");
      expect(out.output).toContain("HELLO pty");
    } finally {
      pty.dispose();
    }
  });

  it("terminates walkWorkspaceVfs safely on cyclic or deeply nested directories", async () => {
    const adapter = new BashkitWasmAdapter({
      loadModule: async () => ({
        initBashkit: async () => {},
        Bash: class {
          async execute() {
            return { stdout: "", stderr: "", exitCode: 0 };
          }
          fs() {
            return {
              readFile: () => "",
              readFileBytes: () => new TextEncoder().encode("ok"),
              writeFile: () => {},
              writeFileBytes: () => {},
              exists: () => true,
              mkdir: () => {},
              remove: () => {},
              ls: (p: string) => {
                // Simulate an infinite symlink-like directory cycle /workspace/loop/loop/...
                if (p.endsWith("/file.txt")) throw new Error("ENOTDIR");
                if (p === "/workspace" || p.endsWith("/loop")) return ["loop", "file.txt"];
                return [];
              },
            };
          }
        },
      }),
    });
    await adapter.init();
    const session = await adapter.createSession({ cwd: "/workspace", env: {}, files: {} });
    const state = await session.getState();
    // Depth cap is 32 -> must terminate with bounded dirs/files
    expect(state.dirs!.length).toBeLessThanOrEqual(33);
    expect(Object.keys(state.files).length).toBeGreaterThan(0);
    session.dispose();
  });
});
