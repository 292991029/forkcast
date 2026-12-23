import type { ForkCastElement } from "@forkcast/player";
import { FLAGSHIP_DEMOS, type FlagshipDemoMeta } from "../demos/index.js";

export function createShowcaseView(): HTMLElement {
  const root = document.createElement("section");

  let activeDemo: FlagshipDemoMeta = FLAGSHIP_DEMOS[0];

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
      <span class="suggestions-label">Try after Take Over:</span>
      <div class="row fc-chips"></div>
    </div>
  `;

  const tabsEl = root.querySelector<HTMLElement>(".demo-tabs")!;
  const playerSlot = root.querySelector<HTMLElement>(".player-slot")!;
  const chipsEl = root.querySelector<HTMLElement>(".fc-chips")!;

  const player = document.createElement("fork-cast") as ForkCastElement;
  player.setAttribute("theme", "tokyo-night");
  playerSlot.appendChild(player);

  const renderDemo = (demo: FlagshipDemoMeta) => {
    activeDemo = demo;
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
      chip.title = "Click to copy command";
      chip.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(cmd);
          const orig = chip.textContent;
          chip.textContent = `Copied: ${orig}`;
          setTimeout(() => {
            chip.textContent = orig;
          }, 1200);
        } catch {
          // ignore clipboard errors in restricted contexts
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
