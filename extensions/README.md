# ForkCast Mountable Extensions (`extensions/`)

All optional ecosystem integrations live in standalone subdirectories here so `packages/core` and `packages/player` stay lightweight and focused.

| Extension                                         | Package                     | Purpose                                                                                                                                    |
| :------------------------------------------------ | :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| [readme-card/](./readme-card/README.md)           | `@forkcast/ext-readme-card` | Generate ANSI-colored SVG terminal preview cards for GitHub READMEs (with `▶ Play & ⚡ Take Over` CTA).                                    |
| [plugin-mock-http/](./plugin-mock-http/README.md) | `@forkcast/ext-mock-http`   | Mountable offline `curl` plugin for interactive REST API / SDK tutorials (`GET`/`POST`, `:params`, dynamic `/workspace/mock-routes.json`). |
| [vitepress-plugin/](./vitepress-plugin/README.md) | `@forkcast/ext-vitepress`   | Zero-dependency `markdown-it` / VitePress fence plugin transforming ` ```forkcast ` blocks into `<fork-cast>`.                             |
| [github-action/](./github-action/README.md)       | —                           | Composite GitHub Action for CI Docs-as-Tests (`validate` / `build --check`).                                                               |
| [submission-grader/](./submission-grader/README.md) | `@forkcast/ext-grader` | Tamper-proof homework/interview `.fcast` branch grader CLI (`forkcast-grade`) with Markdown/JSON reports. |

## Run Extension Builds & Tests

```bash
npm run build:extensions
npm run test:extensions
```
