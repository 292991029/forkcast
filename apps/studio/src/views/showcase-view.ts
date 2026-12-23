import { decodeCastFromHash, type ForkCastFile, validateCast } from "@forkcast/core";
import type { ForkCastElement } from "@forkcast/player";
import { FLAGSHIP_DEMOS, type FlagshipDemoMeta } from "../demos/index.js";
import { createBranchPanel } from "./branch-panel.js";

export function createShowcaseView(): HTMLElement {
  const root = document.createElement("section");

  const params = new URLSearchParams(window.location.search);
  const initialDemoId = params.get("demo");
  const initialSrcParam = params.get("src");
  const initialTimeParam = params.get("t");
  const initialTakeOver = params.get("takeover") === "1" || params.get("takeover") === "true";

  const initialDemo = FLAGSHIP_DEMOS.find((d) => d.id === initialDemoId) ?? FLAGSHIP_DEMOS[0];
  let activeDemo: FlagshipDemoMeta | null = null;

  root.innerHTML = `
    <div class="hero">
      <h1>Pause a replay. <span>Make your own branch.</span></h1>
      <p>
        Choose a frame, click <strong>⚡ Take Over</strong> and try a command. Your branch starts there.
      </p>
    </div>

    <div class="demo-tabs"></div>

    <div class="player-slot"></div>
  `;

  const tabsEl = root.querySelector<HTMLElement>(".demo-tabs")!;
  const playerSlot = root.querySelector<HTMLElement>(".player-slot")!;

  const player = document.createElement("fork-cast") as ForkCastElement;
  player.setAttribute("theme", "tokyo-night");
  player.addEventListener("forkcast-share", (ev) => {
    ev.preventDefault();
    if (!activeDemo) return;
    const detail = (ev as CustomEvent<{ timeSec: number; takeover: boolean }>).detail;
    const shareUrl = new URL(window.location.href);
    shareUrl.searchParams.set("demo", activeDemo.id);
    shareUrl.searchParams.set("t", String(detail.timeSec));
    if (detail.takeover) shareUrl.searchParams.set("takeover", "1");
    else shareUrl.searchParams.delete("takeover");
    void navigator.clipboard?.writeText(shareUrl.toString()).catch(() => {});
  });
  const sources = new Map<string, ForkCastFile>();
  const sourceKey = (title: string, created: string) => JSON.stringify([title, created]);
  let sequence = 0;
  const panel = createBranchPanel(
    player,
    (cast, mode, at = 0) => {
      const end = Math.max(cast.events.at(-1)?.[0] ?? 0, cast.checkpoints.at(-1)?.timeSec ?? 0);
      if (!show(cast, null, mode === "resume" ? end : at)) return;
      if (mode === "resume") void player.takeOver();
      if (mode === "replay") player.play();
    },
    async (cast) => {
      const b = cast.meta.branch;
      if (!b) return;
      const request = ++sequence;
      const demo = FLAGSHIP_DEMOS.find((item) => item.spec.title === b.parentTitle);
      let source =
        (b.parentId ? sources.get(`id:${b.parentId}`) : undefined) ??
        sources.get(sourceKey(b.parentTitle, b.parentCreatedAt));
      try {
        source ??= await panel.findParent(b.parentTitle, b.parentCreatedAt, b.parentId);
      } catch (error) {
        if (request === sequence) panel.note(`Unable to read parent. ${String(error)}`, true);
        return;
      }
      if (request !== sequence) return;
      if (source) show(source, demo ?? null, b.parentTimeSec);
      else if (demo) void renderDemo(demo, b.parentTimeSec, false, b.parentCreatedAt);
      else
        panel.note(
          "Parent not on this device. Open its .fcast file first. This branch is self-contained.",
          true,
        );
    },
  );
  playerSlot.append(panel.root, player);

  function show(cast: ForkCastFile, demo: FlagshipDemoMeta | null, time?: number) {
    if (!player.canLeaveTakeover()) return false;
    sequence++;
    activeDemo = demo;
    if (cast.meta.id) sources.set(`id:${cast.meta.id}`, cast);
    sources.set(sourceKey(cast.meta.title, cast.meta.createdAt), cast);
    player.toggleAttribute("hide-share", !demo);
    if (time !== undefined && Number.isFinite(time)) player.setAttribute("start-at", String(time));
    else player.removeAttribute("start-at");
    player.load(cast);
    panel.loaded(cast, !demo);

    tabsEl.querySelectorAll<HTMLButtonElement>(".demo-card").forEach((card) => {
      card.classList.toggle("active", card.dataset.demoId === demo?.id);
    });
    return true;
  }

  async function renderDemo(
    demo: FlagshipDemoMeta,
    time?: number,
    takeOver = false,
    createdAt?: string,
  ) {
    if (demo === activeDemo && time === undefined) return;
    const request = ++sequence;
    try {
      const result = await fetch(demo.castUrl);
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      const checked = validateCast(await result.json());
      if (!checked.ok) throw new Error(checked.errors[0]);
      if (request !== sequence) return;
      if (createdAt && checked.cast.meta.createdAt !== createdAt) {
        panel.note(
          "The original version of this demo is unavailable. The branch still works.",
          true,
        );
        return;
      }
      if (show(checked.cast, demo, time) && takeOver) void player.takeOver();
    } catch (error) {
      if (request === sequence) panel.note(`Unable to load the demo. ${String(error)}`, true);
    }
  }

  for (const demo of FLAGSHIP_DEMOS) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "demo-card";
    card.dataset.demoId = demo.id;
    const badge = document.createElement("div");
    badge.className = "demo-card-badge";
    badge.textContent = demo.badge;
    const title = document.createElement("div");
    title.className = "demo-card-title";
    title.textContent = demo.shortTitle;
    const desc = document.createElement("div");
    desc.className = "demo-card-desc";
    desc.textContent = demo.summary;
    card.title = demo.summary;
    card.append(badge, title, desc);
    card.addEventListener("click", () => renderDemo(demo));
    tabsEl.appendChild(card);
  }

  const loadExternalUrl = async (rawSrc: string, time?: number, takeOver = false) => {
    const request = ++sequence;
    let resolved: URL;
    try {
      resolved = new URL(rawSrc, window.location.href);
    } catch {
      panel.note(`Invalid external URL: "${rawSrc}".`, true);
      void renderDemo(initialDemo, time, takeOver);
      return;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      panel.note(`Unsupported URL protocol "${resolved.protocol}". Use http:// or https://.`, true);
      void renderDemo(initialDemo, time, takeOver);
      return;
    }
    try {
      const res = await fetch(resolved.href);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const checked = validateCast(await res.json());
      if (!checked.ok) throw new Error(checked.errors[0]);
      if (request !== sequence) return;
      if (show(checked.cast, null, time) && takeOver) void player.takeOver();
      panel.note("Loaded recording from external URL.");
    } catch (error) {
      if (request !== sequence) return;
      panel.note(
        `Cannot load external URL. ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
      void renderDemo(initialDemo, time, takeOver);
    }
  };

  const hash = window.location.hash;
  const parsedTime = initialTimeParam === null ? undefined : Number(initialTimeParam);
  if (hash.startsWith("#cast=")) {
    void decodeCastFromHash(hash.slice(6))
      .then((cast) => {
        show(cast, null, 0);
        panel.note("Opened shared branch from URL link.");
      })
      .catch((error) => {
        panel.note(
          `Cannot open shared link. ${error instanceof Error ? error.message : String(error)}`,
          true,
        );
        void renderDemo(initialDemo, parsedTime, initialTakeOver);
      });
  } else if (initialSrcParam) {
    void loadExternalUrl(initialSrcParam, parsedTime, initialTakeOver);
  } else {
    void renderDemo(initialDemo, parsedTime, initialTakeOver);
  }
  return root;
}
