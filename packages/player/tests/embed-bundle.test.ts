import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const embedDir = resolve(process.cwd(), "dist/embed");

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

describe("standalone embed bundle", () => {
  it("emits forkcast-player.js with a sibling .wasm chunk loaded lazily via dynamic import", () => {
    const entryPath = resolve(embedDir, "forkcast-player.js");
    expect(existsSync(entryPath)).toBe(true);

    const allFiles = walkFiles(embedDir);
    const wasmFiles = allFiles.filter((f) => f.endsWith(".wasm"));
    expect(wasmFiles.length).toBeGreaterThanOrEqual(1);

    const entrySource = readFileSync(entryPath, "utf8");
    expect(entrySource).toMatch(/import\s*\(/);
    expect(entrySource).not.toMatch(/bashkit_wasm_bg\.wasm/);

    // Ensure lazy bashkit chunk uses relative URL resolution (no leading "/assets/...")
    const jsChunks = allFiles.filter((f) => f.endsWith(".js"));
    for (const chunk of jsChunks) {
      const src = readFileSync(chunk, "utf8");
      expect(src).not.toContain('new URL("/assets/');
    }
  });
});
