import { describe, expect, it, vi } from "vitest";
import {
  forkcastMarkdownPlugin,
  type MarkdownItLike,
  parseForkCastFenceInfo,
  renderForkCastHtml,
} from "../src/index.js";

describe("parseForkCastFenceInfo", () => {
  it("parses src, theme, poster, start-at, and boolean flags", () => {
    expect(
      parseForkCastFenceInfo(
        'forkcast src="./a.fcast.json" theme="dracula" poster="none" start-at=4.5 auto-takeover autoplay',
      ),
    ).toEqual({
      src: "./a.fcast.json",
      theme: "dracula",
      poster: "none",
      startAt: "4.5",
      autoTakeOver: true,
      autoplay: true,
    });
  });
});

describe("renderForkCastHtml", () => {
  it("renders external src and escapes attributes", () => {
    const html = renderForkCastHtml('forkcast src="./a.fcast.json?x=1&y=2"', "", {
      scriptUrl: "https://cdn.example.com/forkcast-player.js",
      defaultTheme: "tokyo-night",
    });
    expect(html).toContain(
      '<script type="module" src="https://cdn.example.com/forkcast-player.js"></script>',
    );
    expect(html).toContain('src="./a.fcast.json?x=1&amp;y=2"');
    expect(html).toContain('theme="tokyo-night"');
  });

  it("renders inline JSON safely with v-pre and escapes HTML/script characters", () => {
    const html = renderForkCastHtml("forkcast", '{"note":"</script><b>{{x}}</b>&"}');
    expect(html).toContain("v-pre");
    expect(html).not.toContain('<script type="application/json">');
    expect(html).toContain(
      '<div hidden data-forkcast-json>{"note":"\\u003c/script\\u003e\\u003cb\\u003e{{x}}\\u003c/b\\u003e\\u0026"}</div>',
    );
  });

  it("emits allow-export-submission, prefetch, and <noscript> SEO summary for inline casts", () => {
    const castJson = JSON.stringify({
      meta: { title: "Log <Triage>" },
      checkpoints: [{ command: "grep ERROR app.log" }, { command: "wc -l" }],
    });
    const html = renderForkCastHtml(
      'forkcast prefetch="viewport" allow-export-submission',
      castJson,
    );
    expect(html).toContain('prefetch="viewport"');
    expect(html).toContain('allow-export-submission="true"');
    expect(html).toContain("<noscript>");
    expect(html).toContain("<strong>Log &lt;Triage&gt;</strong>");
    expect(html).toContain("$ grep ERROR app.log");
    expect(html).toContain("$ wc -l");
  });
});

describe("forkcastMarkdownPlugin", () => {
  it("transforms forkcast fences and delegates other fences untouched", () => {
    const prevFence = vi.fn(() => "<pre>js</pre>");
    const md: MarkdownItLike = { renderer: { rules: { fence: prevFence } } };
    forkcastMarkdownPlugin(md);

    const outFc = md.renderer.rules.fence!(
      [{ info: 'forkcast src="./demo.fcast.json"', content: "" }],
      0,
      {},
      {},
      {},
    );
    expect(outFc).toContain("<fork-cast ");
    expect(prevFence).not.toHaveBeenCalled();

    const outJs = md.renderer.rules.fence!(
      [{ info: "ts", content: "const x = 1;" }],
      0,
      {},
      {},
      {},
    );
    expect(outJs).toBe("<pre>js</pre>");
    expect(prevFence).toHaveBeenCalledTimes(1);
  });
});
