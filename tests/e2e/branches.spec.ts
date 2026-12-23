import { readFile } from "node:fs/promises";
import type { ForkCastFile } from "@forkcast/core";
import type { ForkCastElement } from "@forkcast/player";
import { expect, type Page, test } from "@playwright/test";

async function run(page: Page, command: string) {
  await page
    .locator("fork-cast")
    .evaluate((el, cmd) => (el as ForkCastElement).runInTakeOver(cmd), command);
}

async function exportBranch(page: Page) {
  const saved = page.waitForEvent("download");
  await page.locator(".branch-download").click();
  const result = await saved;
  expect(result.suggestedFilename()).toMatch(/\.fcast$/);
  const buffer = await readFile(await result.path());
  return { cast: JSON.parse(buffer.toString("utf8")) as ForkCastFile, buffer };
}

test("opens the documented sample and continues its first saved step", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await page.locator(".branch-file").setInputFiles("docs/assets/rate-limited.fcast");
  await expect(page.locator(".branch-title")).toContainText("3.750s");
  await expect(page.locator(".branch-state")).toContainText("3 steps");
  await page.locator(".branch-step").selectOption({ index: 3 });
  await expect(page.locator(".fc-cp-dot.active")).toHaveAttribute("data-cp-index", "0");
  await run(page, "cat rate-limited.txt");
  await expect(page.locator(".fc-term-host")).toContainText("/api/v1/query");
  await page.locator(".fc-challenge-check").click();
  await expect(page.locator(".branch-state")).toContainText("Solved");
});

test("records full-screen PTY output and preserves the saved vi file after exit", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await run(page, "vi /workspace/entry.txt");
  await expect(page.locator(".branch-state")).toContainText("inside the editor");
  await page.locator(".fc-term-host").click();
  await page.keyboard.type("ihello");
  await page.keyboard.press("Escape");
  await page.keyboard.type(":wq");
  await page.keyboard.press("Enter");
  await expect(page.locator(".branch-state")).toContainText("2 steps");
  await run(page, "exit");
  await expect(page.locator(".fc-badge-text")).toHaveText("REPLAY");
  const { cast } = await exportBranch(page);
  const stream = cast.events
    .filter((e) => e[1] === "o")
    .map((e) => e[2])
    .join("");
  expect(stream).toContain("\x1b[?1049h");
  expect(stream).toContain("\x1b[?1049l");
  expect(cast.checkpoints[1].fsDiff.set["/workspace/entry.txt"]).toBe("hello\n");
  expect(cast.checkpoints).toHaveLength(3);
});

test("keeps accessible drafts and a download after a storage quota failure", async ({ page }) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === "segments") throw new DOMException("full", "QuotaExceededError");
      return add.call(this, value, key);
    };
  });
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await run(page, "echo hello > recover.txt");
  await expect(page.locator(".branch-state")).toContainText("Storage unavailable or full");
  expect((await exportBranch(page)).cast.checkpoints[0].fsDiff.set["/workspace/recover.txt"]).toBe(
    "hello\n",
  );
  await page.locator('[data-demo-id="csv-cleanup"]').click();
  await expect(page.locator(".fc-title")).toContainText("CSV");
  await page.locator(".branch-library").click();
  await expect(page.locator(".branch-row")).toContainText("In memory only");
});

test("retains the challenge verdict locally without re-running its verifier after reload", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await run(page, "echo /api/v1/query > rate-limited.txt");
  await page.locator(".fc-challenge-check").click();
  await expect(page.locator(".branch-state")).toContainText("Solved");
  await page.reload();
  await page.locator(".branch-library").click();
  await expect(page.locator(".branch-row")).toContainText("Solved");
  expect(page.workers()).toHaveLength(0);
});

test("exports real PTY playback, restores an intermediate frame and opens the parent", async ({
  page,
}) => {
  await page.goto("/?demo=jq-triage&t=3.75");
  const player = page.locator("fork-cast");
  await expect(player.locator(".fc-time")).toContainText("00:03");
  await player.locator(".fc-takeover").click();
  await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY");
  await player.locator(".fc-term-host").click();
  await page.keyboard.type("echo first > answer.txt");
  await page.keyboard.press("Enter");
  await expect(page.locator(".branch-state")).toContainText("Saved on this device");
  await run(page, "cat answer.txt && echo second > answer.txt && mkdir empty");
  await expect(page.locator(".branch-state")).toContainText("2 steps");
  await page.locator(".branch-name").fill("My first branch");
  await page.locator(".branch-name").press("Tab");
  const { cast, buffer } = await exportBranch(page);
  expect(cast.meta.title).toBe("My first branch");
  expect(cast.meta.branch).toMatchObject({ parentTimeSec: 3.75, capture: "pty-output" });
  expect(cast.initialState.files["/workspace/api.jsonl"]).toBeTruthy();
  expect(cast.checkpoints[0].fsDiff.set["/workspace/answer.txt"]).toBe("first\n");
  expect(cast.checkpoints[1].fsDiff.set["/workspace/answer.txt"]).toBe("second\n");
  expect(cast.checkpoints[1].fsDiff.dirs?.add).toContain("/workspace/empty");
  expect(cast.events.filter((e) => e[1] === "o").length).toBeGreaterThan(10);
  const stream = cast.events
    .filter((e) => e[1] === "o")
    .map((e) => e[2])
    .join("");
  expect(stream).toContain("echo first > answer.txt");
  expect(stream).toContain("\r\nfirst\r\n");
  // Test portable import in a new context without the original page's storage.
  const tab = await page
    .context()
    .browser()!
    .newPage({ baseURL: new URL(page.url()).origin });
  try {
    await tab.goto("/");
    await expect(tab.locator(".fc-poster-overlay")).toBeVisible();
    await tab
      .locator(".branch-file")
      .setInputFiles({ name: "recording.fcast", mimeType: "application/json", buffer });
    await expect(tab.locator(".branch-title")).toContainText("3.750s");
    expect(tab.workers()).toHaveLength(0);
    await tab.locator(".fc-play").click();
    await expect(tab.locator(".fc-term-host")).toContainText("echo first");
    await expect(tab.locator(".fc-term-host")).toContainText("second");
    await tab.locator(".branch-step").selectOption(String(cast.checkpoints[0].timeSec));
    await expect(tab.locator(".fc-cp-dot.active")).toHaveAttribute("data-cp-index", "0");
    await run(tab, "cat answer.txt > forked.txt");
    const nested = (await exportBranch(tab)).cast;
    expect(nested.meta.branch?.parentTitle).toBe("My first branch");
    expect(nested.checkpoints[0].fsDiff.set["/workspace/forked.txt"]).toBe("first\n");
    await tab.locator(".branch-parent").click();
    await expect(tab.locator(".fc-title")).toContainText("My first branch");
    await tab.locator(".branch-parent").click();
    await expect(tab.locator(".fc-time")).toContainText("00:03");
    await expect(tab.locator(".fc-title")).not.toContainText("My first branch");
  } finally {
    await tab.close();
  }
});

