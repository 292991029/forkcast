import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BashkitWasmAdapter,
  compileScriptToCast,
  validateCast,
} from "@forkcast/core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const studioRoot = resolve(__dirname, "..");
const repoRoot = resolve(studioRoot, "../..");
const wasmPath = resolve(
  repoRoot,
  "node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm"
);
const outDir = resolve(studioRoot, "public/demos");
mkdirSync(outDir, { recursive: true });

// Import compiled TS specs via Vite SSR? Simpler: load the TS-free JSON-friendly demos via esbuild (bundled with Vite!)
import { transform } from "esbuild";

async function loadDemoModule(relPath) {
  const full = resolve(studioRoot, relPath);
  const src = readFileSync(full, "utf8");
  const { code } = await transform(src, { loader: "ts", format: "esm" });
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

const [{ jqTriageDemo }, { csvCleanupDemo }, { scriptDebugDemo }] = await Promise.all([
  loadDemoModule("src/demos/jq-triage.ts"),
  loadDemoModule("src/demos/csv-cleanup.ts"),
  loadDemoModule("src/demos/script-debug.ts"),
]);

const adapter = new BashkitWasmAdapter({
  wasmInput: readFileSync(wasmPath),
});

for (const demo of [jqTriageDemo, csvCleanupDemo, scriptDebugDemo]) {
  console.log(`Generating ${demo.id}.fcast.json ...`);
  const cast = await compileScriptToCast(demo.spec, adapter);
  const check = validateCast(cast);
  if (!check.ok) {
    throw new Error(`Invalid generated cast for ${demo.id}: ${check.errors.join("; ")}`);
  }
  const dest = resolve(outDir, `${demo.id}.fcast.json`);
  writeFileSync(dest, JSON.stringify(cast, null, 2) + "\n", "utf8");
  const kb = (Buffer.byteLength(JSON.stringify(cast)) / 1024).toFixed(1);
  console.log(`  -> wrote ${dest} (${cast.checkpoints.length} checkpoints, ${kb} KB compact)`);
}
