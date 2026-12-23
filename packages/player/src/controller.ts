import {
  type CastChallenge,
  CastClock,
  type ChallengeCheckResult,
  type Checkpoint,
  type FileEntry,
  type ForkCastFile,
  fileEntriesEqual,
  findCheckpointAt,
  formatPrompt,
  formatSandboxError,
  normalizeNewlines,
  type PtySession,
  reconstructStateAt,
  type SandboxAdapter,
  type SandboxSession,
  type SandboxState,
  type VerifyResult,
  type WorkspaceCapture,
} from "@forkcast/core";
import { LineEditor } from "./line-editor.js";

export type PlayerMode = "IDLE" | "PLAYING" | "PAUSED" | "LOADING_SANDBOX" | "LIVE_TAKEOVER";

export type FileChangeKind = "unchanged" | "added" | "modified" | "deleted";

export interface WorkspaceFileItem {
  path: string;
  entry: FileEntry | null;
  prevEntry?: FileEntry | null;
  status: FileChangeKind;
}

export type ChallengeStatus = "idle" | "checking" | "passed" | "failed";

export interface LoadOptions {
  posterTimeSec?: number | "auto" | null;
  startAtSec?: number | null;
  autoTakeOver?: boolean;
}

export interface PlayerSnapshot {
  mode: PlayerMode;
  currentTime: number;
  duration: number;
  speed: number;
  loadingMessage: string | null;
  errorMessage: string | null;
  activeCheckpoint: Checkpoint | null;
  activeCheckpointIndex: number;
  activeCaption: string | null;
  cwd: string;
  isPtyMode: boolean;
  isWorkerFallback: boolean;
  hasPoster: boolean;
  fileCount: number;
  challenge: CastChallenge | null;
  challengeStatus: ChallengeStatus;
  challengeMessage: string | null;
  challengeChecks: ChallengeCheckResult[];
  suggestions: string[];
}

export interface TerminalSink {
  write(data: string): void;
  reset(): void;
  clear(): void;
  focus(): void;
}

/** Opt-in hooks for Studio. Regular embeds never store a reader's terminal. */
export interface TakeoverCapture {
  start(parent: ForkCastFile, at: number, prompt: string): void;
  output(chunk: string, alternateScreen: boolean): void;
  checkpoint(snapshot: WorkspaceCapture): void;
  review?(passed: boolean): void;
  error(message: string): void;
  canLeave(pending: boolean): boolean;
  end(): void;
}

