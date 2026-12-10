import "./runtimeGuard";
import { createLibrary } from "@openuidev/react-lang";
import { OPENUI_VISUAL_ROOT } from "../../../common/openui/spec";
import {
  AccordionDef,
  AccordionItemDef,
  CalloutDef,
  GridDef,
  SectionDef,
  SeparatorDef,
  StackDef,
  TabItemDef,
  TabsDef,
} from "./visualLayoutComponents";
import {
  ChartDef,
  DataTableDef,
  MetricCardDef,
  MetricGridDef,
  SummaryCardDef,
} from "./visualDataComponents";
import {
  ButtonDef,
  CheckboxDef,
  FormControlDef,
  FormDef,
  InputDef,
  SelectDef,
  SliderDef,
  SwitchDef,
  TextAreaDef,
} from "./visualFormComponents";

export { OpenUiVisualContext, useOpenUiVisualContext, type OpenUiVisualContextValue } from "./visualContext";

export const visualLibrary = createLibrary({
  id: "loom-research-visuals",
  root: OPENUI_VISUAL_ROOT,
  components: [
    StackDef,
    SectionDef,
    GridDef,
    TabsDef,
    TabItemDef,
    AccordionDef,
    AccordionItemDef,
    CalloutDef,
    SeparatorDef,
    MetricGridDef,
    MetricCardDef,
    SummaryCardDef,
    DataTableDef,
    ChartDef,
    FormDef,
    FormControlDef,
    InputDef,
    TextAreaDef,
    SelectDef,
    CheckboxDef,
    SwitchDef,
    SliderDef,
    ButtonDef,
  ],
});
