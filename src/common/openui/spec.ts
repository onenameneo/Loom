import {
  createLibrary,
  defineAction,
  defineComponent,
  markReactive,
  steps,
  tagSchemaId,
  type Library,
  type StateField,
} from "@openuidev/lang-core";
import { z } from "zod/v4";

function reactiveOptional<T extends z.ZodType>(
  schema: T,
): z.ZodType<StateField<z.infer<T> | undefined> | undefined> {
  const optionalSchema = schema.optional();
  markReactive(optionalSchema);
  return optionalSchema as unknown as z.ZodType<StateField<z.infer<T> | undefined> | undefined>;
}

export const OPENUI_VISUAL_ROOT = "Stack" as const;
export const OPENUI_VISUAL_COMPONENT_NAMES = [
  "Stack",
  "Section",
  "Grid",
  "Tabs",
  "TabItem",
  "Accordion",
  "AccordionItem",
  "Callout",
  "Separator",
  "MetricGrid",
  "MetricCard",
  "SummaryCard",
  "DataTable",
  "Chart",
  "Form",
  "FormControl",
  "Input",
  "TextArea",
  "Select",
  "Checkbox",
  "Switch",
  "Slider",
  "Button",
] as const;
export type OpenUiVisualComponentName = (typeof OPENUI_VISUAL_COMPONENT_NAMES)[number];

export const OPENUI_CHOICE_ROOT = "ChoiceSurface" as const;
export const OPENUI_CHOICE_COMPONENT_NAMES = ["ChoiceSurface", "ChoiceOption"] as const;
export type OpenUiChoiceComponentName = (typeof OPENUI_CHOICE_COMPONENT_NAMES)[number];

export const OPENUI_TONES = ["neutral", "accent", "ok", "warn", "err"] as const;
export type OpenUiTone = (typeof OPENUI_TONES)[number];
export const OpenUiToneSchema = z.enum(OPENUI_TONES);
tagSchemaId(OpenUiToneSchema, "Tone");

export const OPENUI_CHART_KINDS = ["bar", "line", "area", "pie", "radar", "scatter", "heatmap", "boxplot"] as const;
export type OpenUiChartKind = (typeof OPENUI_CHART_KINDS)[number];
export const OpenUiChartKindSchema = z.enum(OPENUI_CHART_KINDS);
tagSchemaId(OpenUiChartKindSchema, "Kind");

export const OPENUI_INLINE_CHART_ROW_LIMIT = 500;

export const MetricCardPropsSchema = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  unit: z.string().optional(),
  delta: z.string().optional(),
  tone: OpenUiToneSchema.optional(),
});
export type MetricCardProps = z.infer<typeof MetricCardPropsSchema>;

export const MetricGridPropsSchema = z.object({
  items: z.array(MetricCardPropsSchema),
  columns: z.number().int().min(1).max(4).optional(),
});
export type MetricGridProps = z.infer<typeof MetricGridPropsSchema>;

export const SummaryCardPropsSchema = z.object({
  title: z.string(),
  body: z.string(),
  badge: z.string().optional(),
  tone: OpenUiToneSchema.optional(),
  source: z.string().optional(),
});
export type SummaryCardProps = z.infer<typeof SummaryCardPropsSchema>;

export const DataTableCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type DataTableCell = z.infer<typeof DataTableCellSchema>;

export const DataTableColumnObjectSchema = z.object({
  key: z.string(),
  label: z.string(),
  align: z.enum(["left", "right", "center"]).optional(),
});
export const DataTableColumnSchema = z.union([z.string(), DataTableColumnObjectSchema]);
tagSchemaId(DataTableColumnSchema, "TableCol");
export type DataTableColumn = z.infer<typeof DataTableColumnSchema>;

export const DataTableRowSchema = z.union([
  z.array(DataTableCellSchema),
  z.record(z.string(), DataTableCellSchema),
]);
tagSchemaId(DataTableRowSchema, "TableRow");
export type DataTableRow = z.infer<typeof DataTableRowSchema>;

