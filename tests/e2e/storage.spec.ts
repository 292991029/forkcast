import { readFile } from "node:fs/promises";
import type { ForkCastFile } from "@forkcast/core";
import type { ForkCastElement } from "@forkcast/player";
import { expect, type Page, test } from "@playwright/test";

const legacyKey = "forkcast.draft.v1.practice";

async function ready(page: Page) {
  await expect(page.locator('.branch-panel[data-storage-ready="true"]')).toBeAttached();
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
}

async function command(page: Page, cmd: string) {
  await page
    .locator("fork-cast")
    .evaluate((el, text) => (el as ForkCastElement).runInTakeOver(text), cmd);
}

async function seedLegacy(page: Page) {
  const cast = JSON.parse(await readFile("docs/assets/rate-limited.fcast", "utf8"));
  await page.goto("/");
  await ready(page);
  await page.evaluate(
    ({ cast, key }) => {
      localStorage.setItem(
        key,
        JSON.stringify({ cast, updated: 1730555555555, verdict: "Solved" }),
      );
    },
    { cast, key: legacyKey },
  );
  return cast;
}

async function database(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("forkcast.practice");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["drafts", "segments", "origins"]);
    const headers = tx.objectStore("drafts").getAll();
    const origins = tx.objectStore("origins").count();
    const segments = tx.objectStore("segments").getAll();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return {
      drafts: headers.result,
      origins: origins.result,
      parts: segments.result.map((value) => JSON.parse(value)),
      legacyKeys: Object.keys(localStorage).filter((id) => id.startsWith("forkcast.draft.")),
    };
  });
}

async function downloadNewest(page: Page) {
  await page.locator(".branch-library").click();
  const pending = page.waitForEvent("download");
  await page.locator(".branch-row").first().getByRole("button", { name: "Download" }).click();
  return JSON.parse(await readFile(await (await pending).path(), "utf8")) as ForkCastFile;
}

test("commits only new PTY data during a burst, then reopens and forks after reload", async ({
  page,
}) => {
  await page.goto("/");
  await ready(page);
  const count = 120;
  await page.locator("fork-cast").evaluate(async (el, steps) => {
    const player = el as ForkCastElement;
    for (let i = 0; i < steps; i++) await player.runInTakeOver(`echo ${i} > counter`);
    const input = document.querySelector<HTMLInputElement>(".branch-name")!;
    for (const title of ["First", "Second", "Latest"]) {
      input.value = title;
      input.dispatchEvent(new Event("change"));
    }
  }, count);
  await expect(page.locator(".branch-state")).toContainText("Saved on this device · 120 steps");
  const { drafts, origins, parts, legacyKeys } = await database(page);
  expect(legacyKeys).toEqual([]);
  expect(origins).toBe(1);
  expect(parts).toHaveLength(count);
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    steps: count,
    segments: count,
    revision: count + 3,
    meta: { title: "Latest" },
  });
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    expect(part.fromStep).toBe(index);
    expect(part.fromEvent).toBe(offset);
    expect(part.checkpoints).toHaveLength(1);
    expect(part.checkpoints[0].fsDiff.set["/workspace/counter"]).toBe(`${index}\n`);
    offset += part.events.length;
  }
  expect(offset).toBe(drafts[0].events);
  await page.reload();
  await ready(page);
  expect(page.workers()).toHaveLength(0);
  const cast = await downloadNewest(page);
  expect(cast.meta.title).toBe("Latest");
  expect(cast.checkpoints).toEqual(parts.flatMap((item) => item.checkpoints));
  expect(cast.events).toEqual(parts.flatMap((item) => item.events));
  await page.locator(".branch-resume").click();
  await expect(page.locator(".fc-badge-text")).toContainText("LIVE PTY");
  await command(page, "cat counter > answer");
  await expect(page.locator(".branch-state")).toContainText("Saved on this device");
  await page.reload();
  await ready(page);
  const child = await downloadNewest(page);
  expect(child.meta.branch?.parentTitle).toBe("Latest");
  expect(child.checkpoints[0].fsDiff.set["/workspace/answer"]).toBe("119\n");
  await page.locator(".branch-row").first().getByRole("button", { name: "Replay" }).click();
  await page.locator(".branch-parent").click();
  await expect(page.locator(".fc-title")).toContainText("Latest");
});

test("converts a valid legacy recording once and deletes all its storage", async ({ page }) => {
  const cast = await seedLegacy(page);
  await page.evaluate(() => localStorage.setItem("forkcast.draft.v1.damaged", "{"));
  await page.reload();
  await ready(page);
  await expect(page.locator(".branch-storage-warning")).toContainText("left untouched");
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), legacyKey)).toBeNull();
  await page.reload();
  await ready(page);
  expect(await downloadNewest(page)).toEqual(cast);
  await expect(page.locator(".branch-row")).toContainText("Solved");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".branch-row").getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".branch-library")).toContainText("(0)");
  expect(await database(page)).toEqual({
    drafts: [],
    origins: 0,
    parts: [],
    legacyKeys: ["forkcast.draft.v1.damaged"],
  });
  await page.reload();
  await ready(page);
  await expect(page.locator(".branch-library")).toContainText("(0)");
});

test("retains legacy data and offers a download if IndexedDB cannot open", async ({ page }) => {
  const cast = await seedLegacy(page);
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("blocked", "SecurityError");
    };
  });
  await page.reload();
  await ready(page);
  await expect(page.locator(".branch-storage-warning")).toContainText("IndexedDB unavailable");
  expect(await downloadNewest(page)).toEqual(cast);
  expect(await page.evaluate((key) => !!localStorage.getItem(key), legacyKey)).toBe(true);
  await command(page, "echo pending > file.txt");
  await expect(page.locator(".branch-state")).toContainText("Storage unavailable or full");
  await expect(page.locator(".branch-download")).toBeEnabled();
});

