# UI 实现规范 — Loom

> **HOW。** 视觉语言（what/why）见 [DESIGN.md](DESIGN.md)；token 的**值**只在
> `src/renderer/src/tokens.css` 定义。实现规则在这里维护。视觉决策有变化时，
> 同步更新 `DESIGN.md` 的对应章节。

## 1. 样式分层

| 层 | 位置 | 负责 | 约束 |
|---|---|---|---|
| Token 值 | `src/renderer/src/tokens.css` | 两层 token：primitive → semantic | 只放值；组件不直接引用 primitive |
| Tailwind bridge | `src/renderer/src/tailwind.css` | `@theme inline` 把语义 token 映射成 `loom-*` 工具类 | 不出现字面色值 |
| 共享组件契约 | `src/renderer/src/ui/styles.ts` | Button/Field/Dialog/Select 等 class 组合 | 只引用语义 token |
| 功能 CSS | `shell.css`、`canvas.css`、`message.css`、`openui.css`、`pastedText.css`、`files.css` | 平台 chrome、React Flow、富文本、OpenUI 视图、复杂/动态几何 | 新类必须带功能前缀 |
| 组件内 class | TSX `className` | 静态布局、间距、排版、一次性状态 | 用 `loom-*` 工具类，不写任意色值 |

判断规则：

- **静态结构/布局** → Tailwind `loom-*`。
- **平台 chrome、React Flow 覆写、Markdown/代码块、需要复杂选择器或动态 CSS 变量** → 功能 CSS。
- **复用两次以上的控件样式** → 收进 `ui/styles.ts` 或 `ui/` 组件，不复制 class 字符串。
- 禁止在 TSX 写 `bg-[#...]`、`text-[rgb(...)]` 等任意色值；颜色必须来自 token。

## 2. Token 纪律

- 组件只引用语义 token（`--bg`、`--surface`、`--accent`…），绝不写 `#fff`、`rgba(...)` 或 `var(--c-*)`。
- 功能 CSS 用 `var(--token)`；TSX 用 `loom-*` 工具类。两者指向同一套 token。
- 不允许使用未定义的 CSS 变量。确实由运行时注入的变量必须在此登记：

| 运行时变量 | 注入方 |
|---|---|
| `--sidebar-width` / `--workbench-shell-width` | `shell.css`（`@property` + 状态类） |
| `--sidebar-expanded-width` / `--workbench-width` | `AppChrome.tsx`（拖拽宽度） |
| `--window-controls-width` | `AppChrome.tsx`（平台窗口按钮） |
| `--composer-h` | `useComposerHeightVar.ts` |
| `--seltb-arrow-x` | `ChatThreadNode.tsx`（inline style） |

新增 token 的步骤：

1. 在 `tokens.css` 定义语义值。随主题变化的值分别定义 light/dark，共用值定义在 `:root`。
2. 需要 Tailwind 工具类时，在 `tailwind.css` 加映射。仅供 CSS 使用的 token 直接通过 `var(--token)` 引用。
3. 在 `DESIGN.md` 的语义 token 角色表补一行。
4. 若 token 表达新的视觉规则，在 `DESIGN.md` 对应章节写明使用场景。

## 3. CSS 类名

采用**功能前缀 + BEM**：

```css
.feature-block { }
.feature-block__element { }
.feature-block--modifier { }
.feature-block.is-state { }       /* 或 data-state="..." */
```

现有前缀（沿用，不迁移）：

| 前缀 | 范围 |
|---|---|
| `sb-` | 侧栏 sidebar |
| `settings-` | 设置页 |
| `model-` | 模型选择/配置 |
| `chatview` / `m__` / `seltb` | 聊天视图 / 消息 / 划词工具条 |
| `composer-` / `pasted-` | 输入区 / 粘贴卡片 |
| `turn-` / `tool-` / `approval-` | 回合、工具时间线、审批 |
| `workbench-` / `files-` | 右侧工作台 / 文件页 |
| `oui-` | OpenUI 研究可视化块 |
| `loom-` | 新的共享画布级组件 |

规则：

- 新类必须带功能前缀；禁止新增 `.field`、`.card`、`.icon-btn`、`.chip`、`.row` 这类全局泛名。
- 状态用 `is-*` 或 `data-*`，不要靠追加一堆修饰类表达互斥状态。
- 旧代码里的全局泛名是历史例外；**改到它时再收口**，不要为了改名做无关重构。
- 不新增全局元素选择器（`button { ... }`）；重置/焦点策略只放在 `shell.css` 的显式全局段。

## 4. 组件分层

