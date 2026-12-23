import {
  BashkitWasmAdapter,
  compileScriptToCast,
  type ScriptStep,
} from "@forkcast/core";
import type { ForkCastElement } from "@forkcast/player";
import { createExportPanel } from "./export-panel.js";

export function createScriptView(): HTMLElement {
  const root = document.createElement("section");

  let title = "Automated Log Summary";
  let filePath = "/workspace/events.log";
  let fileContent = "INFO boot\nERROR auth failed\nWARN slow query\nERROR timeout\nERROR auth failed\n";
  const steps: ScriptStep[] = [
    { command: "cat events.log", label: "Show raw log" },
    { command: "grep ERROR events.log | sort | uniq -c > summary.txt && cat summary.txt", label: "Summarize errors" },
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
            <input type="text" class="input fc-title" value="${title}" />
          </div>
          <div class="field">
            <label>Seed File Path</label>
            <input type="text" class="input mono fc-path" value="${filePath}" />
          </div>
          <div class="field">
            <label>Seed File Content</label>
            <textarea class="textarea mono fc-content" rows="7"></textarea>
          </div>
        </div>

        <div>
          <div class="row" style="justify-content: space-between; margin-bottom: 8px;">
            <label class="muted" style="font-weight: 600;">Command Steps</label>
            <button type="button" class="btn fc-add-step">+ Add Step</button>
          </div>
          <div class="fc-steps"></div>
          <div class="muted fc-status" style="margin-top: 8px;"></div>
        </div>
      </div>
    </div>

    <div class="fc-preview-slot"></div>
  `;

  const titleEl = root.querySelector<HTMLInputElement>(".fc-title")!;
  const pathEl = root.querySelector<HTMLInputElement>(".fc-path")!;
  const contentEl = root.querySelector<HTMLTextAreaElement>(".fc-content")!;
  const stepsEl = root.querySelector<HTMLElement>(".fc-steps")!;
  const addStepBtn = root.querySelector<HTMLButtonElement>(".fc-add-step")!;
  const genBtn = root.querySelector<HTMLButtonElement>(".fc-gen-btn")!;
  const statusEl = root.querySelector<HTMLElement>(".fc-status")!;
  const previewSlot = root.querySelector<HTMLElement>(".fc-preview-slot")!;

  contentEl.value = fileContent;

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
      labelInput.placeholder = "Checkpoint label (optional)";
      labelInput.value = step.label ?? "";
      labelInput.addEventListener("input", () => {
        steps[idx].label = labelInput.value || undefined;
      });

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn danger";
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", () => {
        steps.splice(idx, 1);
        renderSteps();
      });

      row.append(cmdInput, labelInput, rmBtn);
      stepsEl.appendChild(row);
    });
  };

  titleEl.addEventListener("input", () => (title = titleEl.value));
  pathEl.addEventListener("input", () => (filePath = pathEl.value));
  contentEl.addEventListener("input", () => (fileContent = contentEl.value));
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
    genBtn.disabled = true;
    statusEl.textContent = "Running script inside Bashkit WASM…";
    try {
      const adapter = new BashkitWasmAdapter();
      const normPath = filePath.startsWith("/") ? filePath : `/workspace/${filePath}`;
      const cast = await compileScriptToCast(
        {
          title: title.trim() || "Generated Cast",
          cols: 84,
          rows: 22,
          initialState: {
            cwd: "/workspace",
            env: {},
            files: normPath ? { [normPath]: fileContent } : {},
          },
          steps: validSteps,
        },
        adapter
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
      previewSlot.appendChild(createExportPanel(cast));
      statusEl.textContent = `Generated ${cast.checkpoints.length} checkpoints.`;
    } catch (err) {
      statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      genBtn.disabled = false;
    }
  });

  renderSteps();
  return root;
}
