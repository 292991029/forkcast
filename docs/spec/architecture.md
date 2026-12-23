# ForkCast Architecture & Interface Contracts

## 1. Unidirectional Workspace DAG

ForkCast enforces a strict one-way dependency graph across workspaces:

```mermaid
flowchart LR
    Core["@forkcast/core\n(runtime-agnostic)"] --> Player["@forkcast/player\n(state machine + <fork-cast>)"]
    Player --> Studio["@forkcast/studio\n(static showcase + authoring)"]
    Core --> CLI["forkcast CLI\n(packages/core/bin/forkcast.mjs)"]
```

- **`@forkcast/core`** MUST NOT import DOM globals, `window`, `document`, or `@xterm/xterm`. It must remain executable in browsers, Web Workers, and Node.js CLI environments.
- **`@forkcast/player`** owns playback timing orchestration, the takeover state machine, `LineEditor` fallback, and the `<fork-cast>` Custom Element with Shadow DOM isolation.
- **`@forkcast/studio`** consumes `@forkcast/core` and `@forkcast/player` and republishes `packages/player/dist/embed/` under `dist/embed/` for static hosting.

---

## 2. Sandbox Adapter Contracts (`@forkcast/core`)

```ts
export interface VerifyResult {
  passed: boolean;
  output: string;
  exitCode: number;
}

export interface PtySession {
  send(data: string): Promise<PtyOutput>;
  resize(cols: number, rows: number): void;
  isAlternateScreen(): boolean;
  readFiles?(): Promise<Record<string, FileEntry>>;
  readWorkspace?(): Promise<{ files: Record<string, FileEntry>; dirs: string[] }>;
  verifyCommand?(command: string): Promise<VerifyResult>;
  dispose(): void;
}

export interface SandboxSession {
  execute(command: string): Promise<ExecResult>;
  getState(): Promise<SandboxState>;
  listDir(path: string): Promise<string[]>;
  dispose(): void;
}

export interface SandboxAdapter {
  readonly id: string;
  init(onProgress?: (status: string) => void): Promise<void>;
  prefetch?(): Promise<void>;
  createSession(initialState: SandboxState): Promise<SandboxSession>;
  createPtySession?(
    initialState: SandboxState,
    size: { cols: number; rows: number }
  ): Promise<PtySession>;
}
```

### Adapter Invariants

1. **Lazy Singleton `init()`**: Adapters MUST NOT fetch or instantiate WASM before `init()` (or `prefetch()`) is called. Failed `init()` attempts MUST clear cached rejected promises so subsequent retries succeed.
2. **Non-Poisoning `prefetch()`**: Background hover/focus prefetching MUST swallow errors silently and never poison future `init()` calls.
3. **Idempotent `dispose()`**: Calling `dispose()` more than once MUST be a safe no-op and release underlying WASM handles (`free()`).
4. **Non-Intrusive Challenge Verification**: `PtySession.verifyCommand()` inspects a snapshot clone of the live workspace inside a fresh command runner (`Bash`) without disrupting the interactive PTY shell or alternate screen.
5. **Binary-Safe Base64 Encoding**: `bytesToBase64()` MUST chunk byte arrays (e.g., `0x8000` bytes per chunk) to avoid call-stack overflow and quadratic string concatenation on large binary files.
6. **OSC 7 Live `cwd` Sync**: `BashkitWasmAdapter.createPtySession()` sets a default `PS1` emitting OSC 7 (`\x1b]7;file://localhost\w\x07$ `) when `env.PS1` is unset, strips the sequence before returning terminal bytes, and reports normalized `cwd` on `PtyOutput`.
7. **Dedicated Web Worker Isolation (`WorkerBashkitAdapter`)**: Default browser adapter runs `BashkitWasmAdapter` inside `bashkit-worker.js` over typed `postMessage` RPC (zero `SharedArrayBuffer` / `COOP` / `COEP`). Each `<fork-cast>` element owns an isolated `WorkerBashkitAdapter` (disposed on `disconnectedCallback()`), so hard-timeout restarts never disrupt sibling embeds. On hard timeout (`commandTimeoutMs + hardTimeoutBufferMs`), it calls `worker.terminate()`, clears `initPromise`, respawns a fresh worker, and re-hydrates from the last committed `SandboxState`. Init, `sessionGetState`, `ptyReadWorkspace`, and `ptyVerifyCommand` RPCs all carry explicit timeouts. It falls back to in-thread `BashkitWasmAdapter` when `Worker` is unavailable (Node/jsdom), JS plugins/custom loaders are mounted, or worker load/init fails.

---

## 3. Player State Machine (`PlayerController`)

Studio Showcase opts into `setTakeoverCapture` before loading the cast. The controller forwards PTY output and serialized workspace snapshots to the Studio branch panel. The panel owns local persistence, import, export and recovery. Neither the core nor the standalone player accesses local draft storage. Recording keeps terminal dimensions fixed for v1 playback. The Worker saves a restart point after each completed workspace read.

