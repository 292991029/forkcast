# ForkCast

English · [简体中文](./README.zh-CN.md) · [Live Studio Demo](https://292991029.github.io/forkcast/)

> Lightweight terminal replays that readers can **pause and take over** inside an in-browser WebAssembly Bash sandbox — zero backend, zero `COOP/COEP` headers, zero upfront WASM download.

## Highlights

- **Practice branches in Showcase.** Take over any frame, run a command and compare file changes. Studio records live PTY output and workspace checkpoints. Resume a local draft or download an independent `.fcast` and open it on another device. The standalone player keeps capture disabled by default. [中文使用说明](./docs/分支录像.md)
- **Incremental autosave.** Studio appends new events and checkpoints to IndexedDB, then confirms the commit. Older localStorage drafts migrate when autosave is on. Wait for **Saved on this device** before refreshing. If storage fails, download a copy. Run `npm run bench:drafts` after building to [compare both storage paths](./docs/长录像存储实测.md).

- **Instant passive playback + Poster frame:** Renders a crisp preview frame immediately via `poster="auto"` without fetching WASM upfront.
- **One-click Take Over (Full WASM PTY):** Clicking **⚡ Take Over** (or pressing `T`) lazy-loads `@everruns/bashkit-wasm`, folds `initialState` + checkpoint `fsDiff`s (including empty dirs), and opens a **native in-browser Bash PTY** via `Terminal` — complete with full-screen `vi`, `less`, `more`, tab completion, and `jq`, `awk`, `sed`, `grep`, `find`, `sort`, `uniq`. Includes hover prefetch, `maxMemory` cap (64 MB), and race-safe cancellation.
- **Embeddable `<fork-cast>` Web Component:** Drop into any static blog, Markdown doc, or GitHub Pages site with either an external `.fcast.json` or self-contained inline JSON (`poster="auto"|"none"|<sec>`, `start-at="<sec>"`, `auto-takeover="true"`, `allow-export-submission="true"`, `persist-session="false"`, keyboard shortcuts `Space` / `←` / `→` / `T`, selection-aware `Ctrl+C`/`Cmd+C` copy, narrow-screen auto font scaling, collapsible **📁 Files** drawer synced to timeline diff badges `+`/`~`/`-`, and one-click **🔗** frame deep-link copy). Each embed owns an isolated Worker adapter (disposed on disconnect) so timeout restarts never affect sibling embeds. Live session recovery via `sessionStorage` is enabled by default unless `persist-session="false"`, `allow-export-submission`, or Studio capture is active.
- **Cross-Origin & Runtime Hardening:** Cross-origin CDN scripts automatically bootstrap `bashkit-worker.js` via a module `Blob` shim (falling back to in-thread execution only when `Worker` is unavailable, plugins/custom loaders are mounted, or worker load/init fails), `.wasm` downloads report streaming progress (MB / %), missing common CLI tools (`python3`, `git`, `node`, `curl`, …) show a concise non-intrusive sandbox hint without altering exit codes, and CSP / `file://` / CORS failures display actionable diagnostics.
- **Optional Challenge Mode (`meta.challenge`):** Add `{ goal, verify, hint? }` to any `.fcast` file to display a compact **`✓ Check Solution`** strip that verifies the reader's live `/workspace` in an isolated check instance without disturbing their PTY or `vi` screen.
- **CI Docs-as-Tests CLI & `asciinema` Import:**
  - `npx forkcast build spec.json -o demo.fcast.json --check [--redact] [--fail-on-secrets]` validates command exit codes in CI, scans/redacts secrets, and regenerates up-to-date casts.
  - `npx forkcast validate demo.fcast.json [--fail-on-secrets]` verifies `.fcast` v1 schema integrity and warns on possible secrets.
  - `npx forkcast import-cast session.cast -o demo.fcast.json [--redact] [--fail-on-secrets]` upgrades existing `asciinema` v2 recordings into take-over-ready casts.
- **Authoring Studio (`apps/studio`):**
  - **Showcase** with 3 flagship pre-generated demos (`jq` API Log Triage, `sed/awk` Messy CSV Cleanup, Bash Script Bug Hunt with one-click `vi /workspace/scan.sh` PTY demo!).
  - **Live Recorder** (per-Enter checkpoints in **Full PTY** mode, drag & drop / multi-file / folder upload into `/workspace`, **Open `.fcast`** to re-edit existing recordings, and **Import `.cast`** for asciinema v2 recordings).
  - **Script-to-Cast** for synthesizing deterministic, typo-free `.fcast` files from initial files and a list of commands (with per-step narration captions).
  - **Export Panel** with `.fcast.json` / `.html` download, localhost/`file://` URL warnings, secret scan banner with one-click **Auto-Redact Secrets**, collapsible Metadata / Captions / Challenge editor, external/inline embed snippets, and raw diff inspector.

## Quick Embed Example

```html
<script type="module" src="https://292991029.github.io/forkcast/embed/forkcast-player.js"></script>
<fork-cast src="./demos/jq-triage.fcast.json" theme="tokyo-night"></fork-cast>
```

## `.fcast` v1 Format

A `.fcast` file is readable, Git-friendly UTF-8 JSON combining:
- `meta`: title, `cols`, `rows`, `adapter`, `createdAt`, `prompt`
- `initialState`: `{ cwd, env, files }` (UTF-8 strings or `{ encoding: "base64", data }`)
- `checkpoints[]`: command-boundary `{ id, timeSec, command, exitCode, cwd, env, fsDiff: { set, delete }, label? }`
- `events[]`: asciicast-inspired `[timeSec, "o" | "c", data]` tuples

## Workspace Structure

```text
packages/core    # .fcast v1 schema, validator, FS diff engine, CastClock, SandboxAdapter, BashkitWasmAdapter, CastRecorder
packages/player  # LineEditor, PlayerController state machine, <fork-cast> Web Component, standalone embed bundle
apps/studio      # Static Vite Showcase, Live Recorder, Script-to-Cast & Export Studio
```

## Development

```bash
npm install
npm run build      # Generate package exports and declarations before testing
npm run test       # Run Vitest unit & integration tests across core + player
npm run typecheck  # Check core, player, Studio and the browser tests
npm run typecheck:tests  # Check Playwright configuration, E2E tests and browser benchmark TS
npm run dev        # Start Studio dev server
```

To regenerate the 3 pre-built Showcase `.fcast.json` files from real `@everruns/bashkit-wasm` execution:

```bash
npm run build:demos --workspace=@forkcast/studio
```

## Mountable Extensions (`extensions/`)

Optional add-ons live in isolated subdirectories under [`extensions/`](./extensions/README.md) so the core player stays tiny:

- [`extensions/readme-card`](./extensions/readme-card/README.md) — Generate ANSI-colored SVG preview cards for GitHub READMEs (`forkcast-card`).
- [`extensions/plugin-mock-http`](./extensions/plugin-mock-http/README.md) — Mountable offline `curl` plugin for interactive API tutorials.
- [`extensions/vitepress-plugin`](./extensions/vitepress-plugin/README.md) — Zero-dependency `markdown-it` / VitePress fence plugin for ```` ```forkcast ```` blocks.
- [`extensions/github-action`](./extensions/github-action/README.md) — Composite GitHub Action for CI Docs-as-Tests.
- [`extensions/submission-grader`](./extensions/submission-grader/README.md) — Tamper-proof `.fcast` branch grader CLI for homework & interviews (`forkcast-grade`).

## License

MIT
