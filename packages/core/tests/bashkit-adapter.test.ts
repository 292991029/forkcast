import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_OUTPUT_BYTES } from "../src/adapter.js";
import { BashkitWasmAdapter } from "../src/bashkit-adapter.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm"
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
        `jq -r '.[] | select(.status == 500) | .service' "/workspace/my dir/data.json" | sort | uniq -c`
      );
      expect(jqRes.exitCode).toBe(0);
      expect(jqRes.stdout).toContain("1 api");
      expect(jqRes.stdout).toContain("1 auth");

      const awkRes = await session.execute(
        `printf "a 10\\nb 25\\n" | awk '{s+=$2} END {print s}'`
      );
      expect(awkRes.exitCode).toBe(0);
      expect(awkRes.stdout.trim()).toBe("35");

      const sedRes = await session.execute(
        `sed 's/err/ERR/g' /workspace/rows.txt | grep ERR | sort | uniq -c`
      );
      expect(sedRes.exitCode).toBe(0);
      expect(sedRes.stdout).toContain("2 ERR");

      const modRes = await session.execute(
        `echo "updated" > "/workspace/my dir/new note.txt" && rm /workspace/rows.txt && export AFTER=yes`
      );
      expect(modRes.exitCode).toBe(0);

      const state = await session.getState();
      expect(state.env.AFTER).toBe("yes");
      expect(state.files["/workspace/rows.txt"]).toBeUndefined();
      expect(state.files["/workspace/my dir/new note.txt"]).toBe("updated\n");
      expect(
        Object.keys(state.files).every((p) => p.startsWith("/workspace/"))
      ).toBe(true);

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
      expect(new TextEncoder().encode(res.stdout).byteLength).toBeLessThan(
        MAX_OUTPUT_BYTES + 200
      );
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
});
