import {
  BashkitWasmAdapter,
  type CastChallenge,
  compileScriptToCast,
  type ScriptStep,
} from "@forkcast/core";
import type { ForkCastElement } from "@forkcast/player";
import { createExportPanel } from "./export-panel.js";

const DEFAULT_COLS = 84;
const DEFAULT_ROWS = 22;

export function createScriptView(): HTMLElement {
  const root = document.createElement("section");

  let title = "Automated Log Summary";
  const files: Record<string, string> = {
    "/workspace/events.log":
      "INFO boot\nERROR auth failed\nWARN slow query\nERROR timeout\nERROR auth failed\n",
  };
  let selectedPath = "/workspace/events.log";
  let challengeGoal = "";
  let challengeVerify = "";
  let challengeHint = "";
  let suggestionsText = "cat /workspace/summary.txt\ngrep -c ERROR /workspace/events.log";

  const steps: ScriptStep[] = [
    { command: "cat events.log", label: "Show raw log" },
    {
      command: "grep ERROR events.log | sort | uniq -c > summary.txt && cat summary.txt",
      label: "Summarize errors",
    },
  ];

  root.innerHTML = `
    <div class="panel" style="margin-top: 0;">
      <div class="panel-header">
        <div>
          <h3 class="panel-title">Script-to-Cast Generator</h3>
          <div class="muted">Define initial files + ordered commands to synthesize a typo-free .fcast in WASM.</div>
        </div>
        <button type="button" class="btn primary fc-gen-btn">⚙ Generate Cast</button>
      </div>

      <div class="studio-grid">
        <div>
          <div class="field">
            <label>Title</label>
            <input type="text" class="input fc-title" />
          </div>
          <div class="row" style="justify-content: space-between; margin-bottom: 6px;">
            <label class="muted" style="font-weight: 600;">Initial /workspace Files</label>
            <button type="button" class="btn fc-add-file">+ File</button>
          </div>
          <div class="fc-file-list"></div>
          <div class="field" style="margin-top: 10px;">
            <label class="fc-editor-label"></label>
            <textarea class="textarea mono fc-content" rows="7"></textarea>
          </div>
          <div class="row">
            <button type="button" class="btn danger fc-del-file">Delete File</button>
          </div>
        </div>

        <div>
          <div class="row" style="justify-content: space-between; margin-bottom: 8px;">
            <label class="muted" style="font-weight: 600;">Command Steps</label>
            <button type="button" class="btn fc-add-step">+ Add Step</button>
          </div>
          <div class="fc-steps"></div>

          <details style="margin-top: 14px;">
            <summary class="muted" style="cursor: pointer; font-weight: 600;">Optional Challenge &amp; Suggestions</summary>
            <div style="margin-top: 10px;">
              <div class="field">
                <label>Challenge Goal</label>
                <input type="text" class="input fc-ch-goal" placeholder="e.g. Save unique errors to /workspace/out.txt" />
              </div>
              <div class="field">
                <label>Verify Command (exit 0 = solved)</label>
                <input type="text" class="input mono fc-ch-verify" placeholder="e.g. test -s /workspace/out.txt" />
              </div>
              <div class="field">
                <label>Hint (optional, hidden behind toggle)</label>
                <input type="text" class="input fc-ch-hint" placeholder="e.g. Use grep ERROR events.log | sort -u" />
              </div>
              <div class="field">
                <label>One-click Suggestions (one command per line)</label>
                <textarea class="textarea mono fc-suggestions" rows="3"></textarea>
              </div>
            </div>
          </details>

          <div class="muted fc-status" style="margin-top: 8px;"></div>
        </div>
      </div>
    </div>

    <div class="fc-preview-slot"></div>
  `;

  const titleEl = root.querySelector<HTMLInputElement>(".fc-title")!;
  const fileListEl = root.querySelector<HTMLElement>(".fc-file-list")!;
  const editorLabelEl = root.querySelector<HTMLElement>(".fc-editor-label")!;
  const contentEl = root.querySelector<HTMLTextAreaElement>(".fc-content")!;
  const addFileBtn = root.querySelector<HTMLButtonElement>(".fc-add-file")!;
  const delFileBtn = root.querySelector<HTMLButtonElement>(".fc-del-file")!;
  const stepsEl = root.querySelector<HTMLElement>(".fc-steps")!;
  const addStepBtn = root.querySelector<HTMLButtonElement>(".fc-add-step")!;
  const chGoalEl = root.querySelector<HTMLInputElement>(".fc-ch-goal")!;
  const chVerifyEl = root.querySelector<HTMLInputElement>(".fc-ch-verify")!;
  const chHintEl = root.querySelector<HTMLInputElement>(".fc-ch-hint")!;
  const suggestionsEl = root.querySelector<HTMLTextAreaElement>(".fc-suggestions")!;
  const genBtn = root.querySelector<HTMLButtonElement>(".fc-gen-btn")!;
  const statusEl = root.querySelector<HTMLElement>(".fc-status")!;
  const previewSlot = root.querySelector<HTMLElement>(".fc-preview-slot")!;

  titleEl.value = title;
  suggestionsEl.value = suggestionsText;

  const renderFiles = () => {
    fileListEl.innerHTML = "";
    const keys = Object.keys(files).sort();
    if (keys.length > 0 && !(selectedPath in files)) {
      selectedPath = keys[0];
    }
    for (const path of keys) {
      const item = document.createElement("div");
      item.className = `file-item ${path === selectedPath ? "active" : ""}`;
      item.textContent = path;
      item.addEventListener("click", () => {
        selectedPath = path;
        renderFiles();
      });
      fileListEl.appendChild(item);
    }
    if (selectedPath in files) {
      editorLabelEl.textContent = `Editing ${selectedPath}`;
      contentEl.value = files[selectedPath];
      contentEl.disabled = false;
      delFileBtn.disabled = false;
    } else {
      editorLabelEl.textContent = "No file selected";
      contentEl.value = "";
      contentEl.disabled = true;
      delFileBtn.disabled = true;
    }
  };

  const renderSteps = () => {
    stepsEl.innerHTML = "";
    steps.forEach((step, idx) => {
      const row = document.createElement("div");
      row.className = "step-row";

      const cmdInput = document.createElement("input");
      cmdInput.type = "text";
      cmdInput.className = "input mono";
      cmdInput.placeholder = "Shell command";
      cmdInput.value = step.command;
      cmdInput.addEventListener("input", () => {
        steps[idx].command = cmdInput.value;
      });

      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.className = "input";
      labelInput.placeholder = "Label (optional)";
      labelInput.value = step.label ?? "";
      labelInput.addEventListener("input", () => {
        steps[idx].label = labelInput.value || undefined;
      });

      const captionInput = document.createElement("input");
      captionInput.type = "text";
      captionInput.className = "input";
      captionInput.placeholder = "Caption (narration, optional)";
      captionInput.value = step.caption ?? "";
      captionInput.addEventListener("input", () => {
        steps[idx].caption = captionInput.value || undefined;
      });

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn danger";
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", () => {
        steps.splice(idx, 1);
        renderSteps();
      });

      row.append(cmdInput, labelInput, captionInput, rmBtn);
      stepsEl.appendChild(row);
    });
  };

  titleEl.addEventListener("input", () => {
    title = titleEl.value;
  });
  contentEl.addEventListener("input", () => {
    if (selectedPath in files) {
      files[selectedPath] = contentEl.value;
    }
  });
  addFileBtn.addEventListener("click", () => {
    const raw = window.prompt("New absolute path under /workspace:", "/workspace/sample.txt");
    if (!raw) return;
    const path = raw.startsWith("/") ? raw : `/workspace/${raw}`;
    if (!(path in files)) files[path] = "";
    selectedPath = path;
    renderFiles();
  });
  delFileBtn.addEventListener("click", () => {
    if (!(selectedPath in files)) return;
    delete files[selectedPath];
    renderFiles();
  });
  chGoalEl.addEventListener("input", () => {
    challengeGoal = chGoalEl.value;
  });
  chVerifyEl.addEventListener("input", () => {
    challengeVerify = chVerifyEl.value;
  });
  chHintEl.addEventListener("input", () => {
    challengeHint = chHintEl.value;
  });
  suggestionsEl.addEventListener("input", () => {
    suggestionsText = suggestionsEl.value;
  });
  addStepBtn.addEventListener("click", () => {
    steps.push({ command: "", label: "" });
    renderSteps();
  });

  genBtn.addEventListener("click", async () => {
    const validSteps = steps.filter((s) => s.command.trim().length > 0);
    if (validSteps.length === 0) {
      statusEl.textContent = "Add at least one command step.";
      return;
    }
    const goal = challengeGoal.trim();
    const verify = challengeVerify.trim();
    let challenge: CastChallenge | undefined;
    if (goal || verify) {
      if (!goal || !verify) {
        statusEl.textContent = "Provide both Challenge Goal and Verify Command.";
        return;
      }
      challenge = {
        goal,
        verify,
        ...(challengeHint.trim() ? { hint: challengeHint.trim() } : {}),
      };
    }
    const suggestions = suggestionsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, 20);

    genBtn.disabled = true;
    statusEl.textContent = "Running script inside Bashkit WASM…";
    try {
      const adapter = new BashkitWasmAdapter();
      const cast = await compileScriptToCast(
        {
          title: title.trim() || "Generated Cast",
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
          challenge,
          suggestions: suggestions.length > 0 ? suggestions : undefined,
          initialState: {
            cwd: "/workspace",
            env: {},
            files: { ...files },
          },
          steps: validSteps,
        },
        adapter,
      );

      previewSlot.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "panel";
      wrap.innerHTML = `<div class="panel-header"><h3 class="panel-title">Generated Cast Preview</h3></div>`;
      const player = document.createElement("fork-cast") as ForkCastElement;
      player.setAttribute("theme", "tokyo-night");
      wrap.appendChild(player);
      previewSlot.appendChild(wrap);
      player.load(cast);
      previewSlot.appendChild(
        createExportPanel(cast, {
          onCastUpdated: (updated) => player.load(updated),
        }),
      );
      statusEl.textContent = `Generated ${cast.checkpoints.length} checkpoints.`;
    } catch (err) {
      statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      genBtn.disabled = false;
    }
  });

  renderFiles();
  renderSteps();
  return root;
}
