# ForkCast Design Document

**Date:** 2026-12-23  
**Status:** Superseded by `docs/spec/` (Historical MVP Design)  
**Project Directory:** `d:\agy develop\forkcast`  
**License:** MIT *(agent call)*

> **Note:** This historical MVP design document is superseded by the canonical specifications in [`docs/spec/fcast-v1.md`](../../spec/fcast-v1.md), [`docs/spec/architecture.md`](../../spec/architecture.md), and [`docs/spec/engineering-standards.md`](../../spec/engineering-standards.md).

---

## 1. Intent & Why

Technical blogs, open-source READMEs, and CLI documentation rely on static code blocks, GIFs, or `asciinema` recordings to demonstrate command-line workflows. All of these are strictly **passive**: a reader watching a 60-second demo cannot pause at `0:24` to inspect the generated files, tweak a command flag, or try an alternative pipeline without installing tools locally and reproducing every prior step by hand. Cloud sandboxes (Killercoda, Codespaces) solve interactivity, but require server infrastructure, billing, slow cold starts, and cannot be embedded into static docs or GitHub Pages.

**ForkCast** bridges this gap: it is a 100% client-side, zero-backend terminal replay player and authoring studio. By default, it plays lightweight text recordings like `asciinema` with instant page load. At any moment, the viewer can click **Pause & Take Over** to lazy-load an in-browser WebAssembly Bash sandbox pre-hydrated with the exact filesystem, working directory, and environment variables of that moment in the recording—turning the player in-place into a live interactive shell.

### Who It Serves
- **Readers / Learners:** Inspect files, tweak flags, test hypotheses, and break things safely in their own browser tab, then return to the recording with one click.
- **CLI Authors / Technical Bloggers / Educators:** Record or script interactive terminal demos and embed them into static Markdown sites, docs, or GitHub Pages with a single `<fork-cast>` custom element and zero backend ops.

### What Success Looks Like
1. Opening a static page (e.g., GitHub Pages) renders a crisp terminal replay immediately without downloading WASM upfront.
2. Clicking **Take Over** at any timestamp loads the WASM sandbox once (cached thereafter), restores that checkpoint's exact files, `cwd`, and `env`, and drops the user into a responsive interactive shell inside the same terminal pane.
3. No `COOP`/`COEP` HTTP headers or `SharedArrayBuffer` are required, so embedding works on standard static hosts and iframes.
4. Authors can create valid `.fcast` recordings directly in the browser (both via live typing and via declarative script-to-cast generation) and copy a ready-to-use embed snippet.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals (MVP)
- **Open `.fcast` v1 format:** Human-readable JSON combining an asciicast-style timed terminal event stream with portable, command-boundary filesystem/environment diff checkpoints.
- **Pluggable `SandboxAdapter` layer:** Decouples player and format from the execution runtime, shipping with **`BashkitWasmAdapter`** (`@everruns/bashkit-wasm`) as the default lightweight WASM runtime.
- **Embeddable `<fork-cast>` Web Component:** Works in plain HTML, Markdown docs, and SPAs; supports playback controls, timeline checkpoint markers, speed control, **Pause & Take Over**, **Reset Frame**, and **Return to Cast**.
- **Interactive Line-Editing Shell UX:** Responsive terminal input in live mode (cursor editing, command history pre-seeded from the cast, `Tab` path completion, `Ctrl+C`, `Ctrl+L`, `exit` to return to cast).
- **Browser Showcase & Recording Studio (`apps/studio`):**
  - Homepage showcasing **3 flagship interactive demos** visitors can immediately play and take over.
  - **Live Recorder** tab to record real interactive sessions into `.fcast` directly in the browser.
  - **Script-to-Cast** tab to deterministically synthesize typo-free `.fcast` recordings from initial files + a command script.
  - One-click export (`.fcast` file download + `<fork-cast>` HTML embed snippet).

