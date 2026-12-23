import { describe, expect, it } from "vitest";
import { BranchRecorder } from "../src/branch.js";
import {
  createTimelineGuard,
  DEFAULT_VALIDATION_LIMITS,
  type ForkCastFile,
  validateCast,
} from "../src/schema.js";
import { reconstructStateAt } from "../src/state.js";

function source(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Parent",
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T10:00:00Z",
      cols: 80,
      rows: 22,
      challenge: { goal: "Check the answer", verify: "test -f result.txt" },
    },
    initialState: { cwd: "/workspace", env: { X: "initial" }, files: { "/workspace/init": "yes" } },
    checkpoints: [
      {
        id: "step-1",
        timeSec: 2,
        command: "echo previous",
        exitCode: 0,
        cwd: "/workspace",
        env: { X: "at frame" },
        fsDiff: { set: { "/workspace/from-parent": "from first" }, delete: [] },
      },
      {
        id: "step-2",
        timeSec: 5,
        command: "echo future",
        exitCode: 0,
        cwd: "/workspace",
        env: { X: "future" },
        fsDiff: { set: { "/workspace/from-parent": "from future" }, delete: [] },
      },
    ],
    events: [
      [0, "o", "parent must not leak"],
      [2, "c", "step-1"],
      [5, "c", "step-2"],
    ],
  };
}

