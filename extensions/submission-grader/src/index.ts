import {
  BashkitWasmAdapter,
  type BranchOrigin,
  type ChallengeCheckResult,
  diffFiles,
  type FileEntry,
  fileEntriesEqual,
  normalizePath,
  reconstructStateAt,
  type SandboxAdapter,
  type SandboxState,
  validateCast,
} from "@forkcast/core";

export interface GradeOptions {
  /** Authoritative verification command. Overrides `cast.meta.challenge.verify` to prevent tampering. */
  verify?: string;
  /** Optional custom adapter (defaults to BashkitWasmAdapter). */
  adapter?: SandboxAdapter;
  /** Label identifying the submission (e.g. filename). */
  sourceName?: string;
  /** Canonical workspace root allowed for hydration (default: "/workspace"). */
  workspaceRoot?: string;
  /** Canonical starting cwd for verification (default: workspaceRoot). */
  baselineCwd?: string;
  /** Clean baseline environment for verification (student env is always stripped). */
  baselineEnv?: Record<string, string>;
  /** Optional trusted initialState to verify the submission started from unmodified fixtures. */
  baselineInitialState?: SandboxState;
}

export interface GradeReport {
  source: string;
  valid: boolean;
  errors: string[];
  passed: boolean;
  exitCode: number;
  verifierOutput: string;
  checks?: ChallengeCheckResult[];
  title: string;
  stepCount: number;
  durationSec: number;
  usedFullScreenEditor: boolean;
  changedFiles: {
    added: string[];
    modified: string[];
    deleted: string[];
  };
  branchOrigin?: BranchOrigin;
}

const DEFAULT_WORKSPACE_ROOT = "/workspace";
const DANGEROUS_ENV_KEYS = new Set([
  "PATH",
  "BASH_ENV",
  "ENV",
  "IFS",
  "PS4",
  "LD_PRELOAD",
  "CDPATH",
  "GLOBIGNORE",
]);

function isWithinWorkspace(rawPath: string, workspaceRoot: string, allowRoot = true): boolean {
  const normRoot = normalizePath(workspaceRoot);
  if (normRoot === "/") return false;
  const normPath = normalizePath(rawPath);
  if (normPath === normRoot) return allowRoot;
  return normPath.startsWith(`${normRoot}/`);
}

