# Design System — Loom（个人 agent 思考工作台）

> **视觉语言的单一入口。** 任何视觉/UI 决策前先读本文件。
> 实现规则（样式分层、组件、类名、i18n、a11y、测试）见 [UI.md](UI.md)。
> token 的**值**只在 `src/renderer/src/tokens.css` 定义；Tailwind 映射见
> `src/renderer/src/tailwind.css`。本文件只描述角色与约束，不再复制色值。
> `prototype/canvas-rf/` 是历史视觉原型，不再是参考实现。

## 产品语境
- **是什么**：个人向 AI-agent 桌面应用。三个界面共用一套系统——① 对话；② 无限画布（对话可从选中片段岔出、连线成图）；③ 本地 agent 观察哨（盯 Codex/Claude Code 状态）。
- **给谁**：作者本人（研究/学习/日常助手）。设计质量是关键资产。
- **同类**：Linear、OpenAI Codex app、Raycast、Reflect/Tangent、tldraw。
- **形态**：Electron + React + React Flow；agent 大脑 = pi-mono。

## 北极星（每个决定都服务它）
**一个「严肃的思考工具」** — 冷静、专业、值得信任、重精度。差异化不靠颜色喊，靠画布「制图台」语言。

## 美学方向
- **「安静的技术工作室 / 制图台」**：白色为主的纸感表面，**发丝线(hairline)代替阴影**做层级，等宽字体做「仪表遥测」，印刷/制图语言取代 AI 光晕。
- **装饰等级**：极简。**材质**：白为主 + macOS vibrancy 半透明侧栏。
- **两处刻意背离品类惯例**：(1) 画布「思考图」是核心，prompt 输入框不是视觉中心；(2) 没有「AI 光环」——用结构（分支、引用、运行状态）表达智能，不用发光/渐变。

## 颜色架构（核心 · 抽象分层）
两层 token，换主题只动第二层：

**Tier 1 · Primitives（原始色板）** — 主题无关的原始色 `--c-*`（如 `--c-blue`、`--c-ink`），**组件永不直接引用**。
**Tier 2 · Semantic（语义别名）** — 按角色命名（`--bg`/`--surface`/`--text`/`--accent`…），**组件只认这一层**。

规则：
- 组件写 `var(--surface)`，绝不写 `#fff` 或 `var(--c-white)`。
- **调色** = 改一个 primitive，或把某个语义别名指到另一个 primitive。
- **明暗** = 只重写 `[data-theme="dark"]` 下的 Tier-2 映射，其余全不动。切主题 = 根节点 `data-theme` 属性一改。
- 新增语义 token 时更新 `tokens.css` 和本文件角色表。需要 Tailwind 工具类时再更新 `tailwind.css`。
- **主按钮对比度**：浅色和深色主题下，`--on-accent` 与 `--accent`、`--accent-hover` 的对比度均至少为 4.5:1。换强调色时检查这两组搭配。

### 语义 token 角色表
> 值不在此复制；以 `src/renderer/src/tokens.css` 为准。

| 组 | token | 用途 |
|---|---|---|
| 底 / 面 | `--bg` `--surface` `--surface-2` `--sidebar-glass` | 会话/画布底（Codex 深底，永不纯黑）、卡片/面板、输入框/次级面、半透明侧栏材质 |
| 文字 | `--text` `--muted` `--faint` | 三级文字（中性，参考 Codex） |
| 发丝线 | `--border` `--border-strong` | 所有面的边界 |
| 强调 | `--accent` `--accent-hover` `--accent-soft` `--accent-line` `--on-accent` | **唯一** accent，只在选中/焦点/主操作/活跃分支；引文底、引文边线；accent 面上的文字 |
| 状态 | `--ok` `--warn` `--err` | **语义色=状态**（观察哨、会话点、错误） |
| 画布 | `--canvas-dot` `--edge` `--minimap-bg` `--minimap-mask` `--minimap-node` | 点阵、连线、缩略图 |
| 代码 | `--code-bg` `--code-border` `--code-text` `--code-selection` `--code-selection-inactive` `--code-line-highlight` `--code-cursor` `--code-scrollbar` `--code-scrollbar-hover` `--code-widget-bg` `--inline-code-bg` `--inline-code-text` `--syntax-*` | 代码块容器、行内 code、语法高亮（keyword/string/number/comment/function/punctuation/variable） |
| 节点标签 | `--label-gray` `--label-red` `--label-orange` `--label-yellow` `--label-green` `--label-blue` `--label-purple` | **节点颜色标签**（macOS Finder 式，仅用于状态点/标签，不外溢 chrome） |
| 阴影 | `--shadow-float` `--shadow-soft` `--shadow-composer` | **只**用于悬浮/拖拽、轻量浮起、输入框 |
| 尺寸 | `--s1`…`--s6` `--r-sm` `--r-md` `--r-lg` `--r-pill` `--sidebar-expanded-width` `--titlebar-height` | 间距、圆角、布局尺寸 |
| 动效 | `--panel-motion-duration` `--panel-motion-curve` | 面板过渡时长与曲线 |

