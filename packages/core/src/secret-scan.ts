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
  {
    kind: "Private key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    kind: "Private key",
    regex:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[ \t]*\r?\n(?:[A-Za-z0-9+/=]{16,}|[A-Za-z0-9+/]+={1,2})[ \t]*)*/g,
  },
  { kind: "GitHub token", regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { kind: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "API key (sk-)", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "Bearer token", regex: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{12,}/gi },
];

const SENSITIVE_ENV_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY)/i;
const PLACEHOLDER_VALUE_RE =
  /^(?:|changeme|example|dummy|placeholder|your[_-].*|xxx+|redacted|test)$/i;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

function bytesToLatin1(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return parts.join("");
}

function latin1ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeBase64ForScan(bytes: Uint8Array): { text: string; isUtf8: boolean } {
  try {
    return { text: utf8Decoder.decode(bytes), isUtf8: true };
  } catch {
    return { text: bytesToLatin1(bytes), isUtf8: false };
  }
}

function decodeBase64ToBytes(data: string): Uint8Array | null {
  try {
    const bin = globalThis.atob(data);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return globalThis.btoa(parts.join(""));
}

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
    const flags = rule.regex.flags.includes("g") ? rule.regex.flags : `${rule.regex.flags}g`;
    const re = new RegExp(rule.regex.source, flags);
    const match = re.exec(text);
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
    if (typeof entry === "string") {
      scanText(entry, `${scope}:${path}`, seen, findings);
      continue;
    }
    const bytes = decodeBase64ToBytes(entry.data);
    if (!bytes) continue;
    const { text } = decodeBase64ForScan(bytes);
    scanText(text, `${scope}:${path} (base64)`, seen, findings);
  }
}

function scanMeta(meta: ForkCastFile["meta"], seen: Set<string>, findings: SecretFinding[]): void {
  scanText(meta.title, "meta.title", seen, findings);
  if (meta.description !== undefined)
    scanText(meta.description, "meta.description", seen, findings);
  if (meta.author !== undefined) scanText(meta.author, "meta.author", seen, findings);
  if (meta.prompt !== undefined) scanText(meta.prompt, "meta.prompt", seen, findings);
  if (meta.challenge) {
    scanText(meta.challenge.goal, "meta.challenge.goal", seen, findings);
    scanText(meta.challenge.verify, "meta.challenge.verify", seen, findings);
    if (meta.challenge.hint !== undefined) {
      scanText(meta.challenge.hint, "meta.challenge.hint", seen, findings);
    }
    if (meta.challenge.checks) {
      for (let i = 0; i < meta.challenge.checks.length; i++) {
        scanText(
          meta.challenge.checks[i].label,
          `meta.challenge.checks[${i}].label`,
          seen,
          findings,
        );
        scanText(
          meta.challenge.checks[i].command,
          `meta.challenge.checks[${i}].command`,
          seen,
          findings,
        );
      }
    }
  }
  if (meta.suggestions) {
    for (let i = 0; i < meta.suggestions.length; i++) {
      scanText(meta.suggestions[i], `meta.suggestions[${i}]`, seen, findings);
    }
  }
}

interface OutputEventSegment {
  evIndex: number;
  start: number;
  end: number;
}

function collectOutputRuns(events: ForkCastFile["events"]): number[][] {
  const runs: number[][] = [];
  let current: number[] = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i][1] === "o") {
      current.push(i);
    } else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

export function scanCastForSecrets(cast: ForkCastFile): SecretFinding[] {
  const seen = new Set<string>();
  const findings: SecretFinding[] = [];

  scanMeta(cast.meta, seen, findings);
  scanEnv(cast.initialState.env, "initialState", seen, findings);
  scanFiles(cast.initialState.files, "initialState", seen, findings);

  for (let i = 0; i < cast.checkpoints.length; i++) {
    const cp = cast.checkpoints[i];
    const scope = `checkpoints[${i}]`;
    scanText(cp.command, `${scope}.command`, seen, findings);
    if (cp.label !== undefined) scanText(cp.label, `${scope}.label`, seen, findings);
    if (cp.caption !== undefined) scanText(cp.caption, `${scope}.caption`, seen, findings);
    scanEnv(cp.env, scope, seen, findings);
    scanFiles(cp.fsDiff.set, scope, seen, findings);
  }

  for (const run of collectOutputRuns(cast.events)) {
    const combined = run.map((idx) => cast.events[idx][2]).join("");
    scanText(combined, "events", seen, findings);
  }

  return findings;
}

function replacementForRule(rule: SecretRule): string {
  return rule.kind === "Bearer token" ? "Authorization: Bearer [REDACTED]" : "[REDACTED]";
}