### Non-Goals (Out of Scope for MVP)
- Full x86 Linux virtualization (`v86` / Alpine / Docker images) — deferred to a future `V86Adapter` behind `SandboxAdapter`.
- Full-screen interactive curses/TUI programs (`vim`, `nano`, `less` pager, `htop`, `tmux`) — Bashkit runs single-threaded command-at-a-time execution rather than a kernel PTY.
- Real outbound network access (`curl` hitting live URLs) or host filesystem access.
- Cloud hosting, user accounts, sharing backend, or analytics servers.
- Built-in `git` or Python runtimes in MVP (deferred to future optional plugins/adapters).

### Anti-Goals (Failure Conditions Even If Code Works)
- **Requiring `COOP`/`COEP` headers or `SharedArrayBuffer`:** Breaks embedding on GitHub Pages, static blogs, and iframes.
- **Eager WASM download on page load:** Casual readers who only watch the replay must not pay a multi-MB download penalty.
- **Jarring visual flash on takeover:** Switching from playback to live shell must happen smoothly inside the same terminal viewport without losing screen context.
- **Opaque binary-only recording files:** `.fcast` must stay inspectable, text-based JSON so authors can version-control casts in Git.
- **Unbounded tab freezes:** An infinite loop or massive output command typed by a reader in live mode must not lock up or crash the browser tab.

---

## 3. Constraints & Technical Grounding

- **Runtime:** `@everruns/bashkit-wasm` (Rust Bash interpreter compiled to single-threaded `wasm32-unknown-unknown` via `wasm-bindgen`, no `SharedArrayBuffer`, 150+ POSIX built-ins including `grep`, `sed`, `awk`, `jq`, `find`, `sort`, `uniq`, `cut`, `tr`, `wc`, `head`, `tail`, `cat`, `ls`, `mkdir`, `cp`, `mv`, `rm`).
- **Verification Gate & Fallback Policy (First Implementation Step):** Because `@everruns/bashkit-wasm` is an external package whose exact exported VFS/resource-limit bindings can vary by release, the very first implementation step must install and smoke-test `@everruns/bashkit-wasm` inside Vite (verifying `initBashkit()`, `Bash`, `execute()`/`executeSync()`, VFS read/write/enumeration, execution limits, and flagship demo built-ins `jq`, `awk`, `sed`, `grep`, `find`, `sort`, `uniq`). Authorized fallback order *(agent call)*:
  1. **Main-thread blocking or missing fuel/timeout limits:** Wrap `BashkitWasmAdapter` execution inside a Dedicated Web Worker (bundled inline/Blob-compatible for cross-origin embeds) with a hard per-command timeout (default `5000ms`) that calls `worker.terminate()`, reports a timeout error in red stderr, and transparently re-hydrates a fresh worker from the last committed `SandboxState` (keeping user changes up to the previous completed command).
  2. **Specific minor built-in gap (e.g., a flag difference in `awk`/`sed`/`jq`):** Adjust the flagship demo script/fixture to match verified Bashkit built-ins while keeping `@everruns/bashkit-wasm` as the runtime.
  3. **Hard blocker (package cannot bundle/run in browser Vite at all, or lacks core POSIX commands needed for all demos):** Stop implementation and escalate to the user before substituting the runtime (e.g., switching default adapter to `vercel-labs/just-bash`).
- **Static Deployment:** All packages and the Studio app must build to static ES modules + `.wasm` assets deployable on GitHub Pages without custom server headers.
- **Safety & Limits:** Every `SandboxSession` runs strictly in memory with network disabled by default, output capped (256 KB per command), and loop/command execution limits enforced (via Bashkit fuel limits and/or Dedicated Web Worker 5s hard timeout per the fallback policy above).

---

## 4. Approaches Considered

