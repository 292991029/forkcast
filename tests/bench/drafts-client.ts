import type { ForkCastFile } from "@forkcast/core";
import { DraftStore, LEGACY_PREFIX, legacyDrafts } from "../../apps/studio/src/draft-store.js";

const key = `${LEGACY_PREFIX}99999999-1111-4444-8888-000000000001`;
type Method = "indexedDB" | "localStorage";
const encoder = new TextEncoder();

function size(value: unknown) {
  return encoder.encode(typeof value === "string" ? value : JSON.stringify(value)).length;
}

async function storedBytes() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("forkcast.practice");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = db.transaction(Array.from(db.objectStoreNames));
  const rows = Array.from(db.objectStoreNames).map((name) => {
    const store = tx.objectStore(name);
    return { keys: store.getAllKeys(), values: store.getAll() };
  });
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  db.close();
  return rows.reduce(
    (total, { keys, values }) =>
      total +
      keys.result.reduce<number>((sum, k, index) => sum + size(k) + size(values.result[index]), 0),
    0,
  );
}

async function runStorageTrial(full: ForkCastFile, method: Method) {
  const draft: ForkCastFile = { ...full, checkpoints: [], events: [] };
  const store = new DraftStore();
  const save: number[] = [];
  const writes: unknown[] = [];
  if (method === "indexedDB") {
    await store.list(); // Studio opens the database before recording begins.
    for (const method of ["add", "put"] as const) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (value, key) {
        writes.push(value, key);
        return original.call(this, value, key);
      };
    }
  }
  let writtenBytes = 0;
  for (const [index, cp] of full.checkpoints.entries()) {
    draft.checkpoints.push(cp);
    while (draft.events.length < full.events.length) {
      const ev = full.events[draft.events.length];
      draft.events.push(ev);
      if (ev[1] === "c" && ev[2] === cp.id) break;
    }
    const updated = 1760000000000 + index;
    if (method === "localStorage") {
      const start = performance.now();
      const text = JSON.stringify({ cast: draft, updated });
      localStorage.setItem(key, text);
      save.push(performance.now() - start);
      writtenBytes += size(key) + size(text);
    } else {
      const start = performance.now();
      await store.save({ id: key, cast: draft, updated });
      save.push(performance.now() - start);
    }
    // Let the browser service events between successive synchronous saves.
    if (method === "localStorage") await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const storageBytes =
    method === "localStorage" ? size(key) + size(localStorage.getItem(key)) : await storedBytes();
  for (const item of writes) writtenBytes += size(item);
  const estimate = await navigator.storage.estimate();
  return { save, storageBytes, writtenBytes, quotaEstimateBytes: estimate.usage };
}

async function readAfterRefresh(method: Method) {
  const start = performance.now();
  if (method === "localStorage") {
    const draft = legacyDrafts().records[0];
    const elapsed = performance.now() - start;
    return { cast: draft.cast, list: elapsed, full: elapsed };
  }
  const store = new DraftStore();
  const [draft] = await store.list();
  const list = performance.now() - start;
  const cast = await store.load(draft.id);
  return { cast, list, full: performance.now() - start };
}

Object.assign(window, { runStorageTrial, readAfterRefresh });
