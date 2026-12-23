# `@forkcast/ext-vitepress`

Zero-dependency `markdown-it` / **VitePress** fence plugin that turns ```` ```forkcast ```` code blocks directly into embeddable `<fork-cast>` players.

## Usage in VitePress (`.vitepress/config.ts`)

```ts
import { defineConfig } from "vitepress";
import { forkcastMarkdownPlugin } from "@forkcast/ext-vitepress";

export default defineConfig({
  markdown: {
    config(md) {
      forkcastMarkdownPlugin(md, {
        scriptUrl: "/forkcast/embed/forkcast-player.js",
        defaultTheme: "tokyo-night",
      });
    },
  },
});
```

## Markdown Example

````markdown
```forkcast src="./demos/jq-triage.fcast.json" theme="tokyo-night" poster="auto"
```
````
