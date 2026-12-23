export interface LineEditorCallbacks {
  write: (data: string) => void;
  onSubmit: (line: string) => void | Promise<void>;
  onClear: () => void;
  onComplete?: (prefix: string) => Promise<string[]>;
}

function commonPrefix(items: string[]): string {
  if (items.length === 0) return "";
  let prefix = items[0];
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    let j = 0;
    while (j < prefix.length && j < item.length && prefix[j] === item[j]) {
      j++;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

export class LineEditor {
  private readonly callbacks: LineEditorCallbacks;
  private prompt = "$ ";
  private buffer = "";
  private cursor = 0;
  private busy = false;
  private _history: string[] = [];
  private historyIndex = 0;
  private draftBeforeHistory = "";

  constructor(callbacks: LineEditorCallbacks) {
    this.callbacks = callbacks;
  }

  get history(): string[] {
    return [...this._history];
  }

  setPrompt(prompt: string): void {
    this.prompt = prompt;
  }

  setHistory(commands: string[]): void {
    this._history = commands.filter((c) => c.trim().length > 0);
    this.historyIndex = this._history.length;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  showPrompt(): void {
    this.buffer = "";
    this.cursor = 0;
    this.historyIndex = this._history.length;
    this.draftBeforeHistory = "";
    this.callbacks.write(this.prompt);
  }

  private redrawLine(): void {
    const back = this.buffer.length - this.cursor;
    let seq = `\r${this.prompt}${this.buffer}\x1b[K`;
    if (back > 0) {
      seq += `\x1b[${back}D`;
    }
    this.callbacks.write(seq);
  }

  private insertText(text: string): void {
    this.buffer =
      this.buffer.slice(0, this.cursor) + text + this.buffer.slice(this.cursor);
    this.cursor += text.length;
    this.redrawLine();
  }

  private navigateHistory(delta: -1 | 1): void {
    if (this._history.length === 0) return;
    if (this.historyIndex === this._history.length && delta === -1) {
      this.draftBeforeHistory = this.buffer;
    }
    const nextIdx = Math.max(
      0,
      Math.min(this._history.length, this.historyIndex + delta)
    );
    if (nextIdx === this.historyIndex) return;
    this.historyIndex = nextIdx;
    this.buffer =
      nextIdx === this._history.length
        ? this.draftBeforeHistory
        : this._history[nextIdx];
    this.cursor = this.buffer.length;
    this.redrawLine();
  }

  private async handleTabCompletion(): Promise<void> {
    if (!this.callbacks.onComplete) return;
    const beforeCursor = this.buffer.slice(0, this.cursor);
    const match = beforeCursor.match(/(?:^|\s)([^\s]*)$/);
    const token = match ? match[1] : "";

    let candidates: string[];
    try {
      candidates = await this.callbacks.onComplete(token);
    } catch {
      return;
    }
    if (candidates.length === 0) return;

    if (candidates.length === 1) {
      const replacement = candidates[0];
      const suffix = replacement.endsWith("/") ? "" : " ";
      const nextBefore =
        beforeCursor.slice(0, beforeCursor.length - token.length) +
        replacement +
        suffix;
      this.buffer = nextBefore + this.buffer.slice(this.cursor);
      this.cursor = nextBefore.length;
      this.redrawLine();
      return;
    }

    const lcp = commonPrefix(candidates);
    if (lcp.length > token.length) {
      const nextBefore =
        beforeCursor.slice(0, beforeCursor.length - token.length) + lcp;
      this.buffer = nextBefore + this.buffer.slice(this.cursor);
      this.cursor = nextBefore.length;
      this.redrawLine();
      return;
    }

    this.callbacks.write(`\r\n${candidates.join("  ")}\r\n`);
    this.redrawLine();
  }

  async handleData(data: string): Promise<void> {
    if (this.busy || !data) return;

    let i = 0;
    while (i < data.length) {
      // ANSI escape sequences
      if (data[i] === "\x1b" && data[i + 1] === "[") {
        const rest = data.slice(i + 2);
        if (rest.startsWith("A")) {
          this.navigateHistory(-1);
          i += 3;
          continue;
        }
        if (rest.startsWith("B")) {
          this.navigateHistory(1);
          i += 3;
          continue;
        }
        if (rest.startsWith("C")) {
          if (this.cursor < this.buffer.length) {
            this.cursor += 1;
            this.redrawLine();
          }
          i += 3;
          continue;
        }
        if (rest.startsWith("D")) {
          if (this.cursor > 0) {
            this.cursor -= 1;
            this.redrawLine();
          }
          i += 3;
          continue;
        }
        if (rest.startsWith("H")) {
          this.cursor = 0;
          this.redrawLine();
          i += 3;
          continue;
        }
        if (rest.startsWith("F")) {
          this.cursor = this.buffer.length;
          this.redrawLine();
          i += 3;
          continue;
        }
        if (rest.startsWith("3~")) {
          if (this.cursor < this.buffer.length) {
            this.buffer =
              this.buffer.slice(0, this.cursor) +
              this.buffer.slice(this.cursor + 1);
            this.redrawLine();
          }
          i += 4;
          continue;
        }
        // Skip unknown CSI sequence
        let j = i + 2;
        while (j < data.length && (data.charCodeAt(j) < 0x40 || data.charCodeAt(j) > 0x7e)) {
          j++;
        }
        i = j + 1;
        continue;
      }

      const ch = data[i];
      const code = data.charCodeAt(i);

      if (ch === "\r" || ch === "\n") {
        const line = this.buffer;
        this.callbacks.write("\r\n");
        this.buffer = "";
        this.cursor = 0;
        if (line.trim().length > 0) {
          if (this._history[this._history.length - 1] !== line) {
            this._history.push(line);
          }
        }
        this.historyIndex = this._history.length;
        this.draftBeforeHistory = "";
        this.busy = true;
        try {
          await this.callbacks.onSubmit(line);
        } finally {
          this.busy = false;
        }
        i += 1;
        if (ch === "\r" && data[i] === "\n") i += 1;
        continue;
      }

      // Backspace (DEL or BS)
      if (ch === "\x7f" || ch === "\b") {
        if (this.cursor > 0) {
          this.buffer =
            this.buffer.slice(0, this.cursor - 1) +
            this.buffer.slice(this.cursor);
          this.cursor -= 1;
          this.redrawLine();
        }
        i += 1;
        continue;
      }

      // Ctrl+A (start of line)
      if (ch === "\x01") {
        this.cursor = 0;
        this.redrawLine();
        i += 1;
        continue;
      }

      // Ctrl+E (end of line)
      if (ch === "\x05") {
        this.cursor = this.buffer.length;
        this.redrawLine();
        i += 1;
        continue;
      }

      // Ctrl+U (clear line)
      if (ch === "\x15") {
        this.buffer = "";
        this.cursor = 0;
        this.redrawLine();
        i += 1;
        continue;
      }

      // Ctrl+C (cancel current line)
      if (ch === "\x03") {
        this.callbacks.write("^C\r\n");
        this.buffer = "";
        this.cursor = 0;
        this.historyIndex = this._history.length;
        this.callbacks.write(this.prompt);
        i += 1;
        continue;
      }

      // Ctrl+L (clear screen)
      if (ch === "\x0c") {
        this.callbacks.onClear();
        this.redrawLine();
        i += 1;
        continue;
      }

      // Tab completion
      if (ch === "\t") {
        await this.handleTabCompletion();
        i += 1;
        continue;
      }

      // Printable text batch
      if (code >= 0x20 && code !== 0x7f) {
        let end = i + 1;
        while (end < data.length) {
          const c = data.charCodeAt(end);
          if (c < 0x20 || c === 0x7f) break;
          end++;
        }
        this.insertText(data.slice(i, end));
        i = end;
        continue;
      }

      i += 1;
    }
  }
}