function sanitizeEnv(env?: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!env) return clean;
  for (const [key, value] of Object.entries(env)) {
    if (DANGEROUS_ENV_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

function sanitizeStateForVerification(
  studentState: SandboxState,
  workspaceRoot: string,
  baselineCwd: string,
  baselineEnv?: Record<string, string>,
): SandboxState {
  const files: Record<string, FileEntry> = {};
  for (const [rawPath, entry] of Object.entries(studentState.files)) {
    if (!isWithinWorkspace(rawPath, workspaceRoot, false)) continue;
    files[normalizePath(rawPath)] = entry;
  }
  const dirs = studentState.dirs
    ? studentState.dirs.filter((d) => isWithinWorkspace(d, workspaceRoot, true)).map(normalizePath)
    : undefined;
  return {
    cwd: normalizePath(baselineCwd),
    env: sanitizeEnv(baselineEnv),
    files,
    ...(dirs !== undefined ? { dirs } : {}),
  };
}

function validateBaselineInitialState(actual: SandboxState, expected: SandboxState): string[] {
  const errors: string[] = [];
  if (normalizePath(actual.cwd) !== normalizePath(expected.cwd)) {
    errors.push(
      `initialState.cwd mismatch: expected "${normalizePath(expected.cwd)}", got "${normalizePath(actual.cwd)}".`,
    );
  }
  const expectedFiles = new Map<string, FileEntry>();
  for (const [p, entry] of Object.entries(expected.files)) {
    expectedFiles.set(normalizePath(p), entry);
  }
  const actualFiles = new Map<string, FileEntry>();
  for (const [p, entry] of Object.entries(actual.files)) {
    actualFiles.set(normalizePath(p), entry);
  }
  if (expectedFiles.size !== actualFiles.size) {
    errors.push(
      `initialState.files count mismatch: expected ${expectedFiles.size}, got ${actualFiles.size}.`,
    );
  }
  for (const [path, expEntry] of expectedFiles.entries()) {
    const actEntry = actualFiles.get(path);
    if (actEntry === undefined) {
      errors.push(`initialState.files missing baseline file "${path}".`);
    } else if (!fileEntriesEqual(expEntry, actEntry)) {
      errors.push(`initialState.files["${path}"] does not match baseline content.`);
    }
  }
  for (const path of actualFiles.keys()) {
    if (!expectedFiles.has(path)) {
      errors.push(`initialState.files contains unexpected file "${path}".`);
    }
  }
  if (expected.dirs !== undefined) {
    const expDirs = [...new Set(expected.dirs.map(normalizePath))].sort();
    const actDirs = [...new Set((actual.dirs ?? []).map(normalizePath))].sort();
    if (expDirs.length !== actDirs.length || expDirs.some((d, i) => d !== actDirs[i])) {
      errors.push("initialState.dirs does not match baseline directories.");
    }
  }
  return errors;
}

function summarizeChanges(
  initial: Record<string, unknown>,
  diff: ReturnType<typeof diffFiles>,
): { added: string[]; modified: string[]; deleted: string[] } {
  const added: string[] = [];
  const modified: string[] = [];
  for (const path of Object.keys(diff.set).sort()) {
    if (path in initial) modified.push(path);
    else added.push(path);
  }
  return { added, modified, deleted: [...diff.delete].sort() };
}

export async function gradeSubmission(
  rawCast: unknown,
  options: GradeOptions = {},
): Promise<GradeReport> {
  const source = options.sourceName ?? "submission.fcast";
  const checked = validateCast(rawCast);
  if (!checked.ok) {
    return {
      source,
      valid: false,
      errors: checked.errors,
      passed: false,
      exitCode: 1,
      verifierOutput: "",
      title: "",
      stepCount: 0,
      durationSec: 0,
      usedFullScreenEditor: false,
      changedFiles: { added: [], modified: [], deleted: [] },
    };
  }

  const cast = checked.cast;
  const durationSec = cast.events.length > 0 ? cast.events[cast.events.length - 1][0] : 0;
  const usedFullScreenEditor = cast.events.some(
    ([, type, data]) => type === "o" && data.includes("\x1b[?1049h"),
  );
  const finalResult = reconstructStateAt(cast, Number.POSITIVE_INFINITY);
  const diff = diffFiles(cast.initialState.files, finalResult.state.files);
  const changedFiles = summarizeChanges(cast.initialState.files, diff);

  if (options.baselineInitialState) {
    const baselineErrors = validateBaselineInitialState(
      cast.initialState,
      options.baselineInitialState,
    );
    if (baselineErrors.length > 0) {
      return {
        source,
        valid: false,
        errors: baselineErrors,
        passed: false,
        exitCode: 1,
        verifierOutput: "",
        title: cast.meta.title,
        stepCount: cast.checkpoints.length,
        durationSec,
        usedFullScreenEditor,
        changedFiles,
        branchOrigin: cast.meta.branch,
      };
    }
  }

  const workspaceRoot = normalizePath(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const baselineCwd = normalizePath(options.baselineCwd ?? workspaceRoot);
  const sanitizedState = sanitizeStateForVerification(
    finalResult.state,
    workspaceRoot,
    baselineCwd,
    options.baselineEnv,
  );

  // Explicit options.verify always takes precedence over embedded challenge checks/verify
  const embeddedChecks = !options.verify ? cast.meta.challenge?.checks : undefined;
  const verifyCommand = options.verify ?? cast.meta.challenge?.verify;
  if ((!embeddedChecks || embeddedChecks.length === 0) && !verifyCommand?.trim()) {
    return {
      source,
      valid: true,
      errors: ["No verification command supplied (neither --verify nor meta.challenge.verify)."],
      passed: false,
      exitCode: 1,
      verifierOutput: "",
      title: cast.meta.title,
      stepCount: cast.checkpoints.length,
      durationSec,
      usedFullScreenEditor,
      changedFiles,
      branchOrigin: cast.meta.branch,
    };
  }

  const adapter = options.adapter ?? new BashkitWasmAdapter();
  await adapter.init();

  if (embeddedChecks && embeddedChecks.length > 0) {
    const checks: ChallengeCheckResult[] = [];
    for (const item of embeddedChecks) {
      const session = await adapter.createSession(sanitizedState);
      try {
        const res = await session.execute(item.command);
        checks.push({
          label: item.label,
          passed: res.exitCode === 0,
          output: (res.stdout || res.stderr || "").trim(),
          exitCode: res.exitCode,
        });
      } finally {
        session.dispose();
      }
    }
    const passedCount = checks.filter((c) => c.passed).length;
    const passed = passedCount === checks.length;
    return {
      source,
      valid: true,
      errors: [],
      passed,
      exitCode: passed ? 0 : 1,
      verifierOutput: `${passedCount}/${checks.length} checks passed`,
      checks,
      title: cast.meta.title,
      stepCount: cast.checkpoints.length,
      durationSec,
      usedFullScreenEditor,
      changedFiles,
      branchOrigin: cast.meta.branch,
    };
  }

  const session = await adapter.createSession(sanitizedState);
  try {
    const res = await session.execute(verifyCommand!);
    const output = (res.stdout || res.stderr || "").trim();
    return {
      source,
      valid: true,
      errors: [],
      passed: res.exitCode === 0,
      exitCode: res.exitCode,
      verifierOutput: output,
      title: cast.meta.title,
      stepCount: cast.checkpoints.length,
      durationSec,
      usedFullScreenEditor,
      changedFiles,
      branchOrigin: cast.meta.branch,
    };
  } finally {
    session.dispose();
  }
}

export function formatGradeMarkdownTable(reports: GradeReport[]): string {
  const header = [
    "| Submission | Status | Steps | Duration | Editor | Changed Files | Notes |",
    "| --- | --- | ---: | ---: | --- | --- | --- |",
  ];
  const rows = reports.map((r) => {
    const status = !r.valid ? "INVALID" : r.passed ? "PASS" : "FAIL";
    const dur = `${r.durationSec.toFixed(1)}s`;
    const editor = r.usedFullScreenEditor ? "alt-screen (vi/less)" : "shell";
    const changes = `+${r.changedFiles.added.length} ~${r.changedFiles.modified.length} -${r.changedFiles.deleted.length}`;
    const rawNote = !r.valid
      ? r.errors[0]
      : r.verifierOutput || (r.passed ? "ok" : `exit ${r.exitCode}`);
    const note = (rawNote ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").slice(0, 80);
    return `| \`${r.source}\` | **${status}** | ${r.stepCount} | ${dur} | ${editor} | ${changes} | ${note} |`;
  });
  return [...header, ...rows].join("\n");
}