export const DataTablePropsSchema = z.object({
  columns: z.array(DataTableColumnSchema),
  rows: z.array(DataTableRowSchema),
  caption: z.string().optional(),
  highlightColumn: z.string().optional(),
  sortable: z.boolean().optional(),
});
export type DataTableProps = z.infer<typeof DataTablePropsSchema>;

export const ChartEncodingSchema = z.object({
  x: z.string().optional(),
  y: z.string().optional(),
  value: z.string().optional(),
  series: z.string().optional(),
  group: z.string().optional(),
  label: z.string().optional(),
  size: z.string().optional(),
  min: z.string().optional(),
  q1: z.string().optional(),
  median: z.string().optional(),
  q3: z.string().optional(),
  max: z.string().optional(),
});
tagSchemaId(ChartEncodingSchema, "ChartEncoding");
export type ChartEncoding = z.infer<typeof ChartEncodingSchema>;

export const ChartOptionsSchema = z.object({
  horizontal: z.boolean().optional(),
  stacked: z.boolean().optional(),
  smooth: z.boolean().optional(),
  showLegend: z.boolean().optional(),
  showLabels: z.boolean().optional(),
  zoom: z.boolean().optional(),
  height: z.number().int().min(140).max(640).optional(),
  xThresholds: z.array(z.number()).optional(),
  yThresholds: z.array(z.number()).optional(),
  highlightGroups: z.record(z.string(), OpenUiToneSchema).optional(),
});
tagSchemaId(ChartOptionsSchema, "ChartOptions");
export type ChartOptions = z.infer<typeof ChartOptionsSchema>;

export const ChartPropsSchema = z.object({
  kind: OpenUiChartKindSchema,
  title: z.string(),
  subtitle: z.string().optional(),
  xLabel: z.string().optional(),
  yLabel: z.string().optional(),
  data: z.array(z.record(z.string(), z.any())).max(OPENUI_INLINE_CHART_ROW_LIMIT).optional(),
  dataRef: z.string().optional(),
  encoding: ChartEncodingSchema.optional(),
  options: ChartOptionsSchema.optional(),
});
export type ChartProps = z.infer<typeof ChartPropsSchema>;

export const CalloutPropsSchema = z.object({
  title: z.string(),
  body: z.string().optional(),
  tone: OpenUiToneSchema.optional(),
});
export type CalloutProps = z.infer<typeof CalloutPropsSchema>;

export const SeparatorPropsSchema = z.object({
  label: z.string().optional(),
});
export type SeparatorProps = z.infer<typeof SeparatorPropsSchema>;

export const FormRulesSchema = z.record(z.string(), z.union([z.boolean(), z.number(), z.string()]));
tagSchemaId(FormRulesSchema, "Rules");
export type FormRules = z.infer<typeof FormRulesSchema>;

export const SelectOptionObjectSchema = z.object({
  label: z.string(),
  value: z.string(),
});
export const SelectOptionSchema = z.union([z.string(), SelectOptionObjectSchema]);
tagSchemaId(SelectOptionSchema, "Option");
export type SelectOption = z.infer<typeof SelectOptionSchema>;

export const InputTypeSchema = z.enum(["text", "number", "email", "url", "date"]);
tagSchemaId(InputTypeSchema, "InType");

export const InputPropsSchema = z.object({
  name: z.string(),
  placeholder: z.string().optional(),
  type: InputTypeSchema.optional(),
  rules: FormRulesSchema.optional(),
  value: reactiveOptional(z.string()),
});
export type InputProps = z.infer<typeof InputPropsSchema>;

export const TextAreaPropsSchema = z.object({
  name: z.string(),
  placeholder: z.string().optional(),
  rows: z.number().int().min(2).max(12).optional(),
  rules: FormRulesSchema.optional(),
  value: reactiveOptional(z.string()),
});
export type TextAreaProps = z.infer<typeof TextAreaPropsSchema>;

export const SelectPropsSchema = z.object({
  name: z.string(),
  options: z.array(SelectOptionSchema),
  placeholder: z.string().optional(),
  rules: FormRulesSchema.optional(),
  value: reactiveOptional(z.string()),
});
export type SelectProps = z.infer<typeof SelectPropsSchema>;

