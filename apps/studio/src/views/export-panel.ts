import type { ForkCastFile } from "@forkcast/core";

function defaultEmbedScriptUrl(): string {
  const base = import.meta.env.BASE_URL ?? "./";
  return new URL(`${base}embed/forkcast-player.js`, window.location.href).href;
}

function escapeJsonForScriptTag(json: string): string {
  return json.replace(/<\/script/gi, "<\\/script");
}

function triggerDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "recording"
  );
}

export function createExportPanel(cast: ForkCastFile): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "panel";

  const prettyJson = JSON.stringify(cast, null, 2);
  const compactJson = JSON.stringify(cast);
  const filename = `${slugify(cast.meta.title)}.fcast.json`;
  const compactKb = (new TextEncoder().encode(compactJson).byteLength / 1024).toFixed(1);

  let mode: "external" | "inline" = "external";
  let scriptUrl = defaultEmbedScriptUrl();

  panel.innerHTML = `
    <div class="panel-header">
      <div>
        <h3 class="panel-title">Export & Embed</h3>
        <div class="muted">${cast.checkpoints.length} checkpoints · ${cast.events.length} events · ${compactKb} KB compact JSON</div>
      </div>
      <div class="row">
        <button type="button" class="btn primary fc-dl-btn"></button>
      </div>
    </div>

    <div class="field">
      <label>Embed Script URL</label>
      <input type="text" class="input mono fc-script-url" />
    </div>

    <div class="row" style="margin-bottom: 10px;">
      <button type="button" class="btn primary fc-mode-ext">External .fcast.json (default)</button>
      <button type="button" class="btn fc-mode-inline">Self-contained Inline HTML</button>
      <button type="button" class="btn success fc-copy-btn">Copy Snippet</button>
    </div>

    <pre class="code-block fc-snippet"></pre>

    <details style="margin-top: 12px;">
      <summary class="muted" style="cursor: pointer; font-weight: 600;">Inspect checkpoints & raw .fcast JSON</summary>
      <div style="margin-top: 10px;">
        <div class="code-block fc-cp-summary" style="margin-bottom: 10px;"></div>
        <div class="code-block fc-raw-json"></div>
      </div>
    </details>
  `;

  const scriptUrlInput = panel.querySelector<HTMLInputElement>(".fc-script-url")!;
  const snippetEl = panel.querySelector<HTMLElement>(".fc-snippet")!;
  const extBtn = panel.querySelector<HTMLButtonElement>(".fc-mode-ext")!;
  const inlineBtn = panel.querySelector<HTMLButtonElement>(".fc-mode-inline")!;
  const copyBtn = panel.querySelector<HTMLButtonElement>(".fc-copy-btn")!;
  const dlBtn = panel.querySelector<HTMLButtonElement>(".fc-dl-btn")!;
  const cpSummaryEl = panel.querySelector<HTMLElement>(".fc-cp-summary")!;
  const rawJsonEl = panel.querySelector<HTMLElement>(".fc-raw-json")!;

  dlBtn.textContent = `↓ Download ${filename}`;
  scriptUrlInput.value = scriptUrl;

  const renderSnippet = () => {
    const cleanUrl = scriptUrl.trim() || defaultEmbedScriptUrl();
    if (mode === "external") {
      snippetEl.textContent =
        `<script type="module" src="${cleanUrl}"></script>\n` +
        `<fork-cast src="./${filename}" theme="tokyo-night"></fork-cast>`;
    } else {
      snippetEl.textContent =
        `<script type="module" src="${cleanUrl}"></script>\n` +
        `<fork-cast theme="tokyo-night">\n` +
        `  <script type="application/json">${escapeJsonForScriptTag(compactJson)}</script>\n` +
        `</fork-cast>`;
    }
    extBtn.classList.toggle("primary", mode === "external");
    inlineBtn.classList.toggle("primary", mode === "inline");
  };

  cpSummaryEl.textContent =
    cast.checkpoints.length === 0
      ? "(no checkpoints recorded)"
      : cast.checkpoints
          .map((cp) => {
            const setKeys = Object.keys(cp.fsDiff.set);
            const delKeys = cp.fsDiff.delete;
            const label = cp.label ? ` [${cp.label}]` : "";
            return `${cp.id} @ ${cp.timeSec.toFixed(2)}s${label}: $ ${cp.command}  (exit ${cp.exitCode}, +${setKeys.length}/-${delKeys.length} files)`;
          })
          .join("\n");

  rawJsonEl.textContent = prettyJson;
  renderSnippet();

  scriptUrlInput.addEventListener("input", () => {
    scriptUrl = scriptUrlInput.value;
    renderSnippet();
  });
  extBtn.addEventListener("click", () => {
    mode = "external";
    renderSnippet();
  });
  inlineBtn.addEventListener("click", () => {
    mode = "inline";
    renderSnippet();
  });
  dlBtn.addEventListener("click", () => triggerDownload(filename, `${prettyJson}\n`));
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(snippetEl.textContent ?? "");
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy Snippet";
      }, 1500);
    } catch {
      copyBtn.textContent = "Select & Copy";
    }
  });

  return panel;
}
