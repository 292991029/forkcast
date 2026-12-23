# `extensions/github-action`

Composite GitHub Action that wraps `packages/core/bin/forkcast.mjs` for **CI Docs-as-Tests** — validate `.fcast.json` files or rebuild declarative specs with `--check` (and optional `fail-on-secrets: "true"` for secret scanning) so broken or unsafe CLI docs fail CI automatically.

See [docs-check.example.yml](./docs-check.example.yml) for a copy-paste workflow.
