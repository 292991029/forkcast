import type { ForkCastFile } from "@forkcast/core";

export type CardThemeName = "tokyo-night" | "catppuccin" | "dracula";

export interface CardOptions {
  title?: string;
  width?: number;
  maxLines?: number;
  timeSec?: number | "auto";
  theme?: CardThemeName;
  ctaText?: string;
}

interface CardPalette {
  bg: string;
  bar: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  live: string;
  ansi: Record<number, string>;
}

const PALETTES: Record<CardThemeName, CardPalette> = {
  "tokyo-night": {
    bg: "#0f111a",
    bar: "#161926",
    border: "#2a324a",
    text: "#c0caf5",
    muted: "#7a86a8",
    accent: "#38bdf8",
    live: "#10b981",
    ansi: {
      30: "#414868",
      31: "#f7768e",
      32: "#9ece6a",
      33: "#e0af68",
      34: "#7aa2f7",
      35: "#bb9af7",
      36: "#7dcfff",
      37: "#c0caf5",
      90: "#565f89",
      91: "#ff899d",
      92: "#b9f27c",
      93: "#ffcf70",
      94: "#8db6ff",
      95: "#d2b5ff",
      96: "#a4e5ff",
      97: "#e2e8f0",
    },
  },
  catppuccin: {
    bg: "#1e1e2e",
    bar: "#181825",
    border: "#313244",
    text: "#cdd6f4",
    muted: "#9399b2",
    accent: "#89b4fa",
    live: "#a6e3a1",
    ansi: {
      30: "#45475a",
      31: "#f38ba8",
      32: "#a6e3a1",
      33: "#f9e2af",
      34: "#89b4fa",
      35: "#f5c2e7",
      36: "#94e2d5",
      37: "#cdd6f4",
      90: "#585b70",
      91: "#f38ba8",
      92: "#a6e3a1",
      93: "#f9e2af",
      94: "#89b4fa",
      95: "#f5c2e7",
      96: "#94e2d5",
      97: "#eff1f5",
    },
  },
  dracula: {
    bg: "#191a21",
    bar: "#21222c",
    border: "#44475a",
    text: "#f8f8f2",
    muted: "#8be9fd",
    accent: "#bd93f9",
    live: "#50fa7b",
    ansi: {
      30: "#44475a",
      31: "#ff5555",
      32: "#50fa7b",
      33: "#f1fa8c",
      34: "#bd93f9",
      35: "#ff79c6",
      36: "#8be9fd",
      37: "#f8f8f2",
      90: "#6272a4",
      91: "#ff6e6e",
      92: "#69ff94",
      93: "#ffffa5",
      94: "#d6acff",
      95: "#ff92df",
      96: "#a4ffff",
      97: "#ffffff",
    },
  },
};

interface Span {
  text: string;
  color: string | null;
  bold: boolean;
}

const ILLEGAL_XML_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

