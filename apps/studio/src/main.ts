import { registerForkCastElement } from "@forkcast/player";
import "./styles.css";
import { createRecorderView } from "./views/recorder-view.js";
import { createScriptView } from "./views/script-view.js";
import { createShowcaseView } from "./views/showcase-view.js";

registerForkCastElement("fork-cast");

type TabId = "showcase" | "recorder" | "script";

const app = document.querySelector<HTMLElement>("#app")!;

app.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">&gt;_</div>
        <span class="brand-name">ForkCast</span>
        <span class="brand-tag">Zero-Backend WASM</span>
      </div>
      <nav class="nav-tabs" aria-label="Studio views">
        <button type="button" class="nav-tab active" data-tab="showcase">Showcase</button>
        <button type="button" class="nav-tab" data-tab="recorder">Live Recorder</button>
        <button type="button" class="nav-tab" data-tab="script">Script-to-Cast</button>
      </nav>
    </header>
    <main class="main-slot"></main>
    <footer class="footer">
      <span>ForkCast MVP · MIT License · Powered by <code>@everruns/bashkit-wasm</code> &amp; <code>xterm.js</code></span>
      <span>No COOP/COEP headers · No SharedArrayBuffer · Lazy WASM loading</span>
    </footer>
  </div>
`;

const mainSlot = app.querySelector<HTMLElement>(".main-slot")!;
const tabButtons = Array.from(app.querySelectorAll<HTMLButtonElement>(".nav-tab"));

const views: Partial<Record<TabId, HTMLElement>> = {};

function getView(tab: TabId): HTMLElement {
  if (!views[tab]) {
    if (tab === "showcase") views[tab] = createShowcaseView();
    else if (tab === "recorder") views[tab] = createRecorderView();
    else views[tab] = createScriptView();
  }
  return views[tab]!;
}

function activateTab(tab: TabId): void {
  for (const btn of tabButtons) {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  }
  mainSlot.innerHTML = "";
  mainSlot.appendChild(getView(tab));
}

for (const btn of tabButtons) {
  btn.addEventListener("click", () => {
    activateTab(btn.dataset.tab as TabId);
  });
}

activateTab("showcase");
