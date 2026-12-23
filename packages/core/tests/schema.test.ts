import { describe, expect, it } from "vitest";
import { validateCast, type ForkCastFile } from "../src/schema.js";

function makeValidCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Demo",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T07:00:00.000Z",
    },
    initialState: {
      cwd: "/workspace",
      env: { APP_ENV: "dev" },
      files: {
        "/workspace/hello.txt": "hello\n",
      },
    },
    checkpoints: [
      {
        id: "cp-1",
        timeSec: 1.5,
        command: "cat hello.txt",
        exitCode: 0,
        cwd: "/workspace",
        env: { APP_ENV: "dev" },
        fsDiff: { set: {}, delete: [] },
      },
    ],
    events: [
      [0, "o", "$ "],
      [1.0, "o", "cat hello.txt\r\n"],
      [1.5, "o", "hello\r\n"],
      [1.5, "c", "cp-1"],
    ],
  };
}

describe("validateCast", () => {
  it("accepts a valid .fcast v1 object", () => {
    const res = validateCast(makeValidCast());
    expect(res.ok).toBe(true);
  });

  it("rejects non-object inputs", () => {
    expect(validateCast(null).ok).toBe(false);
    expect(validateCast("[]").ok).toBe(false);
    expect(validateCast([]).ok).toBe(false);
  });

  it("rejects wrong version", () => {
    const bad = { ...makeValidCast(), version: 2 };
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("version"))).toBe(true);
    }
  });

  it("rejects missing or relative initialState.cwd", () => {
    const bad = makeValidCast();
    bad.initialState.cwd = "workspace";
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("initialState.cwd"))).toBe(true);
    }
  });

  it("rejects negative timestamps", () => {
    const bad = makeValidCast();
    bad.events.unshift([-0.5, "o", "oops"]);
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("non-negative"))).toBe(true);
    }
  });

  it("rejects unsorted events", () => {
    const bad = makeValidCast();
    bad.events.push([0.8, "o", "backwards"]);
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("previous event"))).toBe(true);
    }
  });

  it("rejects invalid event type", () => {
    const bad = makeValidCast();
    (bad.events as unknown[]).push([2.0, "x", "bad"]);
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes('must be "o" or "c"'))).toBe(true);
    }
  });

  it("rejects unknown checkpoint ids in c events", () => {
    const bad = makeValidCast();
    bad.events.push([2.0, "c", "cp-missing"]);
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("cp-missing"))).toBe(true);
    }
  });

  it("validates optional meta.challenge when present", () => {
    const good = makeValidCast();
    good.meta.challenge = {
      goal: "Create hello.txt",
      verify: "test -f /workspace/hello.txt",
      hint: "Use echo hi > hello.txt",
    };
    expect(validateCast(good).ok).toBe(true);

    const bad = makeValidCast();
    bad.meta.challenge = { goal: "", verify: "   " };
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("meta.challenge.goal"))).toBe(true);
      expect(res.errors.some((e) => e.includes("meta.challenge.verify"))).toBe(true);
    }
  });
});
