import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendMissingCommandHint,
  BashkitWasmAdapter,
  formatSandboxError,
} from "../src/bashkit-adapter.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm",
);

describe("runtime hardening helpers", () => {
  it("classifies CSP, file://, and network/CORS errors with actionable guidance", () => {
    expect(formatSandboxError(new Error("CompileError: wasm-unsafe-eval blocked"))).toMatch(
      /Content Security Policy/i,
    );
    expect(formatSandboxError(new Error("Failed to fetch bashkit_wasm_bg.wasm"))).toMatch(
      /same origin|network\/CORS/i,
    );

    const prevLocation = (globalThis as { location?: unknown }).location;
    Object.defineProperty(globalThis, "location", {
      value: { protocol: "file:" },
      configurable: true,
      writable: true,
    });
    try {
      expect(formatSandboxError(new Error("Failed to fetch module"))).toMatch(/file:\/\//i);
    } finally {
      Object.defineProperty(globalThis, "location", {
        value: prevLocation,
        configurable: true,
        writable: true,
      });
    }
  });

  it("appends missing-command hint only for non-overridden common external tools", () => {
    const raw = "bash: python3: command not found\n";
    expect(appendMissingCommandHint(raw)).toContain("offline POSIX WASM sandbox");
    expect(appendMissingCommandHint(raw, { python3: () => ({ stdout: "", exitCode: 0 }) })).toBe(
      raw,
    );
    expect(appendMissingCommandHint("bash: customtypo: command not found\n")).toBe(
      "bash: customtypo: command not found\n",
    );
  });

  it("keeps exit codes and command -v accurate when hinting missing commands in Bashkit", async () => {
    const adapter = new BashkitWasmAdapter({ wasmInput: readFileSync(wasmPath) });
    const session = await adapter.createSession({ cwd: "/workspace", env: {}, files: {} });
    try {
      const missing = await session.execute("python3 --version");
      expect(missing.exitCode).toBe(127);
      expect(missing.stderr).toContain("offline POSIX WASM sandbox");

      const probe = await session.execute("command -v python3");
      expect(probe.exitCode).not.toBe(0);
    } finally {
      session.dispose();
    }
  });
});
