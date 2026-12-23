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

  it("reuses the same shared default adapter across multiple elements", () => {
    const a = document.createElement("fork-cast") as ForkCastElement;
    const b = document.createElement("fork-cast") as ForkCastElement;
    expect(a).toBeInstanceOf(ForkCastElement);
    expect(b).toBeInstanceOf(ForkCastElement);
    const adapterA = (a as unknown as { adapter: unknown }).adapter;
    const adapterB = (b as unknown as { adapter: unknown }).adapter;
    expect(adapterA).toBe(adapterB);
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
      el.remove();
    }
  });
});
