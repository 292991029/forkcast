import {
  BashkitWasmAdapter,
  CastRecorder,
  type FileEntry,
  type ForkCastFile,
  formatPrompt,
  importAsciinemaV2,
  normalizeNewlines,
  type PtySession,
  type SandboxSession,
  validateCast,
} from "@forkcast/core";
import { type ForkCastElement, LineEditor } from "@forkcast/player";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { createExportPanel } from "./export-panel.js";

const DEFAULT_PROMPT = "author@forkcast:{cwd}$ ";
const DEFAULT_COLS = 84;
const DEFAULT_ROWS = 22;
const MAX_UPLOAD_BYTES = 1024 * 1024;

type RecordingMode = "command" | "pty";

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return globalThis.btoa(parts.join(""));
}

async function fileToEntry(file: File): Promise<FileEntry> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sampleLen = Math.min(bytes.length, 4096);
  let hasNull = false;
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) {
      hasNull = true;
      break;
    }
  }
  if (!hasNull) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // fall through to base64
    }
  }
  return { encoding: "base64", data: bytesToBase64(bytes) };
}

function normalizeWorkspacePath(relPath: string): string {
  const cleaned = relPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
  return cleaned ? `/workspace/${cleaned}` : "/workspace/file.txt";
}

export function createRecorderView(): HTMLElement {
  const root = document.createElement("section");

  const files: Record<string, FileEntry> = {
    "/workspace/notes.txt": "alpha\nbeta\ngamma\nerror: disk full\nerror: timeout\n",
    "/workspace/data.json": '[{"env":"prod","ok":false},{"env":"dev","ok":true}]\n',
  };
  let selectedPath = "/workspace/notes.txt";
  let title = "My Live ForkCast";
  let recMode: RecordingMode = "command";

  let adapter: BashkitWasmAdapter | null = null;
  let session: SandboxSession | null = null;
  let ptySession: PtySession | null = null;
  let ptyQueue: Promise<void> = Promise.resolve();
  let ptyStepCount = 0;
  let ptyDirty = false;
  let recorder: CastRecorder | null = null;
  let currentCwd = "/workspace";
  let isRecording = false;
  let term: Terminal | null = null;
  let editor: LineEditor | null = null;

  root.innerHTML = `
    <div class="studio-grid">
      <div class="panel fc-ws-panel" style="margin-top: 0;">
        <div class="panel-header">
          <h3 class="panel-title">Initial /workspace</h3>
          <div class="row">
            <input type="file" multiple class="hidden fc-upload-files" />
            <input type="file" webkitdirectory multiple class="hidden fc-upload-folder" />
            <button type="button" class="btn fc-upload-files-btn" title="Upload files into /workspace">↑ Files</button>
            <button type="button" class="btn fc-upload-folder-btn" title="Upload a local folder into /workspace">↑ Folder</button>
            <button type="button" class="btn fc-add-file">+ File</button>
          </div>
        </div>
        <div class="field">
          <label>Recording Title</label>
          <input type="text" class="input fc-title-input" />
        </div>
        <div class="field">
          <label>Recording Mode</label>
          <select class="input fc-mode-select">
            <option value="command">Command Checkpoints (per-command diff)</option>
            <option value="pty">Full PTY (vi / less + per-Enter checkpoints)</option>
          </select>
        </div>
        <div class="fc-file-list"></div>
        <div class="muted" style="margin-top: 6px; font-size: 11px;">Tip: drag &amp; drop local files onto this panel (max 1 MiB each).</div>
        <div class="field" style="margin-top: 10px;">
          <label class="fc-editor-label"></label>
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
              <input type="file" accept=".fcast,.json" class="hidden fc-open-fcast-input" />
              <button type="button" class="btn fc-open-fcast-btn" title="Open an existing .fcast file to edit captions, challenge, or redact secrets">↑ Open .fcast</button>
              <input type="file" accept=".cast,.json,.ndjson" class="hidden fc-import-input" />
              <button type="button" class="btn fc-import-btn" title="Import asciinema v2/v3 .cast and attach current /workspace">↑ Import .cast</button>
              <button type="button" class="btn primary fc-start-btn">● Start Recording</button>
              <button type="button" class="btn danger fc-stop-btn" disabled>■ Stop &amp; Preview</button>
            </div>
          </div>
          <div class="term-box fc-rec-term"></div>
          <div class="muted" style="margin-top: 8px;">
            Command mode records a portable <code>/workspace</code> diff checkpoint per command. Full PTY mode supports interactive tools like <code>vi</code> and <code>less</code> and captures checkpoints on Enter, Ctrl+C/D, alternate-screen exit, and Stop.
          </div>
        </div>

        <div class="fc-preview-slot"></div>
      </div>
    </div>
  `;

  const wsPanelEl = root.querySelector<HTMLElement>(".fc-ws-panel")!;
  const titleInput = root.querySelector<HTMLInputElement>(".fc-title-input")!;
  const modeSelect = root.querySelector<HTMLSelectElement>(".fc-mode-select")!;
  const fileListEl = root.querySelector<HTMLElement>(".fc-file-list")!;
  const editorLabelEl = root.querySelector<HTMLElement>(".fc-editor-label")!;
  const fileEditorEl = root.querySelector<HTMLTextAreaElement>(".fc-file-editor")!;
  const uploadFilesInput = root.querySelector<HTMLInputElement>(".fc-upload-files")!;
  const uploadFolderInput = root.querySelector<HTMLInputElement>(".fc-upload-folder")!;
  const uploadFilesBtn = root.querySelector<HTMLButtonElement>(".fc-upload-files-btn")!;
  const uploadFolderBtn = root.querySelector<HTMLButtonElement>(".fc-upload-folder-btn")!;
  const addFileBtn = root.querySelector<HTMLButtonElement>(".fc-add-file")!;
  const delFileBtn = root.querySelector<HTMLButtonElement>(".fc-del-file")!;
  const openFcastInput = root.querySelector<HTMLInputElement>(".fc-open-fcast-input")!;
  const openFcastBtn = root.querySelector<HTMLButtonElement>(".fc-open-fcast-btn")!;
  const importInput = root.querySelector<HTMLInputElement>(".fc-import-input")!;
  const importBtn = root.querySelector<HTMLButtonElement>(".fc-import-btn")!;
  const startBtn = root.querySelector<HTMLButtonElement>(".fc-start-btn")!;
  const stopBtn = root.querySelector<HTMLButtonElement>(".fc-stop-btn")!;
  const statusEl = root.querySelector<HTMLElement>(".fc-rec-status")!;
  const termHost = root.querySelector<HTMLElement>(".fc-rec-term")!;
  const previewSlot = root.querySelector<HTMLElement>(".fc-preview-slot")!;

  titleInput.value = title;
  modeSelect.value = recMode;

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
      const entry = files[selectedPath];
      editorLabelEl.textContent = `Editing ${selectedPath}`;
      if (typeof entry === "string") {
        fileEditorEl.value = entry;
        fileEditorEl.disabled = isRecording;
      } else {
        fileEditorEl.value = `[binary · ${Math.round((entry.data.length * 3) / 4)} bytes]`;
        fileEditorEl.disabled = true;
      }
      delFileBtn.disabled = isRecording;
    } else {
      editorLabelEl.textContent = "No file selected";
      fileEditorEl.value = "";
      fileEditorEl.disabled = true;
      delFileBtn.disabled = true;
    }
    uploadFilesBtn.disabled = isRecording;
    uploadFolderBtn.disabled = isRecording;
  };

  const ingestUploadedFiles = async (fileList: FileList | File[]) => {
    if (isRecording) return;
    let added = 0;
    let skipped = 0;
    for (const file of Array.from(fileList)) {
      if (file.size > MAX_UPLOAD_BYTES) {
        skipped += 1;
        continue;
      }
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const wsPath = normalizeWorkspacePath(rel);
      files[wsPath] = await fileToEntry(file);
      selectedPath = wsPath;
      added += 1;
    }
    renderFiles();
    if (added > 0 || skipped > 0) {
      statusEl.textContent =
        skipped > 0
          ? `Added ${added} file(s), skipped ${skipped} (>1 MiB)`
          : `Added ${added} file(s) to /workspace`;
      statusEl.classList.remove("recording");
    }
  };

  titleInput.addEventListener("input", () => {
    title = titleInput.value;
  });

  modeSelect.addEventListener("change", () => {
    recMode = modeSelect.value === "pty" ? "pty" : "command";
  });

  fileEditorEl.addEventListener("input", () => {
    if (selectedPath in files && typeof files[selectedPath] === "string") {
      files[selectedPath] = fileEditorEl.value;
    }
  });

  uploadFilesBtn.addEventListener("click", () => {
    if (isRecording) return;
    uploadFilesInput.value = "";
    uploadFilesInput.click();
  });
  uploadFilesInput.addEventListener("change", () => {
    if (uploadFilesInput.files) void ingestUploadedFiles(uploadFilesInput.files);
  });

  uploadFolderBtn.addEventListener("click", () => {
    if (isRecording) return;
    uploadFolderInput.value = "";
    uploadFolderInput.click();
  });
  uploadFolderInput.addEventListener("change", () => {
    if (uploadFolderInput.files) void ingestUploadedFiles(uploadFolderInput.files);
  });

  wsPanelEl.addEventListener("dragover", (ev) => {
    if (isRecording) return;
    ev.preventDefault();
    wsPanelEl.style.outline = "2px dashed #38bdf8";
  });
  wsPanelEl.addEventListener("dragleave", () => {
    wsPanelEl.style.outline = "";
  });
  wsPanelEl.addEventListener("drop", (ev) => {
    wsPanelEl.style.outline = "";
    if (isRecording) return;
    ev.preventDefault();
    if (ev.dataTransfer?.files?.length) {
      void ingestUploadedFiles(ev.dataTransfer.files);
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

  let finalizing = false;

  const finalizeRecording = async (fromQueue = false) => {
    if (!recorder || finalizing) return;
    finalizing = true;
    isRecording = false;
    try {
      if (ptySession) {
        if (!fromQueue) {
          await ptyQueue;
        }
        if (ptySession && (ptyDirty || ptyStepCount === 0)) {
          try {
            const ws = ptySession.readWorkspace
              ? await ptySession.readWorkspace()
              : { files: (await ptySession.readFiles?.()) ?? { ...files }, dirs: [] };
            ptyStepCount += 1;
            recorder.recordCommandComplete(
              "",
              0,
              {
                cwd: currentCwd,
                env: {},
                files: ws.files,
                dirs: ws.dirs,
              },
              ptyStepCount === 1 ? "End of PTY session" : `PTY step ${ptyStepCount}`,
            );
            ptyDirty = false;
          } catch {
            // ignore readWorkspace errors on teardown
          }
        }
        ptySession?.dispose();
        ptySession = null;
        ptyQueue = Promise.resolve();
      }
      session?.dispose();
      session = null;

      const cast = recorder.finalize();
      recorder = null;

      startBtn.disabled = false;
      stopBtn.disabled = true;
      addFileBtn.disabled = false;
      modeSelect.disabled = false;
      statusEl.textContent = "Recorded";
      statusEl.classList.remove("recording");
      renderFiles();
      renderPreview(cast);
    } finally {
      finalizing = false;
    }
  };

  const ensureTerminal = () => {
    if (term) return;
    term = new Terminal({
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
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
      if (!isRecording) return;
      if (ptySession) {
        const activePty = ptySession;
        ptyQueue = ptyQueue
          .then(async () => {
            if (!isRecording || ptySession !== activePty) return;
            const wasAlternate = activePty.isAlternateScreen();
            const out = await activePty.send(data);
            if (out.output) {
              term?.write(out.output);
              recorder?.recordOutput(out.output);
              ptyDirty = true;
            }
            if (out.cwd) currentCwd = out.cwd;
            const isAlternate = activePty.isAlternateScreen();
            const shouldSnapshot =
              /[\r\n\x03\x04]/.test(data) || (wasAlternate && !isAlternate) || out.exited;
            if (shouldSnapshot && recorder) {
              try {
                const ws = activePty.readWorkspace
                  ? await activePty.readWorkspace()
                  : { files: (await activePty.readFiles?.()) ?? { ...files }, dirs: [] };
                ptyStepCount += 1;
                recorder.recordCommandComplete(
                  "",
                  0,
                  { cwd: currentCwd, env: {}, files: ws.files, dirs: ws.dirs },
                  `PTY step ${ptyStepCount}`,
                );
                ptyDirty = false;
              } catch {
                // ignore snapshot read errors mid-session
              }
            }
            if (out.exited) {
              await finalizeRecording(true);
            }
          })
          .catch(() => {});
        return;
      }
      if (editor) {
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
    previewSlot.appendChild(
      createExportPanel(cast, {
        onCastUpdated: (updated) => player.load(updated),
      }),
    );
  };

  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    modeSelect.disabled = true;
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
      currentCwd = initialState.cwd;
      recorder = new CastRecorder(initialState, {
        title: title.trim() || "Untitled Cast",
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
        prompt: DEFAULT_PROMPT,
        adapterId: adapter.id,
      });

      const writeAndRecord = (chunk: string) => {
        term!.write(chunk);
        recorder?.recordOutput(chunk);
      };

      if (recMode === "pty") {
        ptySession = await adapter.createPtySession(initialState, {
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
        });
        ptyQueue = Promise.resolve();
        ptyStepCount = 0;
        ptyDirty = false;
        editor = null;
        isRecording = true;
        stopBtn.disabled = false;
        addFileBtn.disabled = true;
        renderFiles();
        statusEl.textContent = "● Recording PTY";
        statusEl.classList.add("recording");
        const boot = await ptySession.send("");
        if (boot.output) writeAndRecord(boot.output);
        if (boot.cwd) currentCwd = boot.cwd;
        term!.focus();
        return;
      }

      session = await adapter.createSession(initialState);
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
      modeSelect.disabled = false;
    }
  });

  stopBtn.addEventListener("click", () => {
    void finalizeRecording();
  });

  openFcastBtn.addEventListener("click", () => {
    openFcastInput.value = "";
    openFcastInput.click();
  });

  openFcastInput.addEventListener("change", async () => {
    const file = openFcastInput.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = validateCast(parsed);
      if (!res.ok) {
        throw new Error(res.errors.join("; "));
      }
      statusEl.textContent = `Opened ${file.name}`;
      statusEl.classList.remove("recording");
      renderPreview(res.cast);
    } catch (err) {
      statusEl.textContent = `Open error: ${err instanceof Error ? err.message : String(err)}`;
    }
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
