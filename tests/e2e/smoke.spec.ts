import type { ForkCastElement } from "@forkcast/player";
import { expect, type Page, test } from "@playwright/test";

async function expectWasmWorker(page: Page, workerPath: RegExp) {
  // A successful takeover alone also passes on the main-thread fallback.
  const workers = page.workers();
  expect(workers).toHaveLength(1);
  expect(new URL(workers[0].url()).pathname).toMatch(workerPath);
  const wasm = await workers[0].evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => e.name.endsWith(".wasm"))
      .map((e) => e.name),
  );
  expect(wasm).toHaveLength(1);
}

test.describe("ForkCast Studio E2E smoke", () => {
  test("loads poster frame with zero upfront .wasm requests and no page errors", async ({
    page,
  }) => {
    const wasmRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith(".wasm")) wasmRequests.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    const player = page.locator("fork-cast");
    await expect(player).toBeVisible();
    await expect(player.locator(".fc-poster-overlay")).toBeVisible();
    await expect(player.locator(".fc-badge-text")).toHaveText("REPLAY");
    await expect(player.locator(".fc-suggestions")).toBeVisible();

    expect(wasmRequests).toHaveLength(0);
    expect(pageErrors).toHaveLength(0);
  });

  test("lazy-loads WASM on Take Over, opens LIVE PTY, executes command, and returns to cast", async ({
    page,
  }) => {
    const wasmRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith(".wasm")) wasmRequests.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    const player = page.locator("fork-cast");
    await expect(player.locator(".fc-poster-takeover")).toBeVisible();
    await player.locator(".fc-poster-takeover").click();

    await expect(player.locator(".fc-badge-text")).toContainText("LIVE", { timeout: 25_000 });
    await expectWasmWorker(page, /^\/assets\/bashkit-worker-[\w-]+\.js$/);
    expect(wasmRequests.length).toBeGreaterThanOrEqual(1);

    await player.locator(".fc-term-host").click();
    await page.keyboard.type("echo e2e_ok\r");
    await expect(player.locator(".fc-term-host")).toContainText("e2e_ok", { timeout: 10_000 });

    await player.locator(".fc-files-toggle").click();
    await expect(player.locator(".fc-files-drawer")).toBeVisible();
    await expect(player.locator(".fc-files-list")).toContainText("api.jsonl");

    await player.locator(".fc-challenge-check").click();
    await expect(player.locator(".fc-challenge-status")).toBeVisible({ timeout: 10_000 });

    await player.locator(".fc-return").click();
    await expect(player.locator(".fc-badge-text")).toHaveText("REPLAY");
    expect(pageErrors).toHaveLength(0);
  });

  test("uses a dedicated WASM worker in the standalone embed", async ({ page }) => {
    await page.route("**/embed-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<script type="module" src="./embed/forkcast-player.js"></script>
          <fork-cast src="./demos/jq-triage.fcast.json"></fork-cast>`,
      }),
    );
    await page.goto("/embed-test.html");
    const player = page.locator("fork-cast");
    await player.locator(".fc-poster-takeover").click();
    await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY", { timeout: 25_000 });
    await expectWasmWorker(page, /^\/embed\/bashkit-worker\.js$/);
  });

  test("keeps live workspace changes through repeat clicks and tab switches", async ({ page }) => {
    await page.goto("/");
    const player = page.locator("fork-cast");
    await expect(player.locator(".fc-poster-overlay")).toBeVisible();
    await player.evaluate((el) => (el as ForkCastElement).runInTakeOver("echo saved > draft.txt"));
    await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY");
    await page.getByRole("button", { name: "Showcase" }).click();
    await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY");
    await page.getByRole("button", { name: "Live Recorder" }).click();
    await expect(player).toBeHidden();
    await page.getByRole("button", { name: "Showcase" }).click();
    await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY");
    await player.locator(".fc-files-toggle").click();
    await expect(player.locator(".fc-files-list")).toContainText("draft.txt");
  });

  test("grades the complete north CSV with the live PTY and accepts either row order", async ({
    page,
  }) => {
    await page.goto("/?demo=csv-cleanup&t=999");
    const player = page.locator("fork-cast");
    await expect(player.locator(".fc-challenge-goal")).toContainText("north-only.csv");
    const check = async (cmd: string, verdict: "failed" | "passed") => {
      await player.evaluate((el, text) => (el as ForkCastElement).runInTakeOver(text), cmd);
      await player.locator(".fc-challenge-check").click();
      await expect(player.locator(".fc-challenge-status")).toHaveClass(new RegExp(verdict));
    };
    await check("echo north > north-only.csv", "failed");
    await check("grep -E '^(date|.*,north,)' clean.csv > north-only.csv", "passed");
    await check("grep east clean.csv >> north-only.csv", "failed");
    await check(
      "head -n 1 clean.csv > north-only.csv; grep north clean.csv | sort -r >> north-only.csv",
      "passed",
    );
    await check("grep north clean.csv >> north-only.csv", "failed");
  });

  test("supports deep-link ?demo=jq-triage&t=2 with poster hidden", async ({ page }) => {
    await page.goto("/?demo=jq-triage&t=2");
    const player = page.locator("fork-cast");
    await expect(player).toBeVisible();
    await expect(player.locator(".fc-poster-overlay")).toBeHidden();
    await expect(player.locator(".fc-time")).toContainText("00:02");
  });

  test("supports non-spoiler challenge hint toggle", async ({ page }) => {
    await page.goto("/");
    const player = page.locator("fork-cast");
    await expect(player.locator(".fc-challenge-hint-btn")).toBeVisible();
    await expect(player.locator(".fc-challenge-hint-text")).toBeHidden();
    await player.locator(".fc-challenge-hint-btn").click();
    await expect(player.locator(".fc-challenge-hint-text")).toBeVisible();
  });

  test("toggles inline line diff inside File Drawer for added files", async ({ page }) => {
    await page.goto("/?demo=csv-cleanup&t=12");
    const player = page.locator("fork-cast");
    await player.locator(".fc-files-toggle").click();
    await expect(player.locator(".fc-files-drawer")).toBeVisible();
    await expect(player.locator(".fc-files-diff-toggle")).toBeVisible();
    await player.locator(".fc-files-diff-toggle").click();
    await expect(player.locator(".fc-file-preview .fc-diff-add").first()).toBeVisible();
    await expect(player.locator(".fc-files-diff-toggle")).toHaveText("Raw");
  });

  test("loads a shared branch directly from a #cast= URL hash", async ({ page }) => {
    const cast = {
      version: 1,
      meta: {
        id: "shared-e2e-1",
        title: "Hash Shared Cast",
        cols: 80,
        rows: 22,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T10:00:00.000Z",
      },
      initialState: {
        cwd: "/workspace",
        env: {},
        files: { "/workspace/hi.txt": "from hash\n" },
      },
      checkpoints: [],
      events: [[0, "o", "$ cat hi.txt\r\nfrom hash\r\n"]],
    };
    const token =
      "r1." +
      Buffer.from(JSON.stringify(cast), "utf8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    await page.goto(`/#cast=${token}`);
    const player = page.locator("fork-cast");
    await expect(player.locator(".fc-title")).toHaveText("Hash Shared Cast");
    await expect(page.locator(".branch-state")).toContainText("Opened shared branch");
  });
});
