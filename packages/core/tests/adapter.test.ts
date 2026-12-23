import { describe, expect, it } from "vitest";
import {
  detectUnsupportedTuiCommand,
  formatTuiUnsupportedMessage,
  MAX_OUTPUT_BYTES,
  truncateOutput,
} from "../src/adapter.js";

describe("detectUnsupportedTuiCommand", () => {
  it("catches full-screen TUI commands at command heads or after pipes", () => {
    expect(detectUnsupportedTuiCommand("vim file.txt")).toBe("vim");
    expect(detectUnsupportedTuiCommand("  vi")).toBe("vi");
    expect(detectUnsupportedTuiCommand("nano a")).toBe("nano");
    expect(detectUnsupportedTuiCommand("top")).toBe("top");
    expect(detectUnsupportedTuiCommand("htop")).toBe("htop");
    expect(detectUnsupportedTuiCommand("tmux")).toBe("tmux");
    expect(detectUnsupportedTuiCommand("less log.txt")).toBe("less");
    expect(detectUnsupportedTuiCommand("cat a | less")).toBe("less");
    expect(detectUnsupportedTuiCommand("more file")).toBe("more");
    expect(detectUnsupportedTuiCommand("man grep")).toBe("man");
    expect(detectUnsupportedTuiCommand("TERM=xterm vim a.txt")).toBe("vim");
    expect(detectUnsupportedTuiCommand("/usr/bin/nano notes.md")).toBe("nano");
  });

  it("ignores harmless mentions inside arguments or quotes", () => {
    expect(detectUnsupportedTuiCommand('echo "vim is cool"')).toBeNull();
    expect(detectUnsupportedTuiCommand("grep vim notes.txt")).toBeNull();
    expect(detectUnsupportedTuiCommand("cat /workspace/top.csv")).toBeNull();
    expect(detectUnsupportedTuiCommand("echo 'a | less'")).toBeNull();
  });

  it("formats a helpful user-facing hint", () => {
    const msg = formatTuiUnsupportedMessage("vim");
    expect(msg).toContain("vim");
    expect(msg).toContain("full-screen PTY");
  });
});

describe("truncateOutput", () => {
  it("leaves output within 256 KB untouched", () => {
    const small = "a".repeat(1024);
    const res = truncateOutput(small);
    expect(res.truncated).toBe(false);
    expect(res.text).toBe(small);

    const exact = "x".repeat(MAX_OUTPUT_BYTES);
    expect(truncateOutput(exact).truncated).toBe(false);
  });

  it("truncates output exceeding 256 KB by UTF-8 byte budget", () => {
    const big = "z".repeat(MAX_OUTPUT_BYTES + 500);
    const res = truncateOutput(big);
    expect(res.truncated).toBe(true);
    expect(res.text).toContain("[output truncated at 256 KB]");
    expect(res.text.length).toBeLessThan(big.length);
  });
});