- `src/renderer/src/ui/`：**产品无关 primitive**。当前包括 `controls.tsx`（`LoomSelect` / `LoomSearchableSelect` / `LoomCheckbox` / `LoomField`）、`dialogs.tsx`（`ConfirmDialog` / `Modal` / `ModalPanel` / `RenameDialog` / `Tip` / `ClickTip`）、`Disclosure.tsx`、`EmptyState.tsx`、`Notice.tsx`、`ToastProvider.tsx`、`styles.ts`（共享 class 契约）。
- 功能目录：`canvas/`（含 `MessageBranchDialog`）、`composer/`（含 `TextEditorDialog`）、`message/`、`settings/`、`project/`（含 `CreateProjectDialog`）、`workbench/`、`memory/`、`workspace/`、`titlebar/`、`Sidebar.tsx`。业务语义留在功能目录。
- `icons.tsx` 只承载**产品语义图标**（项目、工作站、设置、发送等），固定 strokeWidth；Chevron/Check/Copy/File 等内容型图标直接从 lucide 引入，不再额外包一层。
- 组件超过 ~500 行时优先拆“纯逻辑 hook / 纯展示子组件 / 样式”；拆分前先找已有模式，不新造抽象层。

### Radix 映射

| 场景 | 用什么 |
|---|---|
| 确认/删除 | `AlertDialog`（`ConfirmDialog`） |
| 模态内容 | `Modal` 管开合与 Portal，`ModalPanel` 提供标准标题与操作区 |
| 点击后保持打开的帮助/轻量说明 | `Popover`（`ClickTip`） |
| hover/focus 说明 | `Tooltip`（`Tip`） |
| 菜单 | `DropdownMenu` |
| 列表选择 | `Select`（`LoomSelect`）；需要输入过滤时用 `LoomSearchableSelect`（`Popover` + combobox） |
| 带标签表单行 | `LoomField`（内部使用 `.field` 结构） |
| 分段选择 | `ToggleGroup` |
| 可折叠区域 | `Collapsible`（共享 `Disclosure`） |

Radix 封装按风险分级：

- **涉及遮罩、焦点接管或 Portal**：新增 Dialog、AlertDialog、Popover、DropdownMenu、Tooltip 先找 `ui/` 封装。现有功能专用的菜单和复杂浮层可随对应功能改动迁移。
- **局部交互**：Tabs、Slider、ToggleGroup 等可以直接使用 Radix primitives。同一模式出现重复时再抽共享组件。
- 禁止手写 Radix 已覆盖的 overlay、portal、focus trap、Escape 关闭、outside dismiss、ARIA role 或定位逻辑。只有 Radix 未覆盖、或 Electron/React Flow 约束要求特殊处理时，才允许手写，并在代码注释里写明原因。

### 弹窗与折叠的用法

`Modal` 统一处理遮罩、焦点和关闭请求。用 `onOpenChange` 更新状态或执行取消副作用；`showClose` 和 `ModalClose` 都走这个入口。提交期间可用 `dismissDisabled` 拦住关闭请求，同时禁用界面上的关闭按钮。业务提交成功后可直接更新打开状态。

```tsx
<Modal open={open} onOpenChange={setOpen} dismissDisabled={saving}>
  <ModalPanel title={title} description={description} showClose closeDisabled={saving}>
    {form}
  </ModalPanel>
</Modal>
```

自定义紧凑布局用 `variant="compact"`，通过 `ModalTitle`、`ModalDescription` 和 `ModalClose` 组合。项目创建弹窗保留了自己的表单、错误处理和目录选择流程。见 [CreateProjectDialog.tsx](src/renderer/src/project/CreateProjectDialog.tsx)。

`Disclosure` 保持内容挂载，并在关闭时设置 `aria-hidden` 和 `inert`。调用方负责视觉收起。无动效时可给内部容器加 `hidden`。

```tsx
<Disclosure
  open={expanded}
  onOpenChange={setExpanded}
  trigger={<button type="button">{label}</button>}
>
  <div hidden={!expanded}>{details}</div>
</Disclosure>
```

有动效时，用内部容器的 `data-state` 控制收起和过渡。Radix 会在测量内容时暂时禁用外层过渡。见 [TurnProcess.tsx](src/renderer/src/canvas/TurnProcess.tsx)。

### OpenUI surface

OpenUI（`@openuidev/lang-core` + `@openuidev/react-lang`，禁用自动挂载 `@openuidev/devtools` 与默认遥测）是**宿主受限的展示层**，不是会话格式，也不是通用 UI 生成器。

