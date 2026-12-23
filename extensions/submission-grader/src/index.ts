import {
  BashkitWasmAdapter,
  type BranchOrigin,
  diffFiles,
  reconstructStateAt,
  type SandboxAdapter,
  validateCast,
} from "@forkcast/core";

export interface GradeOptions {
  /** Authoritative verification command. Overrides `cast.meta.challenge.verify` to prevent tampering. */
  verify?: string;
  /** Optional custom adapter (defaults to BashkitWasmAdapter). */
  adapter?: SandboxAdapter;
  /** Label identifying the submission (e.g. filename). */
  sourceName?: string;
}

export interface GradeReport {
  source: string;
  valid: boolean;
  errors: string[];
  passed: boolean;
  exitCode: number;
  verifierOutput: string;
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
  const finalResult = reconstructStateAt(cast, Number.POSITIVE_INFINITY);
  const diff = diffFiles(cast.initialState.files, finalResult.state.files);
  const changedFiles = summarizeChanges(cast.initialState.files, diff);
  const durationSec = cast.events.length > 0 ? cast.events[cast.events.length - 1][0] : 0;
  const usedFullScreenEditor = cast.events.some(
    ([, type, data]) => type === "o" && data.includes("\x1b[?1049h"),
  );

  // Explicit options.verify always takes precedence over embedded challenge.verify
  const verifyCommand = options.verify ?? cast.meta.challenge?.verify;
  if (!verifyCommand || verifyCommand.trim().length === 0) {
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
  const session = await adapter.createSession(finalResult.state);
  try {
    const res = await session.execute(verifyCommand);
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
