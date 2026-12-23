import { CastRecorder } from "./recorder.js";
import {
  type BranchOrigin,
  createTimelineGuard,
  type ForkCastFile,
  type SandboxState,
} from "./schema.js";
import { reconstructStateAt } from "./state.js";

export interface WorkspaceCapture {
  files: SandboxState["files"];
  dirs: string[];
  cwd: string;
}

/**
 * A branch starts at a materialized parent frame. Replay uses only the PTY's
 * display stream, never keyboard input or shell commands synthesized from it.
 */
export class BranchRecorder {
  private readonly id =
    globalThis.crypto?.randomUUID?.() ??
    `branch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  private readonly recorder: CastRecorder;
  private readonly origin: BranchOrigin;
  private readonly createdAt = new Date().toISOString();
  private readonly env: SandboxState["env"];
  private time = 0;
  private lastTick: number;
  private count = 0;
  private live?: ForkCastFile;
  private guard?: ReturnType<typeof createTimelineGuard>;

  constructor(
    parent: ForkCastFile,
    at: number,
    prompt: string,
    private readonly now: () => number = () => performance.now(),
  ) {
    if (!Number.isFinite(at) || at < 0) throw new Error("Invalid branch start time.");
    const { state, checkpoint } = reconstructStateAt(parent, at);
    this.env = state.env;
    this.origin = {
      ...(parent.meta.id ? { parentId: parent.meta.id } : {}),
      parentTitle: parent.meta.title,
      parentCreatedAt: parent.meta.createdAt,
      parentTimeSec: at,
      ...(checkpoint ? { parentCheckpointId: checkpoint.id } : {}),
      capture: "pty-output",
    };
    this.lastTick = now();
    this.recorder = new CastRecorder(state, {
      title: `${parent.meta.title} · ${at.toFixed(2)}s`,
      cols: parent.meta.cols,
      rows: parent.meta.rows,
      challenge: parent.meta.challenge,
      suggestions: parent.meta.suggestions,
      now: () => this.time,
    });
    this.recorder.recordOutput(prompt);
  }

  write(chunk: string): void {
    if (!chunk) return;
    const tick = this.now();
    // Keep typing rhythm, skipping long idle gaps. A small positive delta also
    // keeps sequential programmatic commands separately seekable.
    this.time += Math.max(0.01, Math.min(2, (tick - this.lastTick) / 1000));
    this.lastTick = tick;
    this.recorder.recordOutput(chunk);
  }

  private record(snapshot: WorkspaceCapture): void {
    this.count++;
    // The PTY exposes no per-command exit status. This marks successful snapshot
    // capture, equivalent to an asciinema marker, not a claim about the command.
    this.time += 0.001;
    this.recorder.recordCommandComplete(
      "",
      0,
      { ...snapshot, env: this.env },
      `Workspace ${this.count}`,
    );
  }

  private snapshot(): ForkCastFile {
    const cast = this.recorder.finalize();
    cast.meta.id = this.id;
    cast.meta.branch = { ...this.origin };
    cast.meta.createdAt = this.createdAt;
    return cast;
  }

  checkpoint(snapshot: WorkspaceCapture): ForkCastFile {
    this.record(snapshot);
    return this.snapshot();
  }

  /**
   * A single live view for Studio. The two arrays grow in place and must be read
   * as immutable prefixes by queued writes. Use checkpoint() for detached copies.
   */
  append(snapshot: WorkspaceCapture, maxBytes: number, title?: string): ForkCastFile {
    this.record(snapshot);
    this.guard ??= createTimelineGuard(maxBytes);
    this.live ??= this.snapshot();
    const { events, checkpoints } = this.live;
    const eventCount = events.length;
    const stepCount = checkpoints.length;
    this.recorder.appendTimeline(this.live);
    if (title) this.live.meta = { ...this.live.meta, title };
    try {
      this.guard(this.live);
    } catch (error) {
      events.length = eventCount;
      checkpoints.length = stepCount;
      throw error;
    }
    return this.live;
  }
}
