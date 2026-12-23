# ForkCast 后续开发建议与路线图

本文档基于当前仓库真实状态（Core / Player / Dedicated Worker / Branch Recording / IndexedDB 增量存储 / Extensions / CI & E2E）编写，客观区分**已验证能力**、**待收口问题**与**后续演进方向**，作为下一阶段的排期参考。

---

## 1. 当前状态客观评估

### 已落地并验证
- **协议与内核（`@forkcast/core`）**：`.fcast` v1 格式与 JSON Schema（Draft 2020-12）、路径安全与资源配额校验、`meta.challenge` 与 `meta.suggestions`、`meta.branch` 溯源、增量 `createTimelineGuard`、`asciicast` v2（含 `"m"` 章节标记）与 v3 导入、`BranchRecorder`、`BashkitWasmAdapter`（`@everruns/bashkit-wasm@0.25.0`、OSC 7 实时 `cwd` 同步、PTY `readFiles` / `verifyCommand`）及 `WorkerBashkitAdapter`（硬超时强杀重启 + 透明降级）。
- **播放器与嵌入包（`@forkcast/player`）**：五态状态机、`takeOverEpoch` 竞态守卫、PTY 输入 FIFO 串行队列、Alternate Screen 退出清理、`@xterm/addon-fit` 响应式（仅 Live 态）、文件抽屉防竞态、防剧透 Challenge Hint 折叠、时间轴拖拽 Scrubbing 与 ARIA 滑块属性；独立产物 `forkcast-player.js`（约 96 kB gzip）与 `bashkit-worker.js` 共享懒加载 `.wasm`。
- **Studio 与本地存储（`@forkcast/studio`）**：Showcase、Live Recorder（Command Checkpoints + Full PTY 双模式）、Script-to-Cast（多文件 + Challenge + Suggestions）、Export Panel（转义安全）、分支录像面板、LCS 有界行级 Diff、以及 IndexedDB `drafts / origins / segments` 增量存储（乐观锁 `revision` + `localStorage` 旧草稿迁移）。
- **扩展与工程基建**：`extensions/` 下已落地 `readme-card`、`plugin-mock-http`、`vitepress-plugin`、`github-action`；已配置 `.gitattributes`、Biome（覆盖 `packages apps extensions tests`）、Playwright E2E、`.github/workflows/ci.yml` 与 `deploy-pages.yml`；CLI 已具备防覆盖输入文件的 inode 校验（`packages/core/bin/output.mjs`）。

- **应用层加固与闭环（已完成）**：跨域 CDN Worker `Blob` 引导、WASM 流式下载进度（含自定义 `wasm-src`）、缺失常见命令友好提示（不改退出码）、CSP / `file://` / CORS 错误诊断、同页多实例共享默认 Worker、选区感知 `Ctrl+C`/`Cmd+C` 与 `Ctrl+Shift+C/V` 复制粘贴、一键复制/回填当前步骤命令（`↩ Recall cmd`）、独立嵌入 `sessionStorage` 会话恢复、多检查点 Challenge 清单（`meta.challenge.checks`）、标准 DOM 生命周期事件（`forkcast:play` / `pause` / `takeover-*` / `challenge-result`）、窄屏字号自适应、按需 `allow-export-submission` 导出提交包（懒加载 `submission-capture` chunk）、Studio PTY 回车自动检查点、文件/文件夹拖拽上传、`Open .fcast` 二次编辑、Export 面板一键脱敏与 `localhost`/`file://` 警告、`?src=` 外部 HTTPS/HTTP 录像加载、CLI `--workspace`/`--redact`/`--fail-on-secrets`、GitHub Action `fail-on-secrets` 输入，以及 VitePress 插件 `<noscript>` SEO 摘要。

### 当前验证边界（尚未完全覆盖）
- 浏览器 E2E 目前仅在 Windows 本机无头 Edge 上跑通（含 `/forkcast/` 子路径、双端口跨源 Blob Worker、严格 CSP 降级与 `?src=` 外链加载），**尚未在远端 Linux CI、Firefox/Safari 或真实静态托管平台上复测**。
- `DraftStore` 在 512 步实录基准中大幅降低了单步保存与列表加载耗时，但完整读取单条长录像耗时由 13.9 ms 增至 39.2 ms（见[长录像存储实测](./长录像存储实测.md)）。
- 符号链接别名防覆盖用例目前仅在非 Windows 平台启用；受限环境（如无硬链接权限的沙盒/文件系统）下会跳过硬链接子断言，保留同路径与 `./相对路径` 断言。

---

## 2. P0：发布前收口事项

1. **按模块拆分提交当前工作区变更**：
   将本阶段累积的规范文档/Schema、Core（Worker / OSC 7 / Branch / CLI 防护）、Player & Studio（文件抽屉 / Challenge / 增量存储 / 分支面板）、Biome / CI / E2E 拆分为清晰的 Conventional Commits，避免单次大提交难以回溯。
