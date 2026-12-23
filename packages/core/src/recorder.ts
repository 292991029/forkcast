import type { SandboxAdapter } from "./adapter.js";
import type { CastChallenge, CastEvent, Checkpoint, ForkCastFile, SandboxState } from "./schema.js";
import { diffDirs, diffFiles, normalizePath } from "./state.js";

export interface RecorderOptions {
  title: string;
  description?: string;
  cols?: number;
  rows?: number;
  author?: string;
  prompt?: string;
  adapterId?: string;
  challenge?: CastChallenge;
  suggestions?: string[];
  now?: () => number;
}

const DEFAULT_PROMPT = "user@forkcast:{cwd}$ ";

export function formatPrompt(template: string, cwd: string): string {
  return template.replace("{cwd}", cwd);
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

function cloneState(state: SandboxState): SandboxState {
  const base: SandboxState = {
    cwd: normalizePath(state.cwd),
    env: { ...state.env },
    files: structuredClone(state.files),
  };
  if (state.dirs !== undefined) {
    base.dirs = [...state.dirs].map(normalizePath).sort();
  }
  return base;
}

export class CastRecorder {
  private readonly initialState: SandboxState;
  private lastState: SandboxState;
  private readonly options: RecorderOptions;
  private readonly nowFn: () => number;
  private readonly startedAtSec: number;
  private lastEventSec = 0;
  private readonly events: CastEvent[] = [];
  private readonly checkpoints: Checkpoint[] = [];

  constructor(initialState: SandboxState, options: RecorderOptions) {
    this.initialState = cloneState(initialState);
    this.lastState = cloneState(initialState);
    this.options = options;
    this.nowFn = options.now ?? (() => Date.now() / 1000);
    this.startedAtSec = this.nowFn();
  }

  private nextTimestamp(): number {
    const raw = Math.max(0, this.nowFn() - this.startedAtSec);
    const rounded = Math.round(raw * 1000) / 1000;
    const monotonic = Math.max(this.lastEventSec, rounded);
    this.lastEventSec = monotonic;
    return monotonic;
  }

  recordOutput(chunk: string): void {
    if (!chunk) return;
    this.events.push([this.nextTimestamp(), "o", chunk]);
  }

  recordCommandStart(promptText: string, command: string): void {
    if (promptText) {
      this.recordOutput(promptText);
    }
    this.recordOutput(`${command}\r\n`);
  }

  recordCommandComplete(
    command: string,
    exitCode: number,
    nextState: SandboxState,
    label?: string,
    caption?: string,
  ): Checkpoint {
    const timeSec = this.nextTimestamp();
    const clonedNext = cloneState(nextState);
    const fsDiff = diffFiles(this.lastState.files, clonedNext.files);
    if (this.lastState.dirs !== undefined || clonedNext.dirs !== undefined) {
      const dd = diffDirs(this.lastState.dirs ?? [], clonedNext.dirs ?? []);
      if (dd.add.length > 0 || dd.delete.length > 0) {
        fsDiff.dirs = dd;
      }
    }
    const id = `cp-${this.checkpoints.length + 1}`;
    const checkpoint: Checkpoint = {
      id,
      timeSec,
      command,
      exitCode,
      cwd: clonedNext.cwd,
      env: { ...clonedNext.env },
      fsDiff,
      ...(label !== undefined ? { label } : {}),
      ...(caption !== undefined ? { caption } : {}),
    };
    this.checkpoints.push(checkpoint);
    this.events.push([timeSec, "c", id]);
    this.lastState = clonedNext;
    return checkpoint;
  }

  /** Extend an existing live view with just the new immutable timeline entries. */
  appendTimeline(view: ForkCastFile): void {
    for (let i = view.checkpoints.length; i < this.checkpoints.length; i++) {
      view.checkpoints.push(this.checkpoints[i]);
    }
    for (let i = view.events.length; i < this.events.length; i++) {
      view.events.push(this.events[i]);
    }
  }

  finalize(): ForkCastFile {
    return {
      version: 1,
      meta: {
        title: this.options.title,
        ...(this.options.description !== undefined
          ? { description: this.options.description }
          : {}),
        cols: this.options.cols ?? 80,
        rows: this.options.rows ?? 24,
        adapter: this.options.adapterId ?? "bashkit-wasm",
        createdAt: new Date().toISOString(),
        ...(this.options.author !== undefined ? { author: this.options.author } : {}),
        prompt: this.options.prompt ?? DEFAULT_PROMPT,
        ...(this.options.challenge !== undefined
          ? { challenge: { ...this.options.challenge } }
          : {}),
        ...(this.options.suggestions !== undefined && this.options.suggestions.length > 0
          ? { suggestions: [...this.options.suggestions] }
          : {}),
      },
      initialState: cloneState(this.initialState),
      checkpoints: this.checkpoints.map((cp) => ({
        ...cp,
        env: { ...cp.env },
        fsDiff: {
          set: structuredClone(cp.fsDiff.set),
          delete: [...cp.fsDiff.delete],
          ...(cp.fsDiff.dirs
            ? { dirs: { add: [...cp.fsDiff.dirs.add], delete: [...cp.fsDiff.dirs.delete] } }
            : {}),
        },
      })),
      events: this.events.map(([t, type, data]) => [t, type, data] as CastEvent),
    };
  }
}

export interface ScriptStep {
  command: string;
  label?: string;
  caption?: string;
  expectExitCode?: number;
  pauseBeforeSec?: number;
  pauseAfterSec?: number;
  typingCps?: number;
}

export interface ScriptSpec {
  title: string;
  description?: string;
  cols?: number;
  rows?: number;
  author?: string;
  prompt?: string;
  challenge?: CastChallenge;
  suggestions?: string[];
  initialState: SandboxState;
  steps: ScriptStep[];
}

const DEFAULT_TYPING_CPS = 28;
const DEFAULT_PAUSE_BEFORE_SEC = 0.45;
const DEFAULT_PAUSE_AFTER_SEC = 0.7;

export async function compileScriptToCast(
  spec: ScriptSpec,
  adapter: SandboxAdapter,
): Promise<ForkCastFile> {
  await adapter.init();
  const session = await adapter.createSession(spec.initialState);
  let virtualTime = 0;
  const promptTemplate = spec.prompt ?? DEFAULT_PROMPT;

  const recorder = new CastRecorder(spec.initialState, {
    title: spec.title,
    description: spec.description,
    cols: spec.cols ?? 84,
    rows: spec.rows ?? 24,
    author: spec.author,
    prompt: promptTemplate,
    adapterId: adapter.id,
    challenge: spec.challenge,
    suggestions: spec.suggestions,
    now: () => virtualTime,
  });

  try {
    let cwd = normalizePath(spec.initialState.cwd || "/workspace");
    recorder.recordOutput(`\x1b[36m${formatPrompt(promptTemplate, cwd)}\x1b[0m`);

    for (let i = 0; i < spec.steps.length; i++) {
      const step = spec.steps[i];
      const pauseBefore = step.pauseBeforeSec ?? DEFAULT_PAUSE_BEFORE_SEC;
      const pauseAfter = step.pauseAfterSec ?? DEFAULT_PAUSE_AFTER_SEC;
      const cps = step.typingCps ?? DEFAULT_TYPING_CPS;

      virtualTime += pauseBefore;

      // Simulate natural character-by-character typing
      const charDelta = 1 / Math.max(5, cps);
      for (let c = 0; c < step.command.length; c++) {
        virtualTime += charDelta;
        const ch = step.command[c];
        recorder.recordOutput(ch === "\n" ? "\r\n" : ch);
      }

      virtualTime += 0.14;
      recorder.recordOutput("\r\n");

      const execRes = await session.execute(step.command);
      if (execRes.stdout) {
        virtualTime += 0.08;
        recorder.recordOutput(normalizeNewlines(execRes.stdout));
      }
      if (execRes.stderr) {
        virtualTime += 0.05;
        recorder.recordOutput(`\x1b[31m${normalizeNewlines(execRes.stderr)}\x1b[0m`);
      }

      const nextState = await session.getState();
      cwd = nextState.cwd;
      recorder.recordCommandComplete(
        step.command,
        execRes.exitCode,
        nextState,
        step.label,
        step.caption,
      );

      if (i < spec.steps.length - 1 || pauseAfter > 0) {
        recorder.recordOutput(`\x1b[36m${formatPrompt(promptTemplate, cwd)}\x1b[0m`);
        virtualTime += pauseAfter;
      }
    }

    return recorder.finalize();
  } finally {
    session.dispose();
  }
}
