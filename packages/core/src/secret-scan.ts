import type { FileEntry, ForkCastFile } from "./schema.js";

export interface SecretFinding {
  kind: string;
  location: string;
  preview: string;
}

interface SecretRule {
  kind: string;
  regex: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  { kind: "Private key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { kind: "GitHub token", regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { kind: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "API key (sk-)", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "Bearer token", regex: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{12,}/gi },
];

const SENSITIVE_ENV_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY)/i;
const PLACEHOLDER_VALUE_RE =
  /^(?:|changeme|example|dummy|placeholder|your[_-].*|xxx+|redacted|test)$/i;

function redact(value: string): string {
  const clean = value.trim();
  if (clean.length <= 6) return "…";
  return `${clean.slice(0, 6)}…`;
}

function scanText(
  text: string,
  location: string,
  seen: Set<string>,
  findings: SecretFinding[],
): void {
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    const match = rule.regex.exec(text);
    if (!match) continue;
    const key = `${rule.kind}\0${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ kind: rule.kind, location, preview: redact(match[0]) });
  }
}

function scanEnv(
  env: Record<string, string>,
  scope: string,
  seen: Set<string>,
  findings: SecretFinding[],
): void {
  for (const [name, value] of Object.entries(env)) {
    const location = `${scope}.env.${name}`;
    scanText(value, location, seen, findings);
    if (SENSITIVE_ENV_KEY_RE.test(name) && !PLACEHOLDER_VALUE_RE.test(value.trim())) {
      const key = `Sensitive env var\0${location}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({ kind: "Sensitive env var", location, preview: redact(value) });
      }
    }
  }
}

function scanFiles(
  files: Record<string, FileEntry>,
  scope: string,
  seen: Set<string>,
  findings: SecretFinding[],
): void {
  for (const [path, entry] of Object.entries(files)) {
    if (typeof entry !== "string") continue;
    scanText(entry, `${scope}:${path}`, seen, findings);
  }
}

export function scanCastForSecrets(cast: ForkCastFile): SecretFinding[] {
  const seen = new Set<string>();
  const findings: SecretFinding[] = [];

  scanEnv(cast.initialState.env, "initialState", seen, findings);
  scanFiles(cast.initialState.files, "initialState", seen, findings);

  for (let i = 0; i < cast.checkpoints.length; i++) {
    const cp = cast.checkpoints[i];
    const scope = `checkpoints[${i}]`;
    scanEnv(cp.env, scope, seen, findings);
    scanFiles(cp.fsDiff.set, scope, seen, findings);
  }

  for (let i = 0; i < cast.events.length; i++) {
    const [, type, data] = cast.events[i];
    if (type !== "o") continue;
    scanText(data, "events", seen, findings);
  }

  return findings;
}

function redactText(text: string): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const rule of SECRET_RULES) {
    const flags = rule.regex.flags.includes("g") ? rule.regex.flags : `${rule.regex.flags}g`;
    const re = new RegExp(rule.regex.source, flags);
    out = out.replace(re, () => {
      count += 1;
      if (rule.kind === "Bearer token") {
        return "Authorization: Bearer [REDACTED]";
      }
      return "[REDACTED]";
    });
  }
  return { text: out, count };
}

function redactEnvMap(env: Record<string, string>): number {
  let count = 0;
  for (const [name, value] of Object.entries(env)) {
    const res = redactText(value);
    let nextValue = res.text;
    count += res.count;
    if (SENSITIVE_ENV_KEY_RE.test(name) && !PLACEHOLDER_VALUE_RE.test(nextValue.trim())) {
      nextValue = "REDACTED";
      count += 1;
    }
    if (nextValue !== value) {
      env[name] = nextValue;
    }
  }
  return count;
}

function redactFileMap(files: Record<string, FileEntry>): number {
  let count = 0;
  for (const [path, entry] of Object.entries(files)) {
    if (typeof entry !== "string") continue;
    const res = redactText(entry);
    if (res.count > 0) {
      files[path] = res.text;
      count += res.count;
    }
  }
  return count;
}

export function redactCastSecrets(cast: ForkCastFile): {
  cast: ForkCastFile;
  redactedCount: number;
} {
  const cloned = structuredClone(cast);
  let redactedCount = 0;

  redactedCount += redactEnvMap(cloned.initialState.env);
  redactedCount += redactFileMap(cloned.initialState.files);

  for (const cp of cloned.checkpoints) {
    redactedCount += redactEnvMap(cp.env);
    redactedCount += redactFileMap(cp.fsDiff.set);
  }

  for (const ev of cloned.events) {
    if (ev[1] !== "o") continue;
    const res = redactText(ev[2]);
    if (res.count > 0) {
      ev[2] = res.text;
      redactedCount += res.count;
    }
  }

  return { cast: cloned, redactedCount };
}