| Approach | Summary | Tradeoffs | Verdict |
| :--- | :--- | :--- | :--- |
| **1. Core + `SandboxAdapter` + `@everruns/bashkit-wasm`** | Decouple `.fcast` format & `xterm.js` player from the sandbox via `SandboxAdapter`; ship `@everruns/bashkit-wasm` as the default lazy-loaded WASM runtime + Studio (live & script recording). | True WASM POSIX engine (~150+ commands), zero `COOP/COEP`, future-proof for `just-bash` or `v86`; first takeover incurs a one-time few-MB WASM fetch (mitigated by lazy loading + browser cache). | **Selected** |
| **2. Pure TypeScript (`vercel-labs/just-bash`)** | Pure JS/TS virtual Bash + custom JS commands (e.g., `isomorphic-git`). | Smallest bundle and <50ms takeover, easiest custom JS command injection; smaller POSIX builtin coverage and not a true WASM core. | Rejected for MVP (easy future adapter) |
| **3. Declarative Script-Only Compiler (no live recorder)** | Author YAML/JSON scripts like `vhs` and compile to `.fcast` without interactive recording. | Clean Git-friendly workflow, but loses the intuitive "hit record and type" experience of `asciinema`. | Folded into Approach 1 as a secondary authoring mode in Studio |

---

## 5. System Architecture

### 5.1 Workspace Layout *(agent call: npm workspaces + TypeScript + Vite)*

```text
forkcast/
├── packages/
│   ├── core/          # .fcast v1 schema, validator, FS diff/reconstruct, playback clock, SandboxAdapter + BashkitWasmAdapter
│   └── player/        # xterm.js terminal controller, line editor, takeover state machine, <fork-cast> Web Component
├── apps/
│   └── studio/        # Static Vite showcase site (3 flagship demos + Live Recorder + Script-to-Cast + Export)
└── docs/
    └── superpowers/
        └── specs/     # Design documents
```

### 5.2 `.fcast` v1 Format Specification

A `.fcast` file is a UTF-8 JSON document (`application/vnd.forkcast+json` or `.fcast.json`):

```ts
export interface ForkCastFile {
  version: 1;
  meta: {
    title: string;
    description?: string;
    cols: number;           // default 80
    rows: number;           // default 24
    adapter: string;        // e.g. "bashkit-wasm"
    createdAt: string;      // ISO-8601
    author?: string;
    prompt?: string;        // display prompt template, e.g. "user@forkcast:{cwd}$ "
  };
  initialState: SandboxState;
  checkpoints: Checkpoint[];
  events: CastEvent[];      // ordered by timeSec ascending
}

export interface SandboxState {
  cwd: string;                          // absolute POSIX path, e.g. "/workspace"
  env: Record<string, string>;          // exported env vars (excluding ephemeral internals)
  files: Record<string, FileEntry>;     // absolute path -> file entry
}

export type FileEntry =
  | string                                          // UTF-8 text shorthand
  | { encoding: "base64"; data: string; mode?: number };

export interface Checkpoint {
  id: string;                 // e.g. "cp-1"
  timeSec: number;            // timestamp immediately after command completes
  command: string;            // exact command line executed
  exitCode: number;
  cwd: string;
  env: Record<string, string>;
  fsDiff: {
    set: Record<string, FileEntry>;  // created or modified files
    delete: string[];                // removed file paths
  };
  label?: string;             // optional human-readable chapter title
}

// Tuple format inspired by asciicast v2:
// "o" = terminal output written to xterm
// "c" = checkpoint boundary reached (data = checkpoint.id)
export type CastEvent = [timeSec: number, type: "o" | "c", data: string];
```

**Design Rationale (Portable Diffs vs. Opaque Binary Snapshots):**
- Reconstructing state at any `timeSec` folds `initialState.files` + `checkpoints[0..k].fsDiff` (where `k` is the latest checkpoint with `timeSec <= currentTime`) in memory in <1ms.
- Works identically across any `SandboxAdapter` (`bashkit-wasm`, future `just-bash`, or `v86`).
- Keeps `.fcast` files small (typically 5–50 KB), human-readable, and safe to commit to Git.

**Mid-Command Pause Semantics:**
- If the viewer clicks **Take Over** while a command's output is partway through replaying (between checkpoint `k` and `k+1`), ForkCast deterministically restores **checkpoint `k`** (the last completed state `<= currentTime`, or `initialState` if before the first checkpoint) and states clearly in the takeover banner which state was restored (e.g., `Forked after: jq '.[]' logs.json (00:14)`).

