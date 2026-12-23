import { type ForkCastPlugin, normalizePath, type PluginBuiltinResult } from "@forkcast/core";

export interface MockHttpRequest {
  method: string;
  url: string;
  pathname: string;
  query: Record<string, string>;
  params: Record<string, string>;
  headers: Record<string, string>;
  body: string | null;
}

export interface MockHttpRoute {
  method?: string;
  path: string;
  status?: number;
  headers?: Record<string, string>;
  body: unknown | ((req: MockHttpRequest) => unknown);
}

export interface MockHttpOptions {
  routes?: MockHttpRoute[];
  /** Optional JSON routes file inside the sandbox VFS (default: "/workspace/mock-routes.json"). */
  routesFile?: string;
}

const STATUS_TEXT: Record<number, string> = {
  200: "OK",
  201: "Created",
  204: "No Content",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

function matchRoutePath(pattern: string, actualPath: string): Record<string, string> | null {
  if (pattern === actualPath) return {};
  const patParts = pattern.split("/");
  const actParts = actualPath.split("/");
  if (patParts.length !== actParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const p = patParts[i];
    const a = actParts[i];
    if (p.startsWith(":")) {
      try {
        params[p.slice(1)] = decodeURIComponent(a);
      } catch {
        return null;
      }
    } else if (p !== a) {
      return null;
    }
  }
  return params;
}

function resolveVfsPath(cwd: string, target: string): string {
  if (target.startsWith("/")) return normalizePath(target);
  return normalizePath(cwd === "/" ? `/${target}` : `${cwd}/${target}`);
}

function isValidDynamicRoute(item: unknown): item is MockHttpRoute {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
  const r = item as Record<string, unknown>;
  if (typeof r.path !== "string" || !r.path.startsWith("/")) return false;
  if (r.method !== undefined && typeof r.method !== "string") return false;
  if (r.status !== undefined && (typeof r.status !== "number" || !Number.isInteger(r.status))) {
    return false;
  }
  if (
    r.headers !== undefined &&
    (typeof r.headers !== "object" || r.headers === null || Array.isArray(r.headers))
  ) {
    return false;
  }
  return true;
}

function parseCurlArgs(argv: string[]): {
  method: string;
  headers: Record<string, string>;
  body: string | null;
  includeHeaders: boolean;
  headOnly: boolean;
  failOnHttpError: boolean;
  outputFile: string | null;
  url: string | null;
} {
  let method = "GET";
  let methodExplicit = false;
  const headers: Record<string, string> = {};
  let body: string | null = null;
  let includeHeaders = false;
  let headOnly = false;
  let failOnHttpError = false;
  let outputFile: string | null = null;
  let url: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-X" || arg === "--request") {
      method = (argv[++i] ?? "GET").toUpperCase();
      methodExplicit = true;
    } else if (arg === "-H" || arg === "--header") {
      const raw = argv[++i] ?? "";
      const colon = raw.indexOf(":");
      if (colon > 0) {
        headers[raw.slice(0, colon).trim().toLowerCase()] = raw.slice(colon + 1).trim();
      }
    } else if (arg === "-d" || arg === "--data" || arg === "--data-raw") {
      body = argv[++i] ?? "";
      if (!methodExplicit) method = "POST";
    } else if (arg === "-o" || arg === "--output") {
      outputFile = argv[++i] ?? null;
    } else if (arg === "-i" || arg === "--include") {
      includeHeaders = true;
    } else if (arg === "-I" || arg === "--head") {
      headOnly = true;
      if (!methodExplicit) method = "HEAD";
    } else if (arg === "-f" || arg === "--fail") {
      failOnHttpError = true;
    } else if (
      arg === "-s" ||
      arg === "--silent" ||
      arg === "-S" ||
      arg === "--show-error" ||
      arg === "-L" ||
      arg === "--location"
    ) {
      // accepted no-ops for offline mock curl
    } else if (arg.startsWith("-") && arg.length > 2 && /^-[sSifIL]+$/.test(arg)) {
      if (arg.includes("i")) includeHeaders = true;
      if (arg.includes("f")) failOnHttpError = true;
      if (arg.includes("I")) {
        headOnly = true;
        if (!methodExplicit) method = "HEAD";
      }
    } else if (!arg.startsWith("-") && !url) {
      url = arg;
    }
  }

  return {
    method,
    headers,
    body,
    includeHeaders,
    headOnly,
    failOnHttpError,
    outputFile,
    url,
  };
}

