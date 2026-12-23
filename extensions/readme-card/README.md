# `@forkcast/ext-readme-card`

Generate crisp, ANSI-colored SVG terminal preview cards for **GitHub READMEs** (where `<script>` tags are stripped), complete with a `▶ Play & ⚡ Take Over` CTA pill linking straight to your hosted ForkCast page.

## CLI Usage

```bash
node extensions/readme-card/bin/forkcast-card.mjs \
  apps/studio/public/demos/jq-triage.fcast.json \
  -o docs/assets/jq-triage-preview.svg \
  --theme tokyo-night \
  --url "https://your-site.github.io/forkcast/?demo=jq-triage" \
  --markdown
```

## Programmatic Usage

```ts
import { renderCastCardSvg, renderReadmeMarkdown } from "@forkcast/ext-readme-card";

const svg = renderCastCardSvg(cast, { theme: "tokyo-night", maxLines: 14 });
const md = renderReadmeMarkdown("./preview.svg", "https://your-site.github.io/forkcast/");
```
