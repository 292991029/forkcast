import type { FlagshipDemoMeta } from "./jq-triage.js";

const BROKEN_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

# Bug: looks for *.log inside /workspace/app instead of /workspace/logs
# and counts empty lines as errors.
TARGET_DIR="/workspace/app"
echo "Scanning \$TARGET_DIR..."
find "\$TARGET_DIR" -name "*.log" | while read -r file; do
  count=\$(grep -c "" "\$file" || true)
  echo "\$file: \$count errors"
done
`;

const FIXED_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="/workspace/logs"
echo "Scanning \$TARGET_DIR..."
for file in "\$TARGET_DIR"/*.log; do
  count=\$(grep -c "ERROR" "\$file" || true)
  echo "\$file: \$count errors"
done
`;

export const scriptDebugDemo: FlagshipDemoMeta = {
  id: "script-debug",
  badge: "bash · find · grep",
  shortTitle: "Shell Script Bug Hunt",
  castUrl: "./demos/script-debug.fcast.json",
  summary:
    "Debug a broken log-audit script that scans the wrong directory and counts blank lines as errors. Pause before the fix to write your own patch.",
  suggestions: [
    "cat /workspace/scan.sh",
    "grep -rn ERROR /workspace/logs",
    "bash /workspace/scan.sh",
  ],
  spec: {
    title: "Shell Script Bug Hunt (bash + find + grep)",
    description: "Find and fix two bugs in /workspace/scan.sh",
    cols: 84,
    rows: 22,
    prompt: "dev@forkcast:{cwd}$ ",
    initialState: {
      cwd: "/workspace",
      env: { EDITOR_HINT: "use cat/sed in WASM" },
      files: {
        "/workspace/scan.sh": BROKEN_SCRIPT,
        "/workspace/logs/auth.log": "INFO boot complete\nERROR invalid token\nINFO retry ok\nERROR expired key\n",
        "/workspace/logs/worker.log": "INFO queue ready\nWARN slow job 800ms\nINFO done\n",
      },
    },
    steps: [
      {
        command: "find /workspace -type f | sort",
        label: "Map project files",
        pauseAfterSec: 0.6,
      },
      {
        command: "cat scan.sh",
        label: "Read buggy script",
        pauseAfterSec: 0.9,
      },
      {
        command: "bash scan.sh",
        label: "Reproduce bug",
        pauseAfterSec: 0.8,
      },
      {
        command: `sed -i 's|/workspace/app|/workspace/logs|' scan.sh && grep -rn "ERROR" logs/`,
        label: "Verify log errors",
        pauseAfterSec: 0.8,
      },
      {
        command: `cat <<'EOF' > scan.sh\n${FIXED_SCRIPT.trimEnd()}\nEOF\nbash scan.sh`,
        label: "Patch & re-run",
        pauseAfterSec: 0.9,
      },
    ],
  },
};