### 5.3 `SandboxAdapter` Contract (`packages/core`)

```ts
export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwd: string;
  env: Record<string, string>;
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
  createSession(initialState: SandboxState): Promise<SandboxSession>;
}
```

#### `BashkitWasmAdapter` Implementation Strategy
- **Lazy Singleton Init:** `init()` dynamically imports `@everruns/bashkit-wasm` and calls `initBashkit()` only once per page lifecycle.
- **State Hydration (`createSession`):** Creates a fresh `Bash` instance configured with strict execution limits (loop/command fuel, max output size, network disabled), writes all entries from `initialState.files` into the VFS (creating parent directories as needed), exports `initialState.env`, and `cd`s to `initialState.cwd`.
- **State Inspection (`getState` / `listDir`):** Uses Bashkit's VFS API if exposed in `@everruns/bashkit-wasm`, or falls back cleanly to a deterministic helper command executed inside the sandbox (walking `/workspace` and reading text files + `pwd` + `env`, filtering out system/read-only paths outside the tracked workspace root `/workspace`).
  - *Important Scope Call (agent call):* Track workspace files under a dedicated root (default `/workspace`, plus `/tmp` if desired, excluding read-only system dirs like `/bin`, `/proc`, `/dev`) so `getState()` and `fsDiff` stay fast, clean, and deterministic.
- **Unsupported Interactive TUI Guard:** Before executing a command in live takeover mode, detect well-known full-screen TUI commands (`vim`, `vi`, `nano`, `top`, `htop`, `tmux`, `less`, `more`, `man`) at the command head and print a helpful hint (`"vim" requires a full-screen PTY not supported in lightweight WASM mode. Try cat, head, sed, or echo '...' > file.`) instead of hanging or producing garbled output.

### 5.4 Player & Takeover State Machine (`packages/player`)

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PLAYING: play()
    PLAYING --> PAUSED: pause() / end
    PAUSED --> PLAYING: play()
    PLAYING --> LOADING_SANDBOX: takeOver()
    PAUSED --> LOADING_SANDBOX: takeOver()
    IDLE --> LOADING_SANDBOX: takeOver()
    LOADING_SANDBOX --> LIVE_TAKEOVER: sandbox ready
    LOADING_SANDBOX --> PAUSED: load failed (show error banner)
    LIVE_TAKEOVER --> LIVE_TAKEOVER: resetFrame() (re-hydrate checkpoint)
    LIVE_TAKEOVER --> PAUSED: returnToCast() / "exit"