function escapeXml(value: string): string {
  return value
    .replace(ILLEGAL_XML_CHARS_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) =>
    Math.max(0, Math.min(255, Number.isFinite(n) ? Math.round(n) : 0))
      .toString(16)
      .padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function ansi256ToHex(index: number, palette: CardPalette): string {
  const n = Math.max(0, Math.min(255, Math.floor(Number.isFinite(index) ? index : 0)));
  if (n < 8) return palette.ansi[30 + n] ?? palette.text;
  if (n < 16) return palette.ansi[90 + (n - 8)] ?? palette.text;
  if (n < 232) {
    const idx = n - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    const r = levels[Math.floor(idx / 36)];
    const g = levels[Math.floor((idx % 36) / 6)];
    const b = levels[idx % 6];
    return rgbToHex(r, g, b);
  }
  const gray = 8 + (n - 232) * 10;
  return rgbToHex(gray, gray, gray);
}

function parseAnsiToLines(raw: string, palette: CardPalette): Span[][] {
  const lines: Span[][] = [[]];
  let currentColor: string | null = null;
  let bold = false;
  let lineIdx = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const line = lines[lineIdx];
    const prev = line[line.length - 1];
    if (prev && prev.color === currentColor && prev.bold === bold) {
      prev.text += chunk;
    } else {
      line.push({ text: chunk, color: currentColor, bold });
    }
  };

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    // Strip OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\)
    if (ch === "\x1b" && raw[i + 1] === "]") {
      let j = i + 2;
      while (j < raw.length) {
        if (raw[j] === "\x07") {
          j += 1;
          break;
        }
        if (raw[j] === "\x1b" && raw[j + 1] === "\\") {
          j += 2;
          break;
        }
        j += 1;
      }
      i = j;
      continue;
    }
    // Handle CSI sequences (SGR colors only)
    if (ch === "\x1b" && raw[i + 1] === "[") {
      let j = i + 2;
      while (j < raw.length && (raw.charCodeAt(j) < 0x40 || raw.charCodeAt(j) > 0x7e)) {
        j += 1;
      }
      const params = raw.slice(i + 2, j);
      const finalByte = raw[j];
      if (finalByte === "m") {
        const tokens = params ? params.split(";") : ["0"];
        for (let k = 0; k < tokens.length; k += 1) {
          const tok = tokens[k];
          if (tok.includes(":")) {
            const sub = tok.split(":").map((n) => Number(n || 0));
            if (sub[0] === 38 && sub[1] === 5 && sub.length >= 3) {
              currentColor = ansi256ToHex(sub[2], palette);
            } else if (sub[0] === 38 && sub[1] === 2 && sub.length >= 5) {
              const offset = sub.length >= 6 ? 3 : 2;
              currentColor = rgbToHex(sub[offset], sub[offset + 1], sub[offset + 2]);
            }
            continue;
          }
          const code = Number(tok || 0);
          if (code === 0) {
            currentColor = null;
            bold = false;
          } else if (code === 1) {
            bold = true;
          } else if (code === 22) {
            bold = false;
          } else if (code === 39) {
            currentColor = null;
          } else if (code === 38) {
            const mode = Number(tokens[k + 1] || 0);
            if (mode === 5 && k + 2 < tokens.length) {
              currentColor = ansi256ToHex(Number(tokens[k + 2] || 0), palette);
              k += 2;
            } else if (mode === 2 && k + 4 < tokens.length) {
              currentColor = rgbToHex(
                Number(tokens[k + 2] || 0),
                Number(tokens[k + 3] || 0),
                Number(tokens[k + 4] || 0),
              );
              k += 4;
            }
          } else if (code === 48) {
            const mode = Number(tokens[k + 1] || 0);
            if (mode === 5 && k + 2 < tokens.length) {
              k += 2;
            } else if (mode === 2 && k + 4 < tokens.length) {
              k += 4;
            }
          } else if (palette.ansi[code]) {
            currentColor = palette.ansi[code];
          }
        }
      }
      i = j + 1;
      continue;
    }
    // Strip non-CSI ESC sequences (DCS/APC/PM/SOS, charset designations, single-char escapes)
    if (ch === "\x1b") {
      const next = raw[i + 1];
      if (next === "P" || next === "_" || next === "^" || next === "X") {
        let j = i + 2;
        while (j < raw.length) {
          if (raw[j] === "\x1b" && raw[j + 1] === "\\") {
            j += 2;
            break;
          }
          j += 1;
        }
        i = j;
      } else if (
        next === "O" ||
        next === "N" ||
        next === "(" ||
        next === ")" ||
        next === "*" ||
        next === "+"
      ) {
        i += 3;
      } else {
        i += next === undefined ? 1 : 2;
      }
      continue;
    }
    if (ch === "\r") {
      if (raw[i + 1] === "\n") {
        lines.push([]);
        lineIdx += 1;
        i += 2;
      } else {
        // Carriage return resets current line
        lines[lineIdx] = [];
        i += 1;
      }
      continue;
    }
    if (ch === "\n") {
      lines.push([]);
      lineIdx += 1;
      i += 1;
      continue;
    }
    if (ch === "\b") {
      const line = lines[lineIdx];
      if (line.length > 0) {
        const last = line[line.length - 1];
        if (last.text.length > 1) last.text = last.text.slice(0, -1);
        else line.pop();
      }
      i += 1;
      continue;
    }
    // Collect plain printable run
    let end = i + 1;
    while (end < raw.length) {
      const c = raw[end];
      if (c === "\x1b" || c === "\r" || c === "\n" || c === "\b") break;
      end += 1;
    }
    pushText(raw.slice(i, end));
    i = end;
  }

  return lines;
}

function truncateLineSpans(line: Span[], maxChars: number): Span[] {
  const out: Span[] = [];
  let remaining = maxChars;
  for (const span of line) {
    if (remaining <= 0) break;
    if (span.text.length <= remaining) {
      out.push(span);
      remaining -= span.text.length;
    } else {
      out.push({
        ...span,
        text: `${span.text.slice(0, Math.max(0, remaining - 1))}…`,
      });
      remaining = 0;
    }
  }
  return out;
}

