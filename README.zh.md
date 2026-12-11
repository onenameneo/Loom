# Loom

[中文](README.zh.md) · [English](README.md)

> 一个本地 AI 思考工作台：从一次对话开始，把值得追问的问题展开成分支，在同一张画布上并行探索。

线性聊天适合顺着一个问题聊下去，但多个方向容易挤在同一段历史里。Loom 让每条分支保留自己的对话和上下文，也把项目文件、Agent 工具和本地 Agent 会话放在同一个工作台里。

<p align="center">
  <img src="assets/intro-chat.png" alt="Loom 在同一条对话中用图表比较庭院降温方案，并列出可继续探索的方向" width="960">
</p>

<p align="center">
  <img src="assets/intro-canvas.png" alt="同一个庭院降温问题在 Loom 画布上展开为遮阴树和可拆卸遮阳篷两条分支" width="960">
</p>

## 你可以用 Loom 做什么

### 把对话展开成研究画布

- **沿不同方向追问。** 选中回复里的段落创建分支，或从 Agent 提出的研究选项打开独立任务分支。分支保存来源关系，在聊天和画布之间切换时不会丢失。
- **决定分支带走什么。** 默认只带选中的片段，不自动塞入整段祖先历史；需要延续推理时，可以手动挂载祖先上下文，并为每条分支单独选模型和推理强度。
- **整理长对话。** 从提问导航跳回历史问题，长段粘贴内容可收成卡片；手动或自动压缩上下文时保留原始消息。每个节点都能查看上下文预算与用量，Trace 可检查上下文装配、压缩和工具调用。

### 在回复里直接看结果、做选择

- **交互式回复。** Agent 可以在消息中呈现图表、数据表和表单；研究选项既可以在当前对话继续，也可以按卡片提供的方向创建分支。
- **看得见的产物。** Agent 生成并登记的图片可以直接显示在消息里，支持的表格文件可以预览，其他生成文件可以从消息定位。
- **清晰的执行过程。** 流式回复将思考和工具活动按回合归在一起，可展开查看工具结果、审批和错误，不必让过程占满对话。

### 让 Agent 在项目里工作

- 在项目中组织会话和文件，搜索目录、预览文本和图片，或用 Monaco 编辑代码；也可以在输入时引用项目文件和附加图片。
- Agent 可以读写文件、执行命令、计算、访问网络和制定任务计划。文件访问校验项目范围、路径和符号链接；越界、网络与破坏性操作可单独审批。
- 支持全局及项目级 Skills 和 MCP；Skills 可按分支启用，也可设为仅手动调用。用户级与项目级记忆以 Markdown 保存，候选记忆可先审核再启用。
- 在设置里管理模型和认证：可选内置模型、Models.dev 目录或自定义模型。API 密钥与工具执行留在 Electron 主进程。

### 在工作站使用 Claude Code 和 Codex

- **Loom 启动的会话**：在项目里发起或恢复 Claude Code／Codex 会话，发送文字和图片、切换模型、查看流式输出，处理审批或中断运行。可用控件取决于对应工具和模型。
- **终端启动的会话**：读取本地历史做只读预览，不接管正在运行的终端会话。

## 安装与运行

安装包见 [GitHub Releases](https://github.com/onenameneo/Loom/releases)。未做平台签名的预览包可能触发 macOS 或 Windows 的安全提示。如果没有可用的安装包，可以从源码运行。

构建环境使用 Node.js 22 和 pnpm 11。在 macOS 上需要 macOS 13 或更高版本。启动后，在「设置」中添加 Provider、模型和认证信息。

```bash
pnpm install
pnpm dev
```

常用命令：

```bash
pnpm typecheck   # 类型检查
pnpm test        # 运行测试
pnpm build       # 构建应用代码
pnpm dist:mac    # 构建 macOS 安装包
pnpm dist:win    # 构建 Windows 安装包
pnpm dist:linux  # 构建 Linux 安装包
```

本地安装包产物位于 `dist/`。在桌面环境运行 `pnpm screenshots` 可重新生成上面的两张截图；脚本使用隔离的 Loom 环境和虚构数据，不需要账号或模型 API key。

### MCP 配置

- 全局配置位于 `~/.loom/mcp.json`，对所有项目可用。已注册项目在当前项目上下文中可使用 `<project-root>/.loom/mcp.json`，它会在首次保存项目级配置时创建。
- 同 ID 的项目配置会覆盖该项目看到的全局服务器，但不会继承其 transport、环境变量或凭证引用；全局拒绝规则、更严格的审批规则与全局禁用仍然有效。
- 本地 stdio 服务器按作用域授权，授权记录保存在用户目录。配置中使用环境变量、Loom Secret 或 OAuth 引用，不要写入原始 token。

## 版本与发布

Loom 仍处于 `0.x` 预览阶段。`0.1.0` 是首个发布基线；后续修复走 `0.1.x`，下一批可感知的新功能或兼容性变更走 `0.2.0`。本地数据迁移及回退限制应写入对应的发布说明。

想试打 macOS ARM64 安装包，可以在 GitHub Actions 手动运行 **Build**，或推送 `build-preview/` 下的分支。DMG 在该次运行的 Artifacts 中下载，不需要打 tag，也不会创建 Release。

发版时先在根 `package.json` 确定版本，合并到 `main` 后推送匹配的 tag（如 `v0.1.0`）。GitHub Actions 按 tag 打包到 Draft Release；确认产物完整并验证安装和启动后再发布。已发布的 tag 不移动，修复走下一个版本。

## 技术栈与相关项目

Electron · React · React Flow · TypeScript · pi-mono · SQLite · Monaco Editor · MCP

- `src/main/`：Electron 主进程、Agent runtime、工具、MCP、记忆和持久化。
- `src/preload/`：主进程与界面之间的 IPC 桥接。
- `src/renderer/`：对话、画布、工作站和设置。
- [BLUEPRINT.md](BLUEPRINT.md)：产品定位、架构与路线图。
- [Loom Chat](https://github.com/onenameneo/dsh-plugin-loom-chat)：在 DSH Web 客户端体验类似的分支画布，每条分支保留独立的历史、草稿和运行状态。