**颜色纪律**：chrome 全程无色；`--accent` 面积极小；彩色只在**语义处**出现（状态点、diff、代码高亮）。代码高亮是**唯一**成片用色处，且限定在代码块内、走独立 `--syntax-*` token（明暗各一套，GitHub 系），不外溢到 chrome。

## 字体
| 角色 | 字体 | 说明 |
|---|---|---|
| UI / 正文 | **Geist**（400/450/500/600） | 严肃开发工具气质，避开被用烂的 Inter |
| 遥测 / 代码 / 计数 | **Geist Mono** | 呼号 `N-04A`、token 计数、model、时间戳 |
| 中文 | **PingFang SC**（mac）/ **Noto Sans SC** | — |
- **CJK 铁律**：中文比拉丁**重一档**（拉丁 400 ↔ 中文 500）、**行高更大**（CJK ~1.7 vs 拉丁 ~1.5）、不加字距、不全大写。
- 全部免费可商用。可选签名感：聊天阅读列用 **iA Writer Quattro**（OFL）。
- **字号**：正文 12.5–13、阅读列 15–16/1.6；元数据 10–11 mono。

## 间距 / 圆角 / 层级
- **间距** 4px 基：`--s1..s6` = 4/8/12/16/24/32。
- **圆角**：`--r-sm 6`（控件）/`--r-md 10`（输入）/`--r-lg 14`（卡片/面板）。友好但不泡泡，无 16px+。
- **层级 = 发丝线优先**：表面用 `--border` 勾边，浮层和拖拽用 `--shadow-float`。通用控件用细 accent 环表现选中。画布节点沿用下节定义的选中光晕。
- 布局几何允许使用具体 px；颜色、间距节奏、圆角、字体、动效必须走语义 token。判断标准见 `UI.md`。

## 动效
- **两档速度**：状态(hover/focus) 120–160ms；面板/节点 200–260ms；大视图变化(fit-to-node) ≤400ms。
- **曲线**：统一 `var(--panel-motion-curve)`（阻尼、无过冲）；命令面板可留一丝极轻回弹。
- **无弹跳、无缩放爆点、无发光脉冲**。流式：token 追加 + caret；连线流式时 marching-ants 虚线，完成转实线。
- 尊重 `prefers-reduced-motion`（过冲/淡入降级为瞬时）。
- **折叠面板动画纪律**：侧栏、右侧工作台、抽屉类 UI 必须优先保持稳定 DOM，通过 `data-*` 状态、可动画 CSS 变量、`opacity/transform` 过渡实现开合；不要用条件卸载作为动画开关，否则退出动画和连续切换容易丢失。

## 画布 / 节点视觉语言
- **节点 = 索引卡片**：发丝线边、`--r-lg` 圆角、静止无阴影、悬浮才浮起。
- **节点标题栏 = 两行**：左颜色点；主体两行（行1 标题、行2 小字 mono「模型 · token」）；最右幽灵折叠按钮（▾展开/▸折叠 + 计数徽标）。persona（system prompt）不占头部按钮。
- **选中与焦点**：选中节点用均匀的 1px accent 环和柔和光晕。键盘焦点用外侧细虚线，可与选中光晕同时出现。
- **颜色标签**：节点标题栏左侧圆点，点开取色浮层（无色 + 7 色 Finder 系 `--label-*`），持久化于 `nodes.meta.color`；用于在画布上给节点分组归类。
- **引文种子 = 标本签**：左 2px `--accent` 竖条 + `--accent-soft` 底 + mono「来自 X」标签。
- **连线 = 制图尺寸线**：细贝塞尔，`--edge` 静止、`--accent` 悬浮/选中；标签 mono。
- **背景**：安静点阵（`--canvas-dot`），非星空/地图。

## 材质与明暗策略
- **主题切换**：根节点单个 `data-theme="light|dark"`，全部表面读语义 token 自动换。
- **vibrancy 半透明**：macOS 用 Electron `BrowserWindow { vibrancy: 'sidebar', titleBarStyle: 'hiddenInset' }`；Windows 用 `backgroundMaterial: 'mica'`；其他平台降级为实心 `--sidebar-glass`（不透明兜底值）。侧栏/浮层可半透，会话/画布主面保持实心以保证文字对比度。
- **可调性**：换 accent = 改 `--accent`/`--accent-hover`/`--accent-soft`/`--accent-line` 指向的 primitive；整体调冷暖 = 改中性 primitive。组件零改动。

