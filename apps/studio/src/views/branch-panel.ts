import {
  BranchRecorder,
  encodeCastToHash,
  type ForkCastFile,
  scanCastForSecrets,
} from "@forkcast/core";
import type { ForkCastElement, TakeoverCapture } from "@forkcast/player";
import {
  checkedCast,
  DraftStore,
  type DraftSummary,
  LEGACY_PREFIX,
  legacyDrafts,
  MAX_IMPORT_BYTES,
  type Recording,
  summarize,
} from "../draft-store.js";
import { renderBranchDiff } from "./branch-diff.js";

interface Draft extends DraftSummary {
  cast?: ForkCastFile;
  local: boolean;
  saving?: boolean;
  deleting?: boolean;
}
type OpenDraft = Draft & Recording;

const AUTOSAVE = "forkcast.autosave";

function describeFrame(cast: Pick<DraftSummary, "meta">) {
  const origin = cast.meta.branch;
  if (!origin) return cast.meta.title;
  return `${origin.parentTitle} @ ${origin.parentTimeSec.toFixed(3)}s`;
}

function stepCount(n: number) {
  return `${n} ${n === 1 ? "step" : "steps"}`;
}

function confirmNoSecrets(cast: ForkCastFile, action: string): boolean {
  const findings = scanCastForSecrets(cast);
  if (findings.length === 0) return true;
  const preview = findings
    .slice(0, 6)
    .map((f) => `- ${f.kind} (${f.location}): ${f.preview}`)
    .join("\n");
  return window.confirm(
    `Possible sensitive data detected before ${action}:\n\n${preview}\n\nContinue anyway?`,
  );
}

