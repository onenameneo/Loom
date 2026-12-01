# BLUEPRINT — Loom（个人 agent 思考工作台）

> 开发总地图。产品定位、架构、关键决策、分期路线都在这。视觉见 [DESIGN.md](DESIGN.md)。
> 这是长期个人项目，目标是**打磨 agent 工程深度**，并沉淀可复用的东西。

## 一句话定位
**一个属于你自己的思考工作台**：日常和 AI 对话是入口，research/学习时把对话铺开成无限画布，同时它还是本地干活 agent 的「指挥塔」。

**北极星**：一个「严肃的思考工具」——冷静、专业、值得信任、重精度。

## 产品结构：三面 + 一底座 + 能力层

**面 ① 对话**（日常入口）— 干净的聊天，`codex app` 那种克制界面。**「聊天 = 只有一个节点的画布」**，不做两套。

**面 ② 无限画布 · 分支对话**（主打，差异化核心）
- React Flow 节点图；每个节点 = 一个多轮对话线程（「索引卡片」）。
- 关键动作：在回复里**划选片段 → 岔出新子节点 → 自动连线回出处**。
- 一张画布 = 一个可命名保存的「研究会话」。

**面 ③ 本地 Agent 工作站**（指挥塔）
- **Loom 启动的会话**走 provider 原生协议（Claude Agent SDK / `codex app-server`），可直接对话、流式查看、批准与中断。
- **终端里的外部 agent**通过读取本机会话历史做只读预览（Claude Code / Codex），不注入 hooks、不扫描进程。

**能力层**（让它真是「agent」，纳入规划、P3 落地）：工具/MCP、跨会话长期记忆、可选主动/定时任务。

**底座 · Electron 主进程**（重活都在这）：模型网关、agent loop、事件总线、SQLite、通知中心。

## 关键产品决策（已定）
| 决策 | 选择 | 理由 |
|---|---|---|
| 分支上下文语义 | **片段 + 可手动挂载祖先** | 默认清爽发散；需要连续深挖时一键挂载祖先链 |
| 工作站定位 | **托管会话 + 外部观测双轨** | Loom 启动的会话要能控制（对话/批准/中断/恢复）；终端里别人跑的 agent 仍只能被动观测 |
| 能力层 | 纳入规划，P3 做 | 架构现在就留好位置 |
| 画布引擎 | **React Flow**（无头 + 自定义皮肤） | 富 DOM 聊天节点 + 划词选中最搭；tldraw 会与此刚需打架 |
| agent 底子 | **pi-mono**（`pi-ai` + `pi-agent-core`） | 现成的多provider LLM API + agent loop + 工具 + `transformContext`/`convertToLlm` 接缝 |
| UI 栈 | pi 当无头大脑 + React/React Flow 自建界面 | pi-web-ui 是 Lit，与 React Flow 打架；pi 只用纯 TS 的脑 |
| 记忆 | 学 gbrain，**通过 CLI/工具接**（非 MCP） | pi 故意不原生支持 MCP；gbrain 有 CLI，合 pi「CLI+README」哲学 |

## 架构

```
┌──────────────── Renderer (React) ────────────────┐
│ 对话 · 画布(React Flow) · 观察哨 · 设置             │  纯视图，IPC 订阅事件流
│ 组件只用 DESIGN.md 语义 token                       │  macOS vibrancy 半透明侧栏
└───────────────────────┬───────────────────────────┘
                        │ IPC（事件流 / 命令）
┌───────────────────────┴──── Main (Node) ──────────┐
│ pi-agent-core + pi-ai   ← agent 大脑（握 key/跑工具/流式）│
│   └ 自定义 convertToLlm  ← 画布上下文装配 ★              │
│ SQLite: 画布图谱 / 节点 / 消息 / 记忆 / agent 事件        │
│ 事件总线 · 通知中心（去重 / 点击聚焦 / 多 agent 聚合）     │
│ Loom 会话: Claude Agent SDK / codex app-server         │
│ 终端会话: 读取本地会话历史（只读预览）                    │
│ (P3) 记忆: gbrain CLI，或自研 sqlite-vec               │
└─────────────────────────────────────────────────────┘
      ▲ 本地会话历史（只读）
 你终端里的 Claude Code / Codex
```
**安全姿态**：API key、工具执行、文件访问全在主进程；renderer 纯视图。

## ★ 画布上下文引擎（最核心、也最该秀的一点）
pi 的消息流水线：`AgentMessage[] → transformContext() → convertToLlm() → LLM`。
**画布「片段+挂载」逻辑 = 一个自定义 `convertToLlm` + checkpoint 投影层**：节点发消息时，从 SQLite 画布图谱取

