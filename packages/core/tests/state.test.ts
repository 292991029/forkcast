import { describe, expect, it } from "vitest";
import type { ForkCastFile } from "../src/schema.js";
import {
  applyDirsDiff,
  applyFsDiff,
  diffDirs,
  diffFiles,
  normalizePath,
  reconstructStateAt,
} from "../src/state.js";

describe("normalizePath", () => {
  it("normalizes redundant slashes and dot segments", () => {
    expect(normalizePath("/workspace//a/../b/./file.txt")).toBe("/workspace/b/file.txt");
    expect(normalizePath("/workspace/my dir/a b.txt")).toBe("/workspace/my dir/a b.txt");
    expect(normalizePath("/")).toBe("/");
  });
});

describe("diffFiles & applyFsDiff", () => {
  it("handles create, modify, delete, spaces, and delete-then-recreate without mutating inputs", () => {
    const s0 = {
      "/workspace/keep.txt": "same",
      "/workspace/my dir/a b.txt": "v1",
      "/workspace/drop.txt": "bye",
    };
    const s0Snapshot = structuredClone(s0);

    const s1 = {
      "/workspace/keep.txt": "same",
      "/workspace/my dir/a b.txt": "v2",
      "/workspace/nested/new file.txt": "created",
    };
    const d1 = diffFiles(s0, s1);
    expect(d1.set).toEqual({
      "/workspace/my dir/a b.txt": "v2",
      "/workspace/nested/new file.txt": "created",
    });
    expect(d1.delete).toEqual(["/workspace/drop.txt"]);

    const applied1 = applyFsDiff(s0, d1);
    expect(applied1).toEqual(s1);
    expect(s0).toEqual(s0Snapshot);

    const s2 = {
      ...s1,
      "/workspace/drop.txt": "reborn",
    };
    const d2 = diffFiles(s1, s2);
    expect(d2.set).toEqual({ "/workspace/drop.txt": "reborn" });
    expect(d2.delete).toEqual([]);
    expect(applyFsDiff(applied1, d2)).toEqual(s2);
  });
});

describe("reconstructStateAt", () => {
  const cast: ForkCastFile = {
    version: 1,
    meta: {
      title: "State folding",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T07:00:00.000Z",
    },
    initialState: {
      cwd: "/workspace",
      env: { STEP: "0" },
      files: { "/workspace/a.txt": "zero" },
    },
    checkpoints: [
      {
        id: "cp-0",
        timeSec: 2.0,
        command: "echo one > a.txt",
        exitCode: 0,
        cwd: "/workspace/sub",
        env: { STEP: "1" },
        fsDiff: { set: { "/workspace/a.txt": "one", "/workspace/b.txt": "two" }, delete: [] },
      },
      {
        id: "cp-1",
        timeSec: 5.0,
        command: "rm b.txt",
        exitCode: 0,
        cwd: "/workspace",
        env: { STEP: "2" },
        fsDiff: { set: {}, delete: ["/workspace/b.txt"] },
      },
    ],
    events: [
      [0, "o", "$ "],
      [2.0, "c", "cp-0"],
      [5.0, "c", "cp-1"],
    ],
  };

  it("returns initialState before first checkpoint", () => {
    const r = reconstructStateAt(cast, 1.2);
    expect(r.checkpoint).toBeNull();
    expect(r.checkpointIndex).toBe(-1);
    expect(r.historyCommands).toEqual([]);
    expect(r.state).toEqual(cast.initialState);
  });

  it("returns checkpoint 0 (never 1) when paused mid-command between cp-0 and cp-1", () => {
    const r = reconstructStateAt(cast, 3.5);
    expect(r.checkpoint?.id).toBe("cp-0");
    expect(r.checkpointIndex).toBe(0);
    expect(r.historyCommands).toEqual(["echo one > a.txt"]);
    expect(r.state.cwd).toBe("/workspace/sub");
    expect(r.state.env).toEqual({ STEP: "1" });
    expect(r.state.files).toEqual({
      "/workspace/a.txt": "one",
      "/workspace/b.txt": "two",
    });
  });

  it("returns latest completed checkpoint at exact timestamp and past end", () => {
    for (const t of [5.0, 999]) {
      const r = reconstructStateAt(cast, t);
      expect(r.checkpoint?.id).toBe("cp-1");
      expect(r.checkpointIndex).toBe(1);
      expect(r.historyCommands).toEqual(["echo one > a.txt", "rm b.txt"]);
      expect(r.state.cwd).toBe("/workspace");
      expect(r.state.env).toEqual({ STEP: "2" });
      expect(r.state.files).toEqual({ "/workspace/a.txt": "one" });
    }
  });

  it("diffs and folds optional empty directories across checkpoints", () => {
    const dd = diffDirs(["/workspace/old"], ["/workspace/empty", "/workspace/nested/sub"]);
    expect(dd).toEqual({
      add: ["/workspace/empty", "/workspace/nested/sub"],
      delete: ["/workspace/old"],
    });
    expect(applyDirsDiff(["/workspace/old"], dd)).toEqual([
      "/workspace/empty",
      "/workspace/nested/sub",
    ]);

    const withDirs: ForkCastFile = {
      ...cast,
      initialState: {
        ...cast.initialState,
        dirs: ["/workspace/seed-dir"],
      },
      checkpoints: [
        {
          ...cast.checkpoints[0],
          fsDiff: {
            ...cast.checkpoints[0].fsDiff,
            dirs: { add: ["/workspace/empty"], delete: [] },
          },
        },
        {
          ...cast.checkpoints[1],
          fsDiff: {
            ...cast.checkpoints[1].fsDiff,
            dirs: { add: [], delete: ["/workspace/seed-dir"] },
          },
        },
      ],
    };

    expect(reconstructStateAt(withDirs, 2.5).state.dirs).toEqual([
      "/workspace/empty",
      "/workspace/seed-dir",
    ]);
    expect(reconstructStateAt(withDirs, 5.5).state.dirs).toEqual([
      "/workspace/empty",
    ]);
  });
});
