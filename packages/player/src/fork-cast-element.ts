import {
  type ForkCastFile,
  type SandboxAdapter,
  type SandboxState,
  validateCast,
  WorkerBashkitAdapter,
} from "@forkcast/core";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import {
  PlayerController,
  type PlayerSnapshot,
  type TakeoverCapture,
  type WorkspaceFileItem,
} from "./controller.js";
import { PLAYER_STYLES } from "./styles.js";

const THEMES: Record<string, ITheme> = {
  "tokyo-night": {
    background: "#0f111a",
    foreground: "#c0caf5",
    cursor: "#7aa2f7",
    selectionBackground: "rgba(122, 162, 247, 0.25)",
    black: "#15161e",
    red: "#f7768e",
    green: "#9ece6a",
    yellow: "#e0af68",
    blue: "#7aa2f7",
    magenta: "#bb9af7",
    cyan: "#7dcfff",
    white: "#a9b1d6",
  },
  catppuccin: {
    background: "#1e1e2e",
    foreground: "#cdd6f4",
    cursor: "#f5e0dc",
    selectionBackground: "rgba(137, 180, 250, 0.25)",
    black: "#45475a",
    red: "#f38ba8",
    green: "#a6e3a1",
    yellow: "#f9e2af",
    blue: "#89b4fa",
    magenta: "#f5c2e7",
    cyan: "#94e2d5",
    white: "#bac2de",
  },
  dracula: {
    background: "#191a21",
    foreground: "#f8f8f2",
    cursor: "#f8f8f2",
    selectionBackground: "rgba(189, 147, 249, 0.25)",
    black: "#21222c",
    red: "#ff5555",
    green: "#50fa7b",
    yellow: "#f1fa8c",
    blue: "#bd93f9",
    magenta: "#ff79c6",
    cyan: "#8be9fd",
    white: "#f8f8f2",
  },
};

const SPEEDS = [1, 1.5, 2];
const MAX_SESSION_PERSIST_BYTES = 256 * 1024;
const BASE_FONT_SIZE = 13.5;

type SubmissionModule = typeof import("./submission-capture.js");

function defaultWorkerUrl(): URL {
  const workerSpec = "./bashkit-worker.js";
  return new URL(/* @vite-ignore */ workerSpec, import.meta.url);
}

function createDefaultAdapter(wasmSrc?: string): WorkerBashkitAdapter {
  return new WorkerBashkitAdapter({
    workerUrl: defaultWorkerUrl(),
    ...(wasmSrc ? { wasmInput: wasmSrc } : {}),
  });
}

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "forkcast"
  );
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

type DiffLine = { kind: "add" | "remove" | "same"; text: string };

function computeLineDiff(before: string, after: string): DiffLine[] | null {
  const left = before.length === 0 ? [] : before.split("\n");
  const right = after.length === 0 ? [] : after.split("\n");
  if (left.length + right.length > 1800 || left.length * right.length > 300_000) return null;
  const matrix = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      matrix[i][j] =
        left[i] === right[j]
          ? 1 + matrix[i + 1][j + 1]
          : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && left[i] === right[j]) {
      result.push({ kind: "same", text: left[i++] });
      j++;
    } else if (i < left.length && (j >= right.length || matrix[i + 1][j] >= matrix[i][j + 1])) {
      result.push({ kind: "remove", text: left[i++] });
    } else {
      result.push({ kind: "add", text: right[j++] });
    }
  }
  return result;
}

export class ForkCastElement extends HTMLElement {
  static get observedAttributes(): string[] {
    return [
      "src",
      "autoplay",
      "theme",
      "poster",
      "start-at",
      "auto-takeover",
      "hide-suggestions",
      "prefetch",
      "allow-export-submission",
      "wasm-src",
      "persist-session",
    ];
  }

  private readonly shadow: ShadowRoot;
  private term: Terminal | null = null;
  private fitAddon: FitAddon | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private prefetchObserver: IntersectionObserver | null = null;
  private controller: PlayerController | null = null;
  private capture?: TakeoverCapture;
  private submissionMod: SubmissionModule | null = null;
  private submissionHandle: ReturnType<SubmissionModule["createSubmissionRecorder"]> | null = null;
  private submissionLoadPromise: Promise<SubmissionModule> | null = null;
  private adapter: SandboxAdapter = createDefaultAdapter();
  private customAdapterProvided = false;
  private copyCmdTimer: ReturnType<typeof setTimeout> | null = null;
  private shareTimer: ReturnType<typeof setTimeout> | null = null;
  private prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private takeOverStartedAt = 0;
  private pendingRecoveryState: SandboxState | null = null;
  private activeStepCommand = "";
  private currentCast: ForkCastFile | null = null;
  private mounted = false;
  private fetchAbort: AbortController | null = null;
  private drawerOpen = false;
  private drawerDiffMode = false;
  private drawerRefreshSeq = 0;
  private selectedFilePath: string | null = null;
  private cachedFiles: WorkspaceFileItem[] = [];
  private lastDrawerKey = "";
  private hintOpen = false;
  private lastMode = "IDLE";
  private scrubbing = false;
  private lastSuggestionsKey = "";

