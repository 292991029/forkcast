#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  BashkitWasmAdapter,
  compileScriptToCast,
  importAsciinemaV2,
  validateCast,
} from "../dist/index.js";

const require = createRequire(import.meta.url);

function loadWasmBytes() {
  const wasmPath = require.resolve("@everruns/bashkit-wasm/bashkit_wasm_bg.wasm");
  return readFileSync(wasmPath);
}

function usage() {
  console.log(`Usage:
  forkcast build <spec.json> [-o <out.fcast.json>] [--check]
  forkcast validate <file.fcast.json>
  forkcast import-cast <file.cast> [-o <out.fcast.json>] [--title "..."]
`);
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === "-h" || cmd === "--help") {
  usage();
  process.exit(0);
}

try {
  if (cmd === "validate") {
    const file = args[1];
    if (!file) throw new Error("Missing <file.fcast.json>");
    const raw = JSON.parse(readFileSync(resolve(file), "utf8"));
    const res = validateCast(raw);
    if (!res.ok) {
      console.error("Invalid .fcast file:");
      for (const err of res.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    const { cast } = res;
    console.log(
      `VALID: "${cast.meta.title}" (${cast.checkpoints.length} checkpoints, ${cast.events.length} events, adapter=${cast.meta.adapter})`
    );
    process.exit(0);
  }

  if (cmd === "build") {
    const specFile = args[1];
    if (!specFile) throw new Error("Missing <spec.json>");
    const outFile = getFlagValue(args, "-o") ?? specFile.replace(/\.json$/i, ".fcast.json");
    const checkMode = args.includes("--check");
    const spec = JSON.parse(readFileSync(resolve(specFile), "utf8"));
    const adapter = new BashkitWasmAdapter({ wasmInput: loadWasmBytes() });
    const cast = await compileScriptToCast(spec, adapter);

    const valid = validateCast(cast);
    if (!valid.ok) {
      console.error("Generated invalid .fcast:", valid.errors.join("; "));
      process.exit(1);
    }

    if (checkMode) {
      let failed = false;
      for (let i = 0; i < cast.checkpoints.length; i++) {
        const cp = cast.checkpoints[i];
        const expected = spec.steps?.[i]?.expectExitCode ?? 0;
        if (cp.exitCode !== expected) {
          console.error(
            `CHECK FAILED step ${i + 1} (${cp.command}): expected exit ${expected}, got ${cp.exitCode}`
          );
          failed = true;
        }
      }
      if (failed) process.exit(1);
    }

    writeFileSync(resolve(outFile), JSON.stringify(cast, null, 2) + "\n", "utf8");
    console.log(
      `BUILT: ${outFile} (${cast.checkpoints.length} checkpoints, ${cast.events.length} events)`
    );
    process.exit(0);
  }

  if (cmd === "import-cast") {
    const castFile = args[1];
    if (!castFile) throw new Error("Missing <file.cast>");
    const outFile = getFlagValue(args, "-o") ?? castFile.replace(/\.cast$/i, ".fcast.json");
    const title = getFlagValue(args, "--title");
    const ndjson = readFileSync(resolve(castFile), "utf8");
    const cast = importAsciinemaV2(ndjson, { title });
    const valid = validateCast(cast);
    if (!valid.ok) {
      console.error("Imported cast failed validation:", valid.errors.join("; "));
      process.exit(1);
    }
    writeFileSync(resolve(outFile), JSON.stringify(cast, null, 2) + "\n", "utf8");
    console.log(
      `IMPORTED: ${outFile} ("${cast.meta.title}", ${cast.events.length} events)`
    );
    process.exit(0);
  }

  throw new Error(`Unknown command: ${cmd}`);
} catch (err) {
  console.error("forkcast error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
