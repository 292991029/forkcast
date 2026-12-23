import { describe, expect, it } from "vitest";
import type { ForkCastFile } from "../src/schema.js";
import { redactCastSecrets, scanCastForSecrets } from "../src/secret-scan.js";

function makeCleanCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Clean Cast",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T10:00:00.000Z",
    },
    initialState: {
      cwd: "/workspace",
      env: { NODE_ENV: "development", API_TOKEN: "example" },
      files: { "/workspace/app.txt": "hello world\n" },
    },
    checkpoints: [],
    events: [[0, "o", "$ echo hello\r\nhello\r\n"]],
  };
}

describe("scanCastForSecrets", () => {
  it("returns no findings for clean casts and placeholder env values", () => {
    expect(scanCastForSecrets(makeCleanCast())).toEqual([]);
  });

  it("detects private keys, tokens, API keys, bearer headers, and sensitive env vars with redacted previews", () => {
    const cast = makeCleanCast();
    const ghToken = "ghp_1234567890abcdefghij1234567890";
    const awsKey = "AKIA1234567890ABCDEF";
    const skKey = "sk-proj_1234567890abcdefghijklmno";
    cast.initialState.env.SECRET_KEY = "super-sensitive-value";
    cast.initialState.files["/workspace/id_rsa"] = "-----BEGIN RSA PRIVATE KEY-----\nabc\n";
    cast.checkpoints.push({
      id: "cp-1",
      timeSec: 1,
      command: "echo",
      exitCode: 0,
      cwd: "/workspace",
      env: { FOO: ghToken },
      fsDiff: { set: { "/workspace/creds.txt": awsKey }, delete: [] },
    });
    cast.events.push([1, "o", `Authorization: Bearer ${skKey}`]);

    const findings = scanCastForSecrets(cast);
    const kinds = new Set(findings.map((f) => f.kind));
    expect(kinds.has("Private key")).toBe(true);
    expect(kinds.has("GitHub token")).toBe(true);
    expect(kinds.has("AWS access key")).toBe(true);
    expect(kinds.has("Bearer token")).toBe(true);
    expect(kinds.has("Sensitive env var")).toBe(true);

    for (const f of findings) {
      expect(f.preview).not.toContain(ghToken);
      expect(f.preview).not.toContain(awsKey);
      expect(f.preview).not.toContain(skKey);
      expect(f.preview).not.toContain("super-sensitive-value");
    }
  });

  it("redacts detected secrets across env, files, checkpoints, and output events", () => {
    const cast = makeCleanCast();
    const ghToken = "ghp_1234567890abcdefghij1234567890";
    const awsKey = "AKIA1234567890ABCDEF";
    const skKey = "sk-proj_1234567890abcdefghijklmno";
    cast.initialState.env.SECRET_KEY = "super-sensitive-value";
    cast.initialState.files["/workspace/id_rsa"] = "-----BEGIN RSA PRIVATE KEY-----\nabc\n";
    cast.checkpoints.push({
      id: "cp-1",
      timeSec: 1,
      command: "echo",
      exitCode: 0,
      cwd: "/workspace",
      env: { FOO: ghToken },
      fsDiff: { set: { "/workspace/creds.txt": awsKey }, delete: [] },
    });
    cast.events.push([1, "o", `Authorization: Bearer ${skKey}`]);

    const { cast: redacted, redactedCount } = redactCastSecrets(cast);
    expect(redactedCount).toBeGreaterThanOrEqual(5);
    expect(scanCastForSecrets(redacted)).toEqual([]);
    // Original cast remains untouched
    expect(scanCastForSecrets(cast).length).toBeGreaterThanOrEqual(5);
    expect(redacted.initialState.env.SECRET_KEY).toBe("REDACTED");
    expect(redacted.events[1]?.[2]).toBe("Authorization: Bearer [REDACTED]");
  });
});
