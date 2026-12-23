# `@forkcast/ext-grader`

Tamper-proof submission grader and interview/homework review CLI for **ForkCast** `.fcast` branches.

Evaluates a candidate's or student's exported `.fcast` workspace inside an isolated `@everruns/bashkit-wasm` sandbox against an **authoritative `--verify` command** (overriding any `meta.challenge.verify` embedded inside the submission), summarizes changed files, flags whether a full-screen editor (`vi`/`less`) was used, and outputs a Markdown table or JSON report.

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
