import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BashkitWasmAdapter } from "../src/bashkit-adapter.js";
import { CastRecorder, compileScriptToCast } from "../src/recorder.js";
import { validateCast } from "../src/schema.js";
import { reconstructStateAt } from "../src/state.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm",
);

describe("CastRecorder", () => {
  it("records valid .fcast v1 with non-decreasing timestamps and fsDiffs", () => {
    let t = 100;
    const rec = new CastRecorder(
      {
        cwd: "/workspace",
        env: { A: "1" },
        files: { "/workspace/start.txt": "hi\n" },
      },
      { title: "Live session", now: () => t },
    );

    rec.recordOutput("$ ");
    t += 1.2;
    rec.recordCommandStart("", "echo bye > out.txt");
    t -= 0.5; // clock jitter backwards should clamp monotonically
    rec.recordCommandComplete("echo bye > out.txt", 0, {
      cwd: "/workspace",
      env: { A: "1" },
      files: {
        "/workspace/start.txt": "hi\n",
        "/workspace/out.txt": "bye\n",
      },
    });

    const cast = rec.finalize();
    expect(validateCast(cast)).toMatchObject({ ok: true });
    expect(cast.checkpoints).toHaveLength(1);
    expect(cast.checkpoints[0].fsDiff.set).toEqual({
      "/workspace/out.txt": "bye\n",
    });
    expect(cast.events[1][0]).toBeLessThanOrEqual(cast.events[2][0]);
  });
});

describe("compileScriptToCast", () => {
  it("synthesizes a valid cast where each checkpoint reconstructs the real workspace", async () => {
    const adapter = new BashkitWasmAdapter({
      wasmInput: readFileSync(wasmPath),
    });

    const cast = await compileScriptToCast(
      {
        title: "Create/Modify/Delete",
        initialState: {
          cwd: "/workspace",
          env: { DEMO: "1" },
          files: { "/workspace/seed.txt": "seed\n" },
        },
        steps: [
          { command: "echo first > note.txt", label: "Create note" },
          { command: "echo second >> note.txt", label: "Append note" },
          { command: "rm seed.txt", label: "Remove seed" },
        ],
      },
      adapter,
    );

    const valid = validateCast(cast);
    expect(valid.ok).toBe(true);
    expect(cast.checkpoints).toHaveLength(3);

    const s0 = reconstructStateAt(cast, cast.checkpoints[0].timeSec).state;
    expect(s0.files).toEqual({
      "/workspace/seed.txt": "seed\n",
      "/workspace/note.txt": "first\n",
    });

    const s1 = reconstructStateAt(cast, cast.checkpoints[1].timeSec).state;
    expect(s1.files).toEqual({
      "/workspace/seed.txt": "seed\n",
      "/workspace/note.txt": "first\nsecond\n",
    });

    const s2 = reconstructStateAt(cast, cast.checkpoints[2].timeSec).state;
    expect(s2.files).toEqual({
      "/workspace/note.txt": "first\nsecond\n",
    });
  });
});
