# ForkCast Engineering, Security, Performance & Testing Standards

## 1. Hard Platform Constraints

- **Zero `COOP`/`COEP` Requirement**: ForkCast MUST NOT require `SharedArrayBuffer`, `Cross-Origin-Opener-Policy`, or `Cross-Origin-Embedder-Policy` HTTP headers. Embedded players must work on GitHub Pages, static blogs, and standard `<iframe>`s.
- **Lazy WASM Only**: Passive playback and poster rendering MUST perform zero `.wasm` network requests.

## 2. Performance & Resource Budgets

| Metric | Standard / Budget |
| :--- | :--- |
| Embed entry JS (`forkcast-player.js`) | `< 120 KB` gzipped; zero static `.wasm` references |
| Lazy WASM payload | Served with Brotli/gzip compression on static hosts + hover/focus `prefetch()` |
| Sandbox memory cap | `64 MiB` (`maxMemory: 64 * 1024 * 1024`) |
| Single command output cap | `256 KiB` per stream (`stdout` / `stderr`) with truncation banner |
| Single command timeout | `5,000 ms` (`maxCommands: 5000`, `maxLoopIterations: 5000`) |
| Outbound network in sandbox | Disabled by default |

## 3. Security Standards

1. **No Raw `innerHTML` Interpolation**: User-editable strings, filenames, URLs, and cast metadata MUST be assigned via `.textContent`, `.value`, or DOM attribute APIs—never interpolated unescaped into `innerHTML`.
2. **Strict Input Validation**: Every untrusted `.fcast.json` loaded by `<fork-cast>`, Studio, or CLI MUST pass `validateCast()`, enforcing safe absolute POSIX paths (no NUL bytes, no raw `..` segments), valid ISO-8601 `createdAt`, monotonic timestamps, and resource limits (`DEFAULT_VALIDATION_LIMITS`).
3. **Exact Runtime Dependency Pinning**: Core execution engine packages (such as `@everruns/bashkit-wasm`) MUST be pinned to an exact version in `package.json`. Never use `"latest"` or wide floating ranges. Upgrades require running `packages/core/scripts/verify-bashkit.mjs` and the full test suite.
4. **In-Memory Isolation**: All sandbox filesystem mutations stay strictly in browser WASM memory. Never persist untrusted commands or files to host storage implicitly.

## 4. Accessibility (A11y) Standards

- Timeline slider (`role="slider"`) MUST maintain accurate `aria-valuemin`, `aria-valuemax`, `aria-valuenow`, and `aria-valuetext`.
- Control bar actions MUST be keyboard accessible with visible focus states.
- Player keyboard shortcuts (`Space`, `←`, `→`, `T`) MUST be disabled when focus is inside `<input>`/`<textarea>` or during `LIVE_TAKEOVER` / `LOADING_SANDBOX`.
- Mode badges (`REPLAY`, `LOADING WASM`, `LIVE PTY`) and error banners MUST provide clear status text and non-destructive recovery actions (`Retry`, `Return to Cast`).

## 5. Testing Pyramid

1. **L1 — Unit Tests (Vitest)**: Schema validation (including limits & traversal guards), state diff/reconstruction, `CastClock`, `asciinema` import, `LineEditor`, and `PlayerController` state machine / race guards / PTY serialization / alternate-screen exit.
2. **L2 — WASM Integration Tests (Vitest + Node WASM)**: Real `BashkitWasmAdapter` execution covering `Bash`, `Terminal` PTY (`vi`, `readFiles`, `verifyCommand`), `dirs` diffs, loop timeout recovery, and output truncation.
3. **L3 — Embed Bundle Contract Tests**: `packages/player/tests/embed-bundle.test.ts` verifies `dist/embed/forkcast-player.js` emits sibling `.wasm` chunks, uses lazy `import()`, and avoids root-absolute `"/assets/"` URLs.
4. **L4 — Browser E2E (Roadmap)**: Playwright smoke tests verifying zero upfront `.wasm` requests on initial page load, Take Over execution, Reset Frame, Return to Cast, and zero console errors.

## 6. Docs-as-Tests CI & Commit Conventions

- `.github/workflows/ci.yml` gates every push/PR to `master`/`main` and runs:
  1. `npm ci`
  2. `npm run typecheck`
  3. `npm run build`
  4. `npm run test`
  5. `node packages/core/bin/forkcast.mjs validate` on all flagship demo `.fcast.json` files.
- Use **Conventional Commits** (`feat(core): ...`, `fix(player): ...`, `docs(spec): ...`, `ci: ...`).
- Follow **SemVer** across published workspace packages (`@forkcast/core`, `@forkcast/player`).
