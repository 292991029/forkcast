import type { ScriptSpec } from "@forkcast/core";

export interface FlagshipDemoMeta {
  id: string;
  badge: string;
  shortTitle: string;
  castUrl: string;
  summary: string;
  suggestions: string[];
  spec: ScriptSpec;
}

const API_LOGS_JSONL = [
  '{"ts":"2026-12-23T06:59:10Z","service":"gateway","method":"GET","path":"/api/v1/users","status":200,"ms":24}',
  '{"ts":"2026-12-23T06:59:12Z","service":"checkout","method":"POST","path":"/api/v1/orders","status":500,"ms":1840,"err":"db_pool_timeout"}',
  '{"ts":"2026-12-23T06:59:14Z","service":"auth","method":"POST","path":"/api/v1/token","status":200,"ms":41}',
  '{"ts":"2026-12-23T06:59:15Z","service":"checkout","method":"POST","path":"/api/v1/orders","status":500,"ms":1920,"err":"db_pool_timeout"}',
  '{"ts":"2026-12-23T06:59:18Z","service":"billing","method":"POST","path":"/api/v1/charge","status":502,"ms":930,"err":"upstream_reset"}',
  '{"ts":"2026-12-23T06:59:20Z","service":"gateway","method":"GET","path":"/api/v1/health","status":200,"ms":4}',
  '{"ts":"2026-12-23T06:59:22Z","service":"checkout","method":"POST","path":"/api/v1/orders","status":500,"ms":2105,"err":"db_pool_timeout"}',
  '{"ts":"2026-12-23T06:59:24Z","service":"search","method":"GET","path":"/api/v1/query","status":429,"ms":12,"err":"rate_limited"}',
  '{"ts":"2026-12-23T06:59:26Z","service":"billing","method":"POST","path":"/api/v1/charge","status":502,"ms":880,"err":"upstream_reset"}',
  '{"ts":"2026-12-23T06:59:29Z","service":"checkout","method":"POST","path":"/api/v1/refund","status":500,"ms":1760,"err":"db_pool_timeout"}',
  '{"ts":"2026-12-23T06:59:31Z","service":"gateway","method":"GET","path":"/api/v1/users","status":200,"ms":28}',
  '{"ts":"2026-12-23T06:59:35Z","service":"checkout","method":"POST","path":"/api/v1/orders","status":500,"ms":2340,"err":"db_pool_timeout"}',
  "",
].join("\n");

export const jqTriageDemo: FlagshipDemoMeta = {
  id: "jq-triage",
  badge: "jq · grep · awk",
  shortTitle: "API Log Triage",
  castUrl: "./demos/jq-triage.fcast.json",
  summary:
    "Pinpoint a burst of HTTP 5xx errors inside JSON Lines production logs. Pause anywhere to filter by service, latency, or error code.",
  suggestions: [
    "jq -c 'select(.ms > 1000)' /workspace/api.jsonl",
    "jq -r '.service' /workspace/api.jsonl | sort | uniq -c",
    "cat /workspace/errors-summary.txt",
  ],
  spec: {
    title: "API Log Triage (jq + grep + awk)",
    description: "Investigate a burst of 5xx responses in /workspace/api.jsonl",
    cols: 84,
    rows: 22,
    prompt: "ops@forkcast:{cwd}$ ",
    suggestions: [
      "jq -c 'select(.ms > 1000)' /workspace/api.jsonl",
      "jq -r '.service' /workspace/api.jsonl | sort | uniq -c",
      "cat /workspace/errors-summary.txt",
    ],
    challenge: {
      goal: "Save the 429 rate_limited request path to /workspace/rate-limited.txt",
      verify: "grep -q '/api/v1/query' /workspace/rate-limited.txt",
      hint: "jq -r 'select(.status==429) | .path' api.jsonl > rate-limited.txt",
    },
    initialState: {
      cwd: "/workspace",
      env: { SERVICE_ENV: "prod" },
      files: {
        "/workspace/api.jsonl": API_LOGS_JSONL,
      },
    },
    steps: [
      {
        command: "ls -la && wc -l api.jsonl",
        label: "Inspect workspace",
        caption: "Check the JSON Lines log size before writing filters.",
        pauseAfterSec: 0.6,
      },
      {
        command:
          "jq -r 'select(.status >= 500) | \"\\(.status) \\(.service) \\(.path) (\\(.ms)ms)\"' api.jsonl",
        label: "Filter 5xx errors",
        caption: "Use jq select() to isolate server errors and print key fields in one line.",
        pauseAfterSec: 0.9,
      },
      {
        command:
          "jq -r 'select(.status >= 500) | .err' api.jsonl | sort | uniq -c | sort -rn > errors-summary.txt && cat errors-summary.txt",
        label: "Aggregate root causes",
        caption: "Sort before uniq -c so identical error codes collapse into counts.",
        pauseAfterSec: 0.9,
      },
      {
        command:
          "jq -r 'select(.service==\"checkout\" and .status==500) | .ms' api.jsonl | awk '{s+=$1; n++} END {printf \"checkout 500 avg latency: %.0fms (%d hits)\\n\", s/n, n}'",
        label: "Compute avg latency",
        caption: "Pipe latency numbers into awk to calculate the average impact on checkout.",
        pauseAfterSec: 0.8,
      },
    ],
  },
};