describe("branch capture", () => {
  it("updates a live timeline without rewriting old entries and checks its exact UTF-8 size", () => {
    const branch = new BranchRecorder(source(), 0, "$ ");
    const guard = createTimelineGuard(100_000);
    const workspace = { cwd: "/workspace", files: { "/workspace/a": "first" }, dirs: [] };
    let previous: ForkCastFile | undefined;
    for (let i = 0; i < 15; i++) {
      branch.write(`步骤 ${i} 🌿\r\n`);
      workspace.files["/workspace/a"] = String(i);
      const view = branch.append(workspace, 100_000, `练习 ${i}`);
      if (previous) expect(previous).toBe(view);
      expect(view.checkpoints[0].fsDiff.set["/workspace/a"]).toBe("0");
      expect(guard(view)).toBe(new TextEncoder().encode(JSON.stringify(view)).length);
      expect(validateCast(view).ok).toBe(true);
      previous = view;
    }
    const good = structuredClone(previous);
    branch.write("x".repeat(100_000));
    expect(() => branch.append(workspace, 100_000)).toThrow(/exceeds/);
    expect(previous).toEqual(good);
  });

  it("enforces cumulative limits and event order across append boundaries", () => {
    const cast = source();
    const remaining = cast.checkpoints.splice(1);
    const guard = createTimelineGuard(Infinity, {
      ...DEFAULT_VALIDATION_LIMITS,
      maxTotalBytes: 14,
    });
    cast.events.pop();
    guard(cast);
    cast.checkpoints.push(...remaining);
    expect(() => guard(cast)).toThrow(/maxTotalBytes/);
    const order = createTimelineGuard(Infinity);
    order(cast);
    cast.events.push([1, "o", "backwards"]);
    expect(() => order(cast)).toThrow(/previous event/);
    const limits = createTimelineGuard(Infinity);
    cast.events.pop();
    limits(cast);
    cast.checkpoints.push(cast.checkpoints[1]);
    expect(() => limits(cast)).toThrow(/duplicated/);
  });

  it("materializes only the chosen parent frame and replays successive checkpoints independently", () => {
    const parent = source();
    expect(validateCast(parent).ok).toBe(true);
    let now = 1000;
    const branch = new BranchRecorder(parent, 3.75, "$ ", () => now);
    now += 130;
    branch.write("echo ok > result.txt\r\n$ ");
    const files = { ...parent.initialState.files, "/workspace/result.txt": "ok\n" };
    const first = branch.checkpoint({ cwd: "/workspace", files, dirs: [] });
    now += 200_000;
    branch.write("mkdir empty && cd empty\r\n$ ");
    const second = branch.checkpoint({
      cwd: "/workspace/empty",
      files: { "/workspace/binary": { encoding: "base64", data: "AQA=" } },
      dirs: ["/workspace/empty"],
    });
    const roundtrip = JSON.parse(JSON.stringify(second));
    expect(validateCast(roundtrip).ok).toBe(true);
    expect(first.checkpoints).toHaveLength(1);
    expect(roundtrip.meta.branch).toEqual({
      parentTitle: "Parent",
      parentTimeSec: 3.75,
      parentCreatedAt: parent.meta.createdAt,
      parentCheckpointId: "step-1",
      capture: "pty-output",
    });
    expect(roundtrip.meta.challenge).toEqual(parent.meta.challenge);
    expect(roundtrip.initialState.files["/workspace/from-parent"]).toBe("from first");
    expect(JSON.stringify(roundtrip)).not.toMatch(/parent must not leak|from future/);
    expect(roundtrip.events[0]).toEqual([0, "o", "$ "]);
    expect(roundtrip.events[1][0]).toBe(0.13);
    expect(roundtrip.checkpoints[1].timeSec).toBeLessThan(3);
    expect(reconstructStateAt(roundtrip, first.checkpoints[0].timeSec).state.files).toEqual(files);
    const end = reconstructStateAt(roundtrip, Infinity).state;
    expect(end.files).toEqual({ "/workspace/binary": { encoding: "base64", data: "AQA=" } });
    expect(end.dirs).toEqual(["/workspace/empty"]);
    expect(end.env.X).toBe("at frame");
    expect(end.cwd).toBe("/workspace/empty");
    expect(parent).toEqual(source());
  });

  it("can branch before the first checkpoint and branch again from the saved child", () => {
    const child = new BranchRecorder(source(), 0.25, "$ ");
    child.write("echo hello\r\nhello\r\n$ ");
    const first = child.checkpoint({
      cwd: "/workspace",
      files: { "/workspace/new": "created" },
      dirs: [],
    });
    expect(first.meta.branch?.parentCheckpointId).toBeUndefined();
    const nested = new BranchRecorder(first, first.checkpoints[0].timeSec, "$ ");
    nested.write("rm new\r\n$ ");
    const second = nested.checkpoint({ cwd: "/workspace", files: {}, dirs: [] });
    expect(second.initialState.files["/workspace/new"]).toBe("created");
    expect(second.meta.branch?.parentCreatedAt).toBe(first.meta.createdAt);
    expect(second.checkpoints[0].fsDiff.delete).toEqual(["/workspace/new"]);
  });

  it("rejects malformed ancestry without requiring it in older recordings", () => {
    const original = source();
    const b = new BranchRecorder(original, 1, "> ");
    const cast = b.checkpoint({ cwd: "/workspace", files: {}, dirs: [] });
    for (const invalid of [
      { parentTitle: " " },
      { parentTimeSec: -1 },
      { parentTimeSec: Infinity },
      { parentCreatedAt: "bad date" },
      { capture: "unknown" },
      { parentCheckpointId: 12 },
    ]) {
      expect(
        validateCast({
          ...cast,
          meta: { ...cast.meta, branch: { ...cast.meta.branch, ...invalid } },
        }).ok,
      ).toBe(false);
    }
    expect(validateCast(original).ok).toBe(true);
    expect(() => new BranchRecorder(original, Number.NaN, "")).toThrow(/time/);
  });

  it("assigns a stable meta.id and preserves parent.meta.id in child meta.branch.parentId", () => {
    const parent = source();
    parent.meta.id = "stable-parent-id";
    const child = new BranchRecorder(parent, 1, "$ ").checkpoint({
      cwd: "/workspace",
      files: {},
      dirs: [],
    });
    expect(typeof child.meta.id).toBe("string");
    expect(child.meta.id?.trim().length).toBeGreaterThan(0);
    expect(child.meta.id).not.toBe(parent.meta.id);
    expect(child.meta.branch?.parentId).toBe("stable-parent-id");

    const grandchild = new BranchRecorder(child, 0.001, "$ ").checkpoint({
      cwd: "/workspace",
      files: {},
      dirs: [],
    });
    expect(grandchild.meta.branch?.parentId).toBe(child.meta.id);
    expect(validateCast(child).ok).toBe(true);
    expect(validateCast(grandchild).ok).toBe(true);
  });
});