2. ~~**真实子路径、跨源嵌入与严格 CSP Playwright E2E**~~（已完成：`tests/e2e/embed.spec.ts` 覆盖 `/forkcast/` 子路径、双端口跨源 Blob Worker 引导与生命周期事件、无 `wasm-unsafe-eval` 严格 CSP 降级，以及 Studio `?src=` 外部录像加载）。
3. ~~**Worker 降级主线程时的可读状态提示**~~（已完成：`SandboxAdapter.isUsingFallback()` + Live 状态栏提示 `main-thread fallback`）。

---

## 3. P1：分支录像与创作体验深化

1. ~~**父录像稳定标识（`meta.id` / `branch.parentId`）**~~（已完成：`BranchRecorder` 自动分配 `meta.id` 并传递 `parentId`，Studio 优先按 ID 查找父录像并兼容标题+时间回退）。
2. **长录像完整读取性能剖析与优化**：
   先拆分测量 IndexedDB 批量读取片段、`JSON.parse` 与 `validateCast` 三段各自耗时，再根据实测瓶颈决定：
   - 对超过一定段数的旧片段执行后台合并（compaction）；或
   - 将片段组装与校验移入 Worker 避免阻塞主线程。
3. **分支库容量管理与敏感信息检查**（敏感信息扫描已完成：`scanCastForSecrets()` 已接入 Studio 导出与分享链接前确认）：
   - 为每条本地分支显示估算字节占用，提供一键清理旧练习与全量备份导出入口。
4. **文件抽屉增强**（行级 Diff 已完成：`<fork-cast>` 内置有界 LCS **Diff / Raw** 切换）：
   后续可在 Live 模式下支持轻量编辑或拖入本地文本文件到 `/workspace`。
5. **URL-Hash 零后端分享**（已完成：`encodeCastToHash()` / `decodeCastFromHash()` 支持 `#cast=z1.…` 压缩分享链接，内置解压大小上限防护；Studio 已接入 **Share link** 按钮）。
6. **可选视口预取（`prefetch="viewport"`）**（已完成：默认保持零首屏 `.wasm` 请求，开启后在进入视口且浏览器空闲时静默预热）。
7. **`DraftStore` 可变元数据约束演进**：
   目前 `DraftStore.load()` 仅从 `Header` 覆写 `meta.title`（其余字段取自 `origins`）。如果后续支持在分支上编辑 `challenge` 或 `suggestions`，需同步扩展 `Header` 结构与 `save()`/`load()` 覆写逻辑。

---

## 4. P2：生态与运行时拓展

1. **基于 `customBuiltins` 的离线插件矩阵**：
   延续 `extensions/plugin-mock-http` 的设计模式，利用 `@everruns/bashkit-wasm` 原生 `customBuiltins` 按需挂载可选插件，例如：
   - `sqlite3`（基于 `sql.js`）支撑《SQLite 慢查询调优》互动 Demo；
   - `git`（基于 `isomorphic-git`）支撑《Git Rebase 现场拆弹》互动 Demo。
   所有插件保持在 `extensions/` 中独立按需加载，不污染核心包体积。
2. **npm 自动化发包与 CDN 嵌入指南**：
   引入 Changesets 与 Provenance 自动发布 `@forkcast/core`、`@forkcast/player`、`forkcast` CLI，并在文档中补充基于 jsDelivr / unpkg 的零托管 `<script>` 嵌入示例。
3. **文档站插件进阶**：
   拓展 `extensions/vitepress-plugin`，支持在构建期将声明式代码块编译为 `.fcast.json`；评估提供 Docusaurus / Astro / Remark 适配包。
4. **本地目录录制 CLI（`forkcast rec`）与远期重型引擎**：
   - 补齐 `forkcast rec` 以监听受控本地目录变化并生成 `.fcast.json`，降低习惯 `asciinema rec` 用户的迁移成本；
   - 远期探索在 `SandboxAdapter` 后接入 `V86Adapter`（完整 Alpine Linux 虚拟机），服务需要原生二进制的场景。

---

## 5. 架构护栏（长期约束）

无论迭代哪一项能力，均应保持以下底线：
- **零 `COOP` / `COEP` 门槛**：不强依赖 `SharedArrayBuffer`，保证静态站点与普通 `<iframe>` 开箱即嵌。
- **首屏零 `.wasm` 请求**：被动回放与 Poster 首帧不触发 WASM 下载，`forkcast-player.js` 保持 `< 120 KB gzip`。
- **核心保持轻量**：可选能力（卡片生成、Mock HTTP、文档站插件、未来 `sqlite3`/`git`）统一留在 `extensions/` 独立打包演进。
- **`.fcast` v1 向后兼容**：新增元数据或行为提示字段一律设为可选，旧播放器忽略后仍能正常回放与接管。
