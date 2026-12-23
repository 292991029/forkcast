import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BashkitWasmAdapter } from "@forkcast/core";
import { describe, expect, it } from "vitest";
import { createMockHttpPlugin } from "../src/index.js";

const wasmPath = resolve(
  process.cwd(),
  "../../node_modules/@everruns/bashkit-wasm/bashkit_wasm_bg.wasm",
);

describe("createMockHttpPlugin", () => {
  it("supports GET/POST, :params, -i headers, -f errors, -o files, dynamic routes, and PTY", async () => {
    const adapter = new BashkitWasmAdapter({
      wasmInput: readFileSync(wasmPath),
      plugins: [
        createMockHttpPlugin({
          routes: [
            {
              method: "GET",
              path: "/orders",
              body: {
                items: [
                  { id: "o1", status: "paid" },
                  { id: "o2", status: "pending" },
                ],
              },
            },
            {
              method: "GET",
              path: "/orders/:id",
              body: (req) => ({ id: req.params.id, filter: req.query.expand ?? null }),
            },
            {
              method: "POST",
              path: "/orders",
              status: 201,
              body: (req) => ({ created: true, echo: JSON.parse(req.body ?? "{}") }),
            },
          ],
        }),
      ],
    });
    await adapter.init();

    const session = await adapter.createSession({
      cwd: "/workspace",
      env: {},
      files: {
        "/workspace/mock-routes.json": JSON.stringify([
          { method: "GET", path: "/health", body: { ok: true } },
        ]),
      },
    });
    try {
      const pipe = await session.execute("curl -s https://api.demo/orders | jq '.items | length'");
      expect(pipe.exitCode).toBe(0);
      expect(pipe.stdout.trim()).toBe("2");

      const param = await session.execute(
        "curl -s 'https://api.demo/orders/42?expand=items' | jq -r '.id+\":\"+.filter'",
      );
      expect(param.stdout.trim()).toBe("42:items");

      const post = await session.execute(
        `curl -si -X POST -d '{"sku":"A1"}' https://api.demo/orders`,
      );
      expect(post.stdout).toContain("HTTP/1.1 201 Created");
      expect(post.stdout).toContain('"sku": "A1"');

      const dyn = await session.execute("curl -s https://api.demo/health | jq -r '.ok'");
      expect(dyn.stdout.trim()).toBe("true");

      const fail = await session.execute("curl -sf https://api.demo/missing");
      expect(fail.exitCode).toBe(22);

      await session.execute("curl -s https://api.demo/orders -o orders.json");
      const saved = await session.execute("jq -r '.items[0].id' orders.json");
      expect(saved.stdout.trim()).toBe("o1");
    } finally {
      session.dispose();
    }

    const pty = await adapter.createPtySession(
      { cwd: "/workspace", env: {}, files: {} },
      { cols: 80, rows: 20 },
    );
    try {
      const out = await pty.send("curl -s https://api.demo/orders/99\r");
      expect(out.output).toContain('"id": "99"');
    } finally {
      pty.dispose();
    }
  });

  it("handles malformed percent-encoding, invalid dynamic routes, 204 undefined body, and normalized -o paths", async () => {
    const adapter = new BashkitWasmAdapter({
      wasmInput: readFileSync(wasmPath),
      plugins: [
        createMockHttpPlugin({
          routes: [
            { method: "GET", path: "/items/:id", body: (req) => ({ id: req.params.id }) },
            { method: "DELETE", path: "/items/:id", status: 204, body: undefined },
          ],
        }),
      ],
    });
    await adapter.init();
    const session = await adapter.createSession({
      cwd: "/workspace/sub",
      env: {},
      files: {
        "/workspace/mock-routes.json": JSON.stringify([null, { nope: true }, { path: "bad" }]),
      },
    });
    try {
      const badPct = await session.execute("curl -s https://api.demo/items/%E0%A4%A");
      expect(badPct.exitCode).toBe(0);
      expect(badPct.stdout).toContain("mock_route_not_found");

      const del = await session.execute("curl -si -X DELETE https://api.demo/items/1");
      expect(del.exitCode).toBe(0);
      expect(del.stdout).toContain("HTTP/1.1 204 No Content");
      expect(del.stdout.endsWith("\r\n\r\n")).toBe(true);

      await session.execute("curl -s https://api.demo/items/7 -o ../saved.json");
      const saved = await session.execute("jq -r '.id' /workspace/saved.json");
      expect(saved.stdout.trim()).toBe("7");
    } finally {
      session.dispose();
    }
  });
});
