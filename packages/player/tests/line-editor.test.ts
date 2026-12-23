import { describe, expect, it, vi } from "vitest";
import { LineEditor } from "../src/line-editor.js";

describe("LineEditor", () => {
  it("handles printable input, mid-line cursor movement, insert, backspace, and delete", async () => {
    const out: string[] = [];
    const onSubmit = vi.fn();
    const ed = new LineEditor({
      write: (d) => out.push(d),
      onSubmit,
      onClear: () => {},
    });
    ed.setPrompt("$ ");
    ed.showPrompt();

    await ed.handleData("hllo");
    // Move left 3 times -> before 'l'
    await ed.handleData("\x1b[D\x1b[D\x1b[D");
    await ed.handleData("e");
    // Move right once and delete next char (Delete key)
    await ed.handleData("\x1b[C\x1b[3~");
    await ed.handleData("l");
    // Backspace removes nothing wrong; submit
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("hello");
  });

  it("supports Ctrl+A, Ctrl+E, Ctrl+U, Ctrl+C, Ctrl+L", async () => {
    const out: string[] = [];
    const onSubmit = vi.fn();
    const onClear = vi.fn();
    const ed = new LineEditor({
      write: (d) => out.push(d),
      onSubmit,
      onClear,
    });
    ed.setPrompt("$ ");
    ed.showPrompt();

    await ed.handleData("world");
    await ed.handleData("\x01"); // Ctrl+A
    await ed.handleData("hello ");
    await ed.handleData("\x05"); // Ctrl+E
    await ed.handleData("!");
    await ed.handleData("\x0c"); // Ctrl+L
    expect(onClear).toHaveBeenCalledTimes(1);
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("hello world!");

    ed.showPrompt();
    await ed.handleData("discard");
    await ed.handleData("\x15"); // Ctrl+U
    await ed.handleData("kept\r");
    expect(onSubmit).toHaveBeenCalledWith("kept");

    ed.showPrompt();
    await ed.handleData("abort\x03");
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenLastCalledWith("");
  });

  it("supports Up/Down history navigation", async () => {
    const onSubmit = vi.fn();
    const ed = new LineEditor({
      write: () => {},
      onSubmit,
      onClear: () => {},
    });
    ed.setHistory(["ls -la", "cat a.txt"]);
    ed.showPrompt();

    await ed.handleData("\x1b[A"); // cat a.txt
    await ed.handleData("\x1b[A"); // ls -la
    await ed.handleData("\x1b[B"); // cat a.txt
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("cat a.txt");
  });

  it("supports Tab completion for single and multiple matches", async () => {
    const out: string[] = [];
    const onSubmit = vi.fn();
    const ed = new LineEditor({
      write: (d) => out.push(d),
      onSubmit,
      onClear: () => {},
      onComplete: async (prefix) =>
        ["logs.json", "logs.txt", "readme.md"].filter((x) => x.startsWith(prefix)),
    });
    ed.setPrompt("$ ");
    ed.showPrompt();

    await ed.handleData("cat re\t");
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("cat readme.md ");

    out.length = 0;
    ed.showPrompt();
    await ed.handleData("cat l\t");
    await ed.handleData("\t");
    expect(out.join("")).toContain("logs.json");
    expect(out.join("")).toContain("logs.txt");
  });

  it("handles surrogate-pair emoji cursor movement, backspace, delete, and non-CSI escapes", async () => {
    const onSubmit = vi.fn();
    const ed = new LineEditor({
      write: () => {},
      onSubmit,
      onClear: () => {},
    });
    ed.showPrompt();

    // Non-CSI OSC + charset escapes must be skipped cleanly
    await ed.handleData("\x1b]0;title\x07\x1b(Ba😀b");
    // Move left past 'b' and '😀', insert 'X' before '😀'
    await ed.handleData("\x1b[D\x1b[DX");
    // Move right past '😀', backspace removes entire emoji codepoint
    await ed.handleData("\x1b[C\x7f");
    // Delete removes 'b'
    await ed.handleData("\x1b[3~");
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("aX");
  });

  it("ignores concurrent input while async tab completion is pending", async () => {
    let resolveComplete!: (items: string[]) => void;
    const onSubmit = vi.fn();
    const ed = new LineEditor({
      write: () => {},
      onSubmit,
      onClear: () => {},
      onComplete: () =>
        new Promise<string[]>((res) => {
          resolveComplete = res;
        }),
    });
    ed.showPrompt();
    await ed.handleData("he");
    const pendingTab = ed.handleData("\t");
    await ed.handleData("IGNORED");
    resolveComplete(["hello.txt"]);
    await pendingTab;
    await ed.handleData("\r");
    expect(onSubmit).toHaveBeenCalledWith("hello.txt ");
  });
});
