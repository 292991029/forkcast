import {
  type CastChallenge,
  type ForkCastFile,
  redactCastSecrets,
  scanCastForSecrets,
} from "@forkcast/core";

function defaultEmbedScriptUrl(): string {
  const base = import.meta.env.BASE_URL ?? "./";
  return new URL(`${base}embed/forkcast-player.js`, window.location.href).href;
}

function escapeJsonForScriptTag(json: string): string {
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function isSafeScriptUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    return scheme === "http" || scheme === "https";
  }
  return true;
}

function triggerDownload(
  filename: string,
  content: string,
  mimeType = "application/json;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mimeType });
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildStandaloneHtml(title: string, scriptUrl: string, compactJson: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; min-height: 100vh; padding: 24px; background: #080b12; color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif; box-sizing: border-box; }
    .wrap { max-width: 980px; margin: 0 auto; }
  </style>
  <script type="module" src="${escapeHtml(scriptUrl)}"></script>
</head>
<body>
  <div class="wrap">
    <fork-cast theme="tokyo-night">
      <script type="application/json">${escapeJsonForScriptTag(compactJson)}</script>
    </fork-cast>
  </div>
</body>
</html>
`;
}

export interface ExportPanelOptions {
  onCastUpdated?: (cast: ForkCastFile) => void;
}

function isLocalEmbedUrl(rawUrl: string): boolean {
  return /^(file:|https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$))/i.test(rawUrl.trim());
}

export function createExportPanel(
  initialCast: ForkCastFile,
  options?: ExportPanelOptions,
): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "panel";

  let cast: ForkCastFile = structuredClone(initialCast);
  let mode: "external" | "inline" = "external";
  let scriptUrl = defaultEmbedScriptUrl();

  panel.innerHTML = `
    <div class="panel-header">
      <div>
        <h3 class="panel-title">Export &amp; Embed</h3>
        <div class="muted fc-export-stats"></div>
      </div>
      <div class="row">
        <button type="button" class="btn primary fc-dl-btn"></button>
        <button type="button" class="btn fc-dl-html-btn">↓ Download .html</button>
      </div>
    </div>

    <div class="fc-secret-banner hidden" style="margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.12); color: #fde68a; font-size: 12px;">
      <div class="row" style="justify-content: space-between; align-items: center;">
        <strong class="fc-secret-summary"></strong>
        <button type="button" class="btn fc-redact-btn">🛡 Auto-Redact Secrets</button>
      </div>
      <div class="mono fc-secret-list" style="margin-top: 6px; font-size: 11px; white-space: pre-wrap;"></div>
    </div>

    <div class="field">
      <label>Embed Script URL</label>
      <input type="text" class="input mono fc-script-url" />
      <div class="fc-url-warning hidden" style="margin-top: 4px; font-size: 11px; color: #fcd34d;">
        Warning: this URL points to localhost or file://. External recipients will not be able to load the player unless you host <code>embed/</code> at a public HTTPS URL.
      </div>
    </div>

    <div class="row" style="margin-bottom: 10px;">
      <button type="button" class="btn primary fc-mode-ext">External .fcast.json (default)</button>
      <button type="button" class="btn fc-mode-inline">Self-contained Inline HTML</button>
      <button type="button" class="btn success fc-copy-btn">Copy Snippet</button>
    </div>

    <pre class="code-block fc-snippet"></pre>

    <details style="margin-top: 12px;">
      <summary class="muted" style="cursor: pointer; font-weight: 600;">Edit Metadata, Captions &amp; Challenge</summary>
      <div style="margin-top: 10px;">
        <div class="field">
          <label>Title</label>
          <input type="text" class="input fc-edit-title" />
        </div>
        <div class="field">
          <label>Challenge Goal (optional)</label>
          <input type="text" class="input fc-edit-goal" placeholder="Leave blank for no challenge" />
        </div>
        <div class="field">
          <label>Verify Command (exit 0 = solved)</label>
          <input type="text" class="input mono fc-edit-verify" placeholder="e.g. test -s /workspace/out.txt" />
        </div>
        <div class="field">
          <label>Challenge Hint (optional)</label>
          <input type="text" class="input fc-edit-hint" />
        </div>
        <div class="field">
          <label>One-click Suggestions (one per line)</label>
          <textarea class="textarea mono fc-edit-suggestions" rows="2"></textarea>
        </div>
        <div class="field">
          <label>Checkpoint Labels &amp; Captions</label>
          <div class="fc-edit-cps" style="display: flex; flex-direction: column; gap: 6px;"></div>
        </div>
        <div class="row">
          <button type="button" class="btn primary fc-apply-edits-btn">Apply Edits</button>
          <span class="muted fc-edit-status"></span>
        </div>
      </div>
    </details>

    <details style="margin-top: 12px;">
      <summary class="muted" style="cursor: pointer; font-weight: 600;">Inspect checkpoints &amp; raw .fcast JSON</summary>
      <div style="margin-top: 10px;">
        <div class="code-block fc-cp-summary" style="margin-bottom: 10px;"></div>
        <div class="code-block fc-raw-json"></div>
      </div>
    </details>
  `;

  const statsEl = panel.querySelector<HTMLElement>(".fc-export-stats")!;
  const secretBannerEl = panel.querySelector<HTMLElement>(".fc-secret-banner")!;
  const secretSummaryEl = panel.querySelector<HTMLElement>(".fc-secret-summary")!;
  const secretListEl = panel.querySelector<HTMLElement>(".fc-secret-list")!;
  const redactBtn = panel.querySelector<HTMLButtonElement>(".fc-redact-btn")!;
  const scriptUrlInput = panel.querySelector<HTMLInputElement>(".fc-script-url")!;
  const urlWarningEl = panel.querySelector<HTMLElement>(".fc-url-warning")!;
  const snippetEl = panel.querySelector<HTMLElement>(".fc-snippet")!;
  const extBtn = panel.querySelector<HTMLButtonElement>(".fc-mode-ext")!;
  const inlineBtn = panel.querySelector<HTMLButtonElement>(".fc-mode-inline")!;
  const copyBtn = panel.querySelector<HTMLButtonElement>(".fc-copy-btn")!;
  const dlBtn = panel.querySelector<HTMLButtonElement>(".fc-dl-btn")!;
  const dlHtmlBtn = panel.querySelector<HTMLButtonElement>(".fc-dl-html-btn")!;
  const editTitleEl = panel.querySelector<HTMLInputElement>(".fc-edit-title")!;
  const editGoalEl = panel.querySelector<HTMLInputElement>(".fc-edit-goal")!;
  const editVerifyEl = panel.querySelector<HTMLInputElement>(".fc-edit-verify")!;
  const editHintEl = panel.querySelector<HTMLInputElement>(".fc-edit-hint")!;
  const editSuggestionsEl = panel.querySelector<HTMLTextAreaElement>(".fc-edit-suggestions")!;
  const editCpsEl = panel.querySelector<HTMLElement>(".fc-edit-cps")!;
  const applyEditsBtn = panel.querySelector<HTMLButtonElement>(".fc-apply-edits-btn")!;
  const editStatusEl = panel.querySelector<HTMLElement>(".fc-edit-status")!;
  const cpSummaryEl = panel.querySelector<HTMLElement>(".fc-cp-summary")!;
  const rawJsonEl = panel.querySelector<HTMLElement>(".fc-raw-json")!;

  scriptUrlInput.value = scriptUrl;

  let compactJson = "";
  let prettyJson = "";
  let filename = "";

  const confirmSecretsSafe = (action: string): boolean => {
    const findings = scanCastForSecrets(cast);
    if (findings.length === 0) return true;
    const preview = findings
      .slice(0, 6)
      .map((f) => `- ${f.kind} (${f.location}): ${f.preview}`)
      .join("\n");
    return window.confirm(
      `Possible sensitive data detected before ${action}:\n\n${preview}\n\nContinue anyway?`,
    );
  };

  const resolveCleanUrl = (): { url: string; invalid: boolean } => {
    const raw = scriptUrl.trim();
    if (!raw) return { url: defaultEmbedScriptUrl(), invalid: false };
    if (!isSafeScriptUrl(raw)) return { url: defaultEmbedScriptUrl(), invalid: true };
    return { url: raw, invalid: false };
  };

  const renderSnippet = () => {
    const { url: cleanUrl, invalid } = resolveCleanUrl();
    urlWarningEl.classList.toggle("hidden", !invalid && !isLocalEmbedUrl(cleanUrl));
    if (invalid) {
      urlWarningEl.textContent =
        "Warning: Embed Script URL must use http:, https:, or a safe relative path. Falling back to the default player URL.";
    } else {
      urlWarningEl.innerHTML =
        "Warning: this URL points to localhost or file://. External recipients will not be able to load the player unless you host <code>embed/</code> at a public HTTPS URL.";
    }
    const escapedUrl = escapeHtml(cleanUrl);
    if (mode === "external") {
      snippetEl.textContent =
        `<script type="module" src="${escapedUrl}"></script>\n` +
        `<fork-cast src="./${escapeHtml(filename)}" theme="tokyo-night"></fork-cast>`;
    } else {
      snippetEl.textContent =
        `<script type="module" src="${escapedUrl}"></script>\n` +
        `<fork-cast theme="tokyo-night">\n` +
        `  <script type="application/json">${escapeJsonForScriptTag(compactJson)}</script>\n` +
        `</fork-cast>`;
    }
    extBtn.classList.toggle("primary", mode === "external");
    inlineBtn.classList.toggle("primary", mode === "inline");
  };

  const renderEditForm = () => {
    editTitleEl.value = cast.meta.title;
    editGoalEl.value = cast.meta.challenge?.goal ?? "";
    editVerifyEl.value = cast.meta.challenge?.verify ?? "";
    editHintEl.value = cast.meta.challenge?.hint ?? "";
    editSuggestionsEl.value = (cast.meta.suggestions ?? []).join("\n");
    editCpsEl.replaceChildren();
    if (cast.checkpoints.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "(no checkpoints in this recording)";
      editCpsEl.appendChild(empty);
      return;
    }
    cast.checkpoints.forEach((cp, idx) => {
      const row = document.createElement("div");
      row.className = "fc-cp-edit-row";
      row.dataset.cpIdx = String(idx);

      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.className = "input fc-cp-label";
      labelInput.placeholder = `Step ${idx + 1} label`;
      labelInput.value = cp.label ?? "";

      const captionInput = document.createElement("input");
      captionInput.type = "text";
      captionInput.className = "input fc-cp-caption";
      captionInput.placeholder = `Narration caption (${cp.timeSec.toFixed(1)}s)`;
      captionInput.value = cp.caption ?? "";

      row.append(labelInput, captionInput);
      editCpsEl.appendChild(row);
    });
  };

  const refreshAll = (notify = false) => {
    prettyJson = JSON.stringify(cast, null, 2);
    compactJson = JSON.stringify(cast);
    filename = `${slugify(cast.meta.title)}.fcast.json`;
    const compactKb = (new TextEncoder().encode(compactJson).byteLength / 1024).toFixed(1);

    statsEl.textContent = `${cast.checkpoints.length} checkpoints · ${cast.events.length} events · ${compactKb} KB compact JSON`;
    dlBtn.textContent = `↓ Download ${filename}`;

    const findings = scanCastForSecrets(cast);
    if (findings.length > 0) {
      secretBannerEl.classList.remove("hidden");
      secretSummaryEl.textContent = `⚠ Possible sensitive data detected (${findings.length})`;
      secretListEl.textContent = findings
        .slice(0, 6)
        .map((f) => `- ${f.kind} (${f.location}): ${f.preview}`)
        .join("\n");
    } else {
      secretBannerEl.classList.add("hidden");
    }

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
    if (notify) {
      options?.onCastUpdated?.(cast);
    }
  };

  renderEditForm();
  refreshAll(false);

  redactBtn.addEventListener("click", () => {
    const res = redactCastSecrets(cast);
    cast = res.cast;
    editStatusEl.textContent = `Redacted ${res.redactedCount} secret value(s).`;
    renderEditForm();
    refreshAll(true);
  });

  applyEditsBtn.addEventListener("click", () => {
    const nextTitle = editTitleEl.value.trim();
    if (!nextTitle) {
      editStatusEl.textContent = "Title cannot be empty.";
      return;
    }
    const goal = editGoalEl.value.trim();
    const verify = editVerifyEl.value.trim();
    const hint = editHintEl.value.trim();
    let challenge: CastChallenge | undefined;
    if (goal || verify) {
      if (!goal || !verify) {
        editStatusEl.textContent = "Provide both Challenge Goal and Verify Command.";
        return;
      }
      challenge = {
        goal,
        verify,
        ...(hint ? { hint } : {}),
        ...(cast.meta.challenge?.checks ? { checks: cast.meta.challenge.checks } : {}),
      };
    }
    const suggestions = editSuggestionsEl.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 20);

    const updatedCheckpoints = cast.checkpoints.map((cp, idx) => {
      const row = editCpsEl.querySelector<HTMLElement>(`[data-cp-idx="${idx}"]`);
      const nextLabel = row?.querySelector<HTMLInputElement>(".fc-cp-label")?.value.trim() ?? "";
      const nextCaption =
        row?.querySelector<HTMLInputElement>(".fc-cp-caption")?.value.trim() ?? "";
      const nextCp = { ...cp };
      if (nextLabel) nextCp.label = nextLabel;
      else delete nextCp.label;
      if (nextCaption) nextCp.caption = nextCaption;
      else delete nextCp.caption;
      return nextCp;
    });

    const nextMeta = { ...cast.meta, title: nextTitle };
    if (challenge) nextMeta.challenge = challenge;
    else delete nextMeta.challenge;
    if (suggestions.length > 0) nextMeta.suggestions = suggestions;
    else delete nextMeta.suggestions;

    cast = { ...cast, meta: nextMeta, checkpoints: updatedCheckpoints };
    editStatusEl.textContent = "Updated!";
    refreshAll(true);
  });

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
  dlBtn.addEventListener("click", () => {
    if (!confirmSecretsSafe("downloading .fcast.json")) return;
    triggerDownload(filename, `${prettyJson}\n`);
  });
  dlHtmlBtn.addEventListener("click", () => {
    if (!confirmSecretsSafe("downloading .html")) return;
    const { url: cleanUrl } = resolveCleanUrl();
    const html = buildStandaloneHtml(cast.meta.title, cleanUrl, compactJson);
    triggerDownload(`${slugify(cast.meta.title)}.html`, html, "text/html;charset=utf-8");
  });
  copyBtn.addEventListener("click", async () => {
    if (mode === "inline" && !confirmSecretsSafe("copying inline HTML snippet")) return;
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
