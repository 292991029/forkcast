# ForkCast MVP Implementation Plan

## Overview & Context
- **Workspace:** `d:\agy develop\forkcast`
- **Approved Design Spec:** `d:\agy develop\forkcast\docs\superpowers\specs\2026-12-23-forkcast-design.md`
- **Local Environment (verified):** Windows, PowerShell 5.1, Node `v26.13.1`, `npm` `11.20.0`, `git` `2.53.0`. (`pnpm` and `corepack` are NOT installed; use native `npm` workspaces.)
- **Goal:** Build ForkCast MVP — a 100% client-side, zero-backend terminal replay player (`<fork-cast>`) and authoring Studio backed by `@everruns/bashkit-wasm` where viewers can pause any recording and take over a live WASM shell pre-hydrated with that frame's filesystem, `cwd`, and `env`.

## Global Constraints
1. Zero `COOP`/`COEP` HTTP headers and no `SharedArrayBuffer` anywhere in core, player, embed bundle, or Studio.
2. **Strict lazy WASM loading:** Mounting `<fork-cast>` and playing a recording must NEVER eagerly import or fetch `@everruns/bashkit-wasm` or `.wasm` assets until `takeOver()` (or Studio recording/script generation) is explicitly invoked.
3. `.fcast` v1 files are readable UTF-8 JSON with portable `initialState` + per-checkpoint `fsDiff` scoped to `/workspace`.
4. Live mode command output is capped at `256 * 1024` bytes (`256 KB`) with a visible truncation notice.
5. Unsupported full-screen TUI commands (`vim`, `vi`, `nano`, `top`, `htop`, `tmux`, `less`, `more`, `man`) are intercepted before execution with a helpful hint.
6. Runaway loops (`while true; do :; done`) must not freeze the UI tab (enforce Bashkit fuel limits if supported, otherwise wrap execution in a Dedicated Web Worker with a `5000ms` hard `worker.terminate()` timeout + rehydration from the last committed `SandboxState`).
7. Windows PowerShell 5.1: use `;` instead of `&&` when chaining commands.

## Tasks
1. **Task 1:** Workspace scaffold (`npm` workspaces) & `@everruns/bashkit-wasm` verification gate.
2. **Task 2:** `@forkcast/core` — `.fcast` v1 schema, validator, and portable FS diff engine.
3. **Task 3:** `@forkcast/core` — `CastClock` playback scheduler and `SandboxAdapter` contract + guards.
4. **Task 4:** `@forkcast/core` — `BashkitWasmAdapter` (lazy WASM + workspace hydration & snapshot).
5. **Task 5:** `@forkcast/core` — `CastRecorder` & `compileScriptToCast()`.
6. **Task 6:** `@forkcast/player` — interactive `LineEditor` & `PlayerController` state machine.
7. **Task 7:** `@forkcast/player` — `<fork-cast>` Web Component & standalone multi-chunk embed bundle.
8. **Task 8:** `apps/studio` — Showcase (3 flagship demos), Live Recorder, Script-to-Cast & Export Panel.