function formatTimeShort(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export class PlayerController {
  private readonly sink: TerminalSink;
  private readonly adapter: SandboxAdapter;
  private readonly onStateChange: (snapshot: PlayerSnapshot) => void;
  private readonly editor: LineEditor;

  private cast: ForkCastFile | null = null;
  private clock: CastClock | null = null;
  private session: SandboxSession | null = null;
  private ptySession: PtySession | null = null;
  private mode: PlayerMode = "IDLE";
  private pausedAtSec = 0;
  private loadingMessage: string | null = null;
  private errorMessage: string | null = null;
  private activeCheckpoint: Checkpoint | null = null;
  private activeCheckpointIndex = -1;
  private currentCwd = "/workspace";
  private speed = 1;
  private takeOverEpoch = 0;
  private posterRendered = false;
  private ptySendQueue: Promise<void> = Promise.resolve();
  private pendingInputs = 0;
  private liveBaseFiles: Record<string, FileEntry> = {};
  private liveFileCount = 0;
  private cachedFileCountCast: ForkCastFile | null = null;
  private cachedFileCountIndex = Number.NaN;
  private cachedFileCount = 0;
  private challengeStatus: ChallengeStatus = "idle";
  private challengeMessage: string | null = null;
  private challengeChecks: ChallengeCheckResult[] = [];

  constructor(
    sink: TerminalSink,
    adapter: SandboxAdapter,
    onStateChange: (snapshot: PlayerSnapshot) => void,
    private readonly capture?: TakeoverCapture,
  ) {
    this.sink = sink;
    this.adapter = adapter;
    this.onStateChange = onStateChange;
    this.editor = new LineEditor({
      write: (d) => this.sink.write(d),
      onSubmit: (line) => this.handleLiveCommand(line),
      onClear: () => this.sink.clear(),
      onComplete: (prefix) => this.handleComplete(prefix),
    });
  }

  private getReplayFileCount(cast: ForkCastFile, cpIndex: number): number {
    if (this.cachedFileCountCast === cast && this.cachedFileCountIndex === cpIndex) {
      return this.cachedFileCount;
    }
    const count =
      cpIndex >= 0
        ? Object.keys(reconstructStateAt(cast, cast.checkpoints[cpIndex].timeSec).state.files)
            .length
        : Object.keys(cast.initialState.files).length;
    this.cachedFileCountCast = cast;
    this.cachedFileCountIndex = cpIndex;
    this.cachedFileCount = count;
    return count;
  }

  get state(): PlayerSnapshot {
    const currentTime = this.clock ? this.clock.currentTime : 0;
    const isLive = this.mode === "LIVE_TAKEOVER";
    const replayCp = this.cast && !isLive ? findCheckpointAt(this.cast, currentTime) : null;
    const replayCpIndex = replayCp?.index ?? -1;
    const fileCount = isLive
      ? this.liveFileCount
      : this.cast
        ? this.getReplayFileCount(this.cast, replayCpIndex)
        : 0;
    return {
      mode: this.mode,
      currentTime,
      duration: this.clock ? this.clock.duration : 0,
      speed: this.speed,
      loadingMessage: this.loadingMessage,
      errorMessage: this.errorMessage,
      activeCheckpoint: isLive ? this.activeCheckpoint : (replayCp?.checkpoint ?? null),
      activeCheckpointIndex: isLive ? this.activeCheckpointIndex : replayCpIndex,
      activeCaption: !isLive ? (replayCp?.checkpoint?.caption ?? null) : null,
      cwd: this.currentCwd,
      isPtyMode: this.ptySession !== null,
      isWorkerFallback: Boolean(this.adapter.isUsingFallback?.()),
      hasPoster: this.posterRendered && this.mode === "IDLE",
      fileCount,
      challenge: this.cast?.meta.challenge ?? null,
      challengeStatus: this.challengeStatus,
      challengeMessage: this.challengeMessage,
      challengeChecks: this.challengeChecks,
      suggestions: this.cast?.meta.suggestions ?? [],
    };
  }

  load(cast: ForkCastFile, options: LoadOptions = {}): void {
    this.takeOverEpoch += 1;
    this.disposeSession();
    this.clock?.dispose();
    this.cast = cast;
    this.errorMessage = null;
    this.loadingMessage = null;
    this.pausedAtSec = 0;
    this.activeCheckpoint = null;
    this.activeCheckpointIndex = -1;
    this.currentCwd = cast.initialState.cwd;
    this.posterRendered = false;
    this.liveBaseFiles = {};
    this.liveFileCount = Object.keys(cast.initialState.files).length;
    this.cachedFileCountCast = null;
    this.cachedFileCountIndex = Number.NaN;
    this.cachedFileCount = 0;
    this.challengeStatus = "idle";
    this.challengeMessage = null;
    this.challengeChecks = [];
    this.mode = "IDLE";

    this.sink.reset();
    this.clock = new CastClock(cast, {
      onOutput: (chunk) => this.sink.write(chunk),
      onCheckpoint: () => {
        // state updated via onTimeUpdate / reconstructStateAt
      },
      onTimeUpdate: (t) => {
        if (this.mode === "LIVE_TAKEOVER" || this.posterRendered) return;
        this.pausedAtSec = t;
        this.emit();
      },
      onComplete: () => {
        if (this.mode === "PLAYING") {
          this.mode = "PAUSED";
          this.pausedAtSec = this.clock?.duration ?? this.pausedAtSec;
          this.emit();
        }
      },
      onResetScreen: () => this.sink.reset(),
    });
    this.clock.setSpeed(this.speed);

    if (
      options.startAtSec !== undefined &&
      options.startAtSec !== null &&
      Number.isFinite(options.startAtSec)
    ) {
      const target = Math.max(0, Math.min(this.clock.duration, options.startAtSec));
      this.clock.replayTo(target);
      this.pausedAtSec = target;
      this.mode = target > 0 ? "PAUSED" : "IDLE";
    } else {
      const posterOpt = options.posterTimeSec;
      if (posterOpt !== undefined && posterOpt !== null) {
        const target =
          posterOpt === "auto"
            ? (cast.checkpoints[0]?.timeSec ?? Math.min(this.clock.duration, 2))
            : Math.max(0, Math.min(this.clock.duration, posterOpt));
        if (target > 0) {
          this.posterRendered = true;
          this.clock.replayTo(target);
          this.pausedAtSec = target;
        }
      }
    }

    this.emit();

    if (options.autoTakeOver) {
      void this.takeOver();
    }
  }

  play(): void {
    if (!this.clock || !this.cast) return;
    if (this.mode === "LIVE_TAKEOVER" || this.mode === "LOADING_SANDBOX") return;
    this.errorMessage = null;
    if (this.posterRendered) {
      this.posterRendered = false;
      this.pausedAtSec = 0;
      this.clock.replayTo(0);
    }
    this.mode = "PLAYING";
    this.clock.play();
    this.emit();
  }

  pause(): void {
    if (!this.clock) return;
    if (this.mode !== "PLAYING") return;
    this.clock.pause();
    this.pausedAtSec = this.clock.currentTime;
    this.mode = "PAUSED";
    this.emit();
  }

  seek(timeSec: number): void {
    if (!this.clock || !this.cast) return;
    if (this.mode === "LIVE_TAKEOVER") {
      this.returnToCast();
      if (this.mode === "LIVE_TAKEOVER") return;
    } else if (this.mode === "LOADING_SANDBOX") {
      this.takeOverEpoch += 1;
      this.loadingMessage = null;
      this.mode = "PAUSED";
    }
    this.posterRendered = false;
    this.errorMessage = null;
    this.clock.seek(timeSec);
    this.pausedAtSec = this.clock.currentTime;
    if (!this.clock.isPlaying) {
      this.mode = this.pausedAtSec === 0 ? "IDLE" : "PAUSED";
    }
    this.emit();
  }

  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) return;
    this.speed = speed;
    this.clock?.setSpeed(speed);
    this.emit();
  }

  resize(cols: number, rows: number): void {
    this.ptySession?.resize(cols, rows);
  }

  async takeOver(overrideState?: SandboxState): Promise<void> {
    if (!this.cast || !this.clock) return;
    if (this.mode === "LOADING_SANDBOX" || this.mode === "LIVE_TAKEOVER") return;

    const epoch = ++this.takeOverEpoch;
    const cast = this.cast;

    if (this.mode === "PLAYING") {
      this.clock.pause();
    }
    this.posterRendered = false;
    this.pausedAtSec = this.clock.currentTime;
    this.mode = "LOADING_SANDBOX";
    this.errorMessage = null;
    this.loadingMessage = "Loading WASM sandbox…";
    this.emit();

    try {
      await this.adapter.init((status) => {
        if (epoch !== this.takeOverEpoch) return;
        this.loadingMessage = status;
        this.emit();
      });
      if (epoch !== this.takeOverEpoch) return;

      const reconstructed = reconstructStateAt(cast, this.pausedAtSec);
      const targetState = overrideState ?? reconstructed.state;
      const usePty = typeof this.adapter.createPtySession === "function";

      let newPty: PtySession | null = null;
      let newSession: SandboxSession | null = null;
      let bootOutput = "";

      if (usePty) {
        newPty = await this.adapter.createPtySession!(targetState, {
          cols: cast.meta.cols,
          rows: cast.meta.rows,
        });
        if (epoch !== this.takeOverEpoch) {
          newPty.dispose();
          return;
        }
        try {
          const initial = await newPty.send("");
          if (epoch !== this.takeOverEpoch) {
            newPty.dispose();
            return;
          }
          bootOutput = initial.output;
        } catch (err) {
          newPty.dispose();
          throw err;
        }
        this.ptySession = newPty;
        this.session = null;
      } else {
        newSession = await this.adapter.createSession(targetState);
        if (epoch !== this.takeOverEpoch) {
          newSession.dispose();
          return;
        }
        this.session = newSession;
        this.ptySession = null;
      }

      this.activeCheckpoint = reconstructed.checkpoint;
      this.activeCheckpointIndex = reconstructed.checkpointIndex;
      this.currentCwd = targetState.cwd;
      this.liveBaseFiles = structuredClone(targetState.files);
      this.liveFileCount = Object.keys(this.liveBaseFiles).length;
      this.challengeStatus = "idle";
      this.challengeMessage = null;
      this.challengeChecks = [];
      this.editor.setHistory(reconstructed.historyCommands);
      this.updateEditorPrompt();

      const label = overrideState
        ? `restored live session (${formatTimeShort(this.pausedAtSec)})`
        : reconstructed.checkpoint
          ? `forked at ${formatTimeShort(this.pausedAtSec)} (${reconstructed.checkpoint.command || reconstructed.checkpoint.id})`
          : `forked at initial state (${formatTimeShort(this.pausedAtSec)})`;
      const modeTag = this.ptySession ? "Live WASM PTY" : "Live WASM Sandbox";
      this.sink.write(
        `\r\n\x1b[36m── ${modeTag} · ${label} ──\x1b[0m\r\n` +
          `\x1b[2mOffline POSIX sandbox (bash, jq, awk, sed, grep, vi, less) · type 'exit' or click Return to Cast\x1b[0m\r\n`,
      );
      if (this.ptySession) {
        if (bootOutput) this.sink.write(bootOutput);
        this.capture?.start(cast, this.pausedAtSec, bootOutput);
      } else {
        this.editor.showPrompt();
      }
      this.mode = "LIVE_TAKEOVER";
      this.loadingMessage = null;
      this.sink.focus();
      this.emit();
    } catch (err) {
      if (epoch !== this.takeOverEpoch) return;
      this.mode = "PAUSED";
      this.loadingMessage = null;
      this.errorMessage = formatSandboxError(err);
      this.emit();
    }
  }

  async runInTakeOver(command: string): Promise<void> {
    if (!this.cast || !this.clock) return;
    if (this.mode !== "LIVE_TAKEOVER") {
      await this.takeOver();
    }
    if (this.mode !== "LIVE_TAKEOVER") return;
    const trimmed = command.endsWith("\r") || command.endsWith("\n") ? command : `${command}\r`;
    await this.handleTerminalInput(trimmed);
  }

  async prefillInTakeOver(command: string): Promise<void> {
    if (!this.cast || !this.clock) return;
    if (this.mode !== "LIVE_TAKEOVER") {
      await this.takeOver();
    }
    if (this.mode !== "LIVE_TAKEOVER") return;
    await this.handleTerminalInput(command);
    this.sink.focus();
  }

  async exportLiveState(): Promise<SandboxState | null> {
    if (this.mode !== "LIVE_TAKEOVER") return null;
    if (this.ptySession?.readWorkspace) {
      const snap = await this.ptySession.readWorkspace();
      return {
        cwd: this.currentCwd,
        env: { ...(this.cast?.initialState.env ?? {}) },
        files: structuredClone(snap.files),
        dirs: [...snap.dirs],
      };
    }
    if (this.ptySession?.readFiles) {
      const files = await this.ptySession.readFiles();
      return {
        cwd: this.currentCwd,
        env: { ...(this.cast?.initialState.env ?? {}) },
        files: structuredClone(files),
      };
    }
    if (this.session) {
      return await this.session.getState();
    }
    return null;
  }

  async resetFrame(): Promise<void> {
    if (!this.cast || this.mode !== "LIVE_TAKEOVER") return;
    if (!this.canLeaveTakeover()) return;
    const epoch = ++this.takeOverEpoch;
    const cast = this.cast;
    const wasAltScreen = this.ptySession?.isAlternateScreen() ?? false;
    this.disposeSession();
    const reconstructed = reconstructStateAt(cast, this.pausedAtSec);
    try {
      if (typeof this.adapter.createPtySession === "function") {
        const pty = await this.adapter.createPtySession(reconstructed.state, {
          cols: cast.meta.cols,
          rows: cast.meta.rows,
        });
        if (epoch !== this.takeOverEpoch) {
          pty.dispose();
          return;
        }
        this.ptySession = pty;
      } else {
        const session = await this.adapter.createSession(reconstructed.state);
        if (epoch !== this.takeOverEpoch) {
          session.dispose();
          return;
        }
        this.session = session;
      }
      this.activeCheckpoint = reconstructed.checkpoint;
      this.activeCheckpointIndex = reconstructed.checkpointIndex;
      this.currentCwd = reconstructed.state.cwd;
      this.liveBaseFiles = structuredClone(reconstructed.state.files);
      this.liveFileCount = Object.keys(this.liveBaseFiles).length;
      this.challengeStatus = "idle";
      this.challengeMessage = null;
      this.challengeChecks = [];
      this.editor.setHistory(reconstructed.historyCommands);
      this.updateEditorPrompt();
      if (wasAltScreen) {
        this.sink.write("\x1b[?1049l\x1b[0m");
      }
      this.sink.write(
        `\r\n\x1b[33m── Reset to checkpoint state (${formatTimeShort(this.pausedAtSec)}) ──\x1b[0m\r\n`,
      );
      if (this.ptySession) {
        const initial = await this.ptySession.send("");
        if (epoch !== this.takeOverEpoch) return;
        if (initial.output) this.sink.write(initial.output);
        this.capture?.start(cast, this.pausedAtSec, initial.output);
      } else {
        this.editor.showPrompt();
      }
      this.sink.focus();
      this.emit();
    } catch (err) {
      if (epoch !== this.takeOverEpoch) return;
      this.errorMessage = err instanceof Error ? err.message : "Failed to reset sandbox frame.";
      this.emit();
    }
  }

  canLeaveTakeover(): boolean {
    return this.capture?.canLeave(this.pendingInputs !== 0) ?? true;
  }

  returnToCast(): void {
    if (!this.clock || !this.cast) return;
    if (this.mode !== "LIVE_TAKEOVER" && this.mode !== "LOADING_SANDBOX") return;
    if (!this.canLeaveTakeover()) return;

    this.takeOverEpoch += 1;
    const wasAltScreen = this.ptySession?.isAlternateScreen() ?? false;
    this.disposeSession();
    this.loadingMessage = null;
    this.activeCheckpoint = null;
    this.activeCheckpointIndex = -1;
    this.challengeStatus = "idle";
    this.challengeMessage = null;
    this.challengeChecks = [];
    this.mode = "PAUSED";
    if (wasAltScreen) {
      this.sink.write("\x1b[?1049l\x1b[0m");
    }
    this.clock.replayTo(this.pausedAtSec);
    this.emit();
  }

  async getWorkspaceFiles(): Promise<WorkspaceFileItem[]> {
    if (!this.cast) return [];
    let currentFiles: Record<string, FileEntry>;
    let baseFiles: Record<string, FileEntry>;

    if (this.mode === "LIVE_TAKEOVER") {
      baseFiles = this.liveBaseFiles;
      if (this.ptySession?.readFiles) {
        currentFiles = await this.ptySession.readFiles();
      } else if (this.session) {
        const st = await this.session.getState();
        currentFiles = st.files;
      } else {
        currentFiles = { ...baseFiles };
      }
      this.liveFileCount = Object.keys(currentFiles).length;
    } else {
      const t = this.clock ? this.clock.currentTime : 0;
      const cur = reconstructStateAt(this.cast, t);
      currentFiles = cur.state.files;
      if (cur.checkpointIndex > 0) {
        const prevCp = this.cast.checkpoints[cur.checkpointIndex - 1];
        baseFiles = reconstructStateAt(this.cast, prevCp.timeSec).state.files;
      } else if (cur.checkpointIndex === 0) {
        baseFiles = this.cast.initialState.files;
      } else {
        baseFiles = cur.state.files;
      }
    }

    const allPaths = Array.from(
      new Set([...Object.keys(baseFiles), ...Object.keys(currentFiles)]),
    ).sort();

    return allPaths.map((path) => {
      const prev = baseFiles[path];
      const next = currentFiles[path];
      if (prev === undefined && next !== undefined) {
        return { path, entry: next, prevEntry: null, status: "added" as const };
      }
      if (prev !== undefined && next === undefined) {
        return { path, entry: null, prevEntry: prev, status: "deleted" as const };
      }
      if (prev !== undefined && next !== undefined && !fileEntriesEqual(prev, next)) {
        return { path, entry: next, prevEntry: prev, status: "modified" as const };
      }
      return { path, entry: next ?? null, prevEntry: prev ?? null, status: "unchanged" as const };
    });
  }

  async checkChallenge(): Promise<VerifyResult | null> {
    const challenge = this.cast?.meta.challenge;
    if (!challenge) return null;
    if (this.mode !== "LIVE_TAKEOVER") {
      await this.takeOver();
      if ((this.mode as PlayerMode) !== "LIVE_TAKEOVER") return null;
    }

    const epoch = this.takeOverEpoch;
    await this.ptySendQueue;
    if (this.takeOverEpoch !== epoch) return null;
    this.challengeStatus = "checking";
    this.challengeMessage = "Checking solution…";
    this.challengeChecks = [];
    this.emit();

    const runOne = async (cmd: string): Promise<VerifyResult> => {
      if (this.ptySession?.verifyCommand) {
        return await this.ptySession.verifyCommand(cmd);
      }
      if (this.session) {
        const res = await this.session.execute(cmd);
        return {
          passed: res.exitCode === 0,
          output: (res.stdout || res.stderr || "").trim(),
          exitCode: res.exitCode,
        };
      }
      return { passed: false, output: "No active sandbox session.", exitCode: 1 };
    };

    let result: VerifyResult;
    try {
      if (challenge.checks && challenge.checks.length > 0) {
        const checks: ChallengeCheckResult[] = [];
        for (const item of challenge.checks) {
          const single = await runOne(item.command);
          checks.push({
            label: item.label,
            passed: single.passed,
            output: single.output,
            exitCode: single.exitCode,
          });
        }
        const passedCount = checks.filter((c) => c.passed).length;
        const passed = passedCount === checks.length;
        result = {
          passed,
          output: `${passedCount}/${checks.length} checks passed`,
          exitCode: passed ? 0 : 1,
          checks,
        };
      } else {
        result = await runOne(challenge.verify);
      }
    } catch (err) {
      result = {
        passed: false,
        output: err instanceof Error ? err.message : String(err),
        exitCode: 1,
      };
    }

    if (this.takeOverEpoch !== epoch || this.challengeStatus !== "checking") return null;
    this.challengeStatus = result.passed ? "passed" : "failed";
    this.challengeChecks = result.checks ?? [];
    this.capture?.review?.(result.passed);
    this.challengeMessage = result.passed
      ? result.output || "Challenge solved!"
      : result.output || "Not quite yet — keep exploring and try again.";
    this.emit();
    return result;
  }

  async handleTerminalInput(data: string): Promise<void> {
    if (this.mode !== "LIVE_TAKEOVER") return;
    if (this.ptySession) {
      const epoch = this.takeOverEpoch;
      const pty = this.ptySession;
      this.pendingInputs++;
      const run = this.ptySendQueue
        .then(async () => {
          if (epoch !== this.takeOverEpoch || this.ptySession !== pty) return;
          const wasAlternate = pty.isAlternateScreen();
          const out = await pty.send(data);
          if (epoch !== this.takeOverEpoch) return;
          if (out.output) {
            this.sink.write(out.output);
          }
          if (out.cwd && out.cwd !== this.currentCwd) {
            this.currentCwd = out.cwd;
            this.emit();
          }
          if (this.capture && pty.readWorkspace) {
            const alternate = pty.isAlternateScreen();
            this.capture.output(out.output, alternate);
            if (/[\r\n\x03\x04]/.test(data) || (wasAlternate && !alternate) || out.exited) {
              const workspace = await pty.readWorkspace();
              if (epoch !== this.takeOverEpoch) return;
              this.liveFileCount = Object.keys(workspace.files).length;
              this.challengeStatus = "idle";
              this.challengeMessage = null;
              this.challengeChecks = [];
              this.capture.checkpoint({ ...workspace, cwd: this.currentCwd });
              this.emit();
            }
          }
          return out.exited;
        })
        .catch((err) => {
          if (epoch === this.takeOverEpoch) {
            this.capture?.error(err instanceof Error ? err.message : String(err));
          }
          if (!this.capture) throw err;
          return false;
        })
        .then((exited) => {
          if (epoch === this.takeOverEpoch) {
            this.pendingInputs--;
            if (exited) this.returnToCast();
          }
        });
      this.ptySendQueue = run.catch(() => {});
      return run;
    }
    await this.editor.handleData(data);
  }

  dispose(): void {
    this.takeOverEpoch += 1;
    this.disposeSession();
    this.clock?.dispose();
    this.clock = null;
  }

  private disposeSession(): void {
    if (this.session) {
      this.session.dispose();
      this.session = null;
    }
    if (this.ptySession) {
      this.capture?.end();
      this.pendingInputs = 0;
      this.ptySession.dispose();
      this.ptySession = null;
      this.ptySendQueue = Promise.resolve();
    }
  }

  private updateEditorPrompt(): void {
    const template = this.cast?.meta.prompt ?? "user@forkcast:{cwd}$ ";
    const rendered = formatPrompt(template, this.currentCwd);
    this.editor.setPrompt(`\x1b[32m${rendered}\x1b[0m`);
  }

  private async handleLiveCommand(rawLine: string): Promise<void> {
    const line = rawLine.trim();
    if (!line) {
      this.editor.showPrompt();
      return;
    }

    if (line === "exit" || line === "quit") {
      this.returnToCast();
      return;
    }

    if (line === "clear") {
      this.sink.clear();
      this.editor.showPrompt();
      return;
    }

    if (line === "history") {
      const items = this.editor.history;
      const out = items.map((cmd, idx) => `  ${idx + 1}  ${cmd}`).join("\r\n");
      if (out) this.sink.write(`${out}\r\n`);
      this.editor.showPrompt();
      return;
    }

    if (line === "help") {
      this.sink.write(
        "ForkCast Live WASM Sandbox (powered by @everruns/bashkit-wasm)\r\n" +
          "  Built-ins: clear, history, help, exit (returns to replay)\r\n" +
          "  POSIX tools: jq, awk, sed, grep, find, sort, uniq, cut, tr, head, tail, cat, ls, ...\r\n" +
          "  Tip: Full-screen TUIs (vim, less, top) are disabled in lightweight mode.\r\n",
      );
      this.editor.showPrompt();
      return;
    }

    if (!this.session) return;
    const res = await this.session.execute(rawLine);
    if (res.stdout) {
      this.sink.write(normalizeNewlines(res.stdout));
      if (!res.stdout.endsWith("\n")) this.sink.write("\r\n");
    }
    if (res.stderr) {
      this.sink.write(`\x1b[31m${normalizeNewlines(res.stderr)}\x1b[0m`);
      if (!res.stderr.endsWith("\n")) this.sink.write("\r\n");
    }

    this.currentCwd = res.cwd;
    this.updateEditorPrompt();
    if (this.mode === "LIVE_TAKEOVER") {
      this.editor.showPrompt();
    }
    this.emit();
  }

  private async handleComplete(prefix: string): Promise<string[]> {
    if (!this.session) return [];
    const slashIdx = prefix.lastIndexOf("/");
    const dirPart = slashIdx >= 0 ? prefix.slice(0, slashIdx + 1) : "";
    const basePart = slashIdx >= 0 ? prefix.slice(slashIdx + 1) : prefix;
    const lookupDir = dirPart ? dirPart : this.currentCwd;

    const entries = await this.session.listDir(lookupDir);
    return entries.filter((name) => name.startsWith(basePart)).map((name) => `${dirPart}${name}`);
  }

  private emit(): void {
    this.onStateChange(this.state);
  }
}
