#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { BashkitWasmAdapter } from "@forkcast/core";
import { formatGradeMarkdownTable, gradeSubmission } from "../dist/index.js";

const require = createRequire(import.meta.url);

function loadWasmBytes() {
  const wasmPath = require.resolve("@everruns/bashkit-wasm/bashkit_wasm_bg.wasm");
  return readFileSync(wasmPath);
}

function getFlag(args, name) {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

const args = process.argv.slice(2);
const target = args[0];
if (!target || target === "-h" || target === "--help") {
  console.log(`Usage:
  forkcast-grade <submission.fcast | directory> [--verify "<cmd>"] [--json] [--markdown]
`);
  process.exit(0);
}

const verify = getFlag(args, "--verify");
const asJson = args.includes("--json");
const absTarget = resolve(target);
const st = statSync(absTarget);

const files = st.isDirectory()
  ? readdirSync(absTarget)
      .filter((name) => name.endsWith(".fcast") || name.endsWith(".fcast.json"))
      .sort()
      .map((name) => join(absTarget, name))
  : [absTarget];

if (files.length === 0) {
  console.error(`No .fcast or .fcast.json files found in ${target}`);
  process.exit(1);
}

const adapter = new BashkitWasmAdapter({ wasmInput: loadWasmBytes() });
const reports = [];

for (const file of files) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    reports.push({
      source: basename(file),
      valid: false,
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
      passed: false,
      exitCode: 1,
      verifierOutput: "",
      title: "",
      stepCount: 0,
      durationSec: 0,
      usedFullScreenEditor: false,
      changedFiles: { added: [], modified: [], deleted: [] },
    });
    continue;
  }
  reports.push(await gradeSubmission(raw, { verify, adapter, sourceName: basename(file) }));
}

if (asJson) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  console.log(formatGradeMarkdownTable(reports));
}

const allPassed = reports.every((r) => r.passed);
process.exit(allPassed ? 0 : 1);
