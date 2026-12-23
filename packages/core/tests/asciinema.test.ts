import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { importAsciinemaV2 } from "../src/asciinema.js";
import { validateCast } from "../src/schema.js";

describe("importAsciinemaV2", () => {
  it("converts valid asciicast v2 NDJSON to valid .fcast v1", () => {
    const ndjson = [
      JSON.stringify({ version: 2, width: 90, height: 28, title: "Hello Cast", timestamp: 1700000000 }),
      JSON.stringify([0.1, "o", "$ echo hi\r\n"]),
      JSON.stringify([0.5, "i", "\r"]), // input ignored
      JSON.stringify([0.4, "o", "hi\r\n"]), // jitter clamped monotonically
    ].join("\n");

    const cast = importAsciinemaV2(ndjson, {
      initialState: { cwd: "/workspace", env: { A: "1" }, files: { "/workspace/a.txt": "x" } },
    });
    expect(validateCast(cast)).toMatchObject({ ok: true });
    expect(cast.meta.cols).toBe(90);
    expect(cast.meta.rows).toBe(28);
    expect(cast.meta.title).toBe("Hello Cast");
    expect(cast.events).toHaveLength(2);
    expect(cast.events[0][0]).toBeLessThanOrEqual(cast.events[1][0]);
    expect(cast.initialState.files["/workspace/a.txt"]).toBe("x");
  });

  it("rejects invalid or non-v2 headers", () => {
    expect(() => importAsciinemaV2("")).toThrow(/empty/i);
    expect(() => importAsciinemaV2('{"version":1}\n')).toThrow(/version 2/i);
  });
});

describe("forkcast CLI", () => {
  const cliPath = resolve(process.cwd(), "bin/forkcast.mjs");

  it("validates, imports, and builds with --check", () => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-cli-"));
    try {
      const specPath = join(dir, "spec.json");
      const outPath = join(dir, "out.fcast.json");
      writeFileSync(
        specPath,
        JSON.stringify({
          title: "CLI Check Demo",
          initialState: { cwd: "/workspace", env: {}, files: { "/workspace/a.txt": "hi\n" } },
          steps: [
            { command: "cat a.txt", expectExitCode: 0 },
            { command: "false", expectExitCode: 1 },
          ],
        })
      );

      const buildOut = execFileSync(
        process.execPath,
        [cliPath, "build", specPath, "-o", outPath, "--check"],
        { encoding: "utf8" }
      );
      expect(buildOut).toContain("BUILT:");

      const valOut = execFileSync(process.execPath, [cliPath, "validate", outPath], {
        encoding: "utf8",
      });
      expect(valOut).toContain("VALID:");

      // Verify --check fails when exitCode mismatches
      const badSpecPath = join(dir, "bad.json");
      writeFileSync(
        badSpecPath,
        JSON.stringify({
          title: "Should fail check",
          initialState: { cwd: "/workspace", env: {}, files: {} },
          steps: [{ command: "false" }],
        })
      );
      expect(() =>
        execFileSync(process.execPath, [cliPath, "build", badSpecPath, "--check"], {
          encoding: "utf8",
          stdio: "pipe",
        })
      ).toThrow();

      // Verify import-cast
      const rawCastPath = join(dir, "raw.cast");
      const importedPath = join(dir, "imported.fcast.json");
      writeFileSync(
        rawCastPath,
        '{"version":2,"width":80,"height":24,"title":"Imp"}\n[0.1,"o","ok\\r\\n"]\n'
      );
      const impOut = execFileSync(
        process.execPath,
        [cliPath, "import-cast", rawCastPath, "-o", importedPath],
        { encoding: "utf8" }
      );
      expect(impOut).toContain("IMPORTED:");
      expect(validateCast(JSON.parse(readFileSync(importedPath, "utf8"))).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
