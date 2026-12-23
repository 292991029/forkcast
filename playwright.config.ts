import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const EDGE_PATH = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const useLocalEdge = !process.env.CI && process.platform === "win32" && existsSync(EDGE_PATH);
const port = Number(process.env.FORKCAST_E2E_PORT ?? 4179);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL,
    screenshot: process.env.FORKCAST_E2E_SCREENSHOTS ? "on" : "only-on-failure",
    headless: true,
    ...(useLocalEdge ? { channel: "msedge" } : {}),
  },
  webServer: {
    command: `npm run preview --workspace=@forkcast/studio -- --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