```
[ (可选)祖先链  if mountAncestors ]   ← root→父 的完整路径
  seed 片段（快照）                    ← 「用户以下面这段为出发点：…」
  newest valid checkpoint summary       ← 历史长上下文的结构化摘要（若存在）
  本节点历史消息
] → 发给 Claude
```
- 默认 `mountAncestors=false`（只带片段，发散清爽）；一键挂载接上祖先。
- 每节点显示 **token 计数器**（含祖先与否），让上下文成本可见。
- 长上下文通过 append-only checkpoint 压缩：原始消息不删除；请求时投影 newest checkpoint + 未覆盖 tail，避免重复发送旧历史。
- checkpoint 可由 completed turn threshold、preflight、手动 compact、overflow recovery 触发；overflow 只 retry 一次，避免无限重试。
- 对话时间线默认折叠显示 checkpoint，Trace 展示 ordered lifecycle、coverage、before/after budget diagnostics 和 summary usage。
- 工程叙事：「在 pi-agent-core 的 context 管线上实现了**空间化/分支式上下文装配**」。
- 附带用得上：pi 的 `steer()`（跑一半插话）、custom message types（引文 chip 作 UI-only 消息，convertToLlm 时过滤）。

## 数据模型
```
Workspace(画布)  : id, name, viewport
Node(节点)       : id, workspaceId, parentId?, pos, title,
                   messages[], mountAncestors, seed{text, srcNodeId, range}(快照)
Edge             : 由 parentId 导出（React Flow 需 nodes+edges）
```
pi 的会话本身就是树（JSONL 带 `parentId`，内置 `/fork /tree /compact`）——画布相当于给这棵树加空间布局，可复用其结构。

## 记忆（P3，学 gbrain）
gbrain = PGLite/Supabase(pgvector) + 向量嵌入 + 语义检索，以 CLI + MCP 暴露。
- 模式照抄：事实/会话摘要 embedding 入本地向量库，按语义召回注入上下文。
- 接法：pi 不原生 MCP → 把 `gbrain search/query` 当 CLI 工具给 agent 调（或自研 sqlite-vec 轻量版）。

## 工作站（P2/P5）
- **Loom 会话**：主进程驱动 Claude Agent SDK 与 `codex app-server`，持久化原生 session id，支持对话、流式、权限、中断、恢复。
- **终端里的会话**：按需读取本机 Claude Code / Codex 会话历史，只读预览；旧的 hooks / 进程探测链路已移除。
- 系统通知：去重、点击聚焦对应会话、多 agent 聚合面板。
- 注意：外部链路 schema 半公开、可能随版本变——**防御式解析**；协议链路要做版本守卫。

### 工作站交付顺序与验收门槛

目标是在同一个 Composer 中可靠驱动本地 **Claude Code、Codex、CodeBuddy CLI**。第三项指 CLI 创建的会话，不代表接管 WorkBuddy 桌面助理或复用其登录、历史。三者共用 Loom 会话身份、审批界面和输入组件，保留各自的协议；不把外部会话接入 pi 的画布节点运行时。

| 顺序 | 可独立交付的范围 | 验收门槛 |
|---|---|---|
| 1 · Claude/Codex 连接 | 驱动事件先由 registry 更新，再向 renderer 广播；明确区分回合失败和连接终止；保留已确认的原生 ID。 | 用生产 IPC 装配测启动、首条消息、断连、恢复；同一状态不重复广播。分别真机验收批准、拒绝、中断、退出清理。发送结果不确定时不自动重发。 |
| 2 · 草稿与投递 | 以 Loom 外部会话 ID 隔离窗口内文本及粘贴片段；扩展 `externalAgent:prompt` 为支持纯文本和附件的输入，沿用同一个 Composer。 | Claude A → Codex B → A 后草稿完整；A 的异步失败不覆盖 B 或 A 后续编辑。旧纯文本路径、Loom 聊天及画布回归通过。 |
| 3 · 图片与 `@文件` | 图片选择、粘贴、移除、纯图发送；文件候选限定本会话 cwd，引用只传路径、不隐式上传文件。主进程复核类型、体积、真实路径；事件记录摘要，不复制图片数据。 | 两个驱动分别实测文本+图、纯图、路径引用；越界、符号链接逃逸、文件消失或图片超限时拒绝并保留草稿。切换会话不会串附件。 |
| 4 · CodeBuddy 文本会话 | 先验证独立 CLI 的 `--acp`，再接 driver、工具白名单及 IPC；驱动映射文本流、请求、回合结束和会话恢复。未通过前不展示为可用，不因未知工具名退回 Claude。 | 在临时工作目录握手、新建、连续两轮、批准/拒绝、中断、重启后恢复同一 ID。协议模拟测试与真机记录分开；仅有版本输出或握手不足以放行。 |
| 5 · 按能力显示高级控件 | 模型与推理强度、`/` 命令与 skills、上下文占用分别接入；每项可独立交付。 | 以 provider 接受的值更新 UI；不展示不能执行的命令，也不把上轮 token 用量当作当前上下文占用。CodeBuddy 的图片与文件引用另行验收。 |

