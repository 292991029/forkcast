#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix, relative, resolve, sep } from "node:path";
import {
  BashkitWasmAdapter,
  compileScriptToCast,
  importAsciinemaV2,
  redactCastSecrets,
  scanCastForSecrets,
  validateCast,
} from "../dist/index.js";
import { outputPath, writeOutput } from "./output.mjs";

const require = createRequire(import.meta.url);

function loadWasmBytes() {
  const wasmPath = require.resolve("@everruns/bashkit-wasm/bashkit_wasm_bg.wasm");
  return readFileSync(wasmPath);
}

function usage() {
  console.log(`Usage:
  forkcast build <spec.json> [-o <out.fcast.json>] [--check] [--redact] [--fail-on-secrets]
  forkcast validate <file.fcast.json> [--fail-on-secrets]
  forkcast import-cast <file.cast> [-o <out.fcast.json>] [--title "..."] [--workspace <dir>] [--redact] [--fail-on-secrets]
`);
}

const SKIP_WORKSPACE_DIRS = new Set([".git", "node_modules"]);
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

function loadWorkspaceInitialState(dirPath) {
  const rootAbs = resolve(dirPath);
  const files = {};
  const dirs = [];

  const visit = (currentDir) => {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_WORKSPACE_DIRS.has(entry.name)) continue;
        const fullDir = join(currentDir, entry.name);
        const relPosix = relative(rootAbs, fullDir).split(sep).join(posix.sep);
        dirs.push(`/workspace/${relPosix}`);
        visit(fullDir);
      } else if (entry.isFile()) {
        const fullFile = join(currentDir, entry.name);
        const relPosix = relative(rootAbs, fullFile).split(sep).join(posix.sep);
        const bytes = readFileSync(fullFile);
        const probeLimit = Math.min(bytes.length, 4096);
        let hasNull = false;
        for (let i = 0; i < probeLimit; i++) {
          if (bytes[i] === 0) {
            hasNull = true;
            break;
          }
        }
        if (!hasNull) {
          try {
            files[`/workspace/${relPosix}`] = utf8FatalDecoder.decode(bytes);
            continue;
          } catch {
            // fall through to base64
          }
        }
        files[`/workspace/${relPosix}`] = {
          encoding: "base64",
          data: bytes.toString("base64"),
        };
      }
    }
  };

  visit(rootAbs);
  dirs.sort();
  return { cwd: "/workspace", env: {}, files, dirs };
}

function reportSecrets(cast, failOnSecrets) {
  const findings = scanCastForSecrets(cast);
  if (findings.length === 0) return;
  console.error(`WARNING: Detected ${findings.length} possible secret(s):`);
  for (const f of findings.slice(0, 10)) {
    console.error(`  - ${f.kind} (${f.location}): ${f.preview}`);
  }
  if (findings.length > 10) {
    console.error(`  ... and ${findings.length - 10} more`);
  }
  if (failOnSecrets) {
    process.exit(1);
  }
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    const val = args[idx + 1];
    if (val.startsWith("--") || val === "-o" || val === "-h") return undefined;
    return val;
  }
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
    reportSecrets(cast, args.includes("--fail-on-secrets"));
    console.log(
      `VALID: "${cast.meta.title}" (${cast.checkpoints.length} checkpoints, ${cast.events.length} events, adapter=${cast.meta.adapter})`,
    );
    process.exit(0);
  }

  if (cmd === "build") {
    const specFile = args[1];
    if (!specFile) throw new Error("Missing <spec.json>");
    const outFile = outputPath(args, specFile, /\.json$/i, ".fcast.json");
    const checkMode = args.includes("--check");
    const redactMode = args.includes("--redact");
    const failOnSecrets = args.includes("--fail-on-secrets");
    const spec = JSON.parse(readFileSync(resolve(specFile), "utf8"));
    const adapter = new BashkitWasmAdapter({ wasmInput: loadWasmBytes() });
    let cast = await compileScriptToCast(spec, adapter);

    if (redactMode) {
      const res = redactCastSecrets(cast);
      cast = res.cast;
      if (res.redactedCount > 0) {
        console.log(`REDACTED: ${res.redactedCount} secret value(s)`);
      }
    }

    const valid = validateCast(cast);
    if (!valid.ok) {
      console.error("Generated invalid .fcast:", valid.errors.join("; "));
      process.exit(1);
    }

    reportSecrets(cast, failOnSecrets);

    if (checkMode) {
      let failed = false;
      for (let i = 0; i < cast.checkpoints.length; i++) {
        const cp = cast.checkpoints[i];
        const expected = spec.steps?.[i]?.expectExitCode ?? 0;
        if (cp.exitCode !== expected) {
          console.error(
            `CHECK FAILED step ${i + 1} (${cp.command}): expected exit ${expected}, got ${cp.exitCode}`,
          );
          failed = true;
        }
      }
      if (failed) process.exit(1);
    }

    writeOutput(specFile, outFile, `${JSON.stringify(cast, null, 2)}\n`);
    console.log(
      `BUILT: ${outFile} (${cast.checkpoints.length} checkpoints, ${cast.events.length} events)`,
    );
    process.exit(0);
  }

  if (cmd === "import-cast") {
    const castFile = args[1];
    if (!castFile) throw new Error("Missing <file.cast>");
    const outFile = outputPath(args, castFile, /\.cast$/i, ".fcast.json");
    const title = getFlagValue(args, "--title");
    const workspaceDir = getFlagValue(args, "--workspace");
    if (args.includes("--workspace") && !workspaceDir) {
      throw new Error("Missing directory path after --workspace.");
    }
    const redactMode = args.includes("--redact");
    const failOnSecrets = args.includes("--fail-on-secrets");
    const ndjson = readFileSync(resolve(castFile), "utf8");
    const initialState = workspaceDir ? loadWorkspaceInitialState(workspaceDir) : undefined;
    let cast = importAsciinemaV2(ndjson, { title, initialState });
    if (redactMode) {
      const res = redactCastSecrets(cast);
      cast = res.cast;
      if (res.redactedCount > 0) {
        console.log(`REDACTED: ${res.redactedCount} secret value(s)`);
      }
    }
    const valid = validateCast(cast);
    if (!valid.ok) {
      console.error("Imported cast failed validation:", valid.errors.join("; "));
      process.exit(1);
    }
    reportSecrets(cast, failOnSecrets);
    writeOutput(castFile, outFile, `${JSON.stringify(cast, null, 2)}\n`);
    console.log(`IMPORTED: ${outFile} ("${cast.meta.title}", ${cast.events.length} events)`);
    process.exit(0);
  }

  throw new Error(`Unknown command: ${cmd}`);
} catch (err) {
  console.error("forkcast error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
