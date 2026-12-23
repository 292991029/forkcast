// @vitest-environment jsdom
import type { ForkCastFile, SandboxAdapter } from "@forkcast/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ForkCastElement, registerForkCastElement } from "../src/fork-cast-element.js";

function makeCast(): ForkCastFile {
  return {
    version: 1,
    meta: {
      title: "Challenge Demo",
      cols: 80,
      rows: 22,
      adapter: "mock",
      createdAt: "2026-12-23T10:00:00.000Z",
    },
    initialState: {
      cwd: "/workspace",
      env: {},
      files: { "/workspace/input.txt": "hello\n" },
    },
    checkpoints: [],
    events: [[0, "o", "$ "]],
  };
}

function makeMockPtyAdapter(): SandboxAdapter {
  const files: Record<string, string> = { "/workspace/input.txt": "hello\n" };
  return {
    id: "mock-pty",
    init: vi.fn(async () => {}),
    createSession: vi.fn(),
    createPtySession: vi.fn(async () => ({
      send: vi.fn(async (data: string) => {
        if (data.includes("touch out.txt")) {
          files["/workspace/out.txt"] = "done\n";
          return { output: "$ ", exited: false, cwd: "/workspace" };
        }
        return { output: "$ ", exited: false, cwd: "/workspace" };
      }),
      resize: vi.fn(),
      isAlternateScreen: () => false,
      readFiles: async () => ({ ...files }),
      readWorkspace: async () => ({ files: { ...files }, dirs: [] }),
      dispose: vi.fn(),
    })),
  };
}

describe("ForkCastElement production features", () => {
  beforeAll(() => {
    registerForkCastElement("fork-cast");
    if (!window.matchMedia) {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("isolates default adapters per element and disposes owned adapter on disconnect", async () => {
    const a = document.createElement("fork-cast") as ForkCastElement;
    const b = document.createElement("fork-cast") as ForkCastElement;
    expect(a).toBeInstanceOf(ForkCastElement);
    expect(b).toBeInstanceOf(ForkCastElement);
    const adapterA = (a as unknown as { adapter: { dispose?: () => void } }).adapter;
    const adapterB = (b as unknown as { adapter: { dispose?: () => void } }).adapter;
    expect(adapterA).not.toBe(adapterB);

    const disposeSpy = vi.spyOn(adapterA, "dispose");
    document.body.appendChild(a);
    // Let xterm's initial Viewport rAF settle in jsdom before disposing
    await new Promise((resolve) => setTimeout(resolve, 30));
    a.remove();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("disposes old default adapter and rebinds controller when wasm-src changes after load()", async () => {
    const el = document.createElement("fork-cast") as ForkCastElement;
    document.body.appendChild(el);
    try {
      el.load(makeCast());
      const firstAdapter = (el as unknown as { adapter: { dispose?: () => void } }).adapter;
      const firstCtrlAdapter = (el as unknown as { controller: { adapter: unknown } }).controller
        .adapter;
      expect(firstCtrlAdapter).toBe(firstAdapter);

      const disposeSpy = vi.spyOn(firstAdapter, "dispose");
      el.setAttribute("wasm-src", "https://cdn.example.com/custom.wasm");

      const nextAdapter = (el as unknown as { adapter: unknown }).adapter;
      const nextCtrlAdapter = (el as unknown as { controller: { adapter: unknown } }).controller
        .adapter;
      expect(disposeSpy).toHaveBeenCalledTimes(1);
      expect(nextAdapter).not.toBe(firstAdapter);
      expect(nextCtrlAdapter).toBe(nextAdapter);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 30));
      el.remove();
    }
  });

  it("loads inline JSON from [data-forkcast-json] and does not intercept Space on BUTTON", async () => {
    const el = document.createElement("fork-cast") as ForkCastElement;
    const dataDiv = document.createElement("div");
    dataDiv.hidden = true;
    dataDiv.setAttribute("data-forkcast-json", "");
    dataDiv.textContent = JSON.stringify(makeCast());
    el.appendChild(dataDiv);
    el.setAdapter(makeMockPtyAdapter());
    document.body.appendChild(el);
    try {
      const titleEl = el.shadowRoot!.querySelector(".fc-title")!;
      expect(titleEl.textContent).toContain("Challenge Demo");

      const btn = el.shadowRoot!.querySelector<HTMLButtonElement>(".fc-speed")!;
      const ev = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      btn.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 30));
      el.remove();
    }
  });

  it("records a submission branch and dispatches cancelable forkcast-submission when allow-export-submission is set", async () => {
    const el = document.createElement("fork-cast") as ForkCastElement;
    el.setAttribute("allow-export-submission", "true");
    el.setAdapter(makeMockPtyAdapter());
    document.body.appendChild(el);
    try {
      el.load(makeCast());
      // Ensure lazy submission module finishes loading before takeover starts
      await (
        el as unknown as { ensureSubmissionModule: () => Promise<unknown> }
      ).ensureSubmissionModule();
      await el.takeOver();
      await el.runInTakeOver("touch out.txt");

      const submission = el.exportSubmission();
      expect(submission).not.toBeNull();
      expect(submission!.checkpoints.length).toBeGreaterThanOrEqual(1);
      expect(submission!.meta.branch?.capture).toBe("pty-output");

      const exportBtn = el.shadowRoot!.querySelector<HTMLButtonElement>(".fc-export-sub")!;
      expect(exportBtn.classList.contains("fc-hidden")).toBe(false);

      let capturedCast: ForkCastFile | null = null;
      el.addEventListener("forkcast-submission", (ev) => {
        ev.preventDefault();
        capturedCast = (ev as CustomEvent<{ cast: ForkCastFile }>).detail.cast;
      });
      exportBtn.click();
      expect(capturedCast).toBe(submission);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 30));
      el.remove();
    }
  });

  it("disposes old default adapter and rebinds controller when wasm-src changes", async () => {
    const el = document.createElement("fork-cast") as ForkCastElement;
    document.body.appendChild(el);
    try {
      el.load(makeCast());
      const firstAdapter = (el as unknown as { adapter: { dispose?: () => void } }).adapter;
      const firstCtrl = (el as unknown as { controller: unknown }).controller;
      const disposeSpy = vi.spyOn(firstAdapter, "dispose");

      el.setAttribute("wasm-src", "https://cdn.example.com/custom.wasm");

      const nextAdapter = (el as unknown as { adapter: { dispose?: () => void } }).adapter;
      const nextCtrl = (el as unknown as { controller: unknown }).controller;
      expect(disposeSpy).toHaveBeenCalledTimes(1);
      expect(nextAdapter).not.toBe(firstAdapter);
      expect(nextCtrl).not.toBe(firstCtrl);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 30));
      el.remove();
    }
  });
});