test("an aborted transaction leaves its old prefix, manual retry fills the gap once", async ({
  page,
}) => {
  await page.goto("/");
  await ready(page);
  await command(page, "echo one > draft");
  await expect(page.locator(".branch-state")).toContainText("Saved on this device");
  const before = await database(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const result = put.call(this, value, key);
      if (this.name === "drafts") {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return result;
    };
  });
  await command(page, "echo two > draft");
  await expect(page.locator(".branch-state")).toContainText("Storage unavailable or full");
  expect(await database(page)).toEqual(before);
  await page.locator(".branch-auto").uncheck();
  await command(page, "echo three > draft");
  expect(await database(page)).toEqual(before);
  await page.locator(".branch-save").click();
  await expect(page.locator(".branch-state")).toContainText("Saved on this device · 3 steps");
  const after = await database(page);
  expect(after.parts).toHaveLength(2);
  expect(after.parts[1].checkpoints).toHaveLength(2);
  await command(page, "echo private > draft");
  await page.locator(".branch-name").fill("Only in memory");
  await page.locator(".branch-name").press("Tab");
  expect(await database(page)).toEqual(after);
  await page.locator(".branch-auto").check();
  await expect(page.locator(".branch-state")).toContainText("Saved on this device · 4 steps");
  await page.reload();
  await ready(page);
  const cast = await downloadNewest(page);
  expect(cast.checkpoints.map((cp) => cp.fsDiff.set["/workspace/draft"])).toEqual([
    "one\n",
    "two\n",
    "three\n",
    "private\n",
  ]);
  expect(cast.meta.title).toBe("Only in memory");
});

test("does not migrate when autosave is disabled or lose legacy data after a failed migration", async ({
  page,
}) => {
  const cast = await seedLegacy(page);
  await page.locator(".branch-auto").uncheck();
  await page.reload();
  await ready(page);
  expect((await database(page)).drafts).toEqual([]);
  expect(await downloadNewest(page)).toEqual(cast);
  await page.locator(".branch-auto").check();
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === "segments") throw new DOMException("full", "QuotaExceededError");
      return add.call(this, value, key);
    };
  });
  await page.reload();
  await ready(page);
  await expect(page.locator(".branch-storage-warning")).toContainText("Legacy copy retained");
  expect(await database(page)).toEqual({
    drafts: [],
    origins: 0,
    parts: [],
    legacyKeys: [legacyKey],
  });
  expect(await downloadNewest(page)).toEqual(cast);
});

test("restores a real PTY draft over 5 MiB without a full-cast localStorage write", async ({
  page,
}) => {
  await page.goto("/");
  await ready(page);
  await page.locator("fork-cast").evaluate(async (el) => {
    const player = el as ForkCastElement;
    const logs = Array(60).fill("api.jsonl").join(" ");
    for (let i = 0; i < 64; i++) {
      await player.runInTakeOver(`echo ${i} > step && cat ${logs}`);
    }
  });
  await expect(page.locator(".branch-state")).toContainText("Saved on this device · 64 steps");
  await page.reload();
  await ready(page);
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((id) => id.startsWith("forkcast.draft.")),
    ),
  ).toEqual([]);
  const cast = await downloadNewest(page);
  expect(Buffer.byteLength(JSON.stringify(cast))).toBeGreaterThan(5 * 1024 * 1024);
  expect(cast.checkpoints.at(-1)?.fsDiff.set["/workspace/step"]).toBe("63\n");
  expect(cast.checkpoints).toHaveLength(64);
});

test("a stale second tab cannot overwrite a newly renamed draft", async ({ page }) => {
  await page.goto("/");
  await ready(page);
  await command(page, "echo saved > solution");
  await expect(page.locator(".branch-state")).toContainText("Saved on this device");
  const stale = await page.context().newPage();
  try {
    await stale.goto("/");
    await ready(stale);
    await stale.locator(".branch-library").click();
    await stale.locator(".branch-row").getByRole("button", { name: "Replay" }).click();
    await expect(stale.locator(".branch-name")).toBeVisible();
    await page.locator(".branch-name").fill("Recent");
    await page.locator(".branch-name").press("Tab");
    await expect.poll(async () => (await database(page)).drafts[0].meta.title).toBe("Recent");
    await stale.locator(".branch-name").fill("Stale");
    await stale.locator(".branch-name").press("Tab");
    await expect(stale.locator(".branch-state")).toContainText("changed in another tab");
    await expect(stale.locator(".branch-download")).toBeEnabled();
    expect((await database(page)).drafts[0].meta.title).toBe("Recent");
  } finally {
    await stale.close();
  }
});

test("reports missing saved segments and leaves the source intact", async ({ page }) => {
  await page.goto("/");
  await ready(page);
  await command(page, "echo one");
  await command(page, "echo two");
  await expect(page.locator(".branch-state")).toContainText("Saved on this device · 2 steps");
  const id = (await database(page)).drafts[0].id;
  await page.evaluate(
    (id) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("forkcast.practice");
        request.onsuccess = () => {
          const tx = request.result.transaction("segments", "readwrite");
          tx.objectStore("segments").delete([id, 0]);
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    id,
  );
  await page.reload();
  await ready(page);
  await page.locator(".branch-resume").click();
  await expect(page.locator(".branch-state")).toContainText("Incomplete draft");
  await expect(page.locator(".fc-poster-overlay")).toBeVisible();
  expect((await database(page)).parts).toHaveLength(1);
});
