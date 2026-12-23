import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ForkCastFile } from "@forkcast/core";
import { describe, expect, it } from "vitest";
import { renderCastCardSvg, renderReadmeMarkdown } from "../src/index.js";

function sampleCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Demo <API> & \"Logs\"",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T00:00:00.000Z",
      challenge: { goal: "Fix bug", verify: "true" },
    },
    initialState: { cwd: "/workspace", env: {}, files: {} },
    checkpoints: [
      {
        id: "cp-1",
        timeSec: 1,
        command: "echo ok",
        exitCode: 0,
        cwd: "/workspace",
        env: {},
        fsDiff: { set: {}, delete: [] },
      },
    ],
    events: [
      [0, "o", "\x1b[36mops@fc:/workspace$ \x1b[0mecho '<tag>&\"val\"'\r\n"],
      [1, "o", "\x1b[32m<tag>&\"val\"\x1b[0m\r\n"],
      [1, "c", "cp-1"],
    ],
  };
}

describe("renderCastCardSvg", () => {
  it("renders valid SVG with ANSI colors, XML escaping, CTA, and challenge badge", () => {
    const svg = renderCastCardSvg(sampleCast(), { theme: "tokyo-night" });
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    expect(svg).toContain("#7dcfff"); // cyan ANSI 36
    expect(svg).toContain("#9ece6a"); // green ANSI 32
    expect(svg).toContain("&lt;tag&gt;&amp;&quot;val&quot;");
    expect(svg).toContain("▶ Play &amp; ⚡ Take Over");
    expect(svg).toContain("Challenge");
    expect(svg).toContain("1 checkpoint");
  });

  it("renders clickable GitHub README markdown snippet", () => {
    expect(renderReadmeMarkdown("./card.svg", "https://example.com", "Demo")).toBe(
      "[![Demo](./card.svg)](https://example.com)",
    );
  });

  it("generates an SVG file via CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-card-"));
    try {
      const castPath = join(dir, "demo.fcast.json");
      const svgPath = join(dir, "demo.svg");
      writeFileSync(castPath, JSON.stringify(sampleCast()));
      const out = execFileSync(
        process.execPath,
        [resolve(process.cwd(), "bin/forkcast-card.mjs"), castPath, "-o", svgPath, "--markdown"],
        { encoding: "utf8" },
      );
      expect(out).toContain("CARD: wrote");
      expect(readFileSync(svgPath, "utf8")).toContain("<svg");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
