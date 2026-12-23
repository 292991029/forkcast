import { type ForkCastFile, type ForkCastMeta, validateCast } from "@forkcast/core";

export const LEGACY_PREFIX = "forkcast.draft.v1.";
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const DB_NAME = "forkcast.practice";
const STORES = ["drafts", "origins", "segments"];

export interface DraftInfo {
  id: string;
  updated: number;
  verdict?: "Solved" | "Needs work";
}

export interface DraftSummary extends DraftInfo {
  meta: Pick<ForkCastMeta, "id" | "title" | "branch" | "createdAt">;
  steps: number;
}
export type Recording = DraftInfo & { cast: ForkCastFile };

interface Header extends DraftSummary {
  revision: number;
  events: number;
  segments: number;
}

export function summarize({ id, updated, verdict, cast }: Recording): DraftSummary {
  const { id: castId, title, createdAt, branch } = cast.meta;
  return {
    id,
    updated,
    verdict,
    meta: { ...(castId ? { id: castId } : {}), title, createdAt, branch },
    steps: cast.checkpoints.length,
  };
}

export function checkedCast(input: unknown): ForkCastFile {
  const validated = validateCast(input);
  if (!validated.ok) throw new Error(validated.errors[0]);
  const { cols, rows } = validated.cast.meta;
  if (cols > 1000 || rows > 500)
    throw new Error("Terminal exceeds Studio's 1000 × 500 import limit.");
  return validated.cast;
}

export function legacyDrafts(): { records: Recording[]; skipped: number } {
  const records: Recording[] = [];
  let skipped = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const id = localStorage.key(i);
    if (!id?.startsWith(LEGACY_PREFIX)) continue;
    try {
      const { updated, cast, verdict } = JSON.parse(localStorage.getItem(id) ?? "");
      if (!Number.isFinite(updated)) throw new Error("Missing timestamp");
      records.push({
        id,
        updated,
        cast: checkedCast(cast),
        verdict: verdict === "Solved" || verdict === "Needs work" ? verdict : undefined,
      });
    } catch {
      skipped++;
    }
  }
  return { records, skipped };
}

function range(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

function completed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Storage transaction aborted."));
  });
}

function checkRevision(header: Header | undefined, expected: number | undefined) {
  if (header?.revision !== expected) {
    throw new Error("Draft changed in another tab. Download this copy and reload.");
  }
}

/**
 * Headers are small enough to list without reading a single event. Each write
 * adds one immutable suffix and advances its header in the same transaction.
 * Only a committed header can advance the cursor for the next queued write.
 */
export class DraftStore {
  private opening?: Promise<IDBDatabase>;
  private tail: Promise<unknown> = Promise.resolve();
  private revisions = new Map<string, number>();

