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

---

## 3. Player State Machine (`PlayerController`)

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
- **Prefetch Triggers**: Hover (`pointerenter`) and keyboard `focus` on Take Over buttons invoke `adapter.prefetch?.()` to warm the WASM download ahead of click.
- **Poster Frame**: `poster="auto"` (default) synchronously renders the first checkpoint (or up to 2s) in `IDLE` mode without initializing WASM; clicking Play rewinds to `0:00`.
