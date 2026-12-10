import { OPENUI_VISUAL_ROOT, visualHeadlessLibrary } from "./spec";

export const OPENUI_PROMPT_MAX_CHARS = 2_800;

let cachedPrompt: string | null = null;

function compactSignature(signature: string): string {
  return signature
    .replace(/: string \| number\b/g, ": str|num")
    .replace(/: string(?=[,)])/g, "")
    .replace(/: number(?=[,)])/g, ": num")
    .replace(/: boolean(?=[,)])/g, ": bool")
    .replace(/\$binding<string>/g, "$str")
    .replace(/\$binding<number>/g, "$num")
    .replace(/\$binding<boolean>/g, "$bool")
    .replace(/Record<string, any>\[\]/g, "Obj[]")
    .replace(/\(([A-Za-z0-9_]+)\)\[\]/g, "$1[]")
    .replace(/" \| "/g, '"|"');
}

/**
 * Compile a compact, bounded OpenUI research visualization prompt from the shared
 * visual library specification (never includes host-only choice components).
 */
export function buildOpenUiVisualSystemPrompt(): string {
  if (cachedPrompt) return cachedPrompt;
  const spec = visualHeadlessLibrary.toSpec();
  const rootName = spec.root ?? OPENUI_VISUAL_ROOT;
  const signatures = Object.entries(spec.components)
    .map(([name, comp]) => `- ${compactSignature(comp.signature ?? `${name}(...)`)}`)
    .join("\n");

  cachedPrompt = [
    "## Research Visuals & Forms (` ```openui `)",
    "Render ```openui inline: ECharts `Chart`, `DataTable`, `Grid`/`Tabs`/`Accordion`/`Callout`, `$var` reactive controls, validated `Form`.",
    "- Chart/ECharts/dashboard/tabs/interactive-form requests -> emit ```openui inline; no standalone `.html`/`.py`/`.png` unless export requested. Plain Q&A -> Markdown.",
    `Rules: one \`id = Comp(args...)\`/line; \`root = ${rootName}([...])\` first; positional args (\`null\` skips); \`dataRef\` for >200 rows; \`$str/$num/$bool\` binds \`$var\`; \`Form\` / \`@ToAssistant("msg")\` replies; no HTML/choices.`,
    "Components (untyped = string):",
    signatures,
    "Kind: `bar|line|area|pie|radar|scatter|heatmap|boxplot` | Tone: `neutral|accent|ok|warn|err` | InType: `text|number|email|url|date`",
    'TableCol: `"col"|{key,label,align?}` | TableRow: `(str|num|bool|null)[]|Record`',
    "ChartEncoding: `{x?,y?,value?,series?,group?,label?,size?,min?,q1?,median?,q3?,max?}`",
    "ChartOptions: `{horizontal?,stacked?,smooth?,showLegend?,showLabels?,zoom?,height?,xThresholds?,yThresholds?,highlightGroups?}`",
    'Option: `"a"|{label,value}` | Rules: `{required?,min?,max?,minLength?,maxLength?,email?,pattern?}`',
    "```openui",
    'root = Stack([Grid([MetricCard("Samples", 16, null, null, "accent"), Callout("Status", "Ready", "ok")], 2), Chart("bar", "Top Genera", null, "Genus", "Reads", [{x: "E. coli", y: 42}])])',
    "```",
  ].join("\n");
  return cachedPrompt;
}
