import {
  CastClock,
  formatPrompt,
  normalizeNewlines,
  reconstructStateAt,
  type Checkpoint,
  type ForkCastFile,
  type SandboxAdapter,
  type SandboxSession,
} from "@forkcast/core";
import { LineEditor } from "./line-editor.js";

export type PlayerMode =
  | "IDLE"
  | "PLAYING"
  | "PAUSED"
  | "LOADING_SANDBOX"
  | "LIVE_TAKEOVER";

export interface PlayerSnapshot {
  mode: PlayerMode;
  currentTime: number;
  duration: number;
  speed: number;
  loadingMessage: string | null;
  errorMessage: string | null;
  activeCheckpoint: Checkpoint | null;
  activeCheckpointIndex: number;
  cwd: string;
}

export interface TerminalSink {
  write(data: string): void;
  reset(): void;
  clear(): void;
  focus(): void;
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
  private mode: PlayerMode = "IDLE";
  private pausedAtSec = 0;
  private loadingMessage: string | null = null;
  private errorMessage: string | null = null;
  private activeCheckpoint: Checkpoint | null = null;
  private activeCheckpointIndex = -1;
  private currentCwd = "/workspace";
  private speed = 1;

  constructor(
    sink: TerminalSink,
    adapter: SandboxAdapter,
    onStateChange: (snapshot: PlayerSnapshot) => void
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

  get state(): PlayerSnapshot {
    return {
      mode: this.mode,
      currentTime: this.clock ? this.clock.currentTime : 0,
      duration: this.clock ? this.clock.duration : 0,
      speed: this.speed,
      loadingMessage: this.loadingMessage,
      errorMessage: this.errorMessage,
      activeCheckpoint: this.activeCheckpoint,
      activeCheckpointIndex: this.activeCheckpointIndex,
      cwd: this.currentCwd,
    };
  }

  load(cast: ForkCastFile): void {
    this.disposeSession();
    this.clock?.dispose();
    this.cast = cast;
    this.errorMessage = null;
    this.loadingMessage = null;
    this.pausedAtSec = 0;
    this.activeCheckpoint = null;
    this.activeCheckpointIndex = -1;
    this.currentCwd = cast.initialState.cwd;
    this.mode = "IDLE";

    this.sink.reset();
    this.clock = new CastClock(cast, {
      onOutput: (chunk) => this.sink.write(chunk),
      onCheckpoint: () => {
        // state updated via onTimeUpdate / reconstructStateAt
      },
      onTimeUpdate: (t) => {
        if (this.mode === "LIVE_TAKEOVER") return;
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
    this.emit();
  }

  play(): void {
    if (!this.clock || !this.cast) return;
    if (this.mode === "LIVE_TAKEOVER" || this.mode === "LOADING_SANDBOX") return;
    this.errorMessage = null;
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
    }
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

  async takeOver(): Promise<void> {
    if (!this.cast || !this.clock) return;
    if (this.mode === "LOADING_SANDBOX" || this.mode === "LIVE_TAKEOVER") return;

    if (this.mode === "PLAYING") {
      this.clock.pause();
    }
    this.pausedAtSec = this.clock.currentTime;
    this.mode = "LOADING_SANDBOX";
    this.errorMessage = null;
    this.loadingMessage = "Loading WASM sandbox…";
    this.emit();

    try {
      await this.adapter.init((status) => {
        this.loadingMessage = status;
        this.emit();
      });

      const reconstructed = reconstructStateAt(this.cast, this.pausedAtSec);
      const session = await this.adapter.createSession(reconstructed.state);

      this.session = session;
      this.activeCheckpoint = reconstructed.checkpoint;
      this.activeCheckpointIndex = reconstructed.checkpointIndex;
      this.currentCwd = reconstructed.state.cwd;
      this.editor.setHistory(reconstructed.historyCommands);
      this.updateEditorPrompt();

      this.mode = "LIVE_TAKEOVER";
      this.loadingMessage = null;

      const label = reconstructed.checkpoint
        ? `forked at ${formatTimeShort(this.pausedAtSec)} (${reconstructed.checkpoint.command})`
        : `forked at initial state (${formatTimeShort(this.pausedAtSec)})`;
      this.sink.write(
        `\r\n\x1b[36m── Live WASM Sandbox · ${label} (type 'exit' or click Return to Cast) ──\x1b[0m\r\n`
      );
      this.editor.showPrompt();
      this.sink.focus();
      this.emit();
    } catch (err) {
      this.mode = "PAUSED";
      this.loadingMessage = null;
      this.errorMessage =
        err instanceof Error ? err.message : "Failed to initialize WASM sandbox.";
      this.emit();
    }
  }

  async resetFrame(): Promise<void> {
    if (!this.cast || this.mode !== "LIVE_TAKEOVER") return;
    this.disposeSession();
    const reconstructed = reconstructStateAt(this.cast, this.pausedAtSec);
    try {
      const session = await this.adapter.createSession(reconstructed.state);
      this.session = session;
      this.activeCheckpoint = reconstructed.checkpoint;
      this.activeCheckpointIndex = reconstructed.checkpointIndex;
      this.currentCwd = reconstructed.state.cwd;
      this.editor.setHistory(reconstructed.historyCommands);
      this.updateEditorPrompt();
      this.sink.write(
        `\r\n\x1b[33m── Reset to checkpoint state (${formatTimeShort(this.pausedAtSec)}) ──\x1b[0m\r\n`
      );
      this.editor.showPrompt();
      this.sink.focus();
      this.emit();
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Failed to reset sandbox frame.";
      this.emit();
    }
  }

  returnToCast(): void {
    if (!this.clock || !this.cast) return;
    if (this.mode !== "LIVE_TAKEOVER" && this.mode !== "LOADING_SANDBOX") return;

    this.disposeSession();
    this.loadingMessage = null;
    this.activeCheckpoint = null;
    this.activeCheckpointIndex = -1;
    this.mode = "PAUSED";
    this.clock.replayTo(this.pausedAtSec);
    this.emit();
  }

  async handleTerminalInput(data: string): Promise<void> {
    if (this.mode !== "LIVE_TAKEOVER") return;
    await this.editor.handleData(data);
  }

  dispose(): void {
    this.disposeSession();
    this.clock?.dispose();
    this.clock = null;
  }

  private disposeSession(): void {
    if (this.session) {
      this.session.dispose();
      this.session = null;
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
          "  Tip: Full-screen TUIs (vim, less, top) are disabled in lightweight mode.\r\n"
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
    return entries
      .filter((name) => name.startsWith(basePart))
      .map((name) => `${dirPart}${name}`);
  }

  private emit(): void {
    this.onStateChange(this.state);
  }
}