export const CheckboxPropsSchema = z.object({
  name: z.string(),
  label: z.string(),
  rules: FormRulesSchema.optional(),
  checked: reactiveOptional(z.boolean()),
});
export type CheckboxProps = z.infer<typeof CheckboxPropsSchema>;

export const SwitchPropsSchema = z.object({
  name: z.string(),
  label: z.string(),
  checked: reactiveOptional(z.boolean()),
});
export type SwitchProps = z.infer<typeof SwitchPropsSchema>;

export const SliderPropsSchema = z.object({
  name: z.string(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  value: reactiveOptional(z.number()),
  label: z.string().optional(),
});
export type SliderProps = z.infer<typeof SliderPropsSchema>;

export const FormFieldSchema = z.union([
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
]);
tagSchemaId(FormFieldSchema, "FormField");

export const FormControlPropsSchema = z.object({
  label: z.string(),
  field: FormFieldSchema,
  hint: z.string().optional(),
});
export type FormControlProps = z.infer<typeof FormControlPropsSchema>;

export const ButtonPropsSchema = z.object({
  label: z.string(),
  action: steps.ToAssistant.ref.optional(),
  variant: z.enum(["default", "primary"]).optional(),
});
export type ButtonProps = z.infer<typeof ButtonPropsSchema>;

const VisualAtomSchema = z.union([
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
]);
tagSchemaId(VisualAtomSchema, "VisualAtom");

export const GridPropsSchema = z.object({
  children: z.array(VisualAtomSchema),
  columns: z.number().int().min(1).max(4).optional(),
  gap: z.enum(["sm", "md", "lg"]).optional(),
});
export type GridProps = z.infer<typeof GridPropsSchema>;

const PanelBlockSchema = z.union([
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
  GridPropsSchema,
]);
tagSchemaId(PanelBlockSchema, "Block");

export const FormPropsSchema = z.object({
  name: z.string(),
  children: z.array(PanelBlockSchema),
  submitLabel: z.string().optional(),
  action: steps.ToAssistant.ref.optional(),
});
export type FormProps = z.infer<typeof FormPropsSchema>;

const ContainerBlockSchema = z.union([
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
  GridPropsSchema,
  FormPropsSchema,
]);
tagSchemaId(ContainerBlockSchema, "ContainerBlock");

export const AccordionItemPropsSchema = z.object({
  title: z.string(),
  children: z.array(ContainerBlockSchema),
  value: z.string().optional(),
});
export type AccordionItemProps = z.infer<typeof AccordionItemPropsSchema>;

export const AccordionPropsSchema = z.object({
  items: z.array(AccordionItemPropsSchema),
  multiple: z.boolean().optional(),
  defaultValue: z.string().optional(),
});
export type AccordionProps = z.infer<typeof AccordionPropsSchema>;

const TabBlockSchema = z.union([
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
  GridPropsSchema,
  FormPropsSchema,
  AccordionPropsSchema,
]);
tagSchemaId(TabBlockSchema, "TabBlock");

export const TabItemPropsSchema = z.object({
  label: z.string(),
  children: z.array(TabBlockSchema),
  value: z.string().optional(),
});
export type TabItemProps = z.infer<typeof TabItemPropsSchema>;

export const TabsPropsSchema = z.object({
  tabs: z.array(TabItemPropsSchema),
  defaultValue: z.string().optional(),
});
export type TabsProps = z.infer<typeof TabsPropsSchema>;

const SectionChildSchema = z.union([
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
  GridPropsSchema,
  FormPropsSchema,
  AccordionPropsSchema,
  TabsPropsSchema,
]);
tagSchemaId(SectionChildSchema, "SectionItem");

export const SectionPropsSchema = z.object({
  title: z.string(),
  children: z.array(SectionChildSchema),
  subtitle: z.string().optional(),
});
export type SectionProps = z.infer<typeof SectionPropsSchema>;

const StackChildSchema = z.union([
  SectionPropsSchema,
  MetricGridPropsSchema,
  MetricCardPropsSchema,
  SummaryCardPropsSchema,
  DataTablePropsSchema,
  ChartPropsSchema,
  CalloutPropsSchema,
  SeparatorPropsSchema,
  ButtonPropsSchema,
  FormControlPropsSchema,
  InputPropsSchema,
  TextAreaPropsSchema,
  SelectPropsSchema,
  CheckboxPropsSchema,
  SwitchPropsSchema,
  SliderPropsSchema,
  GridPropsSchema,
  FormPropsSchema,
  AccordionPropsSchema,
  TabsPropsSchema,
]);
tagSchemaId(StackChildSchema, "StackItem");

export const StackPropsSchema = z.object({
  children: z.array(StackChildSchema),
  direction: z.enum(["column", "row"]).optional(),
  gap: z.enum(["sm", "md", "lg"]).optional(),
});
export type StackProps = z.infer<typeof StackPropsSchema>;

export const visualComponentSpecs = {
  Stack: {
    name: "Stack",
    props: StackPropsSchema,
    description: "Root layout container arranging research blocks vertically or horizontally.",
  },
  Section: {
    name: "Section",
    props: SectionPropsSchema,
    description: "Named research section grouping related cards, tables, charts, tabs, or forms.",
  },
  Grid: {
    name: "Grid",
    props: GridPropsSchema,
    description: "Responsive 1-to-4 column grid laying out cards, charts, tables, or form fields side by side.",
  },
  Tabs: {
    name: "Tabs",
    props: TabsPropsSchema,
    description: "Tabbed container switching across multiple views (TabItem list).",
  },
  TabItem: {
    name: "TabItem",
    props: TabItemPropsSchema,
    description: "Single tab panel inside Tabs with label, children, and optional value.",
  },
  Accordion: {
    name: "Accordion",
    props: AccordionPropsSchema,
    description: "Collapsible section list (AccordionItem entries) for progressive disclosure.",
  },
  AccordionItem: {
    name: "AccordionItem",
    props: AccordionItemPropsSchema,
    description: "Single collapsible item inside Accordion.",
  },
  Callout: {
    name: "Callout",
    props: CalloutPropsSchema,
    description: "Lightweight callout banner (neutral|accent|ok|warn|err) for key notes or warnings.",
  },
  Separator: {
    name: "Separator",
    props: SeparatorPropsSchema,
    description: "Horizontal visual divider with optional short label.",
  },
  MetricGrid: {
    name: "MetricGrid",
    props: MetricGridPropsSchema,
    description: "Responsive grid of MetricCard items (1 to 4 columns).",
  },
  MetricCard: {
    name: "MetricCard",
    props: MetricCardPropsSchema,
    description: "Single quantitative KPI card with tabular numbers, unit, delta, and semantic tone.",
  },
  SummaryCard: {
    name: "SummaryCard",
    props: SummaryCardPropsSchema,
    description: "Structured research takeaway or conclusion card with optional badge, tone, and source citation.",
  },
  DataTable: {
    name: "DataTable",
    props: DataTablePropsSchema,
    description: "Sortable multi-column comparison table for structured findings and ranked results.",
  },
  Chart: {
    name: "Chart",
    props: ChartPropsSchema,
    description: "ECharts Canvas chart (bar, line, area, pie, radar, scatter, heatmap, boxplot) using inline data or dataRef.",
  },
  Form: {
    name: "Form",
    props: FormPropsSchema,
    description: "Interactive parameter or feedback form with validation and @ToAssistant submission.",
  },
  FormControl: {
    name: "FormControl",
    props: FormControlPropsSchema,
    description: "Labeled wrapper around a form field with optional helper hint and validation message.",
  },
  Input: {
    name: "Input",
    props: InputPropsSchema,
    description: "Single-line text, number, email, url, or date input supporting $var binding and rules.",
  },
  TextArea: {
    name: "TextArea",
    props: TextAreaPropsSchema,
    description: "Multi-line text input supporting $var binding and validation rules.",
  },
  Select: {
    name: "Select",
    props: SelectPropsSchema,
    description: "Dropdown selector over Option items supporting $var binding and validation rules.",
  },
  Checkbox: {
    name: "Checkbox",
    props: CheckboxPropsSchema,
    description: "Boolean checkbox supporting $var binding and required validation.",
  },
  Switch: {
    name: "Switch",
    props: SwitchPropsSchema,
    description: "Toggle switch supporting two-way $var binding.",
  },
  Slider: {
    name: "Slider",
    props: SliderPropsSchema,
    description: "Numeric range slider supporting two-way $var binding for live filtering or parameter tuning.",
  },
  Button: {
    name: "Button",
    props: ButtonPropsSchema,
    description: "Action button triggering @ToAssistant follow-up (or submitting enclosing Form).",
  },
} as const;

export function buildVisualLibrary<C>(
  renderers: Record<OpenUiVisualComponentName, C>,
): Required<Library<C>> {
  const components = OPENUI_VISUAL_COMPONENT_NAMES.map((name) =>
    defineComponent({
      name: visualComponentSpecs[name].name,
      props: visualComponentSpecs[name].props,
      description: visualComponentSpecs[name].description,
      component: renderers[name],
    }),
  );
  return createLibrary({
    id: "loom-research-visuals",
    root: OPENUI_VISUAL_ROOT,
    components,
  });
}

const noopComponent = () => null;

export const visualHeadlessLibrary = buildVisualLibrary({
  Stack: noopComponent,
  Section: noopComponent,
  Grid: noopComponent,
  Tabs: noopComponent,
  TabItem: noopComponent,
  Accordion: noopComponent,
  AccordionItem: noopComponent,
  Callout: noopComponent,
  Separator: noopComponent,
  MetricGrid: noopComponent,
  MetricCard: noopComponent,
  SummaryCard: noopComponent,
  DataTable: noopComponent,
  Chart: noopComponent,
  Form: noopComponent,
  FormControl: noopComponent,
  Input: noopComponent,
  TextArea: noopComponent,
  Select: noopComponent,
  Checkbox: noopComponent,
  Switch: noopComponent,
  Slider: noopComponent,
  Button: noopComponent,
});

// ---- Host-only internal Choice contract (never exposed in visualLibrary or system prompt) ----

export const selectResearchChoiceAction = defineAction({
  name: "select",
  description: "Internal host action to select a research choice or branch option by ID.",
  params: z.object({
    optionId: z.string(),
  }),
});

export const ChoiceOptionPropsSchema = z.object({
  optionId: z.string(),
  text: z.string(),
  selected: z.boolean().optional(),
  disabled: z.boolean().optional(),
  actionLabel: z.string().optional(),
  action: selectResearchChoiceAction.ref.optional(),
});
export type ChoiceOptionProps = z.infer<typeof ChoiceOptionPropsSchema>;

export const ChoiceSurfacePropsSchema = z.object({
  question: z.string(),
  options: z.array(ChoiceOptionPropsSchema),
});
export type ChoiceSurfaceProps = z.infer<typeof ChoiceSurfacePropsSchema>;

export const choiceComponentSpecs = {
  ChoiceSurface: {
    name: "ChoiceSurface",
    props: ChoiceSurfacePropsSchema,
    description: "Internal host-controlled research choice surface.",
  },
  ChoiceOption: {
    name: "ChoiceOption",
    props: ChoiceOptionPropsSchema,
    description: "Internal host-controlled research choice row button.",
  },
} as const;

export function buildChoiceLibrary<C>(renderers: Record<OpenUiChoiceComponentName, C>) {
  return createLibrary({
    id: "loom-research-choices",
    root: OPENUI_CHOICE_ROOT,
    actions: [selectResearchChoiceAction],
    components: [
      defineComponent({
        name: choiceComponentSpecs.ChoiceSurface.name,
        props: choiceComponentSpecs.ChoiceSurface.props,
        description: choiceComponentSpecs.ChoiceSurface.description,
        component: renderers.ChoiceSurface,
      }),
      defineComponent({
        name: choiceComponentSpecs.ChoiceOption.name,
        props: choiceComponentSpecs.ChoiceOption.props,
        description: choiceComponentSpecs.ChoiceOption.description,
        component: renderers.ChoiceOption,
      }),
    ],
  });
}

export const choiceHeadlessLibrary = buildChoiceLibrary({
  ChoiceSurface: noopComponent,
  ChoiceOption: noopComponent,
});
