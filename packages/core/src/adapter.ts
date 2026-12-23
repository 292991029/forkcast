import type { FileEntry, SandboxState } from "./schema.js";

export const MAX_OUTPUT_BYTES = 256 * 1024;

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwd: string;
  env: Record<string, string>;
  truncated?: boolean;
  timedOut?: boolean;
}

export interface PtyOutput {
  output: string;
  exited: boolean;
  exitCode?: number;
  cwd?: string;
}

export interface ChallengeCheckResult {
  label: string;
  passed: boolean;
  output: string;
  exitCode: number;
}

export interface VerifyResult {
  passed: boolean;
  output: string;
  exitCode: number;
  checks?: ChallengeCheckResult[];
}

export interface PluginBuiltinFs {
  readFile(path: string): string;
  readFileBytes(path: string): Uint8Array;
  writeFile(path: string, content: string): void;
  writeFileBytes(path: string, content: Uint8Array): void;
  exists(path: string): boolean;
  mkdir(path: string): void;
  remove(path: string): void;
  ls(path: string): string[];
}

export interface PluginBuiltinContext {
  readonly name: string;
  readonly argv: string[];
  readonly stdin: string | null;
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly fs: PluginBuiltinFs;
}

export interface PluginBuiltinResult {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

export type PluginBuiltin = (
  ctx: PluginBuiltinContext,
) => string | PluginBuiltinResult | Promise<string | PluginBuiltinResult>;

export interface ForkCastPlugin {
  readonly name: string;
  readonly builtins?: Record<string, PluginBuiltin>;
}

export interface PtySession {
  send(data: string): Promise<PtyOutput>;
  resize(cols: number, rows: number): void;
  isAlternateScreen(): boolean;
  readFiles?(): Promise<Record<string, FileEntry>>;
  /** VFS snapshot without submitting hidden commands or leaving the alternate screen. */
  readWorkspace?(): Promise<{ files: Record<string, FileEntry>; dirs: string[] }>;
  verifyCommand?(command: string): Promise<VerifyResult>;
  dispose(): void;
}

export interface SandboxSession {
  execute(command: string): Promise<ExecResult>;
  getState(): Promise<SandboxState>;
  listDir(path: string): Promise<string[]>;
  dispose(): void;
}

export interface SandboxAdapter {
  readonly id: string;
  init(onProgress?: (status: string) => void): Promise<void>;
  prefetch?(): Promise<void>;
  isUsingFallback?(): boolean;
  createSession(initialState: SandboxState): Promise<SandboxSession>;
  createPtySession?(
    initialState: SandboxState,
    size: { cols: number; rows: number },
  ): Promise<PtySession>;
  dispose?(): void;
}

const UNSUPPORTED_TUI_COMMANDS = new Set([
  "vim",
  "vi",
  "nvim",
  "nano",
  "emacs",
  "top",
  "htop",
  "btop",
  "tmux",
  "screen",
  "less",
  "more",
  "man",
]);

/**
 * Splits a shell command line by top-level pipeline/list separators
 * (`|`, `&&`, `||`, `;`) while ignoring separators inside single/double quotes.
 */
function splitCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === ";" || ch === "|") {
        segments.push(current);
        current = "";
        if (ch === "|" && command[i + 1] === "|") i++;
        continue;
      }
      if (ch === "&" && command[i + 1] === "&") {
        segments.push(current);
        current = "";
        i++;
        continue;
      }
    }
    current += ch;
  }

  if (current.trim()) {
    segments.push(current);
  }
  return segments;
}

export function detectUnsupportedTuiCommand(command: string): string | null {
  const segments = splitCommandSegments(command);
  for (const rawSeg of segments) {
    const tokens = rawSeg.trim().split(/\s+/).filter(Boolean);
    let idx = 0;
    // Skip leading env assignments (FOO=bar) and wrappers (sudo, env)
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) || tok === "sudo" || tok === "env") {
        idx++;
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;
    const head = tokens[idx];
    const base = head.includes("/") ? head.slice(head.lastIndexOf("/") + 1) : head;
    if (UNSUPPORTED_TUI_COMMANDS.has(base)) {
      return base;
    }
  }
  return null;
}

export function formatTuiUnsupportedMessage(cmd: string): string {
  return `"${cmd}" requires a full-screen PTY not supported in lightweight WASM mode. Try cat, head, tail, sed, grep, or echo '...' > file.`;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

export function truncateOutput(
  text: string,
  maxBytes: number = MAX_OUTPUT_BYTES,
): { text: string; truncated: boolean } {
  const encoded = textEncoder.encode(text);
  if (encoded.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const kb = Math.round(maxBytes / 1024);
  const sliced = textDecoder.decode(encoded.subarray(0, maxBytes));
  return {
    text: `${sliced}\n[output truncated at ${kb} KB]\n`,
    truncated: true,
  };
}