```

#### Visual Continuity & UX Details
- **Single `xterm.js` Instance:** Playback and live takeover share one terminal canvas, font, and theme.
- **Entering `LIVE_TAKEOVER`:**
  1. Pause playback clock; remember exact `pausedAtSec` and checkpoint `k`.
  2. Keep the rendered terminal screen up to `pausedAtSec` intact (no jarring screen wipe!).
  3. Print a subtle colored ANSI divider: `\r\n\x1b[36m── Live WASM Sandbox · forked at 00:14 (type 'exit' or click Return to Cast) ──\x1b[0m\r\n`
  4. Render the interactive prompt and attach keyboard input.
- **Returning to Cast (`returnToCast`):**
  1. Dispose the live `SandboxSession`.
  2. Reset `xterm.js` and synchronously replay recorded `"o"` events from `0` to `pausedAtSec` (takes <10ms in `xterm.js`), restoring the exact visual frame before takeover.
- **Interactive Line Editor (for command-at-a-time WASM execution):**
  - Supports printable input, Backspace, Delete, Left/Right arrows, `Home`/`End`/`Ctrl+A`/`Ctrl+E`, `Ctrl+U` (clear line), `Ctrl+L` (clear screen), `Ctrl+C` (cancel current line), Up/Down command history (pre-populated with commands from checkpoints `0..k`!), and `Tab` completion for files/directories via `session.listDir()`.
  - Built-in shell UI commands: `clear`, `history`, `exit` (triggers `returnToCast()`), `help` (lists sandbox capabilities & demo hint).
- **Control Bar UI:**
  - Play / Pause button
  - Scrubbable timeline with clickable **checkpoint dots** (hover tooltip shows the command at that checkpoint)
  - Playback speed toggle (`1x`, `1.5x`, `2x`)
  - Primary CTA button: **Take Over** (switches to **Reset Frame** + **Return to Cast** + live green status pill while in `LIVE_TAKEOVER`)

### 5.5 `<fork-cast>` Embeddable Web Component & Distribution Contract (`packages/player`)

Authors embed a recording in any static HTML/Markdown page via:

```html
<script type="module" src="https://your-site.github.io/forkcast/embed/forkcast-player.js"></script>
<fork-cast src="./demos/jq-triage.fcast.json" autoplay="false" theme="tokyo-night"></fork-cast>
```

Or zero-file paste-and-go with inline JSON:

```html
<script type="module" src="https://your-site.github.io/forkcast/embed/forkcast-player.js"></script>
<fork-cast theme="tokyo-night">
  <script type="application/json">{ "version": 1, ... }</script>
</fork-cast>
```

- **Build Artifacts & Asset Resolution *(agent call)*:**
  - `packages/core` and `packages/player` publish standard ESM library builds (`dist/index.js` + `.d.ts`) for monorepo and npm/bundler consumers.
  - `packages/player` additionally builds a **standalone browser-ready multi-chunk embed bundle** (`dist/embed/forkcast-player.js`) that bundles `xterm.js` and injects required terminal/player CSS automatically, while keeping `@everruns/bashkit-wasm` and its `.wasm` binary as **lazy dynamic chunks** resolved relative to `import.meta.url` (so casual playback never fetches WASM, and cross-origin embedding works without bundler setup).
  - `apps/studio`'s build copies `packages/player/dist/embed/*` into Studio's static output under `embed/`, so deploying `apps/studio` to GitHub Pages serves both the Studio app and the live embed script from the same origin.
- **Data Loading & Encapsulation:**
  - Supports `src` URL attribute, inline `<script type="application/json">` child data, or programmatic `element.load(castObject)` JS API.
  - Encapsulates control bar and terminal CSS inside Shadow DOM (or scoped stylesheet injection) so host blog CSS cannot break layout.

### 5.6 Showcase & Recording Studio (`apps/studio`)

A clean, dark-themed static web application with 3 primary views:

1. **Showcase (Default Landing View):**
   - Hero section explaining ForkCast in one line, with an immediately playable flagship player right above the fold.
   - Tab/card selector for **3 built-in flagship interactive demos** *(agent call)*:
     1. **API Log Triage (`jq` + `grep` + `awk`):** Investigating a burst of HTTP 500 errors in a realistic JSON lines log file. Readers can pause and filter by different status codes, endpoints, or latency thresholds.
     2. **Messy CSV Cleanup Pipeline (`sed` + `awk` + `sort` + `uniq`):** Turning malformed sales/telemetry records into a clean summary report. Readers can take over mid-pipeline to inspect intermediate files or tweak delimiters.
     3. **Shell Script Bug Hunt (`bash` + `find` + `grep`):** Debugging a broken log-rotation / config-check script in `/workspace`. Readers can pause before the fix and try solving the bug their own way.
   - Each demo includes a compact "Try this when you take over" suggestion chip list (clickable to see ideas, not forcing them).
2. **Live Recorder Studio:**
   - Left/collapsible **Workspace Editor**: create/edit/delete initial files in `/workspace` before hitting Record (or load a starter template).
   - Main **Terminal**: click **Start Recording**, type real commands in the live `BashkitWasmAdapter` shell. Every keystroke is timestamped for natural playback, and every completed command records output + computes `fsDiff` into `checkpoints[]`.
   - Click **Stop & Preview** to test playback + takeover immediately inside the embedded `<fork-cast>` previewer.
3. **Script-to-Cast Authoring Mode:**
   - Author supplies `initialFiles` + a simple structured script (e.g., command list with optional typing speed, pause duration, and checkpoint labels).
   - Click **Generate Cast**: runs every command sequentially in `BashkitWasmAdapter`, synthesizes realistic typing events + real outputs + exact `fsDiff` checkpoints, and opens directly in Preview & Export.
4. **Export Panel *(agent call)*:**
   - Download `.fcast.json` file.
   - Ready-to-paste `<fork-cast>` HTML embed snippet with two modes:
     - **External File (default):** `<fork-cast src="./recording.fcast.json">` (cleanest for blogs/docs alongside the downloaded `.fcast.json`).
     - **Self-Contained Inline HTML:** embeds the JSON inside `<fork-cast><script type="application/json">...</script></fork-cast>` for zero-file paste-and-go.
   - Script `src` URL in the snippet defaults to the deployed Studio origin's `embed/forkcast-player.js` (with an editable CDN URL field so authors can swap in their own host).
   - Inspect raw JSON / checkpoint file diffs (showing off how small and readable `.fcast` is!).

---

## 6. Error Handling & Edge Cases

- **WASM Load Failure (offline / network error):** Display non-destructive error toast/banner in the player with a "Retry" button; passive replay continues working normally.
- **Invalid / Corrupt `.fcast` File:** Validate with a strict schema validator on load and render a clear error state inside the player frame rather than throwing uncaught exceptions.
- **Long-Running / Infinite Commands:** Enforce Bashkit execution fuel/iteration limits; if hit, surface exit code + clear timeout/limit message in red stderr and return prompt control cleanly.
- **Huge Command Output:** Truncate displayed stdout/stderr above cap (e.g., 256 KB) with a clear notice so `xterm.js` never OOMs.
- **Window Resize / Responsive Embedding:** Fit terminal cleanly to container width using `@xterm/addon-fit` (or scroll horizontally when `cols` exceeds container width in replay mode to preserve exact line wrapping of recorded output — *important*: keep recorded `cols` fixed during playback for faithful ANSI rendering, and allow fitting or consistent `cols` during live takeover!).

---

## 7. Summary of Calls Made vs. Left to the Builder

### Calls Made in This Design (User Can Override)
- **Project Name & License:** `ForkCast`, MIT.
- **Stack:** TypeScript + npm workspaces + Vite + `xterm.js` + `@everruns/bashkit-wasm`.
- **Snapshot Format:** Portable JSON `initialState` + per-checkpoint `fsDiff` scoped to `/workspace` (instead of opaque binary VM blobs).
- **Step 1 Verification & Fallback Policy:** Smoke-test `@everruns/bashkit-wasm` in Vite first; use a Dedicated Web Worker + 5s hard timeout if Bashkit lacks non-blocking fuel limits; adjust demo fixtures for minor flag differences; pause and escalate to the user if Bashkit fails completely rather than silently swapping runtimes.
- **Packaging & Embed Contract:** Produce both standard ESM library builds and a standalone multi-chunk browser embed bundle (`embed/forkcast-player.js` + lazy `import.meta.url`-resolved `.wasm` chunks) hosted alongside Studio on GitHub Pages; Studio Export supports both external `src` (default) and self-contained inline JSON snippets.
- **Authoring Scope:** Both **Live Browser Recording** and **Declarative Script-to-Cast** included in `apps/studio` MVP.
- **Flagship Demos:** 3 built-in demos (JSON log triage with `jq`, CSV/text pipeline cleanup, Bash script debugging).
- **Embed Format:** `<fork-cast>` standard Web Component.

### Left to the Builder
- Internal testing framework (e.g., Vitest + Playwright/jsdom) and CI workflow config.
- Exact UI styling framework or vanilla CSS / Tailwind choice for `apps/studio` (note: `packages/player` should stay lightweight with minimal or zero CSS framework runtime dependency).
- Exact internal helper module decomposition inside `packages/core` and `packages/player`.
- Exact Bashkit workspace file-walking strategy based on the verified `@everruns/bashkit-wasm` npm package API during Step 1 smoke-test.
