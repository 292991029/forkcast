# Contributing to ForkCast

Thank you for contributing to ForkCast! Before making changes, review our canonical specs:

- [`.fcast` v1 Format Specification](docs/spec/fcast-v1.md) & [JSON Schema](schemas/fcast.v1.schema.json)
- [Architecture & Interface Contracts](docs/spec/architecture.md)
- [Engineering, Security, Performance & Testing Standards](docs/spec/engineering-standards.md)
- [ADR-0001: `@everruns/bashkit-wasm` and Native WASM PTY](docs/adr/0001-bashkit-wasm-and-pty.md)

## Development Workflow

```bash
npm install
npm run build       # Build core, player (+ standalone embed bundle), and studio
npm run typecheck   # Check core, player, Studio and browser tests against the generated declarations
npm run typecheck:tests  # Run just the Playwright and browser benchmark TypeScript checks
npm run test        # Run Vitest suites (build first so embed bundle tests pass)
npm run build:extensions
npm run test:extensions
npm run dev         # Start Studio dev server
```

To regenerate the flagship Showcase `.fcast.json` files from real `@everruns/bashkit-wasm` execution:

```bash
npm run build:demos --workspace=@forkcast/studio
```

To validate a `.fcast.json` file with the CLI:

```bash
node packages/core/bin/forkcast.mjs validate apps/studio/public/demos/jq-triage.fcast.json
```

## Pull Request Checklist

- [ ] `npm run typecheck`, `npm run build`, and `npm run test` pass locally.
- [ ] All flagship demo `.fcast.json` files pass `forkcast validate`.
- [ ] No raw user or cast strings interpolated into `innerHTML` (use `.textContent` / `.value`).
- [ ] No static `.wasm` imports added to `forkcast-player.js` and no `COOP`/`COEP` requirements introduced.
- [ ] Runtime dependency versions remain exact-pinned (verify upgrades with `node packages/core/scripts/verify-bashkit.mjs`).
- [ ] Commits follow Conventional Commits (`feat(core): ...`, `fix(player): ...`, `docs(spec): ...`).