test("protects drafts on reset, demo switch and reload, then resumes a saved workspace", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await run(page, "mkdir -p folder && cd folder && echo persisted > draft.txt");
  await page.locator(".fc-reset").click();
  await expect(page.locator(".branch-library")).toContainText("(1)");
  await expect(page.locator(".branch-title")).toContainText("Branching");
  await page.locator('[data-demo-id="script-debug"]').click();
  await expect(page.locator(".fc-title")).toContainText("Shell Script");
  await page.reload();
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  expect(page.workers()).toHaveLength(0);
  await page.locator(".branch-resume").click();
  await expect(page.locator(".fc-badge-text")).toContainText("LIVE PTY · /workspace/folder");
  await run(page, "cat draft.txt > restored.txt");
  const nested = (await exportBranch(page)).cast;
  expect(nested.initialState.files["/workspace/folder/draft.txt"]).toBe("persisted\n");
  expect(nested.checkpoints[0].fsDiff.set["/workspace/folder/restored.txt"]).toBe("persisted\n");
  await expect(page.locator(".branch-library")).toContainText("(2)");
  await page.locator(".branch-library").click();
  await page.locator(".branch-row").last().getByRole("button", { name: "Replay" }).click();
  await expect(page.locator(".fc-term-host")).toContainText("persisted");
  await page.locator(".branch-library").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".branch-row").last().getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".branch-library")).toContainText("(1)");
  await page.reload();
  await expect(page.locator(".branch-library")).toContainText("(1)");
});

test("shows added, modified and deleted contents, and confirms leaving pending input", async ({
  page,
}) => {
  await page.goto("/?demo=script-debug&t=0");
  await expect(page.locator(".fc-title")).toContainText("Shell Script");
  await run(page, "echo new > scan.sh && rm logs/auth.log && echo hello > new.txt");
  await page.locator(".branch-changes").click();
  const files = page.locator(".branch-files");
  await expect(files).toContainText("Modified /workspace/scan.sh");
  await expect(files).toContainText("Deleted /workspace/logs/auth.log");
  await expect(files).toContainText("Added /workspace/new.txt");
  await files.locator("summary").filter({ hasText: "scan.sh" }).click();
  await expect(files.locator(".diff-remove").first()).toContainText("#!/usr/bin/env bash");
  await expect(files.locator(".diff-add").first()).toContainText("+ new");
  await page.locator(".fc-term-host").click();
  await page.keyboard.type("unfinished");
  const dialog = page.waitForEvent("dialog");
  const reset = page.locator(".fc-reset").click();
  await (await dialog).dismiss();
  await reset;
  await expect(page.locator(".branch-title")).toContainText("From");
  await page.locator(".fc-term-host").click();
  await page.keyboard.press("Control+c");
  await expect(page.locator(".branch-state")).toContainText("2 steps");
});

test("rejects malformed imports, preserves the current recording and allows offline export without autosave", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  await page.locator(".branch-auto").uncheck();
  await run(page, "echo work > memory.txt");
  await expect(page.locator(".branch-state")).toContainText("In memory only");
  const { cast } = await exportBranch(page);
  const invalid = {
    ...cast,
    meta: { ...cast.meta, branch: { ...cast.meta.branch, parentTimeSec: -2 } },
  };
  await page.locator(".branch-file").setInputFiles({
    name: "broken.fcast",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(invalid)),
  });
  await expect(page.locator(".branch-state")).toContainText("Cannot open");
  await expect(page.locator(".fc-badge-text")).toContainText("LIVE PTY");
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith("forkcast.draft.")),
    ),
  ).toEqual([]);
  await page.locator(".branch-save").click();
  await expect(page.locator(".branch-state")).toContainText("Saved on this device");
  await page.reload();
  await expect(page.locator(".branch-library")).toContainText("(1)");
  await expect(page.locator(".branch-auto")).not.toBeChecked();
});