function download(cast: ForkCastFile) {
  if (!confirmNoSecrets(cast, "download")) return;
  const json = JSON.stringify(cast);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${cast.meta.title.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "branch"}.fcast`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function button(title: string, action: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "btn";
  el.textContent = title;
  el.addEventListener("click", action);
  return el;
}

export function createBranchPanel(
  player: ForkCastElement,
  open: (cast: ForkCastFile, mode: "replay" | "resume" | "preview", at?: number) => void,
  parent: (cast: ForkCastFile) => void,
) {
  const root = document.createElement("section");
  root.className = "branch-panel";
  root.setAttribute("aria-label", "Practice branches");
  root.innerHTML = `
    <div class="branch-toolbar">
      <div class="branch-origin">
        <strong class="branch-title">Practice branches</strong>
        <span class="branch-state" role="status" aria-live="polite"></span>
      </div>
      <div class="row">
        <input type="file" hidden accept=".fcast,.json" class="branch-file" />
        <button type="button" class="btn branch-import">Open .fcast</button>
        <button type="button" class="btn branch-library" aria-expanded="false">My branches</button>
        <button type="button" class="btn success branch-resume">Resume latest</button>
      </div>
    </div>
    <div class="branch-actions" hidden>
      <input class="input branch-name" maxlength="120" aria-label="Branch title" />
      <select class="select branch-step" aria-label="Jump to branch checkpoint"></select>
      <button type="button" class="btn branch-parent">Parent frame</button>
      <button type="button" class="btn branch-changes" aria-expanded="false">File changes</button>
      <button type="button" class="btn branch-save">Save locally</button>
      <button type="button" class="btn branch-share-link">Share link</button>
      <button type="button" class="btn primary branch-download">Download .fcast</button>
    </div>
    <div class="branch-preferences">
      <label><input type="checkbox" class="branch-auto" checked /> Autosave on this device</label>
      <span>Enter saves PTY output and workspace files. Keep secrets out of recordings.</span>
    </div>
    <div class="branch-storage-warning warning" role="alert" hidden></div>
    <div class="branch-shelf" hidden></div>
    <div class="branch-diff" hidden>
      <strong>Original frame → last saved step</strong>
      <span class="muted">− removed · + added</span>
      <div class="branch-files"></div>
    </div>
  `;

  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const status = find(".branch-state");
  const title = find(".branch-title");
  const libraryButton = find<HTMLButtonElement>(".branch-library");
  const resume = find<HTMLButtonElement>(".branch-resume");
  const list = find(".branch-shelf");
  const actions = find(".branch-actions");
  const name = find<HTMLInputElement>(".branch-name");
  const jump = find<HTMLSelectElement>(".branch-step");
  const save = find<HTMLButtonElement>(".branch-save");
  const auto = find<HTMLInputElement>(".branch-auto");
  const changes = find(".branch-changes");
  const diff = find(".branch-diff");
  const diffBody = find(".branch-files");
  const goParent = find<HTMLButtonElement>(".branch-parent");
  const file = find<HTMLInputElement>(".branch-file");
  const storageWarning = find(".branch-storage-warning");
  const store = new DraftStore();

  let drafts: Draft[] = [];
  let selected: OpenDraft | null = null;
  let navigation = 0;
  let recorder: BranchRecorder | null = null;
  let incomplete = false;
  let alternateScreen = false;
  let failed = false;

  const note = (message: string, warning = false) => {
    status.textContent = message;
    status.classList.toggle("warning", warning);
  };

  const warn = (message: string) => {
    storageWarning.textContent = message;
    storageWarning.hidden = !message;
  };

  const display = (draft: OpenDraft | null) => {
    const same = selected?.id === draft?.id;
    selected = draft;
    actions.hidden = !draft;
    if (!draft) {
      diff.hidden = true;
      changes.setAttribute("aria-expanded", "false");
      diffBody.replaceChildren();
      return;
    }
    const { cast } = draft;
    if (!same) {
      jump.replaceChildren(
        new Option("Jump to step…", ""),
        new Option("Continue from end", "resume"),
        new Option("First frame", "0"),
      );
    }
    for (let i = jump.length - 3; i < cast.checkpoints.length; i++) {
      const cp = cast.checkpoints[i];
      jump.add(new Option(`Step ${i + 1} · ${cp.timeSec.toFixed(3)}s`, String(cp.timeSec)));
    }
    title.textContent = cast.meta.branch ? `From ${describeFrame(cast)}` : cast.meta.title;
    if (document.activeElement !== name) name.value = cast.meta.title;
    goParent.hidden = !cast.meta.branch;
    save.hidden = draft.local || !!draft.saving;
    if (!diff.hidden) renderBranchDiff(diffBody, cast);
  };

  const showLibrary = (visible: boolean) => {
    list.hidden = !visible;
    libraryButton.setAttribute("aria-expanded", String(visible));
    renderLibrary();
  };

  const materialize = async (draft: Draft) => {
    if (!draft.cast) draft.cast = await store.load(draft.id);
    return draft.cast;
  };

  const useDraft = async (draft: Draft, mode: "replay" | "resume" | "download") => {
    if (draft.deleting) return;
    const request = ++navigation;
    try {
      const cast = await materialize(draft);
      if (request !== navigation || draft.deleting) return;
      if (mode === "download") download(cast);
      else open(cast, mode);
    } catch (error) {
      if (request === navigation) note(`Cannot read saved branch. ${String(error)}`, true);
    }
  };

  const renderLibrary = () => {
    libraryButton.textContent = `My branches (${drafts.length})`;
    resume.hidden = !drafts.length || !!recorder;
    list.replaceChildren();
    if (list.hidden) return;
    if (!drafts.length)
      list.textContent = "Take over a frame and run a command to create a branch.";
    for (const draft of drafts) {
      const row = document.createElement("div");
      row.className = "branch-row";
      const info = document.createElement("div");
      const heading = document.createElement("strong");
      heading.textContent = draft.meta.title;
      const origin = document.createElement("span");
      origin.textContent = [
        describeFrame(draft),
        new Date(draft.updated).toLocaleString(),
        stepCount(draft.steps),
        draft.verdict,
        draft.deleting
          ? "Deleting…"
          : draft.saving
            ? "Saving…"
            : draft.local
              ? "Local"
              : "In memory only",
      ]
        .filter(Boolean)
        .join(" · ");
      info.append(heading, origin);
      const buttons = document.createElement("div");
      buttons.className = "row";
      const remove = button("Delete", async () => {
        if (!window.confirm(`Delete “${draft.meta.title}” from this device?`)) return;
        navigation++;
        draft.deleting = true;
        if (selected?.id === draft.id) name.disabled = save.disabled = true;
        renderLibrary();
        try {
          await store.delete(draft.id);
        } catch {
          draft.deleting = false;
          note("Unable to delete this local draft. Check browser storage permissions.", true);
          renderLibrary();
          return;
        } finally {
          name.disabled = save.disabled = false;
        }
        drafts = drafts.filter((item) => item.id !== draft.id);
        if (selected?.id === draft.id) {
          selected = makeDraft(selected.cast);
          display(selected);
          note("Deleted locally. You can still download the open recording.");
        }
        renderLibrary();
      });
      remove.disabled = !!draft.deleting || (!!recorder && selected === draft);
      buttons.append(
        button("Replay", () => useDraft(draft, "replay")),
        button("Continue", () => useDraft(draft, "resume")),
        button("Download", () => useDraft(draft, "download")),
        remove,
      );
      row.append(info, buttons);
      list.append(row);
    }
  };

  const persist = async (draft: OpenDraft) => {
    const { updated, verdict } = draft;
    try {
      await store.save(draft);
      draft.local = true;
      if (draft.id.startsWith(LEGACY_PREFIX)) {
        try {
          localStorage.removeItem(draft.id);
        } catch {
          warn("Saved in IndexedDB. The legacy copy could not be removed.");
        }
      }
      if (selected === draft && !failed && !draft.deleting) {
        note(
          [
            "Saved on this device",
            stepCount(draft.steps),
            verdict,
            new Date(updated).toLocaleTimeString(),
            alternateScreen ? "Save changes inside the editor and exit to finish recording." : "",
          ]
            .filter(Boolean)
            .join(" · "),
        );
      }
    } catch (error) {
      draft.local = false;
      if (drafts.includes(draft) && !draft.deleting) {
        const reason =
          error instanceof Error && error.message.includes("another tab")
            ? error.message
            : "Storage unavailable or full. Retry Save locally or download before closing.";
        if (selected === draft && !failed) note(reason, true);
        else warn(`“${draft.meta.title}” is in memory only. ${reason}`);
      }
    } finally {
      draft.saving = false;
      if (selected === draft) save.hidden = draft.local;
      if (drafts.includes(draft)) renderLibrary();
    }
  };

  const remember = (record: Recording, write: boolean) => {
    const draft: OpenDraft = {
      ...summarize(record),
      cast: record.cast,
      saving: write,
      local: false,
    };
    if (write) {
      note("Saving on this device…");
      void persist(draft);
    } else {
      note("In memory only. Save locally or download before closing.");
    }
    drafts = [draft, ...drafts.filter((item) => item.id !== draft.id)];
    display(draft);
    renderLibrary();
  };

  const makeDraft = (cast: ForkCastFile): OpenDraft => {
    const id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    return { ...summarize({ id, updated: Date.now(), cast }), cast, local: false };
  };

  const capture: TakeoverCapture = {
    start(cast, at, prompt) {
      navigation++;
      const source = selected?.cast.meta.createdAt === cast.meta.createdAt ? selected.cast : cast;
      recorder = new BranchRecorder(source, at, prompt);
      incomplete = alternateScreen = failed = false;
      display(null);
      title.textContent = `Branching from ${source.meta.title} @ ${at.toFixed(3)}s`;
      note("Run a command to create the first checkpoint.");
      renderLibrary();
    },
    output(chunk, alternate) {
      if (failed) return;
      recorder?.write(chunk);
      incomplete = true;
      alternateScreen = alternate;
    },
    checkpoint(snapshot) {
      if (!recorder || failed) return;
      let cast: ForkCastFile;
      try {
        cast = recorder.append(snapshot, MAX_IMPORT_BYTES, selected?.cast.meta.title);
      } catch (error) {
        this.error(error instanceof Error ? error.message : String(error));
        return;
      }
      incomplete = false;
      const draft = selected
        ? { ...selected, cast, updated: Date.now(), verdict: undefined }
        : makeDraft(cast);
      remember(draft, auto.checked);
    },
    review(passed) {
      if (selected && !failed && !incomplete) {
        remember(
          { ...selected, verdict: passed ? "Solved" : "Needs work", updated: Date.now() },
          auto.checked,
        );
      }
    },
    canLeave(pending) {
      if (pending) {
        note("The terminal is finishing an operation. Try again in a moment.", true);
        return false;
      }
      return (
        (!incomplete && !alternateScreen && !failed) ||
        window.confirm(
          "Leave this session? Only the last completed checkpoint is recoverable. Unsaved editor and input buffers will be lost.",
        )
      );
    },
    error(message) {
      failed = true;
      note(`Capture stopped. The last valid checkpoint is retained. ${message}`, true);
    },
    end() {
      recorder = null;
      incomplete = alternateScreen = failed = false;
      if (!selected) {
        title.textContent = "Practice branches";
        note("Take over any frame to start a new branch.");
      }
      renderLibrary();
    },
  };

  player.setTakeoverCapture(capture);
  jump.addEventListener("change", () => {
    const target = jump.value;
    jump.selectedIndex = 0;
    if (!selected || !target) return;
    if (target === "resume") open(selected.cast, "resume");
    else open(selected.cast, "preview", Number(target));
  });
  libraryButton.addEventListener("click", () => showLibrary(list.hidden));
  resume.addEventListener("click", () => {
    if (drafts[0]) void useDraft(drafts[0], "resume");
  });
  changes.addEventListener("click", () => {
    diff.hidden = !diff.hidden;
    changes.setAttribute("aria-expanded", String(!diff.hidden));
    if (selected && !diff.hidden) renderBranchDiff(diffBody, selected.cast);
  });
  goParent.addEventListener("click", () => {
    if (selected) parent(selected.cast);
  });
  name.addEventListener("change", () => {
    if (!selected || selected.deleting) return;
    const title = name.value.trim();
    if (!title) {
      name.value = selected.cast.meta.title;
      return;
    }
    const cast = { ...selected.cast, meta: { ...selected.cast.meta, title } };
    remember({ ...selected, cast, updated: Date.now() }, auto.checked);
  });
  save.addEventListener("click", () => {
    if (selected && !selected.deleting) remember(selected, true);
  });
  find(".branch-download").addEventListener("click", () => {
    if (selected) download(selected.cast);
  });
  find(".branch-share-link").addEventListener("click", async () => {
    if (!selected) return;
    if (!confirmNoSecrets(selected.cast, "creating a share link")) return;
    try {
      const token = await encodeCastToHash(selected.cast);
      const url = `${window.location.origin}${window.location.pathname}#cast=${token}`;
      await navigator.clipboard?.writeText(url).catch(() => {});
      note("Share link copied (#cast=…). Anyone with the link can replay and fork it.");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isSizeLimit = /exceeds|too large|limit/i.test(msg);
      note(
        isSizeLimit
          ? "Branch is too large for a #cast= link. Download .fcast, host it (e.g. GitHub Gist), and open with ?src=<url>."
          : msg || "Could not create share link. Download .fcast instead.",
        true,
      );
    }
  });
  auto.addEventListener("change", () => {
    try {
      localStorage.setItem(AUTOSAVE, String(auto.checked));
    } catch {
      note("Storage unavailable. This setting is temporary.", true);
    }
    if (
      auto.checked &&
      selected &&
      drafts.includes(selected) &&
      !selected.deleting &&
      !selected.local
    ) {
      remember(selected, true);
    }
  });
  find(".branch-import").addEventListener("click", () => {
    file.value = "";
    file.click();
  });
  file.addEventListener("change", async () => {
    const source = file.files?.[0];
    if (!source) return;
    const request = ++navigation;
    try {
      if (source.size > MAX_IMPORT_BYTES) throw new Error("File exceeds the 32 MiB import limit.");
      const cast = checkedCast(JSON.parse(await source.text()));
      if (request === navigation) open(cast, "preview");
    } catch (error) {
      if (request !== navigation) return;
      note(
        `Cannot open recording. ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (
      !incomplete &&
      !alternateScreen &&
      !failed &&
      drafts.every((item) => item.local && !item.deleting)
    )
      return;
    event.preventDefault();
    event.returnValue = true;
  });

  const restore = async () => {
    let legacy: Recording[] = [];
    try {
      auto.checked = localStorage.getItem(AUTOSAVE) !== "false";
      const result = legacyDrafts();
      legacy = result.records;
      if (result.skipped) warn("Some legacy copies could not be read. They were left untouched.");
    } catch {
      auto.checked = false;
      warn("Cannot read browser preferences. Autosave is off for this page.");
    }
    let saved: DraftSummary[] = [];
    let available = true;
    try {
      saved = await store.list();
    } catch {
      available = false;
      warn("IndexedDB unavailable. You can still practice and download recordings.");
    }
    const seen = new Set(drafts.map((item) => item.id));
    for (const item of saved) {
      if (!seen.has(item.id)) drafts.push({ ...item, local: true });
      seen.add(item.id);
    }
    for (const record of legacy) {
      if (seen.has(record.id)) continue;
      drafts.push({ ...summarize(record), cast: record.cast, local: true });
      // The legacy item remains usable throughout a migration or after an abort.
      if (available && auto.checked) {
        void store
          .save(record)
          .then(() => {
            const value = localStorage.getItem(record.id);
            if (value && JSON.parse(value).updated === record.updated)
              localStorage.removeItem(record.id);
          })
          .catch(() => warn("Legacy copy retained. Could not finish moving it to IndexedDB."));
      }
    }
    drafts.sort((a, b) => b.updated - a.updated);
    renderLibrary();
    root.dataset.storageReady = "true";
  };
  renderLibrary();
  const ready = restore();

  return {
    root,
    note,
    async findParent(title: string, created: string, parentId?: string) {
      await ready;
      const byId = parentId ? drafts.find(({ meta }) => meta.id === parentId) : undefined;
      const draft =
        byId ?? drafts.find(({ meta }) => meta.title === title && meta.createdAt === created);
      if (draft && !draft.deleting) return materialize(draft);
    },
    loaded(cast: ForkCastFile, localSource: boolean) {
      navigation++;
      showLibrary(false);
      const draft = drafts.find((item) => item.cast === cast);
      display(localSource ? (draft ? Object.assign(draft, { cast }) : makeDraft(cast)) : null);
      if (!localSource) {
        title.textContent = "Practice branches";
        note(
          drafts.length
            ? "Resume a saved branch or take over a different frame."
            : "Take over a frame, then run a command to begin.",
        );
      } else {
        note(
          `${draft?.local ? "Saved locally" : "Opened in memory"} · ${stepCount(cast.checkpoints.length)} · Take over to branch again.`,
        );
      }
    },
  };
}