  private database(): Promise<IDBDatabase> {
    if (this.opening) return this.opening;
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        for (const store of STORES) request.result.createObjectStore(store);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error("Database upgrade blocked. Close other tabs and retry."));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) return db.close();
        db.onversionchange = db.onclose = () => {
          db.close();
          this.opening = undefined;
        };
        resolve(db);
      };
    }).catch((error) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }

  private queue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action);
    this.tail = next.catch(() => {});
    return next;
  }

  list(): Promise<DraftSummary[]> {
    return this.queue(async () => {
      const tx = (await this.database()).transaction("drafts");
      const request = tx.objectStore("drafts").getAll();
      await completed(tx);
      const rows: DraftSummary[] = [];
      for (const head of request.result as Header[]) {
        if (
          !head?.id ||
          !head.meta?.title ||
          !Number.isFinite(head.updated) ||
          !Number.isSafeInteger(head.revision)
        ) {
          continue;
        }
        this.revisions.set(head.id, head.revision);
        rows.push(head);
      }
      return rows.sort((a, b) => b.updated - a.updated);
    });
  }

  load(id: string): Promise<ForkCastFile> {
    return this.queue(async () => {
      const tx = (await this.database()).transaction(STORES);
      const summary = tx.objectStore("drafts").get(id);
      const origin = tx.objectStore("origins").get(id);
      const chunks = tx.objectStore("segments").getAll(range(id));
      await completed(tx);
      const head = summary.result as Header;
      checkRevision(head, this.revisions.get(id));
      if (!head || !origin.result || chunks.result.length !== head.segments) {
        throw new Error("Incomplete draft. Its saved chunks have been left intact.");
      }
      // `origins` keeps the initial meta snapshot and only `meta.title` is overlaid from `Header`.
      // Any future mutable meta fields (e.g. challenge, suggestions) must also be stored in `Header`
      // and overlaid here.
      const cast: ForkCastFile = {
        ...origin.result,
        meta: { ...origin.result.meta, title: head.meta.title },
        checkpoints: [],
        events: [],
      };
      for (const text of chunks.result) {
        const segment = JSON.parse(text);
        if (
          segment.fromStep !== cast.checkpoints.length ||
          segment.fromEvent !== cast.events.length
        ) {
          throw new Error("Missing or out-of-order recording segment.");
        }
        for (const event of segment.events) cast.events.push(event);
        for (const cp of segment.checkpoints) cast.checkpoints.push(cp);
      }
      if (head.steps !== cast.checkpoints.length || head.events !== cast.events.length) {
        throw new Error("Draft counts do not match its recording.");
      }
      return checkedCast(cast);
    });
  }

  private async change(id: string, apply: (tx: IDBTransaction, prior?: Header) => void) {
    const tx = (await this.database()).transaction(STORES, "readwrite");
    const done = completed(tx);
    const request = tx.objectStore("drafts").get(id);
    let failure: unknown;
    request.onsuccess = () => {
      try {
        checkRevision(request.result, this.revisions.get(id));
        apply(tx, request.result);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    try {
      await done;
    } catch (error) {
      throw failure ?? error;
    }
  }

  save(recording: Recording): Promise<void> {
    // Freeze offsets now. The recorder may already have appended more data by
    // the time an earlier commit completes, including after autosave was disabled.
    const summary = summarize(recording);
    const { id, steps } = summary;
    const { version, initialState, meta, events, checkpoints } = recording.cast;
    const count = events.length;
    return this.queue(async () => {
      const revision = (this.revisions.get(id) ?? 0) + 1;
      await this.change(id, (tx, prior) => {
        const fromStep = prior?.steps ?? 0;
        const fromEvent = prior?.events ?? 0;
        let segments = prior?.segments ?? 0;
        if (
          fromStep > steps ||
          fromEvent > count ||
          (prior && prior.meta.createdAt !== meta.createdAt)
        ) {
          throw new Error("Recording does not extend its saved timeline.");
        }
        if (!prior) tx.objectStore("origins").add({ version, initialState, meta }, id);
        if (steps > fromStep || count > fromEvent) {
          const segment = JSON.stringify({
            fromStep,
            fromEvent,
            checkpoints: checkpoints.slice(fromStep, steps),
            events: events.slice(fromEvent, count),
          });
          tx.objectStore("segments").add(segment, [id, segments++]);
        }
        const header: Header = { ...summary, revision, events: count, segments };
        tx.objectStore("drafts").put(header, id);
      });
      this.revisions.set(id, revision);
    });
  }

  delete(id: string): Promise<void> {
    return this.queue(async () => {
      // An unsaved in-memory copy needs no storage access. A legacy import may
      // still have its original key after an interrupted migration.
      if (id.startsWith(LEGACY_PREFIX)) localStorage.removeItem(id);
      if (!this.revisions.has(id)) return;
      await this.change(id, (tx) => {
        tx.objectStore("segments").delete(range(id));
        tx.objectStore("origins").delete(id);
        tx.objectStore("drafts").delete(id);
      });
      this.revisions.delete(id);
    });
  }
}
