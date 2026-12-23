import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { BashkitWasmAdapter, BranchRecorder, validateCast } from "@forkcast/core";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const source = JSON.parse(readFileSync("docs/assets/rate-limited.fcast", "utf8"));
const steps = 512;
const repeats = 3;
const reloads = 5;

// Generate one recording, not one per browser. The timings below exclude the
// WASM exercise itself; both storage paths receive exactly the same prefixes.
async function record() {
  const adapter = new BashkitWasmAdapter({
    wasmInput: readFileSync("node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm"),
  });
  const pty = await adapter.createPtySession(source.initialState, source.meta);
  try {
    let time = 0;
    const branch = new BranchRecorder(source, 0, (await pty.send("")).output, () => time);
    let cast;
    for (let i = 1; i <= steps; i++) {
      const command = `echo ${i} > step && cat api.jsonl api.jsonl\r`;
      for (const char of command) {
        time += 55;
        const { output } = await pty.send(char);
        branch.write(output);
      }
      const snapshot = await pty.readWorkspace();
      assert.equal(snapshot.files["/workspace/step"], `${i}\n`);
      cast = branch.append(
        { ...snapshot, cwd: "/workspace" },
        32 * 1024 * 1024,
        "Long API log practice",
      );
    }
    cast.meta.createdAt = "2026-12-23T00:00:00.000Z";
    assert.ok(validateCast(cast).ok);
    return cast;
  } finally {
    pty.dispose();
  }
}

const cast = await record();
console.log(
  `Recorded ${steps} real PTY steps, ${cast.events.length} events, ${Buffer.byteLength(JSON.stringify(cast))} bytes`,
);

// In-memory bundle of the actual Studio store. No benchmark hooks shipped to
// Studio. Playwright supplies the page from memory without starting a server.
const { outputFiles } = await build({
  entryPoints: ["tests/bench/drafts-client.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  treeShaking: true,
});
const browser = await chromium.launch({
  ...(existsSync(edge) ? { channel: "msedge" } : {}),
  headless: true,
});
function percentile(values, p) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
}
const results = { localStorage: [], indexedDB: [] };
try {
  for (let round = 0; round < repeats; round++) {
    const order = Object.keys(results);
    if (round % 2) order.reverse();
    for (const method of order) {
      const context = await browser.newContext();
      const page = await context.newPage();
      page.on("pageerror", (error) => {
        throw error;
      });
      await context.route("**/*", (route) => {
        if (route.request().url().endsWith("/storage.js")) {
          return route.fulfill({ contentType: "text/javascript", body: outputFiles[0].text });
        }
        return route.fulfill({
          contentType: "text/html",
          body: '<script type="module" src="/storage.js"></script>',
        });
      });
      await page.goto("http://127.0.0.1:42181/");
      const trial = await page.evaluate(
        ({ cast, method }) => window.runStorageTrial(cast, method),
        { cast, method },
      );
      trial.reload = [];
      for (let pass = 0; pass < reloads; pass++) {
        await page.reload();
        const recovered = await page.evaluate((method) => window.readAfterRefresh(method), method);
        assert.deepEqual(recovered.cast, cast);
        trial.reload.push({ list: recovered.list, full: recovered.full });
      }
      results[method].push(trial);
      console.log(
        `${method} ${round + 1}/${repeats} · median save ${percentile(trial.save, 0.5).toFixed(2)} ms`,
      );
      await context.close();
    }
  }
  const summary = {
    browser: browser.version(),
    platform: process.platform,
    steps,
    events: cast.events.length,
    seconds: cast.events.at(-1)[0],
    castBytes: Buffer.byteLength(JSON.stringify(cast)),
    repeats,
    reloads,
  };
  for (const [method, trials] of Object.entries(results)) {
    const all = trials.flatMap((trial) => trial.save);
    const last = trials.flatMap((trial) => trial.save.slice(-100));
    const refresh = trials.flatMap((trial) => trial.reload);
    summary[method] = {
      saveP50ms: percentile(all, 0.5),
      saveP95ms: percentile(all, 0.95),
      last100P50ms: percentile(last, 0.5),
      last100P95ms: percentile(last, 0.95),
      listP50ms: percentile(
        refresh.map((r) => r.list),
        0.5,
      ),
      fullP50ms: percentile(
        refresh.map((r) => r.full),
        0.5,
      ),
      fullP95ms: percentile(
        refresh.map((r) => r.full),
        0.95,
      ),
      storageBytes: trials[0].storageBytes,
      writtenBytes: trials[0].writtenBytes,
      quotaEstimateBytes: trials.map((trial) => trial.quotaEstimateBytes),
    };
  }
  console.log(
    JSON.stringify(
      summary,
      (_, value) => (typeof value === "number" ? +value.toFixed(3) : value),
      2,
    ),
  );
} finally {
  await browser.close();
}
