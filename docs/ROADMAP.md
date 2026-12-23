# ForkCast 后续开发建议与路线图

本文档基于当前仓库真实状态（Core / Player / Dedicated Worker / Branch Recording / IndexedDB 增量存储 / Extensions / CI & E2E）编写，客观区分**已验证能力**、**待收口问题**与**后续演进方向**，作为下一阶段的排期参考。

---

## 1. 当前状态客观评估

### 已落地并验证
- **协议与内核（`@forkcast/core`）**：`.fcast` v1 格式与 JSON Schema（Draft 2020-12）、路径安全与资源配额校验、`meta.challenge` 与 `meta.suggestions`、`meta.branch` 溯源、增量 `createTimelineGuard`、`asciicast` v2（含 `"m"` 章节标记）与 v3 导入、`BranchRecorder`、`BashkitWasmAdapter`（`@everruns/bashkit-wasm@0.25.0`、OSC 7 实时 `cwd` 同步、PTY `readFiles` / `verifyCommand`）及 `WorkerBashkitAdapter`（硬超时强杀重启 + 透明降级）。
- **播放器与嵌入包（`@forkcast/player`）**：五态状态机、`takeOverEpoch` 竞态守卫、PTY 输入 FIFO 串行队列、Alternate Screen 退出清理、`@xterm/addon-fit` 响应式（仅 Live 态）、文件抽屉防竞态、防剧透 Challenge Hint 折叠、时间轴拖拽 Scrubbing 与 ARIA 滑块属性；独立产物 `forkcast-player.js`（约 96 kB gzip）与 `bashkit-worker.js` 共享懒加载 `.wasm`。
- **Studio 与本地存储（`@forkcast/studio`）**：Showcase、Live Recorder（Command Checkpoints + Full PTY 双模式）、Script-to-Cast（多文件 + Challenge + Suggestions）、Export Panel（转义安全）、分支录像面板、LCS 有界行级 Diff、以及 IndexedDB `drafts / origins / segments` 增量存储（乐观锁 `revision` + `localStorage` 旧草稿迁移）。
- **扩展与工程基建**：`extensions/` 下已落地 `readme-card`、`plugin-mock-http`、`vitepress-plugin`、`github-action`；已配置 `.gitattributes`、Biome（覆盖 `packages apps extensions tests`）、Playwright E2E、`.github/workflows/ci.yml` 与 `deploy-pages.yml`；CLI 已具备防覆盖输入文件的 inode 校验（`packages/core/bin/output.mjs`）。

### 当前验证边界（尚未完全覆盖）
- 浏览器 E2E 目前仅在 Windows 本机无头 Edge 上跑通同源本地预览，**尚未在远端 Linux CI、Firefox/Safari 或真实静态托管平台上复测**。
- **尚未验证子路径部署（如 `/forkcast/`）和真实跨源 CDN 嵌入**下的 Worker / WASM 相对路径解析与同源限制降级。
- `DraftStore` 在 512 步实录基准中大幅降低了单步保存与列表加载耗时，但完整读取单条长录像耗时由 13.9 ms 增至 39.2 ms（见[长录像存储实测](./长录像存储实测.md)）。
- 符号链接别名防覆盖用例目前仅在非 Windows 平台启用；受限环境（如无硬链接权限的沙盒/文件系统）下会跳过硬链接子断言，保留同路径与 `./相对路径` 断言。

---

## 2. P0：发布前收口事项

1. **按模块拆分提交当前工作区变更**：
   将本阶段累积的规范文档/Schema、Core（Worker / OSC 7 / Branch / CLI 防护）、Player & Studio（文件抽屉 / Challenge / 增量存储 / 分支面板）、Biome / CI / E2E 拆分为清晰的 Conventional Commits，避免单次大提交难以回溯。
2. **真实子路径与跨源嵌入 Playwright E2E**：
   - 增加 `/forkcast/` 子路径预览测试，确认 Studio 和独立 Embed 包都能正确加载 Worker 与 `.wasm`；
   - 增加双端口跨源页面 E2E，验证博客从外部域名加载 `embed/forkcast-player.js` 时 Shadow DOM 隔离、`.wasm` 懒加载和 Worker 跨源降级均符合预期。
3. **Worker 降级主线程时的可读状态提示**：
   当 `WorkerBashkitAdapter` 因跨源限制或浏览器禁用 Worker 而回退主线程执行时，在 Live 状态栏或提示条中给出温和说明，避免用户误以为仍受硬超时强杀保护。

---

## 3. P1：分支录像与创作体验深化

1. **父录像稳定标识（`meta.id` / `branch.parentId`）**：
   目前 [branch-panel.ts](../apps/studio/src/views/branch-panel.ts) 按 `(meta.title, meta.createdAt)` 查找父录像，本地重命名父分支后子分支的 **Parent frame** 会找不到目标。建议在 `.fcast` v1.x 中增加可选的稳定标识字段 `meta.id` 与 `meta.branch.parentId`，实现改名后仍可准确溯源多代分支（保持旧格式向后兼容）。
2. **长录像完整读取性能剖析与优化**：
   先拆分测量 IndexedDB 批量读取片段、`JSON.parse` 与 `validateCast` 三段各自耗时，再根据实测瓶颈决定：
   - 对超过一定段数的旧片段执行后台合并（compaction）；或
   - 将片段组装与校验移入 Worker 避免阻塞主线程。
3. **分支库容量管理与敏感信息检查**：
   - 为每条本地分支显示估算字节占用，提供一键清理旧练习与全量备份导出入口；
   - 在 `Download .fcast` 之前提供可选的敏感信息扫描提示（如 Token、私钥头、环境变量值），供作者分享前逐项确认。
4. **文件抽屉增强**：
   支持查看任意检查点前后的**行级 Diff**，并在 Live 模式下支持轻量编辑或拖入本地文本文件到 `/workspace`，缩短教程制作与读者调试路径。
5. **`DraftStore` 可变元数据约束演进**：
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
