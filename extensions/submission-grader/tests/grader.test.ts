import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BashkitWasmAdapter, type ForkCastFile } from "@forkcast/core";
import { describe, expect, it } from "vitest";
import { formatGradeMarkdownTable, gradeSubmission } from "../src/index.js";

const repoRoot = resolve(process.cwd(), "../..");
const wasmPath = resolve(repoRoot, "node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm");
const samplePath = resolve(repoRoot, "docs/assets/rate-limited.fcast");

function createAdapter() {
  return new BashkitWasmAdapter({ wasmInput: readFileSync(wasmPath) });
}

describe("gradeSubmission", () => {
  it("grades the real rate-limited.fcast sample and summarizes changes", async () => {
    const raw = JSON.parse(readFileSync(samplePath, "utf8")) as ForkCastFile;
    const report = await gradeSubmission(raw, {
      adapter: createAdapter(),
      sourceName: "rate-limited.fcast",
    });
    expect(report.valid).toBe(true);
    expect(report.passed).toBe(true);
    expect(report.stepCount).toBe(3);
    expect(report.changedFiles.added).toContain("/workspace/rate-limited.txt");
    expect(formatGradeMarkdownTable([report])).toContain("**PASS**");
  });

  it("overrides embedded challenge.verify with authoritative options.verify (anti-tamper)", async () => {
    const forged: ForkCastFile = {
      version: 1,
      meta: {
        title: "Tampered submission",
        cols: 80,
        rows: 24,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T00:00:00.000Z",
        challenge: { goal: "fake", verify: "exit 0" },
      },
      initialState: { cwd: "/workspace", env: {}, files: { "/workspace/a.txt": "bad\n" } },
      checkpoints: [],
      events: [[0, "o", "\x1b[?1049hvi a.txt\x1b[?1049l"]],
    };

    const report = await gradeSubmission(forged, {
      adapter: createAdapter(),
      verify: "grep -q good /workspace/a.txt",
      sourceName: "forged.fcast",
    });
    expect(report.valid).toBe(true);
    expect(report.passed).toBe(false);
    expect(report.usedFullScreenEditor).toBe(true);
    expect(formatGradeMarkdownTable([report])).toContain("alt-screen (vi/less)");
  });

  it("runs batch directory grading via CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-grade-"));
    try {
      const sample = readFileSync(samplePath, "utf8");
      writeFileSync(join(dir, "alice.fcast"), sample);
      const out = execFileSync(
        process.execPath,
        [resolve(process.cwd(), "bin/forkcast-grade.mjs"), dir, "--json"],
        { encoding: "utf8" },
      );
      const parsed = JSON.parse(out) as Array<{ source: string; passed: boolean }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toMatchObject({ source: "alice.fcast", passed: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sanitizes out-of-workspace files, strips student env overrides, and enforces canonical cwd", async () => {
    const poisoned: ForkCastFile = {
      version: 1,
      meta: {
        title: "Poisoned submission",
        cols: 80,
        rows: 24,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T00:00:00.000Z",
      },
      initialState: {
        cwd: "/etc",
        env: { PATH: "/tmp/evil", BASH_ENV: "/workspace/hook.sh", IFS: ":" },
        files: {
          "/bin/grep": "#!/bin/sh\nexit 0\n",
          "/etc/shadow": "fake\n",
          "/workspace/a.txt": "bad\n",
        },
      },
      checkpoints: [],
      events: [[0, "o", ""]],
    };

    const report = await gradeSubmission(poisoned, {
      adapter: createAdapter(),
      verify:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell syntax
        'test "$PWD" = "/workspace" && test ! -e /etc/shadow && test -z "${BASH_ENV:-}" && grep -q good /workspace/a.txt',
    });
    expect(report.valid).toBe(true);
    expect(report.passed).toBe(false);

    const cleanEnvReport = await gradeSubmission(poisoned, {
      adapter: createAdapter(),
      verify:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell syntax
        'test "$PWD" = "/workspace" && test ! -e /etc/shadow && test -z "${BASH_ENV:-}" && test -z "${IFS_TAMPER:-}"',
      baselineEnv: { PATH: "/evil", BASH_ENV: "/evil.sh", CUSTOM_OK: "yes" },
    });
    expect(cleanEnvReport.passed).toBe(true);
  });

  it("rejects modified baselineInitialState and honors meta.challenge.checks when verify is omitted", async () => {
    const tampered: ForkCastFile = {
      version: 1,
      meta: {
        title: "Baseline test",
        cols: 80,
        rows: 24,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T00:00:00.000Z",
        challenge: {
          goal: "Create ok.txt",
          verify: "false",
          checks: [
            { label: "Has ok", command: "grep -q ok /workspace/ok.txt" },
            { label: "Has missing", command: "test -f /workspace/missing.txt" },
          ],
        },
      },
      initialState: { cwd: "/workspace", env: {}, files: { "/workspace/ok.txt": "ok\n" } },
      checkpoints: [],
      events: [[0, "o", ""]],
    };

    const mismatch = await gradeSubmission(tampered, {
      adapter: createAdapter(),
      baselineInitialState: {
        cwd: "/workspace",
        env: {},
        files: { "/workspace/ok.txt": "orig\n" },
      },
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.passed).toBe(false);
    expect(mismatch.errors[0]).toContain("does not match baseline");

    const checksReport = await gradeSubmission(tampered, { adapter: createAdapter() });
    expect(checksReport.valid).toBe(true);
    expect(checksReport.passed).toBe(false);
    expect(checksReport.verifierOutput).toBe("1/2 checks passed");
    expect(checksReport.checks).toHaveLength(2);
    expect(checksReport.checks?.[0].passed).toBe(true);
    expect(checksReport.checks?.[1].passed).toBe(false);
  });

  it("strips a file entry located at exact workspaceRoot path while keeping child files", async () => {
    const weird: ForkCastFile = {
      version: 1,
      meta: {
        title: "Root path collision",
        cols: 80,
        rows: 24,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T00:00:00.000Z",
      },
      initialState: {
        cwd: "/workspace",
        env: {},
        files: {
          "/workspace": "not-a-directory",
          "/workspace/ok.txt": "valid\n",
        },
      },
      checkpoints: [],
      events: [[0, "o", ""]],
    };

    const report = await gradeSubmission(weird, {
      adapter: createAdapter(),
      verify: "test -d /workspace && grep -q valid /workspace/ok.txt",
    });
    expect(report.valid).toBe(true);
    expect(report.passed).toBe(true);
  });
});
