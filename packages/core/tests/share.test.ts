import { describe, expect, it } from "vitest";
import type { ForkCastFile } from "../src/schema.js";
import { decodeCastFromHash, encodeCastToHash } from "../src/share.js";

function makeSampleCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      id: "parent-123",
      title: "Shared Branch",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T10:00:00.000Z",
      branch: {
        parentId: "root-001",
        parentTitle: "API Log Triage",
        parentCreatedAt: "2026-12-23T09:00:00.000Z",
        parentTimeSec: 3.75,
        parentCheckpointId: "cp-1",
        capture: "pty-output",
      },
    },
    initialState: {
      cwd: "/workspace",
      env: { APP: "demo" },
      files: { "/workspace/notes.txt": "hello share\n" },
    },
    checkpoints: [
      {
        id: "cp-1",
        timeSec: 0.5,
        command: "",
        exitCode: 0,
        cwd: "/workspace",
        env: { APP: "demo" },
        fsDiff: { set: { "/workspace/out.txt": "ok\n" }, delete: [] },
        label: "Workspace 1",
      },
    ],
    events: [
      [0, "o", "$ echo ok > out.txt\r\n"],
      [0.5, "c", "cp-1"],
    ],
  };
}

describe("URL-hash cast sharing", () => {
  it("round-trips a cast with z1 compressed token preserving files, checkpoints, and branch provenance", async () => {
    const cast = makeSampleCast();
    const token = await encodeCastToHash(cast);
    expect(token.startsWith("z1.") || token.startsWith("r1.")).toBe(true);

    const decoded = await decodeCastFromHash(token);
    expect(decoded).toEqual(cast);
  });

  it("supports r1 raw base64url fallback tokens", async () => {
    const cast = makeSampleCast();
    const b64 = Buffer.from(JSON.stringify(cast), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const decoded = await decodeCastFromHash(`r1.${b64}`);
    expect(decoded.meta.title).toBe("Shared Branch");
  });

  it("rejects oversized tokens on encode and decode", async () => {
    const cast = makeSampleCast();
    await expect(encodeCastToHash(cast, 20)).rejects.toThrow(/too large/i);
    await expect(decodeCastFromHash("r1.aaaa", 4)).rejects.toThrow(/maximum length/i);
  });

  it("rejects corrupted tokens and invalid casts", async () => {
    await expect(decodeCastFromHash("")).rejects.toThrow(/empty/i);
    await expect(decodeCastFromHash("x1.abc")).rejects.toThrow(/unsupported/i);
    await expect(decodeCastFromHash("r1.not-valid-base64!")).rejects.toThrow(/base64url/i);

    const bad = Buffer.from(JSON.stringify({ version: 2 }), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    await expect(decodeCastFromHash(`r1.${bad}`)).rejects.toThrow(/invalid shared recording/i);
  });

  it("compresses and decompresses large payloads without backpressure deadlock", async () => {
    const cast = makeSampleCast();
    // Create a >200 KB repetitive payload that fills CompressionStream internal buffer
    cast.initialState.files["/workspace/big.txt"] = "forkcast-backpressure-test-line\n".repeat(
      7000,
    );
    const token = await encodeCastToHash(cast, 200_000);
    const decoded = await decodeCastFromHash(token, 200_000);
    expect(decoded.initialState.files["/workspace/big.txt"]).toBe(
      cast.initialState.files["/workspace/big.txt"],
    );
  });
});
