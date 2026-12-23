import type { FlagshipDemoMeta } from "./jq-triage.js";

const RAW_SALES_CSV = [
  "date,region,product,amount",
  "2026-12-01,  north ,Widget Pro,120.50",
  "2026-12-01,NORTH,Widget Pro,120.50",
  "2026-12-02,south,Gadget Lite,N/A",
  "2026-12-02,South,Gadget Lite,49.00",
  "2026-12-03, west ,Widget Pro,120.50",
  "2026-12-03,EAST,Sensor Kit,85.00",
  "2026-12-04,north,Sensor Kit,85.00",
  "2026-12-04,west,Gadget Lite,49.00",
  "2026-12-05,east,Widget Pro,120.50",
  "2026-12-05,SOUTH,Sensor Kit,85.00",
  "",
].join("\n");

export const csvCleanupDemo: FlagshipDemoMeta = {
  id: "csv-cleanup",
  badge: "sed · awk · sort",
  shortTitle: "Messy CSV Cleanup",
  castUrl: "./demos/csv-cleanup.fcast.json",
  summary:
    "Normalize inconsistent casing, drop malformed rows, deduplicate records, and roll up revenue per region. Take over mid-pipeline to inspect clean.csv.",
  suggestions: [
    "cat /workspace/clean.csv",
    "awk -F, 'NR>1 {c[$3]++} END {for (k in c) print k, c[k]}' clean.csv",
    "grep -i widget raw-sales.csv",
  ],
  spec: {
    title: "Messy CSV Cleanup Pipeline (sed + awk + uniq)",
    description: "Clean and aggregate /workspace/raw-sales.csv",
    cols: 84,
    rows: 22,
    prompt: "data@forkcast:{cwd}$ ",
    suggestions: [
      "cat /workspace/clean.csv",
      "awk -F, 'NR>1 {c[$3]++} END {for (k in c) print k, c[k]}' clean.csv",
      "grep -i widget raw-sales.csv",
    ],
    challenge: {
      goal: "Create /workspace/north-only.csv containing only header + north region rows from clean.csv",
      // Use the known fixture, not a potentially edited clean.csv. Accept either row order.
      verify: [
        "awk '",
        'NR==1 && $0=="date,region,product,amount" {h++}',
        '$0=="2026-12-01,north,widget pro,120.50" {a++}',
        '$0=="2026-12-04,north,sensor kit,85.00" {b++}',
        "END {exit !(NR==3 && h==1 && a==1 && b==1)}' /workspace/north-only.csv",
      ].join(" "),
      hint: "grep -E '^(date|.*,north,)' clean.csv > north-only.csv",
    },
    initialState: {
      cwd: "/workspace",
      env: { LC_ALL: "C" },
      files: {
        "/workspace/raw-sales.csv": RAW_SALES_CSV,
      },
    },
    steps: [
      {
        command: "cat raw-sales.csv",
        label: "Inspect raw CSV",
        caption: "Spot extra spaces, mixed casing, duplicates, and N/A rows first.",
        pauseAfterSec: 0.7,
      },
      {
        command:
          "grep -v ',N/A$' raw-sales.csv | sed 's/ *, */,/g' | tr 'A-Z' 'a-z' > normalized.csv && cat normalized.csv",
        label: "Drop N/A and normalize",
        caption: "Strip missing amounts, trim spaces around commas, and lowercase everything.",
        pauseAfterSec: 0.8,
      },
      {
        command:
          "(head -n 1 normalized.csv; tail -n +2 normalized.csv | sort -u) > clean.csv && wc -l raw-sales.csv clean.csv",
        label: "Deduplicate records",
        caption: "Keep the header fixed while sorting and deduplicating only the body rows.",
        pauseAfterSec: 0.8,
      },
      {
        command:
          "awk -F, 'NR>1 {sum[$2]+=$4} END {for (r in sum) printf \"%-6s $%.2f\\n\", r, sum[r]}' clean.csv | sort",
        label: "Revenue by region",
        caption: "Skip row 1 (NR>1) and accumulate column 4 grouped by region in awk.",
        pauseAfterSec: 0.8,
      },
    ],
  },
};
