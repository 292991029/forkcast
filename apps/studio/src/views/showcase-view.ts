import type { ForkCastElement } from "@forkcast/player";
import { FLAGSHIP_DEMOS, type FlagshipDemoMeta } from "../demos/index.js";

export function createShowcaseView(): HTMLElement {
  const root = document.createElement("section");

  const params = new URLSearchParams(window.location.search);
  const initialDemoId = params.get("demo");
  const initialTimeParam = params.get("t");
  const initialTakeOver = params.get("takeover") === "1" || params.get("takeover") === "true";

  let activeDemo: FlagshipDemoMeta =
    FLAGSHIP_DEMOS.find((d) => d.id === initialDemoId) ?? FLAGSHIP_DEMOS[0];

  root.innerHTML = `
    <div class="hero">
      <h1>Terminal replays you can <span>pause &amp; take over</span>.</h1>
      <p>
        Watch lightweight recordings like <code>asciinema</code> with zero upfront WASM cost.
        Click <strong>⚡ Take Over</strong> at any frame to drop straight into an in-browser
        WebAssembly Bash sandbox hydrated with that exact moment&rsquo;s files, directory, and env.
      </p>
    </div>

    <div class="demo-tabs"></div>

    <div class="player-slot"></div>

    <div class="suggestions-bar">
      <span class="suggestions-label">One-click Take Over &amp; Run:</span>
      <div class="row fc-chips"></div>
    </div>
  `;

  const tabsEl = root.querySelector<HTMLElement>(".demo-tabs")!;
  const playerSlot = root.querySelector<HTMLElement>(".player-slot")!;
  const chipsEl = root.querySelector<HTMLElement>(".fc-chips")!;

  const player = document.createElement("fork-cast") as ForkCastElement;
  player.setAttribute("theme", "tokyo-night");
  if (initialTimeParam !== null && Number.isFinite(Number(initialTimeParam))) {
    player.setAttribute("start-at", initialTimeParam);
  }
  if (initialTakeOver) {
    player.setAttribute("auto-takeover", "true");
  }
  player.addEventListener("forkcast-share", (ev) => {
    ev.preventDefault();
    const detail = (ev as CustomEvent<{ timeSec: number; takeover: boolean }>).detail;
    const shareUrl = new URL(window.location.href);
    shareUrl.searchParams.set("demo", activeDemo.id);
    shareUrl.searchParams.set("t", String(detail.timeSec));
    if (detail.takeover) shareUrl.searchParams.set("takeover", "1");
    else shareUrl.searchParams.delete("takeover");
    void navigator.clipboard?.writeText(shareUrl.toString()).catch(() => {});
  });
  playerSlot.appendChild(player);

  let isFirstRender = true;
  const renderDemo = (demo: FlagshipDemoMeta) => {
    activeDemo = demo;
    if (!isFirstRender) {
      player.removeAttribute("start-at");
      player.removeAttribute("auto-takeover");
    }
    isFirstRender = false;
    player.setAttribute("src", demo.castUrl);

    tabsEl.querySelectorAll<HTMLButtonElement>(".demo-card").forEach((card) => {
      card.classList.toggle("active", card.dataset.demoId === demo.id);
    });

    chipsEl.innerHTML = "";
    for (const cmd of demo.suggestions) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = cmd;
      chip.title = "Take over in live WASM PTY and run this command";
      chip.addEventListener("click", async () => {
        const orig = chip.textContent;
        chip.disabled = true;
        chip.textContent = `Running: ${orig}`;
        try {
          await player.runInTakeOver(cmd);
        } finally {
          chip.disabled = false;
          chip.textContent = orig;
        }
      });
      chipsEl.appendChild(chip);
    }
  };

  for (const demo of FLAGSHIP_DEMOS) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "demo-card";
    card.dataset.demoId = demo.id;
    card.innerHTML = `
      <div class="demo-card-badge">${demo.badge}</div>
      <div class="demo-card-title">${demo.shortTitle}</div>
      <div class="demo-card-desc">${demo.summary}</div>
    `;
    card.addEventListener("click", () => renderDemo(demo));
    tabsEl.appendChild(card);
  }

  renderDemo(activeDemo);
  return root;
}