**验收样例**：同一项目开两个不同 provider 会话。A 准备图片与文件，B 保留长文本草稿；让 A 在发送时断连。核对 A 的送达状态、待审批和恢复入口，再检查 B 未受影响，交换 provider 重测。CodeBuddy 先复用纯文本场景，通过后才参与附件矩阵。

**CodeBuddy 探测记录（2026-11-22，macOS）**：本机 PATH 未找到 `codebuddy`/`cbc`。WorkBuddy 5.9.3 应用包的 `cli/bin/codebuddy --version` 返回 2.165.0，但从该入口在临时 HOME/cwd 执行 `--acp`，在 `initialize` 前报缺少 `../dist/codebuddy`；应用实际使用的 `cli/dist/codebuddy-lite-wb.mjs` 能响应 `--version`/`--help`，但 `--acp --acp-transport stdio` 启动后无输出即退出。这两条随包入口都不能作为 Loom 的 ACP 服务，且不代表独立发行版不支持 ACP。CodeBuddy 暂不进入工具白名单；下一步使用已安装或经用户同意安装的[官方独立 CLI](https://www.workbuddy.ai/docs/cli/acp)复测。不修改应用包、不读取 WorkBuddy 凭据、不走私有网关。

## 技术栈
Electron · React · React Flow(@xyflow/react) · TypeScript · pi-mono(`@earendil-works/pi-ai` + `@earendil-works/pi-agent-core`) · SQLite · Claude API · (P3) gbrain。字体 Geist/Geist Mono/Noto Sans SC（免费）。

## 导航（外层）
主界面收敛为**两面 + 设置**（依据「聊天 = 只有一个节点的画布」）：
- **会话**（对话/画布合一）：一张画布 = 一个研究会话；画布退化成线性即聊天。
- **观察哨**：本地 agent 状态。
- **设置**：接入（provider/endpoint/key/model，key 安全存储）+ 外观。
持久侧栏在两面/设置间切换；会话列表在此管理。

## 路线图
- **P0 · 骨架**（已完成）：Electron + React + pi 打通，单节点聊天，套上 DESIGN.md。
- **P1 · App Shell + 持久化基座**（openspec: `app-shell`）：两面侧栏导航 + 会话管理 + 设置(接入/外观) + 窗口 chrome + SQLite 基座。先立骨架。
- **P2 · 画布引擎**（openspec: `canvas-branching-context`）：React Flow 画布 + 片段分支（含手动挂载）+ **自定义 convertToLlm 上下文引擎**，插进 shell 会话面、用 shell 存储。
- **P3 · 工作站（原「观察哨」，已完成；P5 重构）**（openspec: `agent-monitor`）：曾用进程表扫描（`ps` + `lsof`）被动感知本地 agent，**该链路已在 P5 移除**；现在统一走协议驱动的 Loom 会话 + 本地会话历史只读预览。
- **P4 · 能力层**：工具/MCP + 记忆（gbrain CLI）+ 打磨。上下文 checkpoint 压缩已先行落入能力层基础设施；发布前仍需真实 Electron/模型长会话 smoke（mounted ancestors、checkpoint inspection、restart recovery、overflow retry）。
- **P5 · 本地 agent 驱动（进行中，openspec: `agent-protocol-integration`、`workstation-projects`）**：Claude Code 与 Codex 使用各自的原生协议；CodeBuddy CLI 是待验证的 ACP 接入目标。输入框和驱动按上方「工作站交付顺序与验收门槛」迭代。

## 项目要沉淀的能力
扩展真实 agent runtime 的上下文管线（分支上下文）· 本地 agent 可观测性（ACP 调研 → hooks/日志）· 向量记忆（gbrain）· MCP/工具 · 干净的 Electron 安全架构 · 自建设计系统（双层 token）。

## 已知风险 / 开放项
- pi 是「启动即托管」非「附着」→ 观察哨走被动是对的。
- pi 不原生 MCP → 记忆走 CLI 工具。
- Claude Code / Codex 的 JSONL schema 可能漂移 → 防御式解析。
- pi 无权限沙箱 → P3 上 bash 类工具要自己加隔离。
- 仓库已迁至 `earendil-works/pi`，包名为 `@earendil-works/pi-*`。

## 指针
- 视觉系统：[DESIGN.md](DESIGN.md)
- UI 实现规范：[UI.md](UI.md)
- 视觉原型：`prototype/canvas-rf/`（历史参考，`pnpm dev` → http://localhost:5178/）
- 规划工件：`openspec/`（specs / changes）
