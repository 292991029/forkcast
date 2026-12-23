# ForkCast

> Lightweight terminal replays that readers can **pause and take over** inside an in-browser WebAssembly Bash sandbox — zero backend, zero `COOP/COEP` headers, zero upfront WASM download.

## Highlights

- **Instant passive playback:** Renders lightweight `.fcast` v1 JSON text streams immediately via `xterm.js` without fetching WASM.
- **One-click Take Over:** Clicking **⚡ Take Over** lazy-loads `@everruns/bashkit-wasm`, folds `initialState` + checkpoint `fsDiff`s up to the last completed command, and hands the same terminal viewport over to a live interactive POSIX shell (150+ built-ins including `jq`, `awk`, `sed`, `grep`, `find`, `sort`, `uniq`).
- **Embeddable `<fork-cast>` Web Component:** Drop into any static blog, Markdown doc, or GitHub Pages site with either an external `.fcast.json` or self-contained inline JSON.
- **Authoring Studio (`apps/studio`):**
  - **Showcase** with 3 flagship pre-generated demos (`jq` API Log Triage, `sed/awk` Messy CSV Cleanup, Bash Script Bug Hunt).
  - **Live Recorder** for recording interactive terminal sessions directly in the browser.
  - **Script-to-Cast** for synthesizing deterministic, typo-free `.fcast` files from initial files and a list of commands.
  - **Export Panel** with `.fcast.json` download, external/inline embed snippets, and raw diff inspector.

## Quick Embed Example

```html
<script type="module" src="https://your-site.github.io/forkcast/embed/forkcast-player.js"></script>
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
npm run test       # Run Vitest unit & integration tests across core + player
npm run typecheck  # Type-check all workspaces
npm run build      # Build core, player (+ embed bundle), and studio static site
npm run dev        # Start Studio dev server
```

To regenerate the 3 pre-built Showcase `.fcast.json` files from real `@everruns/bashkit-wasm` execution:

```bash
npm run build:demos --workspace=@forkcast/studio
```

## License

MIT
