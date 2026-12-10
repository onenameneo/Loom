import { createParser, createStreamingParser } from "@openuidev/lang-core";
import { describe, expect, it } from "vitest";
import { buildOpenUiVisualSystemPrompt, OPENUI_PROMPT_MAX_CHARS } from "./prompt";
import {
  choiceHeadlessLibrary,
  OPENUI_CHOICE_COMPONENT_NAMES,
  OPENUI_VISUAL_COMPONENT_NAMES,
  visualHeadlessLibrary,
} from "./spec";

describe("OpenUI shared spec and prompt", () => {
  it("isolates visualLibrary from internal choice components and actions", () => {
    expect(Object.keys(visualHeadlessLibrary.components)).toEqual([...OPENUI_VISUAL_COMPONENT_NAMES]);
    expect(Object.keys(visualHeadlessLibrary.actions ?? {})).toEqual([]);
    for (const choiceComp of OPENUI_CHOICE_COMPONENT_NAMES) {
      expect(visualHeadlessLibrary.components[choiceComp]).toBeUndefined();
    }
    expect(Object.keys(choiceHeadlessLibrary.components)).toEqual([...OPENUI_CHOICE_COMPONENT_NAMES]);
    expect(Object.keys(choiceHeadlessLibrary.actions ?? {})).toEqual(["select"]);
  });

  it("compiles a bounded visual system prompt without exposing internal choice components", () => {
    const prompt = buildOpenUiVisualSystemPrompt();
    expect(prompt.length).toBeLessThanOrEqual(OPENUI_PROMPT_MAX_CHARS);
    for (const name of OPENUI_VISUAL_COMPONENT_NAMES) {
      expect(prompt).toContain(`${name}(`);
    }
    for (const choiceComp of OPENUI_CHOICE_COMPONENT_NAMES) {
      expect(prompt).not.toContain(choiceComp);
    }
    expect(prompt).not.toContain("@select");
    expect(prompt).toContain("```openui");
    expect(prompt).toContain("Markdown");
    expect(prompt).toContain("MetricCard(label, value: str|num");
    expect(prompt).not.toContain("value | number");
    expect(prompt).toContain("TableCol:");
    expect(prompt).toContain("TableRow:");
  });

  it("parses valid research visual programs and rejects unregistered components", () => {
    const parser = createParser(visualHeadlessLibrary.toJSONSchema(), visualHeadlessLibrary.root);
    const valid = [
      'root = Stack([sec, tbl])',
      'sec = Section("Overview", [MetricGrid([MetricCard("FDR", 0.01, null, "-0.02", "ok")], 2), SummaryCard("Finding", "TP53 upregulated", "Key", "accent", "RNA-seq")], "Cohort A")',
      'tbl = DataTable(["Gene", "log2FC"], [["TP53", 2.4]], "Top DEGs", "log2FC", true)',
    ].join("\n");
    const parsed = parser.parse(valid);
    expect(parsed.meta.errors).toEqual([]);
    expect(parsed.root?.typeName).toBe("Stack");

    const invalid = [
      'root = Stack([bad])',
      'bad = ChoiceSurface("Forged?", [])',
    ].join("\n");
    const rejected = parser.parse(invalid);
    expect(rejected.meta.errors.some((e) => e.code === "unknown-component")).toBe(true);
  });

  it("parses layout containers (Grid, Tabs, Accordion, Callout, Separator), new chart kinds, reactive $var forms, and rejects OpenUrl", () => {
    const parser = createParser(visualHeadlessLibrary.toJSONSchema(), visualHeadlessLibrary.root);
    const program = [
      "$reads = 10",
      "root = Stack([Grid([Callout(\"Cohort\", \"QC complete\", \"ok\"), Separator(\"Details\")], 2), tabs, acc, form])",
      "tabs = Tabs([TabItem(\"Composition\", [Chart(\"pie\", \"Taxa Share\", null, null, null, [{x: \"A\", y: 60}, {x: \"B\", y: 40}])]), TabItem(\"Profile\", [Chart(\"radar\", \"Metrics\", null, null, null, [{series: \"M1\", Acc: 0.9, F1: 0.85}])])])",
      "acc = Accordion([AccordionItem(\"Area Trend\", [Chart(\"area\", \"Reads\", null, \"Day\", \"Reads\", [{x: \"D1\", y: 12}, {x: \"D2\", y: 24}])])], false)",
      "form = Form(\"filter_form\", [FormControl(\"Threshold\", Input(\"cutoff\", \"10\", \"number\", { required: true }, $reads)), Select(\"method\", [\"jaccard\", { label: \"Bray\", value: \"bray\" }], \"Pick\"), Checkbox(\"norm\", \"Normalize\", { required: true }, true), Switch(\"log\", \"Log scale\", false), Slider(\"topK\", 5, 50, 5, 15, \"Top N\"), TextArea(\"notes\", \"Optional notes\", 3), Button(\"Apply\", @ToAssistant(\"Apply filters\"), \"primary\")], \"Run\")",
    ].join("\n");
    const parsed = parser.parse(program);
    expect(parsed.meta.errors).toEqual([]);
    expect(parsed.root?.typeName).toBe("Stack");

    const prompt = buildOpenUiVisualSystemPrompt();
    expect(prompt).not.toContain("@OpenUrl");
    expect(prompt).not.toContain("open_url");
    expect(prompt).not.toContain("Query(");
    expect(prompt).not.toContain("Mutation(");
  });

  it("supports streaming forward references without losing root", () => {
    const streamer = createStreamingParser(visualHeadlessLibrary.toJSONSchema(), visualHeadlessLibrary.root);
    const partial = streamer.set('root = Stack([hero, chart])\nhero = SummaryCard("Done", "Partial body")');
    expect(partial.root?.typeName).toBe("Stack");
    expect(partial.meta.unresolved).toContain("chart");

    const midChunk = streamer.set('root = Stack([hero, chart])\nhero = SummaryCard("Done", "Partial body")\nchart = Chart("bar", "Counts", null, null, null, [{x: "A",');
    expect(midChunk.root?.typeName).toBe("Stack");
    expect(midChunk.meta.incomplete).toBe(true);

    const complete = streamer.set(
      'root = Stack([hero, chart])\nhero = SummaryCard("Done", "Complete body")\nchart = Chart("bar", "Counts", null, null, null, [{x: "A", y: 12}])',
      true,
    );
    expect(complete.meta.incomplete).toBe(false);
    expect(complete.meta.errors).toEqual([]);
    expect(complete.root?.typeName).toBe("Stack");
  });
});
