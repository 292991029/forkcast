import { csvCleanupDemo } from "./csv-cleanup.js";
import { jqTriageDemo, type FlagshipDemoMeta } from "./jq-triage.js";
import { scriptDebugDemo } from "./script-debug.js";

export type { FlagshipDemoMeta };
export const FLAGSHIP_DEMOS: FlagshipDemoMeta[] = [
  jqTriageDemo,
  csvCleanupDemo,
  scriptDebugDemo,
];
