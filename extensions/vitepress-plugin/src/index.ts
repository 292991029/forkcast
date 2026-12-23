export interface ForkCastMarkdownOptions {
  /** Optional script tag URL to emit once or above each player (omit if loaded globally in layout). */
  scriptUrl?: string;
  defaultTheme?: string;
  defaultPoster?: string;
}

export interface ParsedForkCastFence {
  src?: string;
  theme?: string;
  poster?: string;
  startAt?: string;
  prefetch?: string;
  autoTakeOver?: boolean;
  autoplay?: boolean;
  allowExportSubmission?: boolean;
}

interface MarkdownItToken {
  info: string;
  content: string;
}

type FenceRule = (
  tokens: MarkdownItToken[],
  idx: number,
  options: unknown,
  env: unknown,
  self: unknown,
) => string;

export interface MarkdownItLike {
  renderer: {
    rules: {
      fence?: FenceRule;
    };
  };
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeScriptJson(json: string): string {
  return json
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function parseForkCastFenceInfo(info: string): ParsedForkCastFence {
  const result: ParsedForkCastFence = {};
  const attrRegex = /([a-zA-Z-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g;
  const trimmed = info.trim();
  const rest = trimmed.replace(/^forkcast\b/i, "").trim();
  let match = attrRegex.exec(rest);
  while (match !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "true";
    if (key === "src") result.src = val;
    else if (key === "theme") result.theme = val;
    else if (key === "poster") result.poster = val;
    else if (key === "start-at" || key === "startat") result.startAt = val;
    else if (key === "prefetch") result.prefetch = val;
    else if (key === "auto-takeover" || key === "autotakeover") {
      result.autoTakeOver = val === "true" || val === "1";
    } else if (key === "autoplay") {
      result.autoplay = val === "true" || val === "1";
    } else if (key === "allow-export-submission" || key === "allowexportsubmission") {
      result.allowExportSubmission = val === "true" || val === "1";
    }
    match = attrRegex.exec(rest);
  }
  return result;
}

function buildNoscriptSummary(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as {
      meta?: { title?: string };
      checkpoints?: Array<{ command?: string; label?: string }>;
    };
    const title = typeof parsed.meta?.title === "string" ? parsed.meta.title.trim() : "";
    const cmds = Array.isArray(parsed.checkpoints)
      ? parsed.checkpoints
          .map((cp) => (typeof cp.command === "string" ? cp.command.trim() : ""))
          .filter(Boolean)
          .slice(0, 12)
      : [];
    if (!title && cmds.length === 0) return "";
    const parts: string[] = [];
    if (title) parts.push(`<strong>${escapeAttr(title)}</strong>`);
    if (cmds.length > 0) {
      parts.push(`<pre><code>${cmds.map((c) => `$ ${escapeAttr(c)}`).join("\n")}</code></pre>`);
    }
    return `<noscript>${parts.join("\n")}</noscript>`;
  } catch {
    return "";
  }
}

export function renderForkCastHtml(
  info: string,
  content: string,
  options: ForkCastMarkdownOptions = {},
): string {
  const parsed = parseForkCastFenceInfo(info);
  const attrs: string[] = [];
  const src = parsed.src;
  const theme = parsed.theme ?? options.defaultTheme ?? "tokyo-night";
  const poster = parsed.poster ?? options.defaultPoster;

  if (src) attrs.push(`src="${escapeAttr(src)}"`);
  if (theme) attrs.push(`theme="${escapeAttr(theme)}"`);
  if (poster) attrs.push(`poster="${escapeAttr(poster)}"`);
  if (parsed.startAt !== undefined) attrs.push(`start-at="${escapeAttr(parsed.startAt)}"`);
  if (parsed.prefetch) attrs.push(`prefetch="${escapeAttr(parsed.prefetch)}"`);
  if (parsed.autoTakeOver) attrs.push(`auto-takeover="true"`);
  if (parsed.autoplay) attrs.push(`autoplay="true"`);
  if (parsed.allowExportSubmission) attrs.push(`allow-export-submission="true"`);

  const scriptTag = options.scriptUrl
    ? `<script type="module" src="${escapeAttr(options.scriptUrl)}"></script>\n`
    : "";

  const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  const body = content.trim();

  if (!src && body.length > 0) {
    const noscript = buildNoscriptSummary(body);
    return `${scriptTag}<fork-cast${attrStr} v-pre><div hidden data-forkcast-json>${escapeScriptJson(body)}</div>${noscript}</fork-cast>\n`;
  }
  return `${scriptTag}<fork-cast${attrStr} v-pre></fork-cast>\n`;
}

export function forkcastMarkdownPlugin(
  md: MarkdownItLike,
  options: ForkCastMarkdownOptions = {},
): void {
  const prevFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, mdOptions, env, self) => {
    const token = tokens[idx];
    const info = (token.info ?? "").trim();
    if (/^forkcast(\s|$)/i.test(info)) {
      return renderForkCastHtml(info, token.content ?? "", options);
    }
    if (prevFence) {
      return prevFence(tokens, idx, mdOptions, env, self);
    }
    return `<pre><code>${escapeAttr(token.content ?? "")}</code></pre>\n`;
  };
}
