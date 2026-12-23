import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { importAsciinemaV2 } from "../src/asciinema.js";
import { validateCast } from "../src/schema.js";

describe("importAsciinemaV2", () => {
  it("converts valid asciicast v2 NDJSON to valid .fcast v1", () => {
    const ndjson = [
      JSON.stringify({
        version: 2,
        width: 90,
        height: 28,
        title: "Hello Cast",
        timestamp: 1700000000,
      }),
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

  it("rejects invalid or non-v2/v3 headers", () => {
    expect(() => importAsciinemaV2("")).toThrow(/empty/i);
    expect(() => importAsciinemaV2('{"version":1}\n')).toThrow(/version 2 or 3/i);
  });

  it("converts asciicast v2 marker events into checkpoints", () => {
    const ndjson = [
      JSON.stringify({ version: 2, width: 80, height: 24, title: "With Markers" }),
      JSON.stringify([0.1, "o", "$ ls\r\n"]),
      JSON.stringify([0.5, "m", "Inspect files"]),
      JSON.stringify([1.0, "m", "   "]),
      JSON.stringify([1.2, "o", "done\r\n"]),
    ].join("\n");

    const cast = importAsciinemaV2(ndjson);
    expect(validateCast(cast)).toMatchObject({ ok: true });
    expect(cast.checkpoints).toHaveLength(2);
    expect(cast.checkpoints[0]).toMatchObject({
      id: "marker-1",
      timeSec: 0.5,
      label: "Inspect files",
    });
    expect(cast.checkpoints[1]).toMatchObject({ id: "marker-2", timeSec: 1.0, label: "Marker 2" });
    expect(cast.events.filter(([, type]) => type === "c")).toEqual([
      [0.5, "c", "marker-1"],
      [1.0, "c", "marker-2"],
    ]);
  });

  it("imports asciicast v3 with relative delta timestamps and term dimensions", () => {
    const ndjson = [
      JSON.stringify({ version: 3, term: { cols: 100, rows: 30 }, title: "V3 Cast" }),
      "# comment line",
      JSON.stringify([0.2, "o", "step1\r\n"]),
      JSON.stringify([0.5, "m", "Halfway"]),
      JSON.stringify([0.3, "o", "step2\r\n"]),
    ].join("\n");

    const cast = importAsciinemaV2(ndjson);
    expect(validateCast(cast)).toMatchObject({ ok: true });
    expect(cast.meta.cols).toBe(100);
    expect(cast.meta.rows).toBe(30);
    expect(cast.events).toEqual([
      [0.2, "o", "step1\r\n"],
      [0.7, "c", "marker-1"],
      [1.0, "o", "step2\r\n"],
    ]);
  });

  it("handles huge finite header timestamps without throwing RangeError", () => {
    const ndjson = [
      JSON.stringify({ version: 2, width: 80, height: 24, timestamp: 1e20 }),
      JSON.stringify([0.1, "o", "hi\r\n"]),
    ].join("\n");
    const cast = importAsciinemaV2(ndjson);
    expect(validateCast(cast)).toMatchObject({ ok: true });
    expect(Number.isNaN(Date.parse(cast.meta.createdAt))).toBe(false);
  });
});

describe("forkcast CLI", () => {
  const cliPath = resolve(process.cwd(), "bin/forkcast.mjs");

  it.each([
    ["import-cast", "lesson.ndjson", '{"version":2}\n[0.1,"o","hello"]\n'],
    [
      "build",
      "recipe.spec",
      JSON.stringify({
        title: "Sample",
        initialState: { cwd: "/workspace", env: {}, files: {} },
        steps: [{ command: "echo OK" }],
      }),
    ],
  ])("keeps the %s input intact even through file aliases", (command, filename, data) => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-paths-"));
    try {
      const input = join(dir, filename);
      writeFileSync(input, data);
      const run = (...args: string[]) =>
        execFileSync(process.execPath, [cliPath, command, input, ...args], {
          cwd: dir,
          stdio: "pipe",
        });
      run();
      expect(readFileSync(input, "utf8")).toBe(data);
      expect(validateCast(JSON.parse(readFileSync(`${input}.fcast.json`, "utf8"))).ok).toBe(true);

      const aliases = [input, `./${filename}`];
      try {
        linkSync(input, join(dir, "hardlink"));
        aliases.push("hardlink");
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "EPERM") throw err;
      }
      if (process.platform !== "win32") {
        symlinkSync(filename, join(dir, "symlink"));
        aliases.push("symlink");
      }
      for (const alias of aliases) {
        expect(() => run("-o", alias)).toThrow(/refusing to overwrite/i);
        expect(readFileSync(input, "utf8")).toBe(data);
      }
      expect(() => run("-o")).toThrow(/missing output path/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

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
        }),
      );

      const buildOut = execFileSync(
        process.execPath,
        [cliPath, "build", specPath, "-o", outPath, "--check"],
        { encoding: "utf8" },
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
        }),
      );
      expect(() =>
        execFileSync(process.execPath, [cliPath, "build", badSpecPath, "--check"], {
          encoding: "utf8",
          stdio: "pipe",
        }),
      ).toThrow();

      // Verify import-cast
      const rawCastPath = join(dir, "raw.cast");
      const importedPath = join(dir, "imported.fcast.json");
      writeFileSync(
        rawCastPath,
        '{"version":2,"width":80,"height":24,"title":"Imp"}\n[0.1,"o","ok\\r\\n"]\n',
      );
      const impOut = execFileSync(
        process.execPath,
        [cliPath, "import-cast", rawCastPath, "-o", importedPath],
        { encoding: "utf8" },
      );
      expect(impOut).toContain("IMPORTED:");
      expect(validateCast(JSON.parse(readFileSync(importedPath, "utf8"))).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mounts --workspace files on import-cast and skips .git/node_modules", () => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-ws-"));
    try {
      const wsDir = join(dir, "proj");
      mkdirSync(join(wsDir, "src"), { recursive: true });
      mkdirSync(join(wsDir, ".git"), { recursive: true });
      mkdirSync(join(wsDir, "node_modules"), { recursive: true });
      writeFileSync(join(wsDir, "src/app.txt"), "hello workspace\n");
      writeFileSync(join(wsDir, "data.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff]));
      writeFileSync(join(wsDir, ".git/config"), "ignored");
      writeFileSync(join(wsDir, "node_modules/pkg.js"), "ignored");

      const castPath = join(dir, "demo.cast");
      const outPath = join(dir, "demo.fcast.json");
      writeFileSync(
        castPath,
        '{"version":2,"width":80,"height":24,"title":"WS"}\n[0.1,"o","ok\\r\\n"]\n',
      );
      execFileSync(
        process.execPath,
        [cliPath, "import-cast", castPath, "--workspace", wsDir, "-o", outPath],
        { encoding: "utf8" },
      );

      const imported = JSON.parse(readFileSync(outPath, "utf8"));
      expect(validateCast(imported).ok).toBe(true);
      expect(imported.initialState.files["/workspace/src/app.txt"]).toBe("hello workspace\n");
      expect(imported.initialState.files["/workspace/data.bin"]).toEqual({
        encoding: "base64",
        data: Buffer.from([0x00, 0x01, 0x02, 0xff]).toString("base64"),
      });
      expect(imported.initialState.files["/workspace/.git/config"]).toBeUndefined();
      expect(imported.initialState.files["/workspace/node_modules/pkg.js"]).toBeUndefined();
      expect(imported.initialState.dirs).toContain("/workspace/src");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --fail-on-secrets and --redact on validate/build", () => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-sec-"));
    try {
      const fakeToken = `ghp_${"A1b2C3d4E5f6".repeat(3)}`;
      const secretCast = join(dir, "secret.fcast.json");
      writeFileSync(
        secretCast,
        JSON.stringify({
          version: 1,
          meta: {
            title: "Secret Cast",
            cols: 80,
            rows: 24,
            adapter: "bashkit-wasm",
            createdAt: "2026-12-23T10:00:00.000Z",
          },
          initialState: { cwd: "/workspace", env: { TOKEN: fakeToken }, files: {} },
          checkpoints: [],
          events: [[0, "o", "hi\r\n"]],
        }),
      );

      expect(() =>
        execFileSync(process.execPath, [cliPath, "validate", secretCast, "--fail-on-secrets"], {
          stdio: "pipe",
        }),
      ).toThrow();

      const badSpec = join(dir, "spec.json");
      const outPath = join(dir, "out.fcast.json");
      writeFileSync(
        badSpec,
        JSON.stringify({
          title: "Build Secret",
          initialState: { cwd: "/workspace", env: { TOKEN: fakeToken }, files: {} },
          steps: [{ command: "echo hi" }],
        }),
      );
      expect(() =>
        execFileSync(
          process.execPath,
          [cliPath, "build", badSpec, "-o", outPath, "--fail-on-secrets"],
          { stdio: "pipe" },
        ),
      ).toThrow();

      // With --redact + --fail-on-secrets it should succeed cleanly
      execFileSync(
        process.execPath,
        [cliPath, "build", badSpec, "-o", outPath, "--redact", "--fail-on-secrets"],
        { stdio: "pipe" },
      );
      const redacted = JSON.parse(readFileSync(outPath, "utf8"));
      expect(redacted.initialState.env.TOKEN).not.toBe(fakeToken);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not consume adjacent flags as the value of --title", () => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-flags-"));
    try {
      const castPath = join(dir, "raw.cast");
      const outPath = join(dir, "out.fcast.json");
      writeFileSync(
        castPath,
        '{"version":2,"width":80,"height":24,"title":"Original Title"}\n[0.1,"o","ok\\r\\n"]\n',
      );
      execFileSync(
        process.execPath,
        [cliPath, "import-cast", castPath, "--title", "--redact", "-o", outPath],
        { stdio: "pipe" },
      );
      const imported = JSON.parse(readFileSync(outPath, "utf8"));
      expect(imported.meta.title).toBe("Original Title");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when --workspace is missing its directory argument", () => {
    const dir = mkdtempSync(join(tmpdir(), "forkcast-ws-missing-"));
    try {
      const castPath = join(dir, "raw.cast");
      writeFileSync(castPath, '{"version":2,"width":80,"height":24}\n[0.1,"o","ok\\r\\n"]\n');
      expect(() =>
        execFileSync(
          process.execPath,
          [cliPath, "import-cast", castPath, "--workspace", "--redact"],
          {
            stdio: "pipe",
          },
        ),
      ).toThrow(/Missing directory path after --workspace/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
