# ADR-0001: Adopt `@everruns/bashkit-wasm` with Native WASM PTY Behind `SandboxAdapter`

**Date:** 2026-12-23  
**Status:** Accepted

## Context

ForkCast requires an embeddable, client-side shell sandbox that:
- Runs in static documentation sites (GitHub Pages, blogs, iframes) with **zero backend** and **zero `COOP`/`COEP` headers** (`SharedArrayBuffer` must not be required).
- Lazy-loads only when a reader clicks **Take Over** (zero upfront WASM download during passive replay).
- Supports standard POSIX text/data tooling (`jq`, `awk`, `sed`, `grep`, `find`, `sort`, `uniq`) and interactive full-screen editing (`vi`, `less`, `more`, tab completion).
- Remains decoupled from the `.fcast` format so alternative runtimes can be plugged in later.

## Decision

Adopt **`@everruns/bashkit-wasm` (pinned at `0.25.0`)** as the default `SandboxAdapter` implementation (`BashkitWasmAdapter`), exposing both:
1. Command-at-a-time `Bash` execution (`createSession`) for deterministic Script-to-Cast synthesis, Docs-as-Tests CLI builds, and non-intrusive challenge verification (`verifyCommand`).
2. Native in-browser WASM `Terminal` PTY execution (`createPtySession`) for interactive live takeover inside `<fork-cast>`.

## Alternatives Considered

| Option | Why Not Chosen as Default |
| :--- | :--- |
| **`vercel-labs/just-bash`** | Smaller pure-TS bundle, but narrower POSIX built-in fidelity and not a true WASM core; remains viable as a future adapter behind `SandboxAdapter`. |
| **`copy/v86` (x86 Linux VM)** | Full Linux compatibility, but 10–30 MB VM snapshots and slower cold start/single-threaded emulation hurt doc-embedding UX; deferred to a future `V86Adapter`. |
| **`WebContainers` / `CheerpX`** | Requires `COOP`/`COEP` HTTP headers (`SharedArrayBuffer`) and carries licensing/commercial constraints incompatible with zero-config static embedding. |

## Trade-offs & Consequences

- **Positive:**
  - Single-threaded `wasm32-unknown-unknown` binary works on any static host with no custom response headers.
  - Supports native PTY (`vi`, `less`, tab completion) directly in the browser.
  - Portable JSON `fsDiff` snapshots stay small (typically 20–25 KB per demo).
- **Negative / Risks & Mitigations:**
  - Uncompressed `.wasm` asset is ~7.71 MB. Mitigated by lazy dynamic `import()`, CDN Brotli compression, and hover/focus `prefetch()`.
  - Fast-moving `0.x` upstream API. Mitigated by pinning `@everruns/bashkit-wasm` to exact version `0.25.0` and gating upgrades on `packages/core/scripts/verify-bashkit.mjs`.
  - WASM currently runs on the main thread. Safety limits (`maxMemory: 64 MiB`, `maxCommands: 5000`, `maxLoopIterations: 5000`, `timeoutMs: 5000`) protect against runaway loops; Dedicated Web Worker isolation is planned for Phase B.