export function renderCastCardSvg(cast: ForkCastFile, options: CardOptions = {}): string {
  const themeName: CardThemeName =
    options.theme && PALETTES[options.theme] ? options.theme : "tokyo-night";
  const palette = PALETTES[themeName];
  const width =
    options.width !== undefined && Number.isFinite(options.width)
      ? Math.max(480, Math.floor(options.width))
      : 820;
  const maxLines =
    options.maxLines !== undefined && Number.isFinite(options.maxLines)
      ? Math.max(4, Math.floor(options.maxLines))
      : 14;
  const title = options.title ?? cast.meta.title;
  const ctaText = options.ctaText ?? "▶ Play & ⚡ Take Over";

  const lastEventTime = cast.events.length > 0 ? cast.events[cast.events.length - 1][0] : 0;
  const targetSec =
    options.timeSec === undefined || options.timeSec === "auto"
      ? (cast.checkpoints[1]?.timeSec ?? cast.checkpoints[0]?.timeSec ?? lastEventTime)
      : Math.max(0, options.timeSec);

  const rawOutput = cast.events
    .filter(([t, type]) => type === "o" && t <= targetSec)
    .map(([, , data]) => data)
    .join("");

  const allLines = parseAnsiToLines(rawOutput, palette);
  // Trim trailing empty lines, then take the last maxLines
  while (allLines.length > 1 && allLines[allLines.length - 1].every((s) => s.text.length === 0)) {
    allLines.pop();
  }
  const visible = allLines.slice(-maxLines);

  const headerHeight = 42;
  const padX = 20;
  const padY = 18;
  const lineHeight = 20;
  const footerHeight = 44;
  const height = headerHeight + padY * 2 + visible.length * lineHeight + footerHeight;
  const maxChars = Math.max(40, Math.floor((width - padX * 2) / 7.4));

  const cpCount = cast.checkpoints.length;
  const badgeText = `${cpCount} checkpoint${cpCount === 1 ? "" : "s"}`;
  const ctaWidth = Math.max(176, ctaText.length * 7.6 + 34);
  const ctaX = width - padX - ctaWidth;
  const ctaY = height - footerHeight + 7;

  const lineElements = visible
    .map((line, idx) => {
      const y = headerHeight + padY + 13 + idx * lineHeight;
      const truncated = truncateLineSpans(line, maxChars);
      const tspans = truncated
        .map((span) => {
          const attrs = [
            `fill="${span.color ?? palette.text}"`,
            span.bold ? 'font-weight="700"' : "",
          ]
            .filter(Boolean)
            .join(" ");
          return `<tspan ${attrs}>${escapeXml(span.text)}</tspan>`;
        })
        .join("");
      return `  <text x="${padX}" y="${y}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="12.5" xml:space="preserve">${tspans || " "}</text>`;
    })
    .join("\n");

  const challengeTag = cast.meta.challenge ? " · 🎯 Challenge" : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <defs>
    <linearGradient id="fc-cta-grad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${palette.accent}"/>
      <stop offset="100%" stop-color="${palette.live}"/>
    </linearGradient>
  </defs>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" fill="${palette.bg}" stroke="${palette.border}"/>
  <path d="M12.5 0.5h${width - 25}a12 12 0 0 1 12 12v${headerHeight - 12.5}H0.5V12.5a12 12 0 0 1 12-12z" fill="${palette.bar}"/>
  <line x1="0.5" y1="${headerHeight}" x2="${width - 0.5}" y2="${headerHeight}" stroke="${palette.border}"/>
  <circle cx="20" cy="21" r="5" fill="#ef4444"/>
  <circle cx="36" cy="21" r="5" fill="#eab308"/>
  <circle cx="52" cy="21" r="5" fill="#22c55e"/>
  <text x="72" y="25" fill="${palette.text}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="13" font-weight="600">${escapeXml(title)}</text>
  <rect x="${width - 118}" y="11" width="102" height="20" rx="10" fill="${palette.bg}" stroke="${palette.border}"/>
  <text x="${width - 67}" y="25" text-anchor="middle" fill="${palette.accent}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600">${escapeXml(badgeText)}</text>
${lineElements}
  <line x1="0.5" y1="${height - footerHeight}" x2="${width - 0.5}" y2="${height - footerHeight}" stroke="${palette.border}"/>
  <text x="${padX}" y="${height - 17}" fill="${palette.muted}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11.5">Interactive WASM Terminal Replay${escapeXml(challengeTag)}</text>
  <rect x="${ctaX}" y="${ctaY}" width="${ctaWidth}" height="28" rx="14" fill="url(#fc-cta-grad)"/>
  <text x="${ctaX + ctaWidth / 2}" y="${ctaY + 18}" text-anchor="middle" fill="#081018" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="700">${escapeXml(ctaText)}</text>
</svg>
`;
}

function escapeMarkdownAlt(text: string): string {
  return text.replace(/([\\[\]])/g, "\\$1").replace(/\r?\n/g, " ");
}

function escapeMarkdownUrl(url: string): string {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function renderReadmeMarkdown(
  svgPath: string,
  targetUrl: string,
  altText = "ForkCast interactive terminal demo",
): string {
  return `[![${escapeMarkdownAlt(altText)}](${escapeMarkdownUrl(svgPath)})](${escapeMarkdownUrl(targetUrl)})`;
}