- **双库严格隔离**：
  - `choiceLibrary`（`src/renderer/src/openui/choiceLibrary.tsx` + `src/renderer/src/message/ResearchChoiceSurface.tsx`）：仅注册 `ChoiceSurface` / `ChoiceOption` 与内部 `select` 动作，由宿主业务数据确定性拼装 OpenUI Lang，**绝不暴露进模型 system prompt**。
  - `visualLibrary`（`src/renderer/src/openui/visualLibrary.tsx` + `src/common/openui/spec.ts`）：在助手消息中通过 ```` ```openui ```` 围栏代码块按需嵌入，不接管整条消息。组件覆盖：
    - 布局与结构：`Stack`、`Section`、`Grid`（1–4 列通用响应式网格）、`Tabs` / `TabItem`（Radix `Tabs`）、`Accordion` / `AccordionItem`（复用 `Disclosure`）、`Callout`、`Separator`。
    - 研究数据与图表：`MetricGrid`、`MetricCard`、`SummaryCard`、`DataTable`、`Chart`（柱状、折线、面积 `area`、饼/环 `pie`、雷达 `radar`、散点/火山图、热图、箱线图）。
    - 交互与受控表单：`Form`、`FormControl`、`Input`、`TextArea`、`Select`（`LoomSelect`）、`Checkbox`（`LoomCheckbox`）、`Switch`（Radix `Switch`）、`Slider`（Radix `Slider`）、`Button`。支持 `$var` 双向响应式状态绑定，动作槽位严格限制为 `@ToAssistant`（经宿主 `onFollowUpSubmit` 安全发送后续消息，流式或忙碌期间禁用；不注册 `Query`、`Mutation`、`@OpenUrl` 或任意自定义动作）。
- **消息渲染与划词分叉**：仅助手消息拦截 `lang === "openui"` 围栏交由 `<OpenUiBlock>` 渲染；普通代码块保持 `CodeBlock`，用户消息保持纯文本；普通 Markdown 正文保留鼠标划词与「岔出新节点」。流式阶段通过 `<Renderer isStreaming={streaming} />` + 稳态帧缓存渐进渲染，结束后仍无效或抛错则降级为原始代码块并给出状态提示，同时支持在视图与源码之间切换。
- **`dataRef` 安全边界**：`Chart` 支持内联小数据（≤ 500 行）与 `dataRef`（引用当前节点会话已生成的 `FileArtifactRef`）。renderer 只通过当前消息或当前节点的 `availableArtifacts` 解析出不透明 `artifact.id` 并请求 `window.api.artifacts.readTableData(id)`；主进程复核产物有效性、白名单后缀（`.json` / `.csv` / `.tsv`）及体积（≤ 5 MiB）、行数（≤ 50,000）、列数（≤ 64）上限，拒绝任意原始路径。
- **ECharts token 读取与画布交互**：`EChartView` 按需引入 `echarts/core`（`CanvasRenderer` 及柱/折线/饼/雷达/散点/热图/箱线图模块），通过 `getComputedStyle(document.documentElement)` 读取 `tokens.css` 语义变量并监听 `data-theme` 切换更新配置，不写死亮/暗色值；`setOption` 前对配置与关键主题字段做结构签名去重以减少流式或重渲染抖动；卸载时严格调用 `dispose()`。所有 `oui-*` 交互容器、表单控件、选项卡、表头排序、源码切换与图表节点均带 `nodrag`，并在画布 `compact` 模式下默认禁用滚轮缩放劫持，避免与画布或消息列表滚动冲突。
- **研究选择卡边界与无障碍**：复用 `message.css` 的 `.m__choice-*` 规则，列表行使用全宽左对齐原生 `<button type="button">` 并保留 `aria-pressed` / `:focus-visible` 强调色环；方向卡与分支卡动作名在点击前写明，点击仍经 `window.api` 交给主进程复核来源、节点、选项与消费状态；模型文本按纯文本渲染，产品文案走 `t()`；异常或未知版本退回保存的问题和选项文本，不影响其他消息与输入框。

## 5. 文案与 i18n

- 所有用户可见文本必须走 `useI18n().t()`；包括按钮、标题、占位符、`aria-label`、`title`、空状态、错误提示。
- 字典在 `src/renderer/src/i18n/I18nProvider.tsx`，同时维护 `zh-CN` 与 `en`；`TranslationKey` 类型会强制两边 key 对齐。
- key 按领域命名：`nav.*`、`settings.*`、`dialog.*`、`layout.*`、`plan.*`、`telemetry.*`、`monitor.*`、`common.*`。
- 非 React 的纯函数需要文案时，沿用现有 `translate?: (key, values) => string` 参数模式（见 `surfaces.tsx`），不要在纯函数里 import 字典。
- 演示数据、测试 fixture、日志可以保留硬编码，但不能进入用户界面。
- 中文是默认语言；英文文案要与中文语义一致，不做逐字直译。

## 6. 可访问性

- 键盘可操作是默认要求：按钮用 `<button>`，链接用 `<a>`，不要用可点击的 `<div>`。
- 图标按钮必须有 `aria-label`；纯装饰图标加 `aria-hidden="true"`。
- 对话框必须有 `Title`；可选 `Description`；禁止空标题。`ModalPanel` 已内置 Radix `Dialog.Title` / `Dialog.Description`。
- 折叠区域用 `Disclosure`：关闭时保持 DOM、`aria-hidden` + `inert`，不要让键盘焦点进入折叠内容。
- 可搜索选择的 Enter 和读屏活跃项都取自当前过滤结果。无匹配项时保留搜索框并提示空结果。
- 全局焦点策略在 `shell.css`：鼠标点击不出默认描边，仅 `:focus-visible` 给 accent 细环。组件不要覆盖成 `outline: none` 而不提供替代。
- 状态变化用 `aria-live="polite"`（见 `SettingsSaveBar`）；错误用 `role="alert"`。
- 拖拽/缩放控件要有可聚焦替代或键盘操作路径。

## 7. 动效

- 时长：状态 120–160ms；面板/节点 200–260ms；大视图变化 ≤400ms。
- 曲线统一 `var(--panel-motion-curve)`；不要新增 `--ease`、`--motion-curve` 这类别名。
- 折叠/抽屉保持稳定 DOM，用 `data-*` + `opacity/transform`/可动画变量过渡；不要用条件卸载当动画开关。
- 所有动效在 `prefers-reduced-motion: reduce` 下降级为瞬时；不要只给部分面板加降级。

## 8. 状态与边界

- Renderer 状态集中在 `src/renderer/src/workspace/store.ts`（Zustand）；组件用 selector 取值，不在组件里复制派生状态。
- 主进程能力通过 `window.api`（preload contextBridge）调用；renderer 不直接访问文件系统、密钥、工具执行。
- IPC 事件订阅在 `workspace/*Bridge.ts` 收口；组件不直接 `window.api.on(...)`。
- 敏感值不通过 renderer 回传或持久化；只在主进程处理。

## 9. 测试

- 使用 Vitest；DOM 测试文件顶部加 `// @vitest-environment jsdom`。
- 测试与实现同目录、同名前缀：`Message.tsx` → `Message.test.tsx`，纯逻辑 `store.ts` → `store.test.ts`。
- 优先测行为：渲染结果、交互、键盘、错误/空状态；不测实现细节。
- **视觉不变量用 contract test**：读取 CSS 文本并断言关键属性（见 `mainStyles.test.ts`、`ComposerLayout.contract.test.ts`）。只锁“必须始终成立”的规则，不锁具体数值细节。
- 不做 CSS/DOM snapshot；不为了覆盖率写无断言测试。
- 共享 primitive 至少覆盖核心契约：`Modal`/`ModalPanel` 的标题与关闭、`LoomSelect`/`LoomField` 的选择与禁用、`Disclosure` 的隐藏与 `inert`、`EmptyState`/`Notice` 的结构。
- 样式相关改动至少跑 `pnpm test` 和 `pnpm typecheck`。

## 10. PR / 变更检查表

- [ ] 颜色、间距、圆角、字体、动效全部走语义 token
- [ ] 没有新增未定义 `var(--*)`；没有新增字面色值
- [ ] 新类名带功能前缀，没有新增全局泛名
- [ ] 产品组件没有放进 `src/renderer/src/ui/`；业务语义留在 feature 目录
- [ ] 模态框用 `Modal` / `ModalPanel`，带标签表单用 `LoomField`，选择用 `LoomSelect`
- [ ] 折叠区域用 `Disclosure`，关闭时保持 DOM 且 `aria-hidden` + `inert`
- [ ] 复用了现有 `ui/` primitive 或 Radix，而不是重写 overlay/focus
- [ ] 所有用户可见文案走 `t()`，`zh-CN` / `en` 同步
- [ ] 键盘可操作、焦点可见、图标有 `aria-label`
- [ ] 明暗主题的主按钮文字在常态和悬停时都达到 4.5:1 对比度
- [ ] 动效尊重 `prefers-reduced-motion`
- [ ] 新增/修改行为有对应测试
- [ ] 规则本身有变化时，已更新 `UI.md` / `DESIGN.md`