export function createMockHttpPlugin(options: MockHttpOptions = {}): ForkCastPlugin {
  const staticRoutes = options.routes ?? [];
  const routesFile = options.routesFile ?? "/workspace/mock-routes.json";

  return {
    name: "mock-http",
    builtins: {
      curl: (ctx): PluginBuiltinResult => {
        const parsed = parseCurlArgs(ctx.argv);
        if (!parsed.url) {
          return {
            stderr: "curl: try 'curl -s https://api.demo/...' (mock-http offline mode)\n",
            exitCode: 2,
          };
        }

        let urlObj: URL;
        try {
          urlObj = new URL(parsed.url.includes("://") ? parsed.url : `http://${parsed.url}`);
        } catch {
          return { stderr: `curl: invalid URL '${parsed.url}'\n`, exitCode: 3 };
        }

        const query: Record<string, string> = {};
        urlObj.searchParams.forEach((v, k) => {
          query[k] = v;
        });

        let dynamicRoutes: MockHttpRoute[] = [];
        try {
          if (ctx.fs.exists(routesFile)) {
            const rawJson = JSON.parse(ctx.fs.readFile(routesFile));
            if (Array.isArray(rawJson)) {
              dynamicRoutes = rawJson.filter(isValidDynamicRoute);
            }
          }
        } catch {
          // ignore malformed dynamic routes file
        }

        const allRoutes = [...dynamicRoutes, ...staticRoutes];
        let matched: MockHttpRoute | null = null;
        let params: Record<string, string> = {};

        for (const route of allRoutes) {
          const routeMethod = (route.method ?? "GET").toUpperCase();
          const allowHead = parsed.method === "HEAD" && routeMethod === "GET";
          if (routeMethod !== parsed.method && !allowHead) continue;
          const m = matchRoutePath(route.path, urlObj.pathname);
          if (m !== null) {
            matched = route;
            params = m;
            break;
          }
        }

        let status = 404;
        let respHeaders: Record<string, string> = { "content-type": "application/json" };
        let bodyText: string;

        if (matched) {
          const req: MockHttpRequest = {
            method: parsed.method,
            url: parsed.url,
            pathname: urlObj.pathname,
            query,
            params,
            headers: parsed.headers,
            body: parsed.body,
          };
          status = matched.status ?? 200;
          respHeaders = {
            "content-type": "application/json",
            ...(matched.headers ?? {}),
          };
          const resolvedBody =
            typeof matched.body === "function" ? matched.body(req) : matched.body;
          bodyText =
            resolvedBody === undefined
              ? ""
              : typeof resolvedBody === "string"
                ? resolvedBody
                : JSON.stringify(resolvedBody, null, 2);
        } else {
          bodyText = JSON.stringify(
            {
              error: "mock_route_not_found",
              method: parsed.method,
              path: urlObj.pathname,
            },
            null,
            2,
          );
        }

        if (parsed.failOnHttpError && status >= 400) {
          return {
            stderr: `curl: (22) The requested URL returned error: ${status}\n`,
            exitCode: 22,
          };
        }

        let out = "";
        if (parsed.includeHeaders || parsed.headOnly) {
          const reason = STATUS_TEXT[status] ?? "OK";
          out += `HTTP/1.1 ${status} ${reason}\r\n`;
          for (const [k, v] of Object.entries(respHeaders)) {
            out += `${k}: ${v}\r\n`;
          }
          out += "\r\n";
        }
        if (!parsed.headOnly && bodyText.length > 0) {
          out += bodyText.endsWith("\n") ? bodyText : `${bodyText}\n`;
        }

        if (parsed.outputFile) {
          const dest = resolveVfsPath(ctx.cwd, parsed.outputFile);
          const slash = dest.lastIndexOf("/");
          if (slash > 0) ctx.fs.mkdir(dest.slice(0, slash));
          ctx.fs.writeFile(dest, out);
          return { stdout: "", exitCode: 0 };
        }

        return { stdout: out, exitCode: 0 };
      },
    },
  };
}
