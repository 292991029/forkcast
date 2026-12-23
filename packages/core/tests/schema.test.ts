import { describe, expect, it } from "vitest";
import { type ForkCastFile, validateCast } from "../src/schema.js";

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

  it("rejects parent-traversal paths and NUL bytes", () => {
    const bad = makeValidCast();
    bad.initialState.files["/workspace/../etc/passwd"] = "nope";
    bad.initialState.files["/workspace/a\0b"] = "nope";
    bad.checkpoints[0].cwd = "/workspace/../tmp";
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("../etc/passwd"))).toBe(true);
      expect(res.errors.some((e) => e.includes("NUL"))).toBe(true);
      expect(res.errors.some((e) => e.includes("checkpoints[0].cwd"))).toBe(true);
    }
  });

  it("rejects invalid meta.createdAt", () => {
    const bad = makeValidCast();
    bad.meta.createdAt = "not-a-date";
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("meta.createdAt"))).toBe(true);
    }
  });

  it("enforces resource limits via optional limits override", () => {
    const cast = makeValidCast();
    cast.initialState.files["/workspace/b.txt"] = "1234567890";
    cast.checkpoints[0].fsDiff.set["/workspace/c.txt"] = "1234567890";
    cast.events.push([2.0, "o", "more"]);

    const res = validateCast(cast, {
      maxFiles: 2,
      maxFileBytes: 8,
      maxTotalBytes: 15,
      maxCheckpoints: 0,
      maxEvents: 4,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("maxFiles"))).toBe(true);
      expect(res.errors.some((e) => e.includes("maxFileBytes"))).toBe(true);
      expect(res.errors.some((e) => e.includes("maxTotalBytes"))).toBe(true);
      expect(res.errors.some((e) => e.includes("maxCheckpoints"))).toBe(true);
      expect(res.errors.some((e) => e.includes("maxEvents"))).toBe(true);
    }
  });

  it("validates optional meta.suggestions when present", () => {
    const good = makeValidCast();
    good.meta.suggestions = ["ls -la", "cat hello.txt"];
    expect(validateCast(good).ok).toBe(true);

    const bad = makeValidCast();
    bad.meta.suggestions = ["", "valid"];
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("meta.suggestions[0]"))).toBe(true);
    }

    const tooMany = makeValidCast();
    tooMany.meta.suggestions = Array.from({ length: 21 }, (_, i) => `cmd ${i}`);
    const resMany = validateCast(tooMany);
    expect(resMany.ok).toBe(false);
    if (!resMany.ok) {
      expect(resMany.errors.some((e) => e.includes("meta.suggestions"))).toBe(true);
    }
  });

  it("validates optional checkpoint caption when present", () => {
    const good = makeValidCast();
    good.checkpoints[0].caption = "Why we use -r with jq";
    expect(validateCast(good).ok).toBe(true);

    const bad = makeValidCast();
    (bad.checkpoints[0] as unknown as { caption: number }).caption = 123;
    const res = validateCast(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("caption"))).toBe(true);
    }
  });

  it("validates optional meta.id and meta.branch.parentId", () => {
    const good = makeValidCast();
    good.meta.id = "cast-root-1";
    good.meta.branch = {
      parentId: "parent-0",
      parentTitle: "Root",
      parentCreatedAt: "2026-12-23T06:00:00.000Z",
      parentTimeSec: 1,
      capture: "pty-output",
    };
    expect(validateCast(good).ok).toBe(true);

    const badId = makeValidCast();
    badId.meta.id = "   ";
    expect(validateCast(badId).ok).toBe(false);

    const badParentId = makeValidCast();
    badParentId.meta.branch = {
      parentId: "",
      parentTitle: "Root",
      parentCreatedAt: "2026-12-23T06:00:00.000Z",
      parentTimeSec: 1,
      capture: "pty-output",
    };
    expect(validateCast(badParentId).ok).toBe(false);
  });

  it("validates optional meta.runtime and meta.challenge.checks", () => {
    const good = makeValidCast();
    good.meta.runtime = "bashkit-wasm@0.25.0";
    good.meta.challenge = {
      goal: "Create hello.txt",
      verify: "test -f /workspace/hello.txt",
      checks: [
        { label: "File exists", command: "test -f /workspace/hello.txt" },
        { label: "Contains hello", command: "grep -q hello /workspace/hello.txt" },
      ],
    };
    expect(validateCast(good).ok).toBe(true);

    const badRuntime = makeValidCast();
    badRuntime.meta.runtime = "   ";
    const runtimeRes = validateCast(badRuntime);
    expect(runtimeRes.ok).toBe(false);
    if (!runtimeRes.ok) {
      expect(runtimeRes.errors.some((e) => e.includes("meta.runtime"))).toBe(true);
    }

    const emptyChecks = makeValidCast();
    emptyChecks.meta.challenge = { goal: "Do it", verify: "true", checks: [] };
    expect(validateCast(emptyChecks).ok).toBe(false);

    const badCheckItem = makeValidCast();
    badCheckItem.meta.challenge = {
      goal: "Do it",
      verify: "true",
      checks: [{ label: "", command: "   " }],
    };
    const itemRes = validateCast(badCheckItem);
    expect(itemRes.ok).toBe(false);
    if (!itemRes.ok) {
      expect(itemRes.errors.some((e) => e.includes("meta.challenge.checks[0]"))).toBe(true);
    }

    const tooManyChecks = makeValidCast();
    tooManyChecks.meta.challenge = {
      goal: "Do it",
      verify: "true",
      checks: Array.from({ length: 21 }, (_, i) => ({ label: `c${i}`, command: "true" })),
    };
    expect(validateCast(tooManyChecks).ok).toBe(false);
  });

  it("bounds event bytes, terminal dimensions, prototype keys, env names, and base64 syntax", () => {
    const bigEvents = makeValidCast();
    bigEvents.events.push([2.0, "o", "x".repeat(200)]);
    const evRes = validateCast(bigEvents, { maxEventBytes: 100 });
    expect(evRes.ok).toBe(false);
    if (!evRes.ok) {
      expect(evRes.errors.some((e) => e.includes("maxEventBytes"))).toBe(true);
    }

    const hugeDims = makeValidCast();
    hugeDims.meta.cols = 1001;
    hugeDims.meta.rows = 501;
    const dimRes = validateCast(hugeDims);
    expect(dimRes.ok).toBe(false);
    if (!dimRes.ok) {
      expect(dimRes.errors.some((e) => e.includes("meta.cols"))).toBe(true);
      expect(dimRes.errors.some((e) => e.includes("meta.rows"))).toBe(true);
    }

    const protoObj = JSON.parse(
      JSON.stringify(makeValidCast()).replace(
        '"APP_ENV":"dev"',
        '"__proto__":"evil","BAD=KEY":"1"',
      ),
    );
    const protoRes = validateCast(protoObj);
    expect(protoRes.ok).toBe(false);
    if (!protoRes.ok) {
      expect(protoRes.errors.some((e) => e.includes("__proto__"))).toBe(true);
      expect(protoRes.errors.some((e) => e.includes("BAD=KEY"))).toBe(true);
    }

    const badBase64 = makeValidCast();
    badBase64.initialState.files["/workspace/bad.bin"] = { encoding: "base64", data: "not!b64" };
    const b64Res = validateCast(badBase64);
    expect(b64Res.ok).toBe(false);
    if (!b64Res.ok) {
      expect(b64Res.errors.some((e) => e.includes("bad.bin"))).toBe(true);
    }
  });
});
