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
});
