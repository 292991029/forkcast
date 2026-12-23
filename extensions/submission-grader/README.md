# `@forkcast/ext-grader`

Tamper-proof submission grader and interview/homework review CLI for **ForkCast** `.fcast` branches.

Evaluates a candidate's or student's exported `.fcast` workspace inside an isolated `@everruns/bashkit-wasm` sandbox against an **authoritative `--verify` command** (overriding any `meta.challenge.verify` / `meta.challenge.checks` embedded inside the submission; when `--verify` is omitted, `meta.challenge.checks` are executed in isolated sessions if present). Before hydrating the verification sandbox, the grader keeps only files and directories under canonical `workspaceRoot` (`/workspace` by default, rejecting `/bin/*`, `/usr/*`, `/etc/*`, etc.), strips untrusted student `env` (never passing `PATH`/`BASH_ENV`/`ENV`/`IFS`/`PS4` overrides), and enforces canonical `cwd`. Programmatic callers may also supply `baselineInitialState` to verify unmodified starter fixtures.

## CLI Usage

```bash
# Grade one branch submission against its embedded challenge
node extensions/submission-grader/bin/forkcast-grade.mjs docs/assets/rate-limited.fcast --markdown

# Batch-grade a folder with an authoritative rubric command (anti-tamper)
node extensions/submission-grader/bin/forkcast-grade.mjs ./submissions \
  --verify "bash /workspace/scan.sh | grep -q 'auth.log: 2 errors'" \
  --markdown
```

Use `--json` for machine-readable output. Exits `0` only if every submission passes.
