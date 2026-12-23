import { csvCleanupDemo } from "./csv-cleanup.js";
import { type FlagshipDemoMeta, jqTriageDemo } from "./jq-triage.js";
import { scriptDebugDemo } from "./script-debug.js";

export type { FlagshipDemoMeta };
export const FLAGSHIP_DEMOS: FlagshipDemoMeta[] = [jqTriageDemo, csvCleanupDemo, scriptDebugDemo];