function redactText(text: string): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const rule of SECRET_RULES) {
    const flags = rule.regex.flags.includes("g") ? rule.regex.flags : `${rule.regex.flags}g`;
    const re = new RegExp(rule.regex.source, flags);
    const rep = replacementForRule(rule);
    out = out.replace(re, () => {
      count += 1;
      return rep;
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
    if (typeof entry === "string") {
      const res = redactText(entry);
      if (res.count > 0) {
        files[path] = res.text;
        count += res.count;
      }
      continue;
    }
    const bytes = decodeBase64ToBytes(entry.data);
    if (!bytes) continue;
    const { text: decoded, isUtf8 } = decodeBase64ForScan(bytes);
    const res = redactText(decoded);
    if (res.count > 0) {
      const encoded = isUtf8 ? utf8Encoder.encode(res.text) : latin1ToBytes(res.text);
      files[path] = {
        ...entry,
        encoding: "base64",
        data: encodeBytesToBase64(encoded),
      };
      count += res.count;
    }
  }
  return count;
}

function redactMeta(meta: ForkCastFile["meta"]): number {
  let count = 0;
  const t = redactText(meta.title);
  if (t.count > 0) {
    meta.title = t.text;
    count += t.count;
  }
  if (meta.description !== undefined) {
    const d = redactText(meta.description);
    if (d.count > 0) {
      meta.description = d.text;
      count += d.count;
    }
  }
  if (meta.author !== undefined) {
    const a = redactText(meta.author);
    if (a.count > 0) {
      meta.author = a.text;
      count += a.count;
    }
  }
  if (meta.prompt !== undefined) {
    const p = redactText(meta.prompt);
    if (p.count > 0) {
      meta.prompt = p.text;
      count += p.count;
    }
  }
  if (meta.challenge) {
    const g = redactText(meta.challenge.goal);
    if (g.count > 0) {
      meta.challenge.goal = g.text;
      count += g.count;
    }
    const v = redactText(meta.challenge.verify);
    if (v.count > 0) {
      meta.challenge.verify = v.text;
      count += v.count;
    }
    if (meta.challenge.hint !== undefined) {
      const h = redactText(meta.challenge.hint);
      if (h.count > 0) {
        meta.challenge.hint = h.text;
        count += h.count;
      }
    }
    if (meta.challenge.checks) {
      for (const chk of meta.challenge.checks) {
        const l = redactText(chk.label);
        if (l.count > 0) {
          chk.label = l.text;
          count += l.count;
        }
        const c = redactText(chk.command);
        if (c.count > 0) {
          chk.command = c.text;
          count += c.count;
        }
      }
    }
  }
  if (meta.suggestions) {
    for (let i = 0; i < meta.suggestions.length; i++) {
      const s = redactText(meta.suggestions[i]);
      if (s.count > 0) {
        meta.suggestions[i] = s.text;
        count += s.count;
      }
    }
  }
  return count;
}

function redactEventRun(events: ForkCastFile["events"], run: number[]): number {
  let count = 0;
  for (const rule of SECRET_RULES) {
    const segments: OutputEventSegment[] = [];
    let offset = 0;
    const parts: string[] = [];
    for (const evIndex of run) {
      const chunk = events[evIndex][2];
      segments.push({ evIndex, start: offset, end: offset + chunk.length });
      parts.push(chunk);
      offset += chunk.length;
    }
    const combined = parts.join("");
    const flags = rule.regex.flags.includes("g") ? rule.regex.flags : `${rule.regex.flags}g`;
    const re = new RegExp(rule.regex.source, flags);
    const matches: Array<{ start: number; end: number }> = [];
    for (let m = re.exec(combined); m !== null; m = re.exec(combined)) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      matches.push({ start: m.index, end: m.index + m[0].length });
    }
    if (matches.length === 0) continue;
    const rep = replacementForRule(rule);
    // Apply matches right-to-left so earlier segment offsets stay valid
    for (let mi = matches.length - 1; mi >= 0; mi--) {
      const { start, end } = matches[mi];
      let firstSeg = -1;
      let lastSeg = -1;
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        if (firstSeg === -1 && start >= seg.start && start < seg.end) {
          firstSeg = si;
        }
        if (end - 1 >= seg.start && end - 1 < seg.end) {
          lastSeg = si;
          break;
        }
      }
      if (firstSeg === -1 || lastSeg === -1) continue;
      count += 1;
      if (firstSeg === lastSeg) {
        const seg = segments[firstSeg];
        const localStart = start - seg.start;
        const localEnd = end - seg.start;
        const orig = events[seg.evIndex][2];
        events[seg.evIndex][2] = orig.slice(0, localStart) + rep + orig.slice(localEnd);
      } else {
        const first = segments[firstSeg];
        const last = segments[lastSeg];
        events[first.evIndex][2] = events[first.evIndex][2].slice(0, start - first.start) + rep;
        for (let si = firstSeg + 1; si < lastSeg; si++) {
          events[segments[si].evIndex][2] = "";
        }
        events[last.evIndex][2] = events[last.evIndex][2].slice(end - last.start);
      }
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

  redactedCount += redactMeta(cloned.meta);
  redactedCount += redactEnvMap(cloned.initialState.env);
  redactedCount += redactFileMap(cloned.initialState.files);

  for (const cp of cloned.checkpoints) {
    const cmdRes = redactText(cp.command);
    if (cmdRes.count > 0) {
      cp.command = cmdRes.text;
      redactedCount += cmdRes.count;
    }
    if (cp.label !== undefined) {
      const lblRes = redactText(cp.label);
      if (lblRes.count > 0) {
        cp.label = lblRes.text;
        redactedCount += lblRes.count;
      }
    }
    if (cp.caption !== undefined) {
      const capRes = redactText(cp.caption);
      if (capRes.count > 0) {
        cp.caption = capRes.text;
        redactedCount += capRes.count;
      }
    }
    redactedCount += redactEnvMap(cp.env);
    redactedCount += redactFileMap(cp.fsDiff.set);
  }

  for (const run of collectOutputRuns(cloned.events)) {
    redactedCount += redactEventRun(cloned.events, run);
  }

  return { cast: cloned, redactedCount };
}
