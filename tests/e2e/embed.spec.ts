import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, normalize, resolve } from "node:path";
import { expect, test } from "@playwright/test";

const DIST_DIR = resolve(process.cwd(), "apps/studio/dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function serveDistFile(
  res: ServerResponse,
  relPath: string,
  extraHeaders?: Record<string, string>,
): boolean {
  const safeRel = normalize(relPath).replace(/^(\.\.[/\\])+/, "");
  const fullPath = resolve(DIST_DIR, safeRel);
  if (!fullPath.startsWith(DIST_DIR)) {
    res.writeHead(403).end("Forbidden");
    return true;
  }
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    return false;
  }
  const mime = MIME_TYPES[extname(fullPath).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime, ...extraHeaders });
  res.end(readFileSync(fullPath));
  return true;
}

function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; url: string; port: number }> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolvePromise({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

test.describe("ForkCast embed, cross-origin, CSP, and external URL E2E", () => {
  test("works when deployed under a /forkcast/ subpath", async ({ page }) => {
    const { server, url } = await listen((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (pathname === "/forkcast/embed-subpath.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
          <html><body>
            <script type="module" src="/forkcast/embed/forkcast-player.js"></script>
            <fork-cast src="/forkcast/demos/jq-triage.fcast.json"></fork-cast>
          </body></html>`);
        return;
      }
      if (pathname.startsWith("/forkcast/")) {
        const rel = pathname.slice("/forkcast/".length);
        if (serveDistFile(res, rel)) return;
      }
      res.writeHead(404).end("Not found");
    });

    try {
      const wasmRequests: string[] = [];
      page.on("request", (req) => {
        if (req.url().endsWith(".wasm")) wasmRequests.push(req.url());
      });

      await page.goto(`${url}/forkcast/embed-subpath.html`);
      const player = page.locator("fork-cast");
      await expect(player.locator(".fc-poster-takeover")).toBeVisible();
      expect(wasmRequests).toHaveLength(0);

      await player.locator(".fc-poster-takeover").click();
      await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY", { timeout: 25_000 });

      const workers = page.workers();
      expect(workers).toHaveLength(1);
      expect(new URL(workers[0].url()).pathname).toBe("/forkcast/embed/bashkit-worker.js");

      await player.locator(".fc-term-host").click();
      await page.keyboard.type("echo subpath_ok\r");
      await expect(player.locator(".fc-term-host")).toContainText("subpath_ok", {
        timeout: 10_000,
      });
    } finally {
      await closeServer(server);
    }
  });

  test("runs cross-origin embed via Blob Worker shim and emits lifecycle events", async ({
    page,
  }) => {
    const assets = await listen((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const rel = pathname.replace(/^\/+/, "");
      if (serveDistFile(res, rel, { "Access-Control-Allow-Origin": "*" })) return;
      res.writeHead(404, { "Access-Control-Allow-Origin": "*" }).end("Not found");
    });

    const host = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
        <html><body>
          <script type="module" src="${assets.url}/embed/forkcast-player.js"></script>
          <fork-cast src="${assets.url}/demos/jq-triage.fcast.json"></fork-cast>
          <script>
            window.__events = [];
            document.addEventListener("forkcast:takeover-ready", (e) => {
              window.__events.push({ type: e.type, detail: e.detail });
            });
          </script>
        </body></html>`);
    });

    try {
      const wasmRequests: string[] = [];
      page.on("request", (req) => {
        if (req.url().endsWith(".wasm")) wasmRequests.push(req.url());
      });

      await page.goto(host.url);
      const player = page.locator("fork-cast");
      await expect(player.locator(".fc-poster-takeover")).toBeVisible();
      expect(wasmRequests).toHaveLength(0);

      await player.locator(".fc-poster-takeover").click();
      await expect(player.locator(".fc-badge-text")).toContainText("LIVE PTY", { timeout: 25_000 });
      await expect(player.locator(".fc-banner-text")).not.toContainText("main-thread fallback");

      const workers = page.workers();
      expect(workers).toHaveLength(1);
      expect(workers[0].url().startsWith("blob:")).toBe(true);

      const events = await page.evaluate(
        () =>
          (
            window as unknown as {
              __events: Array<{ type: string; detail: { isPtyMode: boolean } }>;
            }
          ).__events,
      );
      expect(events).toHaveLength(1);
      expect(events[0].detail.isPtyMode).toBe(true);

      await player.locator(".fc-term-host").click();
      await page.keyboard.type("echo xorigin_ok\r");
      await expect(player.locator(".fc-term-host")).toContainText("xorigin_ok", {
        timeout: 10_000,
      });

      await page.keyboard.type("python3 --version\r");
      await expect(player.locator(".fc-term-host")).toContainText("offline POSIX WASM sandbox", {
        timeout: 10_000,
      });
    } finally {
      await closeServer(host.server);
      await closeServer(assets.server);
    }
  });

  test("degrades gracefully under strict CSP without wasm-unsafe-eval", async ({ page }) => {
    const strictCsp =
      "default-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'";
    const { server, url } = await listen((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (pathname === "/csp-test.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": strictCsp,
        });
        res.end(`<!doctype html>
          <html><body>
            <script type="module" src="/embed/forkcast-player.js"></script>
            <fork-cast src="/demos/jq-triage.fcast.json"></fork-cast>
          </body></html>`);
        return;
      }
      const rel = pathname.replace(/^\/+/, "");
      if (serveDistFile(res, rel, { "Content-Security-Policy": strictCsp })) return;
      res.writeHead(404).end("Not found");
    });

    try {
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto(`${url}/csp-test.html`);
      const player = page.locator("fork-cast");
      await expect(player.locator(".fc-poster-takeover")).toBeVisible();
      expect(pageErrors).toHaveLength(0);

      await player.locator(".fc-poster-takeover").click();
      await expect(player.locator(".fc-banner.error")).toBeVisible({ timeout: 15_000 });
      await expect(player.locator(".fc-banner-text")).toContainText(
        /Content Security Policy|wasm-unsafe-eval/i,
      );

      // Passive playback must still work
      await player.locator(".fc-play").click();
      await expect(player.locator(".fc-play")).toContainText("Pause");
    } finally {
      await closeServer(server);
    }
  });

  test("loads an external recording in Studio via ?src= parameter", async ({ page }) => {
    const extCast = {
      version: 1,
      meta: {
        id: "ext-e2e-1",
        title: "External URL Cast",
        cols: 80,
        rows: 22,
        adapter: "bashkit-wasm",
        createdAt: "2026-12-23T10:00:00.000Z",
      },
      initialState: {
        cwd: "/workspace",
        env: {},
        files: { "/workspace/ext.txt": "loaded from src\n" },
      },
      checkpoints: [],
      events: [[0, "o", "$ cat ext.txt\r\nloaded from src\r\n"]],
    };

    const ext = await listen((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(JSON.stringify(extCast));
    });

    try {
      await page.goto(`/?src=${encodeURIComponent(`${ext.url}/ext.fcast.json`)}`);
      const player = page.locator("fork-cast");
      await expect(player.locator(".fc-title")).toHaveText("External URL Cast");
      await expect(page.locator(".branch-state")).toContainText(
        "Loaded recording from external URL",
      );
    } finally {
      await closeServer(ext.server);
    }
  });
});
