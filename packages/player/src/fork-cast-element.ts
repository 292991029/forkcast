import {
  type ForkCastFile,
  type SandboxAdapter,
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

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export class ForkCastElement extends HTMLElement {
  static get observedAttributes(): string[] {
    return ["src", "autoplay", "theme", "poster", "start-at", "auto-takeover", "hide-suggestions"];
  }

  private readonly shadow: ShadowRoot;
  private term: Terminal | null = null;
  private fitAddon: FitAddon | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private controller: PlayerController | null = null;
  private capture?: TakeoverCapture;
  private adapter: SandboxAdapter = new WorkerBashkitAdapter();
  private currentCast: ForkCastFile | null = null;
  private mounted = false;
  private fetchAbort: AbortController | null = null;
  private drawerOpen = false;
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
  private bannerEl!: HTMLElement;
  private bannerTextEl!: HTMLElement;
  private bannerRetryBtn!: HTMLButtonElement;
  private termHostEl!: HTMLElement;
  private filesDrawerEl!: HTMLElement;
  private filesListEl!: HTMLElement;
  private filePreviewEl!: HTMLElement;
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
  private shareBtn!: HTMLButtonElement;
  private keysToggleBtn!: HTMLButtonElement;
  private takeOverBtn!: HTMLButtonElement;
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

    if (this.currentCast) {
      this.activateCast(this.currentCast);
      return;
    }

    const src = this.getAttribute("src");
    if (src) {
      void this.loadFromUrl(src);
      return;
    }

    const inlineScript = this.querySelector('script[type="application/json"]');
    if (inlineScript?.textContent?.trim()) {
      this.loadFromJsonText(inlineScript.textContent);
    }
  }

  disconnectedCallback(): void {
    this.mounted = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.controller?.dispose();
    this.controller = null;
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
    }
  }

  setAdapter(adapter: SandboxAdapter): void {
    this.adapter = adapter;
    if (this.controller && this.currentCast) {
      this.activateCast(this.currentCast);
    }
  }

  /** Configure before loading a recording. Disabled by default. */
  setTakeoverCapture(capture: TakeoverCapture): void {
    this.capture = capture;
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
      </div>
      <div class="fc-banner info" hidden>
        <span class="fc-banner-text"></span>
        <button type="button" class="fc-btn fc-banner-retry fc-hidden">Retry</button>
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
            <button type="button" class="fc-btn tiny fc-files-refresh" title="Refresh files">↻</button>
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
          <button type="button" class="fc-btn fc-share" title="Copy link to current frame">🔗</button>
          <button type="button" class="fc-btn fc-keys-toggle fc-hidden" title="Toggle quick terminal keys">⌨</button>
          <button type="button" class="fc-btn primary fc-takeover">⚡ Take Over</button>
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
    this.bannerEl = shell.querySelector(".fc-banner")!;
    this.bannerTextEl = shell.querySelector(".fc-banner-text")!;
    this.bannerRetryBtn = shell.querySelector(".fc-banner-retry")!;
    this.termHostEl = shell.querySelector(".fc-term-host")!;
    this.filesDrawerEl = shell.querySelector(".fc-files-drawer")!;
    this.filesListEl = shell.querySelector(".fc-files-list")!;
    this.filePreviewEl = shell.querySelector(".fc-file-preview")!;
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
    this.shareBtn = shell.querySelector(".fc-share")!;
    this.keysToggleBtn = shell.querySelector(".fc-keys-toggle")!;
    this.takeOverBtn = shell.querySelector(".fc-takeover")!;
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
      void this.controller?.checkChallenge().then(() => {
        if (this.drawerOpen) void this.refreshFilesDrawer();
      });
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
      setTimeout(() => {
        this.shareBtn.textContent = "🔗";
      }, 1200);
    });

    this.takeOverBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.posterPlayBtn.addEventListener("click", () => this.controller?.play());
    this.posterTakeOverBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.bannerRetryBtn.addEventListener("click", () => void this.controller?.takeOver());
    this.resetFrameBtn.addEventListener("click", () => void this.controller?.resetFrame());
    this.returnBtn.addEventListener("click", () => this.controller?.returnToCast());

    shell.tabIndex = 0;
    shell.addEventListener("keydown", (ev) => {
      const state = this.controller?.state;
      if (!state || state.mode === "LIVE_TAKEOVER" || state.mode === "LOADING_SANDBOX") return;
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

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
    term.onData((data) => {
      void this.controller?.handleTerminalInput(data).then(() => {
        if (this.drawerOpen && (data.includes("\r") || data.includes("\n"))) {
          void this.refreshFilesDrawer();
        }
      });
    });
    this.term = term;
    this.fitAddon = fitAddon;

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.fitIfLive();
      });
      this.resizeObserver.observe(this.termHostEl);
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
      this.capture,
    );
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

    if (autoplay && !autoTakeOver) {
      this.controller.play();
    }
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
      this.filePreviewEl.textContent = "Select a file to preview.";
      return;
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
    } else {
      this.challengeBarEl.classList.add("fc-hidden");
    }

    this.renderSuggestions(snap.suggestions);

    if (this.lastMode === "LIVE_TAKEOVER" && !isLive && this.currentCast && this.term) {
      this.term.resize(this.currentCast.meta.cols, this.currentCast.meta.rows);
    } else if (this.lastMode !== "LIVE_TAKEOVER" && isLive) {
      this.fitIfLive();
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
      this.bannerRetryBtn.classList.remove("fc-hidden");
    } else if (isLive) {
      this.bannerEl.hidden = false;
      this.bannerEl.className = "fc-banner info";
      this.bannerTextEl.textContent = snap.activeCheckpoint
        ? `Forked after ${snap.activeCheckpoint.command || snap.activeCheckpoint.label || snap.activeCheckpoint.id} (${formatClock(snap.currentTime)})`
        : `Forked at initial state (${formatClock(snap.currentTime)})`;
      this.bannerRetryBtn.classList.add("fc-hidden");
    } else if (isLoading && snap.loadingMessage) {
      this.bannerEl.hidden = false;
      this.bannerEl.className = "fc-banner loading";
      this.bannerTextEl.textContent = snap.loadingMessage;
      this.bannerRetryBtn.classList.add("fc-hidden");
    } else {
      this.bannerEl.hidden = true;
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
