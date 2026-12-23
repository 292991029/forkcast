import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CastClock } from "../src/clock.js";
import type { ForkCastFile } from "../src/schema.js";

function makeCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Clock demo",
      cols: 80,
      rows: 24,
      adapter: "bashkit-wasm",
      createdAt: "2026-12-23T07:00:00.000Z",
    },
    initialState: { cwd: "/workspace", env: {}, files: {} },
    checkpoints: [
      {
        id: "cp-1",
        timeSec: 2,
        command: "echo hi",
        exitCode: 0,
        cwd: "/workspace",
        env: {},
        fsDiff: { set: {}, delete: [] },
      },
    ],
    events: [
      [0, "o", "$ "],
      [1, "o", "echo hi\r\n"],
      [2, "o", "hi\r\n"],
      [2, "c", "cp-1"],
      [3, "o", "$ "],
    ],
  };
}

describe("CastClock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits output and checkpoints in order scaled by speed", () => {
    const out: string[] = [];
    const cps: string[] = [];
    const onComplete = vi.fn();
    const clock = new CastClock(makeCast(), {
      onOutput: (c) => out.push(c),
      onCheckpoint: (id) => cps.push(id),
      onTimeUpdate: () => {},
      onComplete,
      onResetScreen: () => {},
    });

    clock.setSpeed(2);
    clock.play();
    vi.advanceTimersByTime(10);
    expect(out).toEqual(["$ "]);

    vi.advanceTimersByTime(500);
    expect(out).toEqual(["$ ", "echo hi\r\n"]);

    vi.advanceTimersByTime(500);
    expect(out).toEqual(["$ ", "echo hi\r\n", "hi\r\n"]);
    expect(cps).toEqual(["cp-1"]);

    vi.advanceTimersByTime(500);
    expect(out).toEqual(["$ ", "echo hi\r\n", "hi\r\n", "$ "]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(clock.isPlaying).toBe(false);
  });

  it("pauses cleanly without firing subsequent timers", () => {
    const out: string[] = [];
    const clock = new CastClock(makeCast(), {
      onOutput: (c) => out.push(c),
      onTimeUpdate: () => {},
      onComplete: () => {},
      onResetScreen: () => {},
    });

    clock.play();
    vi.advanceTimersByTime(10);
    expect(out).toEqual(["$ "]);

    clock.pause();
    vi.advanceTimersByTime(5000);
    expect(out).toEqual(["$ "]);
  });

  it("seek and replayTo reset screen and emit only events <= target time", () => {
    const out: string[] = [];
    const onResetScreen = vi.fn();
    const clock = new CastClock(makeCast(), {
      onOutput: (c) => out.push(c),
      onTimeUpdate: () => {},
      onComplete: () => {},
      onResetScreen,
    });

    clock.replayTo(1.5);
    expect(onResetScreen).toHaveBeenCalledTimes(1);
    expect(out).toEqual(["$ ", "echo hi\r\n"]);
    expect(clock.isPlaying).toBe(false);

    out.length = 0;
    clock.seek(2.0);
    expect(onResetScreen).toHaveBeenCalledTimes(2);
    expect(out).toEqual(["$ ", "echo hi\r\n", "hi\r\n"]);
    expect(clock.isPlaying).toBe(false);
  });
});
