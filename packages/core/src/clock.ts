import type { ForkCastFile } from "./schema.js";

export interface ClockCallbacks {
  onOutput: (chunk: string) => void;
  onCheckpoint?: (checkpointId: string) => void;
  onTimeUpdate: (timeSec: number) => void;
  onComplete: () => void;
  onResetScreen: () => void;
}

const TICK_INTERVAL_MS = 100;

export class CastClock {
  private readonly cast: ForkCastFile;
  private readonly callbacks: ClockCallbacks;
  private _duration: number;
  private _currentTime = 0;
  private _isPlaying = false;
  private _speed = 1;
  private _nextEventIndex = 0;
  private _eventTimer: ReturnType<typeof setTimeout> | null = null;
  private _tickTimer: ReturnType<typeof setInterval> | null = null;
  private _playStartedAtMs = 0;
  private _playStartedAtCastSec = 0;

  constructor(cast: ForkCastFile, callbacks: ClockCallbacks) {
    this.cast = cast;
    this.callbacks = callbacks;
    const lastEventTime =
      cast.events.length > 0 ? cast.events[cast.events.length - 1][0] : 0;
    const lastCpTime =
      cast.checkpoints.length > 0
        ? cast.checkpoints[cast.checkpoints.length - 1].timeSec
        : 0;
    this._duration = Math.max(lastEventTime, lastCpTime);
  }

  get duration(): number {
    return this._duration;
  }

  get currentTime(): number {
    if (this._isPlaying) {
      const elapsedSec = ((Date.now() - this._playStartedAtMs) / 1000) * this._speed;
      return Math.min(this._duration, this._playStartedAtCastSec + elapsedSec);
    }
    return this._currentTime;
  }

  get isPlaying(): boolean {
    return this._isPlaying;
  }

  get speed(): number {
    return this._speed;
  }

  play(): void {
    if (this._isPlaying) return;
    if (this._currentTime >= this._duration && this._nextEventIndex >= this.cast.events.length) {
      this._currentTime = 0;
      this._nextEventIndex = 0;
      this.callbacks.onResetScreen();
      this.callbacks.onTimeUpdate(0);
    }
    this._isPlaying = true;
    this._playStartedAtMs = Date.now();
    this._playStartedAtCastSec = this._currentTime;
    this.startTick();
    this.scheduleNextEvent();
  }

  pause(): void {
    if (!this._isPlaying) return;
    this._currentTime = this.currentTime;
    this._isPlaying = false;
    this.clearTimers();
    this.callbacks.onTimeUpdate(this._currentTime);
  }

  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) return;
    if (this._isPlaying) {
      this._currentTime = this.currentTime;
      this._speed = speed;
      this._playStartedAtMs = Date.now();
      this._playStartedAtCastSec = this._currentTime;
      this.clearEventTimer();
      this.scheduleNextEvent();
    } else {
      this._speed = speed;
    }
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this._duration, timeSec));
    const wasPlaying = this._isPlaying;
    this.clearTimers();
    this._isPlaying = false;
    this.replayTo(clamped);
    if (wasPlaying) {
      this.play();
    }
  }

  replayTo(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this._duration, timeSec));
    this.clearTimers();
    this._isPlaying = false;
    this._currentTime = clamped;
    this._nextEventIndex = 0;

    this.callbacks.onResetScreen();

    for (let i = 0; i < this.cast.events.length; i++) {
      const [evTime, evType, evData] = this.cast.events[i];
      if (evTime <= clamped) {
        if (evType === "o") {
          this.callbacks.onOutput(evData);
        } else if (evType === "c") {
          this.callbacks.onCheckpoint?.(evData);
        }
        this._nextEventIndex = i + 1;
      } else {
        break;
      }
    }

    this.callbacks.onTimeUpdate(clamped);
  }

  dispose(): void {
    this._isPlaying = false;
    this.clearTimers();
  }

  private startTick(): void {
    this.clearTickTimer();
    this._tickTimer = setInterval(() => {
      if (!this._isPlaying) return;
      this.callbacks.onTimeUpdate(this.currentTime);
    }, TICK_INTERVAL_MS);
  }

  private scheduleNextEvent(): void {
    this.clearEventTimer();
    if (!this._isPlaying) return;

    if (this._nextEventIndex >= this.cast.events.length) {
      const remainingMs = Math.max(
        0,
        ((this._duration - this.currentTime) / this._speed) * 1000
      );
      if (remainingMs <= 0) {
        this.finish();
        return;
      }
      this._eventTimer = setTimeout(() => {
        this.finish();
      }, remainingMs);
      return;
    }

    const [evTime] = this.cast.events[this._nextEventIndex];
    const delayMs = Math.max(0, ((evTime - this.currentTime) / this._speed) * 1000);

    this._eventTimer = setTimeout(() => {
      if (!this._isPlaying) return;
      const nowCast = this.currentTime;
      const targetTime = Math.max(nowCast, evTime);

      while (this._nextEventIndex < this.cast.events.length) {
        const [nextTime, type, data] = this.cast.events[this._nextEventIndex];
        if (nextTime <= targetTime) {
          this._currentTime = nextTime;
          if (type === "o") {
            this.callbacks.onOutput(data);
          } else if (type === "c") {
            this.callbacks.onCheckpoint?.(data);
          }
          this._nextEventIndex += 1;
        } else {
          break;
        }
      }

      this.callbacks.onTimeUpdate(this._currentTime);
      this.scheduleNextEvent();
    }, delayMs);
  }

  private finish(): void {
    this._currentTime = this._duration;
    this._isPlaying = false;
    this.clearTimers();
    this.callbacks.onTimeUpdate(this._duration);
    this.callbacks.onComplete();
  }

  private clearEventTimer(): void {
    if (this._eventTimer !== null) {
      clearTimeout(this._eventTimer);
      this._eventTimer = null;
    }
  }

  private clearTickTimer(): void {
    if (this._tickTimer !== null) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearEventTimer();
    this.clearTickTimer();
  }
}