  // DOM refs
  private titleEl!: HTMLElement;
  private filesToggleBtn!: HTMLButtonElement;
  private badgeEl!: HTMLElement;
  private badgeTextEl!: HTMLElement;
  private challengeBarEl!: HTMLElement;
  private challengeGoalEl!: HTMLElement;
  private challengeStatusEl!: HTMLElement;
  private challengeHintBtn!: HTMLButtonElement;
  private challengeHintTextEl!: HTMLElement;
  private challengeCheckBtn!: HTMLButtonElement;
  private challengeChecksEl!: HTMLElement;
  private recoveryBarEl!: HTMLElement;
  private recoveryRestoreBtn!: HTMLButtonElement;
  private recoveryDismissBtn!: HTMLButtonElement;
  private bannerEl!: HTMLElement;
  private bannerTextEl!: HTMLElement;
  private bannerRecallBtn!: HTMLButtonElement;
  private bannerRetryBtn!: HTMLButtonElement;
  private termHostEl!: HTMLElement;
  private filesDrawerEl!: HTMLElement;
  private filesListEl!: HTMLElement;
  private filePreviewEl!: HTMLElement;
  private filesDiffBtn!: HTMLButtonElement;
  private filesRefreshBtn!: HTMLButtonElement;
  private posterOverlayEl!: HTMLElement;
  private posterPlayBtn!: HTMLButtonElement;
  private posterTakeOverBtn!: HTMLButtonElement;
  private errorPanelEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private timeEl!: HTMLElement;
  private timelineEl!: HTMLElement;
  private fillEl!: HTMLElement;
  private checkpointsEl!: HTMLElement;
  private speedBtn!: HTMLButtonElement;
  private copyCmdBtn!: HTMLButtonElement;
  private shareBtn!: HTMLButtonElement;
  private keysToggleBtn!: HTMLButtonElement;
  private takeOverBtn!: HTMLButtonElement;
  private exportSubBtn!: HTMLButtonElement;
  private resetFrameBtn!: HTMLButtonElement;
  private returnBtn!: HTMLButtonElement;
  private captionBarEl!: HTMLElement;
  private touchKeysEl!: HTMLElement;
  private touchKeysForced = false;
  private suggestionsBarEl!: HTMLElement;
  private suggestionsChipsEl!: HTMLElement;
  private shellEl!: HTMLElement;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.buildDom();
  }

  connectedCallback(): void {
    this.mounted = true;
    this.applyTheme();
    this.ensureTerminal();
    this.applyWasmSrcIfDefault();
    this.setupViewportPrefetch();

    if (this.currentCast) {
      this.activateCast(this.currentCast);
      return;
    }

    const src = this.getAttribute("src");
    if (src) {
      void this.loadFromUrl(src);
      return;
    }

    const inlineEl = this.querySelector('script[type="application/json"], [data-forkcast-json]');
    if (inlineEl?.textContent?.trim()) {
      this.loadFromJsonText(inlineEl.textContent);
    }
  }

  disconnectedCallback(): void {
    this.mounted = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.prefetchObserver?.disconnect();
    this.prefetchObserver = null;
    if (this.copyCmdTimer !== null) {
      clearTimeout(this.copyCmdTimer);
      this.copyCmdTimer = null;
    }
    if (this.shareTimer !== null) {
      clearTimeout(this.shareTimer);
      this.shareTimer = null;
    }
    if (this.prefetchTimer !== null) {
      clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.controller?.dispose();
    this.controller = null;
    if (!this.customAdapterProvided) {
      this.adapter.dispose?.();
    }
    this.term?.dispose();
    this.term = null;
    this.fitAddon = null;
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (!this.mounted || oldVal === newVal) return;
    if (name === "src" && newVal) {
      void this.loadFromUrl(newVal);
    } else if (name === "theme") {
      this.applyTheme();
    } else if (name === "poster" && this.currentCast) {
      this.activateCast(this.currentCast);
    } else if (name === "hide-suggestions" && this.controller) {
      this.lastSuggestionsKey = "";
      this.renderSuggestions(this.controller.state.suggestions);
    } else if (name === "prefetch") {
      this.setupViewportPrefetch();
    } else if (name === "allow-export-submission" && this.currentCast) {
      this.activateCast(this.currentCast);
    } else if (name === "wasm-src") {
      this.applyWasmSrcIfDefault();
      if (!this.customAdapterProvided && this.controller && this.currentCast) {
        this.activateCast(this.currentCast);
      }
    }
  }

  private applyWasmSrcIfDefault(): void {
    if (this.customAdapterProvided) return;
    const wasmSrc = this.getAttribute("wasm-src")?.trim();
    this.adapter.dispose?.();
    this.adapter = createDefaultAdapter(wasmSrc);
  }

  private setupViewportPrefetch(): void {
    this.prefetchObserver?.disconnect();
    this.prefetchObserver = null;
    if (this.prefetchTimer !== null) {
      clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (!this.mounted || this.getAttribute("prefetch") !== "viewport") return;
    if (typeof IntersectionObserver === "undefined") return;
    this.prefetchObserver = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        this.prefetchObserver?.disconnect();
        this.prefetchObserver = null;
        const warm = () => {
          this.prefetchTimer = null;
          void this.adapter.prefetch?.();
        };
        if (typeof globalThis.requestIdleCallback === "function") {
          globalThis.requestIdleCallback(warm);
        } else {
          this.prefetchTimer = setTimeout(warm, 150);
        }
      },
      { rootMargin: "200px" },
    );
    this.prefetchObserver.observe(this);
  }

  setAdapter(adapter: SandboxAdapter): void {
    if (!this.customAdapterProvided) {
      this.adapter.dispose?.();
    }
    this.customAdapterProvided = true;
    this.adapter = adapter;
    if (this.controller && this.currentCast) {
      this.activateCast(this.currentCast);
    }
  }

  /** Configure before loading a recording. Disabled by default. */
  setTakeoverCapture(capture: TakeoverCapture): void {
    this.capture = capture;
  }

  exportSubmission(): ForkCastFile | null {
    return this.submissionHandle?.getCast() ?? null;
  }

  private ensureSubmissionModule(): Promise<SubmissionModule> {
    if (this.submissionMod) return Promise.resolve(this.submissionMod);
    if (!this.submissionLoadPromise) {
      this.submissionLoadPromise = import("./submission-capture.js").then((mod) => {
        this.submissionMod = mod;
        return mod;
      });
    }
    return this.submissionLoadPromise;
  }

  private createSubmissionCapture(): TakeoverCapture {
    // Delegate synchronously once loaded; preload lazily when allow-export-submission is set.
    let pendingStart: Parameters<TakeoverCapture["start"]> | null = null;
    const ensureHandle = (): ReturnType<SubmissionModule["createSubmissionRecorder"]> | null => {
      if (this.submissionHandle) return this.submissionHandle;
      if (this.submissionMod) {
        this.submissionHandle = this.submissionMod.createSubmissionRecorder(() =>
          this.updateExportSubmissionButton(),
        );
        return this.submissionHandle;
      }
      return null;
    };

    void this.ensureSubmissionModule().then(() => {
      const handle = ensureHandle();
      if (handle && pendingStart) {
        const args = pendingStart;
        pendingStart = null;
        handle.capture.start(...args);
      }
    });

    return {
      start: (parent, at, prompt) => {
        const handle = ensureHandle();
        if (handle) {
          handle.capture.start(parent, at, prompt);
        } else {
          pendingStart = [parent, at, prompt];
          void this.ensureSubmissionModule().then(() => {
            const h = ensureHandle();
            if (h && pendingStart) {
              const args = pendingStart;
              pendingStart = null;
              h.capture.start(...args);
            }
          });
        }
      },
      output: (chunk, alt) => {
        ensureHandle()?.capture.output(chunk, alt);
      },
      checkpoint: (snapshot) => {
        ensureHandle()?.capture.checkpoint(snapshot);
      },
      error: (message) => {
        ensureHandle()?.capture.error(message);
      },
      canLeave: () => ensureHandle()?.capture.canLeave(false) ?? true,
      end: () => {
        pendingStart = null;
        ensureHandle()?.capture.end();
      },
    };
  }

  private updateExportSubmissionButton(): void {
    const enabled = this.hasAttribute("allow-export-submission") && !this.capture;
    const cast = this.submissionHandle?.getCast() ?? null;
    const hasSteps = Boolean(cast && cast.checkpoints.length > 0);
    this.exportSubBtn.classList.toggle("fc-hidden", !(enabled && hasSteps));
  }

  private handleExportSubmission(): void {
    const cast = this.submissionHandle?.getCast() ?? null;
    if (!cast || cast.checkpoints.length === 0) return;
    const event = new CustomEvent("forkcast-submission", {
      detail: { cast },
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    const notHandled = this.dispatchEvent(event);
    if (!notHandled) return;

    if (this.submissionMod && !this.submissionMod.confirmSubmissionSecrets(cast)) {
      return;
    }

    const json = JSON.stringify(cast);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slugifyTitle(cast.meta.title)}-submission.fcast`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  canLeaveTakeover(): boolean {
    return this.controller?.canLeaveTakeover() ?? true;
  }

  load(cast: ForkCastFile): void {
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    const validated = validateCast(cast);
    if (!validated.ok) {
      this.showFatalError(`Invalid .fcast recording:\n${validated.errors.join("\n")}`);
      return;
    }
    this.currentCast = validated.cast;
    if (this.mounted) {
      this.activateCast(validated.cast);
    }
  }

  play(): void {
    this.controller?.play();
  }

  pause(): void {
    this.controller?.pause();
  }

  takeOver(): Promise<void> {
    return this.controller ? this.controller.takeOver() : Promise.resolve();
  }

  runInTakeOver(command: string): Promise<void> {
    return this.controller ? this.controller.runInTakeOver(command) : Promise.resolve();
  }

  prefillInTakeOver(command: string): Promise<void> {
    return this.controller ? this.controller.prefillInTakeOver(command) : Promise.resolve();
  }

  resetFrame(): Promise<void> {
    return this.controller ? this.controller.resetFrame() : Promise.resolve();
  }

  returnToCast(): void {
    this.controller?.returnToCast();
  }

  private buildDom(): void {
    const style = document.createElement("style");
    style.textContent = `${xtermCss}\n${PLAYER_STYLES}`;

    this.shadow.innerHTML = "";
    this.shadow.appendChild(style);

    const shell = document.createElement("div");
    shell.className = "fc-shell";
    shell.innerHTML = `
      <div class="fc-header">
        <div class="fc-header-left">
          <div class="fc-dots" aria-hidden="true">
            <span class="fc-dot red"></span>
            <span class="fc-dot yellow"></span>
            <span class="fc-dot green"></span>
          </div>
          <span class="fc-title">ForkCast Player</span>
        </div>
        <div class="fc-header-right">
          <button type="button" class="fc-btn tiny fc-files-toggle" title="Toggle /workspace file inspector">📁 Files (0)</button>
          <span class="fc-badge replay">
            <span class="fc-badge-dot"></span>
            <span class="fc-badge-text">REPLAY</span>
          </span>
        </div>
      </div>
      <div class="fc-challenge-bar fc-hidden">
        <span class="fc-challenge-goal"></span>
        <span class="fc-challenge-status fc-hidden"></span>
        <button type="button" class="fc-btn tiny fc-challenge-hint-btn fc-hidden">💡 Hint</button>
        <button type="button" class="fc-btn tiny live-action fc-challenge-check">✓ Check Solution</button>
        <div class="fc-challenge-hint-text fc-hidden"></div>
        <div class="fc-challenge-checks fc-hidden"></div>
      </div>
      <div class="fc-recovery-bar fc-hidden" role="status">
        <span>Unsaved live session found for this recording.</span>
        <div class="fc-files-actions">
          <button type="button" class="fc-btn tiny live-action fc-recovery-restore">Restore</button>
          <button type="button" class="fc-btn tiny fc-recovery-dismiss">Dismiss</button>
        </div>
      </div>
      <div class="fc-banner info" hidden>
        <span class="fc-banner-text"></span>
        <div class="fc-files-actions">
          <button type="button" class="fc-btn tiny fc-banner-recall fc-hidden" title="Prefill the forked step command without running it">↩ Recall cmd</button>
          <button type="button" class="fc-btn fc-banner-retry fc-hidden">Retry</button>
        </div>
      </div>
      <div class="fc-main-area">
        <div class="fc-terminal-wrap">
          <div class="fc-term-host"></div>
          <div class="fc-poster-overlay fc-hidden">
            <div class="fc-poster-actions">
              <button type="button" class="fc-poster-btn fc-poster-play">▶ Play Replay</button>
              <button type="button" class="fc-poster-btn takeover fc-poster-takeover">⚡ Take Over Here</button>
            </div>
            <span class="fc-poster-hint">Space: play/pause · ←/→: seek · T: take over in live WASM PTY</span>
          </div>
          <div class="fc-error-panel fc-hidden"></div>
        </div>
        <aside class="fc-files-drawer fc-hidden" aria-label="Workspace files">
          <div class="fc-files-header">
            <span>/workspace</span>
            <div class="fc-files-actions">
              <button type="button" class="fc-btn tiny fc-files-diff-toggle fc-hidden" title="Toggle line diff">Diff</button>
              <button type="button" class="fc-btn tiny fc-files-refresh" title="Refresh files">↻</button>
            </div>
          </div>
          <div class="fc-files-list"></div>
          <pre class="fc-file-preview">Select a file to preview.</pre>
        </aside>
      </div>
      <div class="fc-caption-bar fc-hidden" aria-live="polite"></div>
      <div class="fc-touch-keys fc-hidden" aria-label="Quick terminal keys">
        <button type="button" class="fc-key-pill" data-seq="\x1b">ESC</button>
        <button type="button" class="fc-key-pill" data-seq="\t">TAB</button>
        <button type="button" class="fc-key-pill" data-seq="\x03">Ctrl+C</button>
        <button type="button" class="fc-key-pill" data-seq="\x1b[A">↑</button>
        <button type="button" class="fc-key-pill" data-seq="\x1b[B">↓</button>
        <button type="button" class="fc-key-pill" data-seq="\r">Enter</button>
      </div>
      <div class="fc-controls">
        <button type="button" class="fc-btn fc-play" title="Play / Pause">▶ Play</button>
        <span class="fc-time">00:00 / 00:00</span>
        <div class="fc-timeline" role="slider" aria-label="Playback timeline" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0" tabindex="0">
          <div class="fc-track">
            <div class="fc-fill" style="width: 0%"></div>
            <div class="fc-checkpoints"></div>
          </div>
        </div>
        <div class="fc-actions-right">
          <button type="button" class="fc-btn fc-speed" title="Playback speed">1x</button>
          <button type="button" class="fc-btn fc-copy-cmd fc-hidden" title="Copy current step command">📋</button>
          <button type="button" class="fc-btn fc-share" title="Copy link to current frame">🔗</button>
          <button type="button" class="fc-btn fc-keys-toggle fc-hidden" title="Toggle quick terminal keys">⌨</button>
          <button type="button" class="fc-btn primary fc-takeover">⚡ Take Over</button>
          <button type="button" class="fc-btn live-action fc-export-sub fc-hidden" title="Download recorded practice submission (.fcast)">↓ Export Submission</button>
          <button type="button" class="fc-btn fc-reset fc-hidden">↺ Reset Frame</button>
          <button type="button" class="fc-btn live-action fc-return fc-hidden">← Return to Cast</button>
        </div>
      </div>
      <div class="fc-suggestions fc-hidden">
        <span class="fc-suggestions-label">Try in Take Over:</span>
        <div class="fc-suggestions-chips"></div>
      </div>
    `;

    this.shadow.appendChild(shell);
    this.shellEl = shell;
    this.titleEl = shell.querySelector(".fc-title")!;
    this.filesToggleBtn = shell.querySelector(".fc-files-toggle")!;
    this.badgeEl = shell.querySelector(".fc-badge")!;
    this.badgeTextEl = shell.querySelector(".fc-badge-text")!;
    this.challengeBarEl = shell.querySelector(".fc-challenge-bar")!;
    this.challengeGoalEl = shell.querySelector(".fc-challenge-goal")!;
    this.challengeStatusEl = shell.querySelector(".fc-challenge-status")!;
    this.challengeHintBtn = shell.querySelector(".fc-challenge-hint-btn")!;
    this.challengeHintTextEl = shell.querySelector(".fc-challenge-hint-text")!;
    this.challengeCheckBtn = shell.querySelector(".fc-challenge-check")!;
    this.challengeChecksEl = shell.querySelector(".fc-challenge-checks")!;
    this.recoveryBarEl = shell.querySelector(".fc-recovery-bar")!;
    this.recoveryRestoreBtn = shell.querySelector(".fc-recovery-restore")!;
    this.recoveryDismissBtn = shell.querySelector(".fc-recovery-dismiss")!;
    this.bannerEl = shell.querySelector(".fc-banner")!;
    this.bannerTextEl = shell.querySelector(".fc-banner-text")!;
    this.bannerRecallBtn = shell.querySelector(".fc-banner-recall")!;
    this.bannerRetryBtn = shell.querySelector(".fc-banner-retry")!;
    this.termHostEl = shell.querySelector(".fc-term-host")!;
    this.filesDrawerEl = shell.querySelector(".fc-files-drawer")!;
    this.filesListEl = shell.querySelector(".fc-files-list")!;
    this.filePreviewEl = shell.querySelector(".fc-file-preview")!;
    this.filesDiffBtn = shell.querySelector(".fc-files-diff-toggle")!;
    this.filesRefreshBtn = shell.querySelector(".fc-files-refresh")!;
    this.posterOverlayEl = shell.querySelector(".fc-poster-overlay")!;
    this.posterPlayBtn = shell.querySelector(".fc-poster-play")!;
    this.posterTakeOverBtn = shell.querySelector(".fc-poster-takeover")!;
    this.errorPanelEl = shell.querySelector(".fc-error-panel")!;
    this.playBtn = shell.querySelector(".fc-play")!;
    this.timeEl = shell.querySelector(".fc-time")!;
    this.timelineEl = shell.querySelector(".fc-timeline")!;
    this.fillEl = shell.querySelector(".fc-fill")!;
    this.checkpointsEl = shell.querySelector(".fc-checkpoints")!;
    this.speedBtn = shell.querySelector(".fc-speed")!;
    this.copyCmdBtn = shell.querySelector(".fc-copy-cmd")!;
    this.shareBtn = shell.querySelector(".fc-share")!;
    this.keysToggleBtn = shell.querySelector(".fc-keys-toggle")!;
    this.takeOverBtn = shell.querySelector(".fc-takeover")!;
    this.exportSubBtn = shell.querySelector(".fc-export-sub")!;
    this.resetFrameBtn = shell.querySelector(".fc-reset")!;
    this.returnBtn = shell.querySelector(".fc-return")!;
    this.captionBarEl = shell.querySelector(".fc-caption-bar")!;
    this.touchKeysEl = shell.querySelector(".fc-touch-keys")!;
    this.suggestionsBarEl = shell.querySelector(".fc-suggestions")!;
    this.suggestionsChipsEl = shell.querySelector(".fc-suggestions-chips")!;

    this.playBtn.addEventListener("click", () => {
      const state = this.controller?.state;
      if (!state) return;
      if (state.mode === "PLAYING") this.controller?.pause();
      else this.controller?.play();
    });

    this.speedBtn.addEventListener("click", () => {
      if (!this.controller) return;
      const cur = this.controller.state.speed;
      const idx = SPEEDS.indexOf(cur);
      const next = SPEEDS[(idx + 1) % SPEEDS.length];
      this.controller.setSpeed(next);
    });

    const triggerPrefetch = () => {
      void this.adapter.prefetch?.();
    };
    this.takeOverBtn.addEventListener("pointerenter", triggerPrefetch);
    this.takeOverBtn.addEventListener("focus", triggerPrefetch);
    this.posterTakeOverBtn.addEventListener("pointerenter", triggerPrefetch);
    this.posterTakeOverBtn.addEventListener("focus", triggerPrefetch);

    this.filesToggleBtn.addEventListener("click", () => {
      this.drawerOpen = !this.drawerOpen;
      this.filesDrawerEl.classList.toggle("fc-hidden", !this.drawerOpen);
      if (this.drawerOpen) {
        void this.refreshFilesDrawer();
      }
    });

    this.filesRefreshBtn.addEventListener("click", () => {
      void this.refreshFilesDrawer();
    });

    this.filesDiffBtn.addEventListener("click", () => {
      this.drawerDiffMode = !this.drawerDiffMode;
      this.renderSelectedFilePreview();
    });

    this.keysToggleBtn.addEventListener("click", () => {
      this.touchKeysForced = !this.touchKeysForced;
      const isLive = this.controller?.state.mode === "LIVE_TAKEOVER";
      this.touchKeysEl.classList.toggle("forced", isLive && this.touchKeysForced);
    });

    this.touchKeysEl.querySelectorAll<HTMLButtonElement>(".fc-key-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const raw = btn.dataset.seq ?? "";
        const seq = raw
          .replace(/\\x1b/g, "\x1b")
          .replace(/\\x03/g, "\x03")
          .replace(/\\t/g, "\t")
          .replace(/\\r/g, "\r");
        void this.controller?.handleTerminalInput(seq);
        this.term?.focus();
      });
    });

    this.challengeHintBtn.addEventListener("click", () => {
      this.hintOpen = !this.hintOpen;
      this.challengeHintTextEl.classList.toggle("fc-hidden", !this.hintOpen);
      this.challengeHintBtn.textContent = this.hintOpen ? "Hide Hint" : "💡 Hint";
    });

    this.challengeCheckBtn.addEventListener("click", () => {
      void this.controller?.checkChallenge().then((result) => {
        if (result) {
          this.emitLifecycle("forkcast:challenge-result", {
            passed: result.passed,
            exitCode: result.exitCode,
            output: result.output,
            checks: result.checks ?? [],
          });
        }
        if (this.drawerOpen) void this.refreshFilesDrawer();
        void this.saveLiveRecoverySnapshot();
      });
    });

    this.copyCmdBtn.addEventListener("click", async () => {
      if (!this.activeStepCommand) return;
      try {
        await navigator.clipboard?.writeText(this.activeStepCommand);
      } catch {
        // ignore clipboard errors
      }
      this.copyCmdBtn.textContent = "✓";
      if (this.copyCmdTimer !== null) clearTimeout(this.copyCmdTimer);
      this.copyCmdTimer = setTimeout(() => {
        this.copyCmdTimer = null;
        this.copyCmdBtn.textContent = "📋";
      }, 1200);
    });

    this.bannerRecallBtn.addEventListener("click", () => {
      if (this.activeStepCommand) {
        void this.controller?.prefillInTakeOver(this.activeStepCommand);
      }
    });

    this.recoveryRestoreBtn.addEventListener("click", () => {
      const saved = this.pendingRecoveryState;
      this.pendingRecoveryState = null;
      this.recoveryBarEl.classList.add("fc-hidden");
      if (saved) {
        void this.controller?.takeOver(saved);
      }
    });

    this.recoveryDismissBtn.addEventListener("click", () => {
      this.pendingRecoveryState = null;
      this.recoveryBarEl.classList.add("fc-hidden");
      this.clearLiveRecoverySnapshot();
    });

    this.shareBtn.addEventListener("click", async () => {
      const state = this.controller?.state;
      if (!state) return;
      const timeSec = Math.round(state.currentTime * 10) / 10;
      const takeover = state.mode === "LIVE_TAKEOVER";
      const event = new CustomEvent("forkcast-share", {
        detail: { timeSec, takeover },
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      const notHandled = this.dispatchEvent(event);
      if (notHandled) {
        const url = new URL(window.location.href);
        url.searchParams.set("t", String(timeSec));
        if (takeover) url.searchParams.set("takeover", "1");
        else url.searchParams.delete("takeover");
        try {
          await navigator.clipboard.writeText(url.toString());
        } catch {
          // ignore clipboard errors in restricted environments
        }
      }
      this.shareBtn.textContent = "✓";
      if (this.shareTimer !== null) clearTimeout(this.shareTimer);
      this.shareTimer = setTimeout(() => {
        this.shareTimer = null;
        this.shareBtn.textContent = "🔗";
      }, 1200);
    });

    this.takeOverBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.exportSubBtn.addEventListener("click", () => this.handleExportSubmission());
    this.posterPlayBtn.addEventListener("click", () => this.controller?.play());
    this.posterTakeOverBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.bannerRetryBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.resetFrameBtn.addEventListener("click", () => {
      this.clearLiveRecoverySnapshot();
      void this.controller?.resetFrame();
    });
    this.returnBtn.addEventListener("click", () => this.controller?.returnToCast());

    shell.tabIndex = 0;
    shell.addEventListener("keydown", (ev) => {
      const state = this.controller?.state;
      if (!state || state.mode === "LIVE_TAKEOVER" || state.mode === "LOADING_SANDBOX") return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (ev.key === " ") {
        ev.preventDefault();
        if (state.mode === "PLAYING") this.controller?.pause();
        else this.controller?.play();
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        this.controller?.seek(Math.max(0, state.currentTime - 3));
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        this.controller?.seek(Math.min(state.duration, state.currentTime + 3));
      } else if (ev.key === "t" || ev.key === "T") {
        ev.preventDefault();
        void this.controller?.takeOver();
      }
    });

    const seekFromPointer = (clientX: number) => {
      if (!this.controller || !this.currentCast) return;
      const rect = this.timelineEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      this.controller.seek(ratio * this.controller.state.duration);
    };

    this.timelineEl.addEventListener("pointerdown", (ev) => {
      if (!this.controller || !this.currentCast) return;
      const target = ev.target as HTMLElement;
      if (target.closest(".fc-cp-dot")) return;
      this.scrubbing = true;
      try {
        this.timelineEl.setPointerCapture?.(ev.pointerId);
      } catch {
        // ignore pointer capture errors in synthetic events
      }
      seekFromPointer(ev.clientX);
    });

    this.timelineEl.addEventListener("pointermove", (ev) => {
      if (!this.scrubbing) return;
      seekFromPointer(ev.clientX);
    });

    const endScrub = (ev: PointerEvent) => {
      if (!this.scrubbing) return;
      this.scrubbing = false;
      try {
        this.timelineEl.releasePointerCapture?.(ev.pointerId);
      } catch {
        // ignore
      }
    };
    this.timelineEl.addEventListener("pointerup", endScrub);
    this.timelineEl.addEventListener("pointercancel", endScrub);
  }

  private applyTheme(): void {
    const name = this.getAttribute("theme") ?? "tokyo-night";
    const theme = THEMES[name] ?? THEMES["tokyo-night"];
    if (theme.background) {
      this.shellEl.style.setProperty("--fc-bg", theme.background);
    }
    if (this.term) {
      this.term.options.theme = theme;
    }
  }

  private ensureTerminal(): void {
    if (this.term) return;
    const name = this.getAttribute("theme") ?? "tokyo-night";
    const theme = THEMES[name] ?? THEMES["tokyo-night"];
    const term = new Terminal({
      cols: 84,
      rows: 22,
      cursorBlink: true,
      fontSize: 13.5,
      lineHeight: 1.25,
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      theme,
      convertEol: false,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(this.termHostEl);
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const key = ev.key.toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && key === "c") {
        if (ev.shiftKey || term.hasSelection()) {
          const sel = term.getSelection();
          if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
          return false;
        }
        return true;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey && key === "v") {
        void navigator.clipboard
          ?.readText()
          .then((text) => {
            if (text) void this.controller?.handleTerminalInput(text);
          })
          .catch(() => {});
        return false;
      }
      return true;
    });
    term.onData((data) => {
      void this.controller
        ?.handleTerminalInput(data)
        .then(() => {
          if (data.includes("\r") || data.includes("\n")) {
            if (this.drawerOpen) void this.refreshFilesDrawer();
            void this.saveLiveRecoverySnapshot();
          }
        })
        .catch(() => {
          // errors are surfaced by the controller banner/capture hooks
        });
    });
    this.term = term;
    this.fitAddon = fitAddon;

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.adjustFontSizeForWidth();
        this.fitIfLive();
      });
      this.resizeObserver.observe(this.termHostEl);
    }
  }

  private adjustFontSizeForWidth(): void {
    if (!this.term) return;
    const width = this.termHostEl.clientWidth;
    if (!Number.isFinite(width) || width <= 0) return;
    const cols = this.currentCast?.meta.cols ?? 84;
    const ideal = Math.min(
      BASE_FONT_SIZE,
      Math.max(9.5, Math.floor((width / (cols * 0.62)) * 2) / 2),
    );
    const current = this.term.options.fontSize ?? BASE_FONT_SIZE;
    if (Math.abs(current - ideal) >= 0.5) {
      this.term.options.fontSize = ideal;
    }
  }

  private fitIfLive(): void {
    // v1 has a single terminal size. Lock Studio captures to it to keep full-screen
    // cursor positions and line wraps identical on replay.
    if (this.capture) return;
    if (!this.term || !this.fitAddon || this.controller?.state.mode !== "LIVE_TAKEOVER") return;
    if (this.termHostEl.getClientRects().length === 0) return;
    try {
      const dims = this.fitAddon.proposeDimensions();
      if (!dims) return;
      const cols = Math.max(40, dims.cols);
      const rows = Math.max(12, dims.rows);
      if (cols !== this.term.cols || rows !== this.term.rows) {
        this.term.resize(cols, rows);
        this.controller.resize(cols, rows);
      }
    } catch {
      // ignore fit errors when hidden
    }
  }

  private async loadFromUrl(url: string): Promise<void> {
    this.fetchAbort?.abort();
    const controller = new AbortController();
    this.fetchAbort = controller;
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      const text = await res.text();
      if (controller.signal.aborted) return;
      this.loadFromJsonText(text);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.showFatalError(`Failed to load recording from "${url}": ${msg}`);
    }
  }

  private loadFromJsonText(raw: string): void {
    try {
      const parsed = JSON.parse(raw);
      const validated = validateCast(parsed);
      if (!validated.ok) {
        this.showFatalError(`Invalid .fcast file:\n${validated.errors.join("\n")}`);
        return;
      }
      this.currentCast = validated.cast;
      this.activateCast(validated.cast);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showFatalError(`Could not parse .fcast JSON: ${msg}`);
    }
  }

  private showFatalError(message: string): void {
    this.termHostEl.classList.add("fc-hidden");
    this.errorPanelEl.classList.remove("fc-hidden");
    this.errorPanelEl.textContent = message;
  }

  private activateCast(cast: ForkCastFile): void {
    this.errorPanelEl.classList.add("fc-hidden");
    this.termHostEl.classList.remove("fc-hidden");
    this.ensureTerminal();

    const origin = cast.meta.branch;
    this.titleEl.textContent = origin
      ? `${cast.meta.title} ← ${origin.parentTitle} @ ${origin.parentTimeSec.toFixed(3)}s`
      : cast.meta.title;
    this.titleEl.title = this.titleEl.textContent;
    this.shareBtn.classList.toggle("fc-hidden", this.hasAttribute("hide-share"));
    this.term!.resize(cast.meta.cols, cast.meta.rows);

    this.controller?.dispose();
    const sink = {
      write: (data: string) => this.term?.write(data),
      reset: () => this.term?.reset(),
      clear: () => this.term?.clear(),
      focus: () => this.term?.focus(),
    };
    this.controller = new PlayerController(
      sink,
      this.adapter,
      (snapshot) => this.renderState(snapshot),
      this.capture ??
        (this.hasAttribute("allow-export-submission") ? this.createSubmissionCapture() : undefined),
    );
    this.submissionHandle?.reset();
    this.adjustFontSizeForWidth();
    this.updateExportSubmissionButton();
    const posterAttr = this.getAttribute("poster");
    const autoplay = this.getAttribute("autoplay") === "true";
    const startAtAttr = this.getAttribute("start-at");
    const parsedStart = startAtAttr !== null ? Number(startAtAttr) : NaN;
    const startAtSec = Number.isFinite(parsedStart) && parsedStart >= 0 ? parsedStart : null;
    const autoTakeOver = this.getAttribute("auto-takeover") === "true";

    let posterTimeSec: number | "auto" | null = "auto";
    if (
      autoplay ||
      startAtSec !== null ||
      autoTakeOver ||
      posterAttr === "none" ||
      posterAttr === "false"
    ) {
      posterTimeSec = null;
    } else if (posterAttr && posterAttr !== "auto") {
      const parsed = Number(posterAttr);
      posterTimeSec = Number.isFinite(parsed) && parsed >= 0 ? parsed : "auto";
    }
    this.lastDrawerKey = "";
    this.selectedFilePath = null;
    this.hintOpen = false;
    this.lastSuggestionsKey = "";
    this.lastMode = "IDLE";
    this.controller.load(cast, { posterTimeSec, startAtSec, autoTakeOver });
    this.renderCheckpointDots(cast);
    this.loadLiveRecoverySnapshot(cast);

    if (autoplay && !autoTakeOver) {
      this.controller.play();
    }
  }

  private isSessionPersistenceEnabled(): boolean {
    return (
      !this.capture &&
      !this.hasAttribute("allow-export-submission") &&
      this.getAttribute("persist-session") !== "false"
    );
  }

  private getSessionStorageKey(cast: ForkCastFile): string {
    return `forkcast:live:${cast.meta.id ?? `${cast.meta.title}::${cast.meta.createdAt}`}`;
  }

  private async saveLiveRecoverySnapshot(): Promise<void> {
    if (!this.currentCast || !this.controller || !this.isSessionPersistenceEnabled()) return;
    if (this.controller.state.mode !== "LIVE_TAKEOVER") return;
    try {
      const state = await this.controller.exportLiveState();
      if (!state) return;
      const serialized = JSON.stringify({ state, savedAt: Date.now() });
      if (serialized.length > MAX_SESSION_PERSIST_BYTES) return;
      window.sessionStorage.setItem(this.getSessionStorageKey(this.currentCast), serialized);
    } catch {
      // ignore storage quota/privacy errors
    }
  }

  private loadLiveRecoverySnapshot(cast: ForkCastFile): void {
    this.pendingRecoveryState = null;
    this.recoveryBarEl.classList.add("fc-hidden");
    if (!this.isSessionPersistenceEnabled()) return;
    try {
      const raw = window.sessionStorage.getItem(this.getSessionStorageKey(cast));
      if (!raw) return;
      const parsed = JSON.parse(raw) as { state?: SandboxState };
      if (
        parsed?.state &&
        typeof parsed.state.cwd === "string" &&
        parsed.state.files &&
        typeof parsed.state.files === "object"
      ) {
        this.pendingRecoveryState = parsed.state;
        this.recoveryBarEl.classList.remove("fc-hidden");
      }
    } catch {
      // ignore malformed or restricted sessionStorage
    }
  }

  private clearLiveRecoverySnapshot(): void {
    if (!this.currentCast) return;
    try {
      window.sessionStorage.removeItem(this.getSessionStorageKey(this.currentCast));
    } catch {
      // ignore
    }
  }

  private emitLifecycle(name: string, detail: Record<string, unknown>): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private async refreshFilesDrawer(): Promise<void> {
    if (!this.controller) return;
    const seq = ++this.drawerRefreshSeq;
    const items = await this.controller.getWorkspaceFiles();
    if (seq !== this.drawerRefreshSeq) return;
    this.cachedFiles = items;
    this.filesToggleBtn.textContent = `📁 Files (${items.filter((i) => i.status !== "deleted").length})`;
    this.filesListEl.innerHTML = "";

    if (items.length === 0) {
      this.filePreviewEl.textContent = "(workspace is empty)";
      return;
    }

    if (!this.selectedFilePath || !items.some((i) => i.path === this.selectedFilePath)) {
      const preferred =
        items.find((i) => i.status !== "unchanged" && i.entry !== null) ??
        items.find((i) => i.entry !== null) ??
        items[0];
      this.selectedFilePath = preferred.path;
    }

    for (const item of items) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `fc-file-row ${item.path === this.selectedFilePath ? "active" : ""} ${item.status === "deleted" ? "deleted" : ""}`;
      const shortPath = item.path.replace(/^\/workspace\//, "");
      const pathSpan = document.createElement("span");
      pathSpan.className = "fc-file-path";
      pathSpan.textContent = shortPath;
      pathSpan.title = item.path;
      row.appendChild(pathSpan);

      if (item.status !== "unchanged") {
        const badge = document.createElement("span");
        badge.className = `fc-file-badge ${item.status}`;
        badge.textContent = item.status === "added" ? "+" : item.status === "modified" ? "~" : "-";
        row.appendChild(badge);
      }

      row.addEventListener("click", () => {
        this.selectedFilePath = item.path;
        this.renderSelectedFilePreview();
        this.filesListEl.querySelectorAll(".fc-file-row").forEach((el, idx) => {
          el.classList.toggle("active", this.cachedFiles[idx]?.path === item.path);
        });
      });
      this.filesListEl.appendChild(row);
    }

    this.renderSelectedFilePreview();
  }

  private renderSelectedFilePreview(): void {
    const item = this.cachedFiles.find((i) => i.path === this.selectedFilePath);
    if (!item) {
      this.filesDiffBtn.classList.add("fc-hidden");
      this.filePreviewEl.textContent = "Select a file to preview.";
      return;
    }
    const isBinary = (e?: WorkspaceFileItem["entry"]) =>
      e !== null && e !== undefined && typeof e === "object";
    const canDiff =
      item.status !== "unchanged" && !isBinary(item.entry) && !isBinary(item.prevEntry);
    this.filesDiffBtn.classList.toggle("fc-hidden", !canDiff);
    this.filesDiffBtn.textContent = this.drawerDiffMode ? "Raw" : "Diff";

    if (canDiff && this.drawerDiffMode) {
      const before = typeof item.prevEntry === "string" ? item.prevEntry : "";
      const after = typeof item.entry === "string" ? item.entry : "";
      const diff = computeLineDiff(before, after);
      if (diff) {
        this.filePreviewEl.replaceChildren();
        for (const line of diff) {
          const span = document.createElement("span");
          span.className = `fc-diff-${line.kind}`;
          const sign = line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " ";
          span.textContent = `${sign} ${line.text}\n`;
          this.filePreviewEl.appendChild(span);
        }
        return;
      }
    }

    if (item.entry === null) {
      this.filePreviewEl.textContent = `[deleted in this step]\n${item.path}`;
      return;
    }
    if (typeof item.entry === "string") {
      this.filePreviewEl.textContent = item.entry.length > 0 ? item.entry : "(empty file)";
    } else {
      this.filePreviewEl.textContent = `[binary · ${Math.round((item.entry.data.length * 3) / 4)} bytes]`;
    }
  }

  private renderCheckpointDots(cast: ForkCastFile): void {
    this.checkpointsEl.innerHTML = "";
    const state = this.controller?.state;
    const duration = state?.duration || 1;
    cast.checkpoints.forEach((cp, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fc-cp-dot";
      btn.classList.toggle("active", idx === state?.activeCheckpointIndex);
      btn.dataset.cpIndex = String(idx);
      const pct = Math.max(0, Math.min(100, (cp.timeSec / duration) * 100));
      btn.style.left = `${pct}%`;
      const caption = [cp.label, cp.command].filter(Boolean).join(" — ") || cp.id;
      btn.title = `${caption} (${formatClock(cp.timeSec)})`;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.controller?.seek(cp.timeSec);
      });
      this.checkpointsEl.appendChild(btn);
    });
  }

  private renderState(snap: PlayerSnapshot): void {
    const pct =
      snap.duration > 0 ? Math.max(0, Math.min(100, (snap.currentTime / snap.duration) * 100)) : 0;
    this.fillEl.style.width = `${pct}%`;
    this.timeEl.textContent = `${formatClock(snap.currentTime)} / ${formatClock(snap.duration)}`;
    this.timelineEl.setAttribute("aria-valuemax", String(Math.round(snap.duration * 100) / 100));
    this.timelineEl.setAttribute("aria-valuenow", String(Math.round(snap.currentTime * 100) / 100));
    this.timelineEl.setAttribute(
      "aria-valuetext",
      `${formatClock(snap.currentTime)} of ${formatClock(snap.duration)}`,
    );
    this.speedBtn.textContent = `${snap.speed}x`;

    const isLive = snap.mode === "LIVE_TAKEOVER";
    const isLoading = snap.mode === "LOADING_SANDBOX";
    const isPlaying = snap.mode === "PLAYING";

    this.playBtn.textContent = isPlaying ? "⏸ Pause" : "▶ Play";
    this.playBtn.disabled = isLive || isLoading;
    this.speedBtn.disabled = isLive || isLoading;

    this.takeOverBtn.classList.toggle("fc-hidden", isLive);
    this.takeOverBtn.disabled = isLoading;
    this.takeOverBtn.textContent = isLoading ? "Loading WASM…" : "⚡ Take Over";

    this.resetFrameBtn.classList.toggle("fc-hidden", !isLive);
    this.keysToggleBtn.classList.toggle("fc-hidden", !isLive);
    this.returnBtn.classList.toggle("fc-hidden", !isLive && !isLoading);

    this.touchKeysEl.classList.toggle("fc-hidden", !isLive);
    this.touchKeysEl.classList.toggle("live", isLive);
    this.touchKeysEl.classList.toggle("forced", isLive && this.touchKeysForced);

    if (snap.activeCaption) {
      this.captionBarEl.classList.remove("fc-hidden");
      this.captionBarEl.textContent = `💬 ${snap.activeCaption}`;
    } else {
      this.captionBarEl.classList.add("fc-hidden");
    }

    this.badgeEl.className = `fc-badge ${isLive ? "live" : isLoading ? "loading" : "replay"}`;
    this.badgeTextEl.textContent = isLive
      ? `LIVE ${snap.isPtyMode ? "PTY" : "WASM"} · ${snap.cwd}`
      : isLoading
        ? "LOADING WASM"
        : "REPLAY";

    this.posterOverlayEl.classList.toggle("fc-hidden", !snap.hasPoster);
    this.filesToggleBtn.textContent = `📁 Files (${snap.fileCount})`;

    if (snap.challenge) {
      this.challengeBarEl.classList.remove("fc-hidden");
      this.challengeBarEl.className = `fc-challenge-bar ${snap.challengeStatus === "passed" ? "passed" : snap.challengeStatus === "failed" ? "failed" : ""}`;
      this.challengeGoalEl.textContent = `🎯 ${snap.challenge.goal}`;
      this.challengeCheckBtn.disabled = snap.challengeStatus === "checking" || isLoading;
      this.challengeCheckBtn.textContent =
        snap.challengeStatus === "checking" ? "Checking…" : "✓ Check Solution";

      if (snap.challenge.hint) {
        this.challengeHintBtn.classList.remove("fc-hidden");
        this.challengeHintBtn.textContent = this.hintOpen ? "Hide Hint" : "💡 Hint";
        this.challengeHintTextEl.textContent = `Hint: ${snap.challenge.hint}`;
        this.challengeHintTextEl.classList.toggle("fc-hidden", !this.hintOpen);
      } else {
        this.challengeHintBtn.classList.add("fc-hidden");
        this.challengeHintTextEl.classList.add("fc-hidden");
      }

      if (snap.challengeStatus === "idle") {
        this.challengeStatusEl.classList.add("fc-hidden");
      } else {
        this.challengeStatusEl.classList.remove("fc-hidden");
        this.challengeStatusEl.className = `fc-challenge-status ${snap.challengeStatus}`;
        if (snap.challengeStatus === "passed") {
          this.challengeStatusEl.textContent = "✓ Solved!";
        } else if (snap.challengeStatus === "failed") {
          this.challengeStatusEl.textContent = snap.challengeMessage || "Not quite yet";
        } else {
          this.challengeStatusEl.textContent = "Checking…";
        }
      }

      if (snap.challengeChecks.length > 0) {
        this.challengeChecksEl.classList.remove("fc-hidden");
        this.challengeChecksEl.replaceChildren();
        for (const chk of snap.challengeChecks) {
          const item = document.createElement("span");
          item.className = `fc-check-item ${chk.passed ? "passed" : "failed"}`;
          item.textContent = `${chk.passed ? "✓" : "✗"} ${chk.label}`;
          if (chk.output) item.title = chk.output;
          this.challengeChecksEl.appendChild(item);
        }
      } else {
        this.challengeChecksEl.classList.add("fc-hidden");
      }
    } else {
      this.challengeBarEl.classList.add("fc-hidden");
      this.challengeChecksEl.classList.add("fc-hidden");
    }

    this.activeStepCommand = snap.activeCheckpoint?.command?.trim() ?? "";
    this.copyCmdBtn.classList.toggle("fc-hidden", this.activeStepCommand.length === 0);

    this.renderSuggestions(snap.suggestions);

    const prevMode = this.lastMode;
    if (prevMode === "LIVE_TAKEOVER" && !isLive && this.currentCast && this.term) {
      this.term.resize(this.currentCast.meta.cols, this.currentCast.meta.rows);
    } else if (prevMode !== "LIVE_TAKEOVER" && isLive) {
      this.fitIfLive();
    }
    if (prevMode !== snap.mode) {
      if (snap.mode === "PLAYING") {
        this.emitLifecycle("forkcast:play", {
          currentTime: snap.currentTime,
          duration: snap.duration,
        });
      } else if (prevMode === "PLAYING" && snap.mode === "PAUSED") {
        this.emitLifecycle("forkcast:pause", {
          currentTime: snap.currentTime,
          duration: snap.duration,
        });
      } else if (snap.mode === "LOADING_SANDBOX") {
        this.takeOverStartedAt =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        this.pendingRecoveryState = null;
        this.recoveryBarEl.classList.add("fc-hidden");
        this.emitLifecycle("forkcast:takeover-start", {
          currentTime: snap.currentTime,
          checkpointId: snap.activeCheckpoint?.id ?? null,
        });
      } else if (snap.mode === "LIVE_TAKEOVER") {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        this.emitLifecycle("forkcast:takeover-ready", {
          currentTime: snap.currentTime,
          checkpointId: snap.activeCheckpoint?.id ?? null,
          durationMs: Math.max(0, Math.round(now - this.takeOverStartedAt)),
          isPtyMode: snap.isPtyMode,
          isWorkerFallback: snap.isWorkerFallback,
        });
      } else if (prevMode === "LOADING_SANDBOX" && snap.mode === "PAUSED" && snap.errorMessage) {
        this.emitLifecycle("forkcast:takeover-error", {
          currentTime: snap.currentTime,
          message: snap.errorMessage,
        });
      } else if (prevMode === "LIVE_TAKEOVER" && (snap.mode === "PAUSED" || snap.mode === "IDLE")) {
        this.emitLifecycle("forkcast:takeover-end", {
          currentTime: snap.currentTime,
        });
      }
    }
    this.lastMode = snap.mode;

    if (this.drawerOpen) {
      const drawerKey = isLive
        ? `LIVE:${snap.fileCount}:${snap.cwd}`
        : `${snap.mode}:${snap.activeCheckpointIndex}:${snap.fileCount}`;
      if (drawerKey !== this.lastDrawerKey) {
        this.lastDrawerKey = drawerKey;
        void this.refreshFilesDrawer();
      }
    }

    if (snap.errorMessage) {
      this.bannerEl.hidden = false;
      this.bannerEl.className = "fc-banner error";
      this.bannerTextEl.textContent = snap.errorMessage;
      this.bannerRecallBtn.classList.add("fc-hidden");
      this.bannerRetryBtn.classList.remove("fc-hidden");
    } else if (isLive) {
      this.bannerEl.hidden = false;
      this.bannerEl.className = "fc-banner info";
      const base = snap.activeCheckpoint
        ? `Forked after ${snap.activeCheckpoint.command || snap.activeCheckpoint.label || snap.activeCheckpoint.id} (${formatClock(snap.currentTime)})`
        : `Forked at initial state (${formatClock(snap.currentTime)})`;
      this.bannerTextEl.textContent = snap.isWorkerFallback
        ? `${base} · main-thread fallback`
        : base;
      this.bannerRecallBtn.classList.toggle("fc-hidden", this.activeStepCommand.length === 0);
      this.bannerRetryBtn.classList.add("fc-hidden");
    } else if (isLoading && snap.loadingMessage) {
      this.bannerEl.hidden = false;
      this.bannerEl.className = "fc-banner loading";
      this.bannerTextEl.textContent = snap.loadingMessage;
      this.bannerRecallBtn.classList.add("fc-hidden");
      this.bannerRetryBtn.classList.add("fc-hidden");
    } else {
      this.bannerEl.hidden = true;
      this.bannerRecallBtn.classList.add("fc-hidden");
      this.bannerRetryBtn.classList.add("fc-hidden");
    }

    const dots = this.checkpointsEl.querySelectorAll<HTMLButtonElement>(".fc-cp-dot");
    dots.forEach((dot, idx) => {
      dot.classList.toggle("active", idx === snap.activeCheckpointIndex);
    });
  }

  private renderSuggestions(suggestions: string[]): void {
    const hidden = this.hasAttribute("hide-suggestions") || suggestions.length === 0;
    this.suggestionsBarEl.classList.toggle("fc-hidden", hidden);
    if (hidden) return;
    const key = suggestions.join("\0");
    if (key === this.lastSuggestionsKey) return;
    this.lastSuggestionsKey = key;
    this.suggestionsChipsEl.innerHTML = "";
    for (const cmd of suggestions) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "fc-sug-chip";
      chip.textContent = cmd;
      chip.title = "Take over in live WASM PTY and run this command";
      chip.addEventListener("click", async () => {
        const orig = chip.textContent;
        chip.disabled = true;
        chip.textContent = `Running: ${orig}`;
        try {
          await this.runInTakeOver(cmd);
        } finally {
          chip.disabled = false;
          chip.textContent = orig;
        }
      });
      this.suggestionsChipsEl.appendChild(chip);
    }
  }
}

export function registerForkCastElement(tagName = "fork-cast"): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, ForkCastElement);
  }
}