## 决策记录
| 日期 | 决策 | 理由 |
|---|---|---|
| 2026-07-14 | 建立设计系统 | /design-consultation：竞品研究 + Codex/Claude 双外部声音综合 |
| 2026-07-14 | 弃紫 `#8c7aff`，accent 曾定石墨青绿 `#2f6f68` | 紫落在 Linear/Reflect 薰衣草的 AI 套路正中心，与「严肃思考工具」相悖 |
| 2026-07-14 | accent 由石墨青绿改为**靛青**再定为 **Codex 蓝** `#0169cc`（暗 `#339cff`）；中性去暖调 | 用户参考 OpenAI Codex 配色；干净、专业、与"严肃思考工具"同频 |
| 2026-07-14 | **产品定名 Loom**（织机/线/分支，呼应分支画布） | 用户拍板 |
| 2026-07-14 | 图标统一 lucide-react；组件只用两层 token | 最佳实践、可维护 |
| 2026-07-14 | 白为主 + 半透明侧栏 + 不花里胡哨 | 用户定；北极星=冷静克制 |
| 2026-07-14 | 双层 token（primitive→semantic），组件只认语义层 | 便于调色、易实现明暗、样式集中可维护 |
| 2026-07-14 | 画布引擎 React Flow（无头，自定义皮肤） | 富 DOM 聊天节点 + 划词选中最搭；tldraw 会与此刚需打架 |
| 2026-07-15 | 统一「消息层」：画布节点与 ChatView 共用 `Message` 组件（user 右/assistant 全宽左，compact/comfortable 双密度） | 消除两界面各写一套、对齐不一致；一处改全局 |
| 2026-07-15 | Markdown = react-markdown + remark-gfm（默认转义 HTML）；代码高亮 = prism-react-renderer + **token 化主题**（`--syntax-*`，随明暗切换） | 最佳实践、安全、轻量；高亮走独立 token 不与设计系统打架 |
| 2026-07-16 | 节点选中改为**均匀 accent 光晕**（覆盖原「绝不发光」），并关闭 React Flow 节点 focus 描边 | 用户明确要「之前的蓝色阴影」、不要蓝色线框 |
| 2026-07-16 | 标题栏加 **macOS Finder 式颜色标签**（新增 `--label-*` token，存 `nodes.meta.color`）；去掉原装饰色块；模型名 ellipsis 收窄让位标题 | 用户：装饰块无用→改成有用的颜色分组；标题栏拥挤需理顺层级 |
| 2026-07-16 | 标题栏改**两行**（标题 / 小字模型·token）；折叠按钮重设计为幽灵图标移至最右；**移除 persona 齿轮**；选中「蓝框」真凶=NodeResizer `.line` 被 RF 同名样式后加载盖过，抬特异性修掉，只留柔和光晕 | 用户逐条指出；持续精简标题栏、恢复蓝色阴影而非线框 |
| 2026-08-02 | 交互式组件优先使用 Radix primitives，并在 `src/renderer/src/ui/` 做产品语义封装；禁止手写 Radix 已覆盖的 overlay、portal、focus、dismiss、ARIA 逻辑 | 保持无障碍与交互行为的最佳实践，同时让本地组件库只负责 Loom 的语义 API 与 token 化视觉 |
| 2026-08-29 | MCP 默认支持在 APP 内直接填写 API Key 并保存为本地配置；环境变量保留为高级选项；移除 Loom 专属 managed credential / Electron safeStorage UI 与持久化 | 添加体验与模型配置一致；不引入额外凭据托管系统；敏感值不通过安全投影回传 renderer |
| 2026-11-19 | 规范拆分为 `DESIGN.md`（视觉语言）+ `UI.md`（实现范式）；token 值以 `src/renderer/src/tokens.css` 为唯一源，DESIGN 不再复制色值 | 旧文档把 `prototype/` 当参考实现，已与 app 漂移（`--accent-line` 缺失等） |
| 2026-11-19 | 新 CSS 类名采用功能前缀 + BEM，禁止新增全局泛名 | 现有 `.field`/`.card`/`.icon-btn` 等全局类容易撞名 |
| 2026-11-19 | 组件库收口：`ui/` 只放产品无关 primitive；业务弹窗在 feature 目录复用 `Modal`；新增 `ModalPanel` / `LoomField` / `Disclosure` / `EmptyState` / `Notice` | 共用弹窗开合、表单和反馈样式，业务状态留在各自功能 |
| 2026-11-19 | 主按钮按主题配对前景色和强调色；画布保留选中光晕并为键盘焦点加细虚线 | 保证主操作可读，键盘导航时能辨认当前焦点 |
