#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateCast } from "@forkcast/core";
import { outputPath, writeOutput } from "@forkcast/core/cli-output";
import { renderCastCardSvg, renderReadmeMarkdown } from "../dist/index.js";

function getFlag(args, name) {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

const args = process.argv.slice(2);
const inputFile = args[0];
if (!inputFile || inputFile === "-h" || inputFile === "--help") {
  console.log(`Usage:
  forkcast-card <input.fcast.json> -o <out.svg> [--theme tokyo-night|catppuccin|dracula] [--url "https://..."] [--max-lines 14] [--markdown]
`);
  process.exit(0);
}

const theme = getFlag(args, "--theme") ?? "tokyo-night";
const url = getFlag(args, "--url") ?? "https://example.com/forkcast/";
const maxLinesRaw = getFlag(args, "--max-lines");
let maxLines;
if (maxLinesRaw !== undefined) {
  maxLines = Number(maxLinesRaw);
  if (!Number.isInteger(maxLines) || maxLines <= 0) {
    console.error(`Invalid --max-lines value: "${maxLinesRaw}" (expected a positive integer).`);
    process.exit(1);
  }
}
const printMd = args.includes("--markdown");

const raw = JSON.parse(readFileSync(resolve(inputFile), "utf8"));
const checked = validateCast(raw);
if (!checked.ok) {
  console.error("Invalid .fcast file:", checked.errors.join("; "));
  process.exit(1);
}

const svg = renderCastCardSvg(checked.cast, { theme, maxLines });
let outFile;
try {
  outFile = outputPath(args, inputFile, /(?:\.fcast)?\.json$/i, ".svg");
  writeOutput(inputFile, outFile, svg);
} catch (err) {
  console.error("forkcast-card error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
console.log(`CARD: wrote ${outFile} (${svg.length} bytes, theme=${theme})`);
if (printMd) {
  console.log(renderReadmeMarkdown(outFile, url, checked.cast.meta.title));
}
