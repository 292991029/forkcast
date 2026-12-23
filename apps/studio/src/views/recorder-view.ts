import {
  BashkitWasmAdapter,
  CastRecorder,
  formatPrompt,
  importAsciinemaV2,
  normalizeNewlines,
  type ForkCastFile,
  type SandboxSession,
} from "@forkcast/core";
import { LineEditor, type ForkCastElement } from "@forkcast/player";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { createExportPanel } from "./export-panel.js";

const DEFAULT_PROMPT = "author@forkcast:{cwd}$ ";

export function createRecorderView(): HTMLElement {
  const root = document.createElement("section");

  const files: Record<string, string> = {
    "/workspace/notes.txt": "alpha\nbeta\ngamma\nerror: disk full\nerror: timeout\n",
    "/workspace/data.json": '[{"env":"prod","ok":false},{"env":"dev","ok":true}]\n',
  };
  let selectedPath = "/workspace/notes.txt";
  let title = "My Live ForkCast";

  let adapter: BashkitWasmAdapter | null = null;
  let session: SandboxSession | null = null;
  let recorder: CastRecorder | null = null;
  let currentCwd = "/workspace";
  let isRecording = false;
  let term: Terminal | null = null;
  let editor: LineEditor | null = null;

  root.innerHTML = `
    <div class="studio-grid">
      <div class="panel" style="margin-top: 0;">
        <div class="panel-header">
          <h3 class="panel-title">Initial /workspace</h3>
          <button type="button" class="btn fc-add-file">+ File</button>
        </div>
        <div class="field">
          <label>Recording Title</label>
          <input type="text" class="input fc-title-input" value="${title}" />
        </div>
        <div class="fc-file-list"></div>
        <div class="field" style="margin-top: 10px;">
          <label class="fc-editor-label">Editing ${selectedPath}</label>
          <textarea class="textarea mono fc-file-editor" rows="8"></textarea>
        </div>
        <div class="row">
          <button type="button" class="btn danger fc-del-file">Delete File</button>
        </div>
      </div>

      <div>
        <div class="panel" style="margin-top: 0;">
          <div class="panel-header">
            <div class="row">
              <h3 class="panel-title">Live Recorder Terminal</h3>
              <span class="status-pill fc-rec-status">Idle</span>
            </div>
            <div class="row">
              <input type="file" accept=".cast,.json,.ndjson" class="hidden fc-import-input" />
              <button type="button" class="btn fc-import-btn" title="Import asciinema v2 .cast and attach current /workspace">↑ Import .cast</button>
              <button type="button" class="btn primary fc-start-btn">● Start Recording</button>
              <button type="button" class="btn danger fc-stop-btn" disabled>■ Stop &amp; Preview</button>
            </div>
          </div>
          <div class="term-box fc-rec-term"></div>
          <div class="muted" style="margin-top: 8px;">
            Each completed command automatically captures a portable <code>/workspace</code> diff checkpoint.
          </div>
        </div>

        <div class="fc-preview-slot"></div>
      </div>
    </div>
  `;

  const titleInput = root.querySelector<HTMLInputElement>(".fc-title-input")!;
  const fileListEl = root.querySelector<HTMLElement>(".fc-file-list")!;
  const editorLabelEl = root.querySelector<HTMLElement>(".fc-editor-label")!;
  const fileEditorEl = root.querySelector<HTMLTextAreaElement>(".fc-file-editor")!;
  const addFileBtn = root.querySelector<HTMLButtonElement>(".fc-add-file")!;
  const delFileBtn = root.querySelector<HTMLButtonElement>(".fc-del-file")!;
  const importInput = root.querySelector<HTMLInputElement>(".fc-import-input")!;
  const importBtn = root.querySelector<HTMLButtonElement>(".fc-import-btn")!;
  const startBtn = root.querySelector<HTMLButtonElement>(".fc-start-btn")!;
  const stopBtn = root.querySelector<HTMLButtonElement>(".fc-stop-btn")!;
  const statusEl = root.querySelector<HTMLElement>(".fc-rec-status")!;
  const termHost = root.querySelector<HTMLElement>(".fc-rec-term")!;
  const previewSlot = root.querySelector<HTMLElement>(".fc-preview-slot")!;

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
      fileEditorEl.value = files[selectedPath];
      fileEditorEl.disabled = isRecording;
      delFileBtn.disabled = isRecording;
    } else {
      editorLabelEl.textContent = "No file selected";
      fileEditorEl.value = "";
      fileEditorEl.disabled = true;
      delFileBtn.disabled = true;
    }
  };

  titleInput.addEventListener("input", () => {
    title = titleInput.value;
  });

  fileEditorEl.addEventListener("input", () => {
    if (selectedPath in files) {
      files[selectedPath] = fileEditorEl.value;
    }
  });

  addFileBtn.addEventListener("click", () => {
    if (isRecording) return;
    const raw = window.prompt("New absolute path under /workspace:", "/workspace/sample.txt");
    if (!raw) return;
    const path = raw.startsWith("/") ? raw : `/workspace/${raw}`;
    if (!(path in files)) files[path] = "";
    selectedPath = path;
    renderFiles();
  });

  delFileBtn.addEventListener("click", () => {
    if (isRecording || !(selectedPath in files)) return;
    delete files[selectedPath];
    renderFiles();
  });

  const ensureTerminal = () => {
    if (term) return;
    term = new Terminal({
      cols: 80,
      rows: 18,
      cursorBlink: true,
      fontSize: 13.5,
      theme: {
        background: "#0f111a",
        foreground: "#c0caf5",
        cursor: "#7aa2f7",
      },
    });
    term.open(termHost);
    term.onData((data) => {
      if (isRecording && editor) {
        void editor.handleData(data);
      }
    });
  };

  const renderPreview = (cast: ForkCastFile) => {
    previewSlot.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "panel";
    wrap.innerHTML = `<div class="panel-header"><h3 class="panel-title">Preview Recorded Cast (Try Take Over!)</h3></div>`;
    const player = document.createElement("fork-cast") as ForkCastElement;
    player.setAttribute("theme", "tokyo-night");
    wrap.appendChild(player);
    previewSlot.appendChild(wrap);
    player.load(cast);
    previewSlot.appendChild(createExportPanel(cast));
  };

  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    statusEl.textContent = "Loading WASM…";
    try {
      ensureTerminal();
      term!.reset();
      adapter = adapter ?? new BashkitWasmAdapter();
      await adapter.init();
      const initialState = {
        cwd: "/workspace",
        env: {},
        files: { ...files },
      };
      session = await adapter.createSession(initialState);
      currentCwd = initialState.cwd;
      recorder = new CastRecorder(initialState, {
        title: title.trim() || "Untitled Cast",
        cols: 80,
        rows: 18,
        prompt: DEFAULT_PROMPT,
        adapterId: adapter.id,
      });

      const writeAndRecord = (chunk: string) => {
        term!.write(chunk);
        recorder?.recordOutput(chunk);
      };

      editor = new LineEditor({
        write: writeAndRecord,
        onClear: () => {
          term!.clear();
        },
        onComplete: async (prefix) => {
          if (!session) return [];
          const entries = await session.listDir(currentCwd);
          return entries.filter((e) => e.startsWith(prefix));
        },
        onSubmit: async (line) => {
          if (!session || !recorder) return;
          const trimmed = line.trim();
          if (trimmed) {
            const res = await session.execute(line);
            if (res.stdout) {
              const out = normalizeNewlines(res.stdout);
              writeAndRecord(out.endsWith("\r\n") ? out : `${out}\r\n`);
            }
            if (res.stderr) {
              const err = `\x1b[31m${normalizeNewlines(res.stderr)}\x1b[0m`;
              writeAndRecord(err.endsWith("\r\n") ? err : `${err}\r\n`);
            }
            const nextState = await session.getState();
            currentCwd = nextState.cwd;
            recorder.recordCommandComplete(line, res.exitCode, nextState);
          }
          if (isRecording && editor) {
            editor.setPrompt(`\x1b[36m${formatPrompt(DEFAULT_PROMPT, currentCwd)}\x1b[0m`);
            editor.showPrompt();
          }
        },
      });

      isRecording = true;
      stopBtn.disabled = false;
      addFileBtn.disabled = true;
      renderFiles();
      statusEl.textContent = "● Recording";
      statusEl.classList.add("recording");
      editor.setPrompt(`\x1b[36m${formatPrompt(DEFAULT_PROMPT, currentCwd)}\x1b[0m`);
      editor.showPrompt();
      term!.focus();
    } catch (err) {
      statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
      startBtn.disabled = false;
    }
  });

  stopBtn.addEventListener("click", () => {
    if (!recorder) return;
    isRecording = false;
    const cast = recorder.finalize();
    recorder = null;
    session?.dispose();
    session = null;

    startBtn.disabled = false;
    stopBtn.disabled = true;
    addFileBtn.disabled = false;
    statusEl.textContent = "Recorded";
    statusEl.classList.remove("recording");
    renderFiles();
    renderPreview(cast);
  });

  importBtn.addEventListener("click", () => {
    importInput.value = "";
    importInput.click();
  });

  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const cast = importAsciinemaV2(text, {
        title: title.trim() || file.name.replace(/\.cast$/i, ""),
        initialState: {
          cwd: "/workspace",
          env: {},
          files: { ...files },
        },
      });
      statusEl.textContent = `Imported ${file.name}`;
      statusEl.classList.remove("recording");
      renderPreview(cast);
    } catch (err) {
      statusEl.textContent = `Import error: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  renderFiles();
  return root;
}