Studio keeps a live append-only timeline with cumulative validation. IndexedDB holds small draft summaries, immutable initial states, and ordered event/checkpoint segments. A read-write transaction checks the prior revision, appends the unsaved suffix, and updates the summary. Only the transaction completion event confirms a save. The library lists summaries on page load and validates the full recording on demand. Old localStorage entries are removed after a successful migration when autosave is enabled.

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PLAYING: play()
    PLAYING --> PAUSED: pause() / complete
    PAUSED --> PLAYING: play()
    IDLE --> LOADING_SANDBOX: takeOver()
    PAUSED --> LOADING_SANDBOX: takeOver()
    PLAYING --> LOADING_SANDBOX: takeOver()
    LOADING_SANDBOX --> LIVE_TAKEOVER: session ready
    LOADING_SANDBOX --> PAUSED: init/session error
    LIVE_TAKEOVER --> LIVE_TAKEOVER: resetFrame()
    LIVE_TAKEOVER --> PAUSED: returnToCast() / PTY exit
```

### Concurrency & Terminal Invariants

1. **Monotonic `takeOverEpoch` Race Guard**: Every state-changing lifecycle operation (`load`, `takeOver`, `resetFrame`, `returnToCast`, `dispose`) increments `takeOverEpoch`. Any async continuation observing a stale epoch MUST discard its output and immediately `dispose()` any newly allocated session.
2. **Serialized PTY Input Queue**: `handleTerminalInput()` chains PTY `send()` calls on a per-session promise queue (`ptySendQueue`) so rapid typing or pastes execute strictly in FIFO order without interleaving WASM `send()` / `runUntilIdle()` calls. The queue resets when the session is disposed.
3. **Alternate Screen Cleanup**: When `resetFrame()` or `returnToCast()` tears down a `PtySession` whose `isAlternateScreen()` returns `true` (e.g., user is inside `vi` or `less`), the controller writes `\x1b[?1049l\x1b[0m` to exit the alternate screen buffer before rendering the reset divider or replaying the cast frame.
4. **Single Terminal Canvas**: Playback and live takeover share a single `xterm.js` instance and theme. Replay keeps `cast.meta.cols × cast.meta.rows` fixed for faithful ANSI layout.

---

## 4. Standalone Embed Bundle Contract (`<fork-cast>`)

- Entry point: `packages/player/dist/embed/forkcast-player.js` (ES module, `base: "./"`).
- **Zero Upfront WASM**: `forkcast-player.js` MUST load `@everruns/bashkit-wasm` only via dynamic `import()`. It MUST NOT contain static references to `bashkit_wasm_bg.wasm`.
- **Relative Asset Resolution**: Lazy chunks MUST resolve `.wasm` assets relative to `import.meta.url` (never hardcoded root-absolute `"/assets/..."` URLs), enabling GitHub Pages subpaths and cross-origin embedding.
- **Shadow DOM Isolation**: All terminal and control-bar styles (`xterm.css` + `PLAYER_STYLES`) live inside the component's open ShadowRoot. Theme customization uses `--fc-*` CSS custom properties and the `theme` attribute (`tokyo-night`, `catppuccin`, `dracula`).
- **Prefetch Triggers**: Hover (`pointerenter`) and keyboard `focus` on Take Over buttons invoke `adapter.prefetch?.()` to warm the WASM download ahead of click. Authors may opt into viewport prefetch via `prefetch="viewport"` (uses `IntersectionObserver` + `requestIdleCallback`; disabled by default to preserve zero upfront WASM fetches).
- **Worker Fallback Notice**: Adapters may implement `isUsingFallback?(): boolean`. When true during `LIVE_TAKEOVER`, the live banner appends ` · main-thread fallback`.
- **Poster Frame**: `poster="auto"` (default) synchronously renders the first checkpoint (or up to 2s) in `IDLE` mode without initializing WASM; clicking Play rewinds to `0:00`.
- **Deep-Link & Display Attributes**:
  - `start-at="<sec>"`: opens directly at the specified timestamp with the poster overlay hidden.
  - `auto-takeover="true"`: immediately enters `LIVE_TAKEOVER` once loaded.
  - `hide-suggestions`: suppresses the built-in `meta.suggestions` command chip bar.
  - `prefetch="viewport"`: warms WASM on idle after entering the viewport.
  - `persist-session="false"`: disables default `sessionStorage` live-session recovery (also disabled automatically when Studio capture or `allow-export-submission` is active).
- **Custom Events**: `forkcast-share` (cancelable, composed) fires when clicking the share button with `{ detail: { timeSec, takeover } }`. If not prevented, `<fork-cast>` copies a `?t=...` URL to the clipboard.
- **Workspace File Drawer & Responsive Fit**: Displays `/workspace` files with diff badges (`+` / `~` / `-`) and a built-in bounded LCS **Diff / Raw** toggle for changed text files, refreshing on checkpoint/live changes with sequence-number race protection. During `LIVE_TAKEOVER`, `@xterm/addon-fit` + `ResizeObserver` adapt terminal dimensions (clamped to `>= 40×12`) and restore `cast.meta.cols × cast.meta.rows` on return to replay.
- **URL-Hash Sharing & Secret Scanning (`@forkcast/core`)**: `encodeCastToHash()` / `decodeCastFromHash()` provide zero-backend `#cast=...` sharing (`z1.` `deflate-raw` with `10 MiB` decompression cap, plus `r1.` raw fallback). `scanCastForSecrets()` checks recordings for common credentials/keys with redacted previews before export or sharing.
