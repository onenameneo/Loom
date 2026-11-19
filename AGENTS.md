# Loom — 个人 agent 思考工作台

Electron + React + React Flow 桌面应用；agent 大脑 = pi-mono。三个界面：对话 / 无限分支画布 / 本地 agent 观察哨。北极星：**一个「严肃的思考工具」**。

## 文档路由（按任务先读）

| 任务 | 先读 |
|---|---|
| 视觉、配色、字体、间距、动效、画布语言 | `DESIGN.md` |
| UI 实现：样式分层、组件、类名、i18n、a11y、测试 | `UI.md` |
| 产品定位、架构、路线图 | `BLUEPRINT.md` |
| agent runtime / harness 架构 | `HARNESS.md` |
| 规格与变更 | `openspec/` |
| token 值（唯一源） | `src/renderer/src/tokens.css` |
| token → Tailwind 映射 | `src/renderer/src/tailwind.css` |

`prototype/canvas-rf/` 是历史视觉原型，不再是实现参考。

## 开发命令

```bash
pnpm dev        # Electron + Vite
pnpm build      # 构建
pnpm test       # Vitest
pnpm typecheck  # tsc（node + web 两个 project）
```

## 硬约束

- 组件只引用**语义 token**，绝不写死色值；新增 token 同步 `tokens.css` + `tailwind.css` + `DESIGN.md` 角色表。
- 交互式 UI 优先 Radix primitives，经 `src/renderer/src/ui/` 封装；不手写 Radix 已覆盖的 overlay / portal / focus / ARIA。
- 所有用户可见文案走 `t()`（`zh-CN` + `en` 两套字典）；不新增硬编码中文。
- CSS 类名使用功能前缀 + BEM；不新增 `.field`、`.card`、`.icon-btn` 这类全局泛名。
- 组件测试与实现同目录；视觉不变量用 contract test，不做 CSS snapshot。

详细规则见 `UI.md`。偏离需在变更说明里写理由。

<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->
