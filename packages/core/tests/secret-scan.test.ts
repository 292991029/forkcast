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

  it("redacts full PEM bodies, meta/checkpoint text, base64 files, and split output events", () => {
    const cast = makeCleanCast();
    const ghToken = "ghp_split1234567890abcdef1234567890";
    const awsKey = "AKIA9988776655443322";
    const pemFull =
      "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBK\nYWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=\n-----END PRIVATE KEY-----";
    const pemPartial =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7\nabcd==\necho after";

    cast.meta.title = `Deploy with ${awsKey}`;
    cast.meta.description = `Uses ${ghToken}`;
    cast.initialState.files["/workspace/key.pem"] = pemFull;
    cast.initialState.files["/workspace/partial.pem"] = pemPartial;
    cast.initialState.files["/workspace/secret.b64"] = {
      encoding: "base64",
      data: Buffer.from(`token=${ghToken}\n`, "utf8").toString("base64"),
    };
    cast.checkpoints.push({
      id: "cp-1",
      timeSec: 1,
      command: `curl -H "Authorization: Bearer super_secret_token_12345"`,
      exitCode: 0,
      cwd: "/workspace",
      env: {},
      fsDiff: { set: {}, delete: [] },
      label: `Step ${awsKey}`,
      caption: `Note ${ghToken}`,
    });
    // Split a GitHub token across single-character contiguous "o" events
    cast.events = ghToken
      .split("")
      .map((ch, idx) => [idx * 0.01, "o", ch] as [number, "o", string]);

    const findings = scanCastForSecrets(cast);
    const locs = new Set(findings.map((f) => f.location));
    expect(locs.has("meta.title")).toBe(true);
    expect(locs.has("meta.description")).toBe(true);
    expect(locs.has("initialState:/workspace/secret.b64 (base64)")).toBe(true);
    expect(locs.has("checkpoints[0].command")).toBe(true);
    expect(locs.has("checkpoints[0].label")).toBe(true);
    expect(locs.has("checkpoints[0].caption")).toBe(true);
    expect(locs.has("events")).toBe(true);

    const { cast: redacted } = redactCastSecrets(cast);
    expect(scanCastForSecrets(redacted)).toEqual([]);
    expect(redacted.initialState.files["/workspace/key.pem"]).toBe("[REDACTED]");
    expect(redacted.initialState.files["/workspace/partial.pem"]).toBe("[REDACTED]\necho after");
    const b64Entry = redacted.initialState.files["/workspace/secret.b64"];
    expect(typeof b64Entry).toBe("object");
    if (typeof b64Entry === "object") {
      expect(Buffer.from(b64Entry.data, "base64").toString("utf8")).toBe("token=[REDACTED]\n");
    }
    expect(redacted.events.map(([, , d]) => d).join("")).toBe("[REDACTED]");
  });

  it("preserves non-UTF-8 bytes verbatim when redacting secrets inside binary base64 files", () => {
    const cast = makeCleanCast();
    const awsKey = "AKIA1234567890ABCDEF";
    const prefix = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]);
    const secret = Buffer.from(awsKey, "ascii");
    const suffix = Buffer.from([0xfe, 0xff, 0x00, 0x80]);
    const rawBinary = Buffer.concat([prefix, secret, suffix]);
    cast.initialState.files["/workspace/blob.bin"] = {
      encoding: "base64",
      data: rawBinary.toString("base64"),
    };

    const { cast: redacted, redactedCount } = redactCastSecrets(cast);
    expect(redactedCount).toBe(1);
    expect(scanCastForSecrets(redacted)).toEqual([]);

    const entry = redacted.initialState.files["/workspace/blob.bin"];
    expect(typeof entry).toBe("object");
    if (typeof entry === "object") {
      const outBytes = Buffer.from(entry.data, "base64");
      const expected = Buffer.concat([prefix, Buffer.from("[REDACTED]", "ascii"), suffix]);
      expect(outBytes.equals(expected)).toBe(true);
    }
  });
});
