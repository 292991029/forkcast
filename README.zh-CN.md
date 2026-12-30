# ForkCast 使用说明书

[English](./README.md) · 简体中文 · [在线体验 Studio](https://292991029.github.io/forkcast/) · [分支录像指南](./docs/分支录像.md) · [后续开发建议](./docs/ROADMAP.md) · [修复与建议](./修复与建议.md)

> **像 `asciinema` 一样轻量嵌入静态博客和开源文档，但读者可以在任意一帧暂停并「接管终端」，原地进入一个装好当下文件、目录与环境变量的浏览器端 WebAssembly Bash 沙盒。**
>
> 零后端 · 免 `COOP/COEP` 响应头 · 首屏零 WASM 下载 · 原生 PTY（连全屏 `vi` / `less` 都能跑）

---

## 1. 本地启动与分支练习

```powershell
cd "forkcast"
npm install   # 首次运行
npm run build # 首次运行时先生成 core、player 的入口及类型声明
npm run dev
```

打开终端输出的地址即可进入 **ForkCast Studio**。

### 从任意一帧录一条自己的分支

**直接试播**　打开 **Showcase → Open .fcast**，选择仓库中的 [rate-limited.fcast](./docs/assets/rate-limited.fcast)。它从 API Log Triage 的第 3.75 秒分叉。播放后，选 **Jump to step… → Step 1** 并点击 **Take Over**，运行 `cat rate-limited.txt` 即可查看这一步提取出的路径。

1. 在 **Showcase** 选择 API Log Triage，暂停在想尝试的位置，点击 **Take Over**。也可以通过 **Open .fcast** 打开以前导出的 `.fcast` 或 `.fcast.json` 录像。
2. 在接管终端里逐行执行下面两条命令。每次回车后，Studio 会保存这段真实的终端输出与工作区检查点。

   ```bash
   jq -r 'select(.status == 429) | .path' api.jsonl > rate-limited.txt
   cat rate-limited.txt
   ```

3. 点击 **File changes** 看新增的 `/api/v1/query`，点击 **Check Solution** 验证练习。顶部可改分支名称，**Download .fcast** 导出一份独立录像。用 **My branches → Replay** 回放，在任何检查点再次接管即可创建下一条分支。
4. 刷新后用 **Resume latest** 从最近一次已保存的工作区继续。**Parent frame** 可返回仍在本机的父录像分叉位置。即使父录像缺失，分支也能播放和接管。

**保存范围**　Showcase 默认把练习草稿留在当前浏览器的同一站点。取消 **Autosave on this device** 可改为手动保存。终端回显、文件和起始环境可能包含敏感信息，导出前请检查。保存的是已写入的文件与目录，恢复时会启动新的 Bash 会话。请在离开 `vi` 前先保存文件。独立嵌入版默认不记录读者操作。[查看录制边界和恢复方法](./docs/分支录像.md)

### 长时间练习与旧草稿

Studio 在 IndexedDB 中按步追加终端输出和文件变化。**Saving on this device…** 表示还在写入，看到 **Saved on this device** 再刷新。**My branches** 先列出摘要，点击 **Replay** 或 **Continue** 才会读取对应录像。若提示配额不足，先点 **Download .fcast** 备份，再清理旧练习或重试 **Save locally**。

开启自动保存时，旧版 `localStorage` 草稿会在同站点迁移。只有新副本写入成功才会移除对应的旧记录。关闭自动保存会暂停迁移和后续自动写入，已提交的草稿仍可打开。构建后运行 `npm run bench:drafts` 可复测 [512 步实录的保存、占用和刷新时间](./docs/长录像存储实测.md)。

### ① Showcase（演示厅）
内置 3 个由真实 `@everruns/bashkit-wasm` 预生成的招牌演示：`jq` 日志排障、`sed/awk` 脏 CSV 清洗、Bash 脚本 Debug。

- **首屏直出预览帧**：打开页面不下载 WASM，直接展示静态预览帧。
- **播放快捷键**（非接管态）：
  - `Space`：播放 / 暂停
  - `←` / `→`：快退 / 快进 3 秒
  - `T`：一键进入实时接管模式
- **接管终端（`⚡ Take Over`）**：
  - 鼠标悬停按钮时会静默预取 WASM，点击后将当下时间点对应的 `/workspace` 文件、目录与环境变量恢复到浏览器内 **原生 WASM PTY**。
  - 支持 `jq`、`awk`、`sed`、`grep`、`find`、`sort`、`uniq` 等 150+ POSIX 命令，也支持直接运行全屏 **`vi /workspace/scan.sh`**、**`less`** 等程序。
  - 接管中随时点击 **`↺ Reset Frame`** 还原到分叉那一帧；输入 `exit` 或点击 **`← Return to Cast`** 回到原录像。
- **底部推荐命令按钮**：点击即可自动接管并直接把命令填入执行。
- **右上角 `📁 Files (N)`**：展开文件透视抽屉，回放时用 `+` / `~` / `-` 标出当前步骤增/改/删的文件，接管时实时读取 `/workspace` 内容。
- **顶部 `🎯` 随堂挑战横条**：点击 **`✓ Check Solution`** 在隔离临时实例里校验你的改动，绝不打乱正在操作的终端或 `vi` 画面。
- **控制栏 `🔗` 分享按钮**：复制包含当前时间点与接管状态的直达链接（如 `?demo=script-debug&t=9.5&takeover=1`）。

### ② Live Recorder（实时录制、导入 `.cast` 与打开已有 `.fcast`）
1. 在左侧上传文件 / 文件夹（支持直接拖拽本地文件到面板，单文件上限 1 MiB）或编辑初始 `/workspace` 文件与标题。
2. 点击 **`● Start Recording`**，在终端里敲完演示命令（Command 与 Full PTY 双模式都会在回车 / `Ctrl+C`/`D` / 退出全屏时自动记录检查点）。
3. 点击 **`■ Stop & Preview`**，立刻试播、试接管，并在下方 Export 面板下载 `.fcast.json` / `.html` 或复制嵌入代码。
4. 已有 `asciinema` v2 录像？点 **`↑ Import .cast`** 挂载初始 `/workspace` 并升级为可接管版。想修改已有 `.fcast` 的标题、解说词、`challenge` 或脱敏密钥？点 **`↑ Open .fcast`** 直接编辑并重新导出。

### ③ Script-to-Cast（声明式脚本生成）
填写初始文件和有序命令步骤，点击 **`⚙ Generate Cast`**，由沙盒自动跑出零错别字的 `.fcast.json`，直接预览与导出。

---

## 2. 嵌入自己的博客 / 文档

### 方式一：外链 `.fcast.json`（推荐）

```html
<script type="module" src="https://你的域名/forkcast/embed/forkcast-player.js"></script>
<fork-cast src="./demos/jq-triage.fcast.json" theme="tokyo-night"></fork-cast>
```

### 方式二：单文件内联 JSON（复制即用）

```html
<script type="module" src="https://你的域名/forkcast/embed/forkcast-player.js"></script>
<fork-cast theme="tokyo-night">
  <script type="application/json">{ "version": 1, ... }</script>
</fork-cast>
```

> Studio 下方的 **Export & Embed** 面板支持切换两种代码、检测并一键脱敏密钥（**Auto-Redact Secrets**）、提示 `localhost` / `file://` 导出地址风险，以及二次编辑元数据与每步 `caption`。首屏核心包 `forkcast-player.js` + `core-runtime` 合计约 **98.5 KB gzip**（`< 100 KB gzip`）；初始回放不下载 WASM，仅在开启 `allow-export-submission` 或接管时按需加载对应模块，且每个 `<fork-cast>` 实例持有独立的默认 Worker 适配器（卸载时自动销毁，避免超时重启影响同页其他实例）。

### `<fork-cast>` 属性与事件速查

| 属性 | 可选值 | 默认 | 说明 |
| :--- | :--- | :--- | :--- |
| `src` | URL | — | 外部 `.fcast.json` 文件地址 |
| `theme` | `tokyo-night` / `catppuccin` / `dracula` | `tokyo-night` | 终端与控制栏配色 |
| `poster` | `auto` / `none` / 数字秒数 | `auto` | 首屏静止预览帧时间点 |
| `autoplay` | `"true"` / `"false"` | `"false"` | 加载后自动播放 |
| `start-at` | 数字秒数 | — | 直接跳到指定秒数 |
| `auto-takeover` | `"true"` / `"false"` | `"false"` | 加载后直接进入接管模式 |
| `prefetch` | `"viewport"` | — | 进入视口空闲时静默预热 WASM |
| `allow-export-submission` | `"true"` / `"false"` | `"false"` | 启用轻量分支录制与 **`↓ Export Submission`** 按钮，导出可直接交给 `forkcast-grade` 的提交包 |
| `persist-session` | `"true"` / `"false"` | `"true"` | 默认将独立嵌入版的实时会话快照暂存在 `sessionStorage`；传入 `"false"`、开启 `allow-export-submission` 或 Studio 分支捕获时自动禁用 |

- **Studio URL 直达参数**：`?demo=<id>&t=<秒数>&takeover=1`
- **自定义事件**：
  - 点击 `🔗` 时派发可取消的 `forkcast-share`（`detail: { timeSec, takeover }`），宿主站点可 `preventDefault()` 自定义分享链接格式。
  - 点击 `↓ Export Submission` 时派发可取消的 `forkcast-submission`（`detail: { cast }`），宿主平台可拦截上传到后端或保留默认本地下载。

---

## 3. 给录像加「随堂挑战题」（可选）

在 `.fcast.json` 的 `meta`（或 `ScriptSpec`）里加上可选的 `challenge` 字段，播放器会自动显示 **`✓ Check Solution`** 校验条：

```json
"challenge": {
  "goal": "修复 /workspace/scan.sh，使其正确统计 auth.log 的 2 条 ERROR",
  "verify": "bash /workspace/scan.sh | grep -q 'auth.log: 2 errors'",
  "hint": "把 TARGET_DIR 指向 /workspace/logs 并过滤 ERROR"
}
```

不写该字段时，挑战横条完全隐藏。

---

## 4. 命令行工具（CI 文档防过时）

在项目内可直接用 `node packages/core/bin/forkcast.mjs`（发布到 npm 后即为 `npx forkcast`）：

```powershell
# 1. 根据脚本 JSON 生成录像，在 --check 模式下校验退出码，并可选自动脱敏/拦截敏感信息
node packages/core/bin/forkcast.mjs build spec.json -o demo.fcast.json --check --redact --fail-on-secrets

# 2. 校验 .fcast.json 格式是否合法（并扫描潜在密钥）
node packages/core/bin/forkcast.mjs validate demo.fcast.json --fail-on-secrets

# 3. 将存量 asciinema v2 .cast 转为 .fcast.json（支持 --redact 自动打码）
node packages/core/bin/forkcast.mjs import-cast session.cast -o demo.fcast.json --title "My Demo" --redact
```

在 `spec.json` 的某个 step 中可加 `"expectExitCode": 1` 来放行预期会报错的演示步骤（例如复现 Bug）。

---

## 5. 目录结构与常用命令

```text
packages/core    # .fcast v1 校验、FS/空目录 Diff、时钟、BashkitWasmAdapter (含 PTY)、录制器、asciinema 导入与 CLI
packages/player  # LineEditor、PlayerController、<fork-cast> Web Component、独立懒加载 embed 包
apps/studio      # Showcase 演示厅 + Live Recorder + Script-to-Cast + Export 静态站点
docs/spec        # 架构与协议规范文档
schemas/         # fcast.v1.schema.json
```

```powershell
npm run build                               # 构建 core、player（含 embed 包）与 studio
npm run test                                # 运行 core + player 单元测试
npm run typecheck                           # 检查 core、player、Studio 及测试代码
npm run typecheck:tests                     # 单独检查 Playwright 配置、端到端用例和浏览器基准 TS
npm run build:demos --workspace=@forkcast/studio   # 用真实 WASM 重新生成 3 个内置 Demo
```

### 部署到 GitHub Pages / 任意静态托管
执行 `npm run build` 后，直接把 **`apps/studio/dist/`** 整个目录上传到 GitHub Pages / Cloudflare Pages / Vercel 即可：
- 无需配置任何 `COOP`/`COEP` 响应头
- `dist/embed/forkcast-player.js` 及懒加载 `.wasm` 使用纯相对路径，挂在任意子路径（如 `/forkcast/`）下都能正常加载。

---

## 可挂载扩展（`extensions/`）

所有延伸能力均独立挂载在 [`extensions/`](./extensions/README.md) 子目录下，不影响核心播放器体积与实现：

- [`extensions/readme-card`](./extensions/readme-card/README.md) — 生成带 `▶ Play & ⚡ Take Over` 按钮的 GitHub README SVG 预览卡（`forkcast-card`）。
- [`extensions/plugin-mock-http`](./extensions/plugin-mock-http/README.md) — 可挂载的离线 `curl` 模拟插件，支持构建可交互 API / SDK 教程。
- [`extensions/vitepress-plugin`](./extensions/vitepress-plugin/README.md) — 零依赖 VitePress / `markdown-it` 插件，直接把 ```` ```forkcast ```` 代码块渲染为 `<fork-cast>`。
- [`extensions/github-action`](./extensions/github-action/README.md) — CI「文档即测试」Composite GitHub Action。
- [`extensions/submission-grader`](./extensions/submission-grader/README.md) — 防篡改的作业/面试 `.fcast` 分支批改与复盘 CLI（`forkcast-grade`）。

## 6. 开源协议

MIT
