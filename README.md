# Antigravity Codex Bridge

> **Architect (Antigravity) + Implementer (OpenAI Codex)** 双 Agent 协作插件（MCP App）

通过本地 `codex app-server`（`ws://127.0.0.1:4500`）将 **Antigravity** 与 **OpenAI Codex** 打通：在 Antigravity 中完成需求调研与架构设计，在右侧边栏交互式选择工作区、对话线程、模型、推理强度和快速模式并一键派发给 Codex 执行，同时支持实时过程追踪、面板内审批与自动验收。

---

## 核心特性

- **侧边栏交互式控制台（MCP App）**：仅在 Antigravity 右侧边栏显示（不占用聊天流），适配明暗主题。
- **按对话独立持久化**：每个 Antigravity 对话独立保存工作区、续接线程、模型、推理强度、Fast Mode、沙箱/审批策略与方案草稿，切换对话再切回自动还原。
- **智能续接默认对话**：当前对话派发过任务后，再次打开默认续接该 Codex 线程，避免误开新线程。
- **实时处理过程视图**：
  - Codex 回复、执行计划与思考摘要支持安全 **Markdown 渲染**
  - 连续已执行指令自动折叠为摘要组，正在执行的指令与实时日志完整展开
  - 支持直接查看文件 Diff、查看任意历史线程、底部直接追加指令
- **面板内直接审批**：支持捕获 `on-request` 审批请求，直接在侧边栏点击「允许一次 / 本会话全部允许 / 拒绝」。
- **自动验收 + 切回自动补检**：开启「完成后自动通知验收」后，Codex 执行完成即自动回传给 Antigravity 审 `git diff` 与跑测试；中途切走对话后再切回也会自动补检（原子防重）。
- **零依赖秒开**：预构建单文件 MCP Server 与单文件 UI，优先直接复用 **Codex Desktop App 自带的 `codex`**（不依赖 VS Code 扩展，未装桌面端时自动兜底全局 CLI），支持 `useStateDbOnly` 快速读取与模型缓存。
- **可选同步围观**：随时在终端运行 `codex --remote ws://127.0.0.1:4500` 同步接入同一实时会话。

---

## 环境前提

1. 已安装 **Antigravity**
2. 已安装 **Node.js 22+**（使用内置 `WebSocket`，无需额外依赖）
3. 本机已安装并登录 **OpenAI Codex Desktop App**（不再依赖 VS Code 扩展；无桌面端时也支持 `npm i -g @openai/codex` 作为兜底）

---

## 快速安装（无需 `npm install`）

### Windows
1. 下载本仓库（`git clone https://github.com/ChaojunM/antigravity-codex-bridge.git` 或点击 **Code → Download ZIP** 解压）
2. 双击运行 **`install.bat`**
3. 打开 Antigravity 即可自动识别生效

### macOS / Linux
```bash
git clone https://github.com/ChaojunM/antigravity-codex-bridge.git
cd antigravity-codex-bridge
chmod +x install.sh uninstall.sh
./install.sh
```

### 卸载
- Windows：双击 **`uninstall.bat`**
- macOS / Linux：运行 **`./uninstall.sh`**

### 免重复弹窗授权（可选推荐）
Antigravity 默认会对第三方 MCP 工具逐次询问执行权限。可在 Antigravity 中一次性放行：
1. 打开 **Settings → Permissions → Tool permissions → MCP tools**
2. 点击 **Add** → 动作选 **Allow**
3. 填入 `codex-bridge_codex_bridge/*`（或按需只放行 `codex-bridge_codex_bridge/open_codex_console` 与 `codex-bridge_codex_bridge/codex_get_status`）

---

## 使用方式

1. **自然语言触发（推荐）**：在任意项目对话中说：
   > “先帮我设计这个功能的改造方案，确认后通过 **Codex Bridge** 交给 Codex 实现”
2. **斜杠命令触发**：输入 `/codex-bridge` 后接你的需求。
3. **手动打开侧边栏**：展开 Antigravity 右上角右侧边栏 → 点标签栏 **`+`** → 选择 **`Codex Bridge`**。
4. **终端实时围观（可选）**：
   ```bash
   codex --remote ws://127.0.0.1:4500
   ```

---

## 二次开发与构建

```bash
npm install
npm run build          # 重新打包 dist/app.html 与 dist/server.mjs
npm run build:release  # 生成独立分发包目录（默认输出到 D:\codex-bridge-installer，可传自定义路径）
```

## 目录结构

```text
├── plugin.json             # Antigravity 插件清单
├── mcp_config.json         # MCP Server 启动配置（指向零依赖 dist/server.mjs）
├── server/                 # MCP Server 与 Codex App Server WebSocket 桥接源码
├── ui/                     # MCP App 侧边栏前端源码（TypeScript + CSS）
├── dist/                   # 预构建单文件产物（server.mjs & app.html）
├── skills/codex-bridge/    # 配套 Architect + Implementer 协作 Skill
├── scripts/                # UI / Server / Release 打包脚本
├── install.bat / .ps1 / .sh
└── uninstall.bat / .ps1 / .sh
```

## License

[MIT](./LICENSE)
