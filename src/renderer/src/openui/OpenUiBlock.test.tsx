// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildEChartOption } from "./chartOptions";
import { EChartView } from "./EChartView";
import { OpenUiBlock } from "./OpenUiBlock";
import { readChartTheme } from "./theme";
import { visualLibrary } from "./visualLibrary";
import { OPENUI_VISUAL_COMPONENT_NAMES } from "../../../common/openui/spec";

const { mockDispose, mockResize, mockSetOption, mockInit } = vi.hoisted(() => {
  const dispose = vi.fn();
  const resize = vi.fn();
  const setOption = vi.fn();
  const init = vi.fn(() => ({
    setOption,
    resize,
    dispose,
  }));
  return {
    mockDispose: dispose,
    mockResize: resize,
    mockSetOption: setOption,
    mockInit: init,
  };
});

vi.mock("echarts/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("echarts/core")>();
  return {
    ...actual,
    init: mockInit,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as any).api;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
});

describe("OpenUI runtime guard & dependency hygiene", () => {
  it("disables devtools auto-mount and runtime telemetry", () => {
    expect((globalThis as Record<PropertyKey, unknown>)[Symbol.for("openui.devtools.autoMount")]).toBe(true);
    expect(process.env.OPENUI_TELEMETRY_DISABLED).toBe("1");
    expect(document.querySelector("[data-openui-devtools-auto-mount]")).toBeNull();
  });

  it("matches shared visual component names 1:1", () => {
    expect(Object.keys(visualLibrary.components)).toEqual([...OPENUI_VISUAL_COMPONENT_NAMES]);
  });
});

describe("OpenUI CSS contract", () => {
  it("uses only oui-* functional prefix and semantic tokens without literal colors, 999px, ease, or outer frame", () => {
    const css = readFileSync(resolve(__dirname, "openui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}|rgba?\(|var\(--c-/i);
    expect(css).not.toMatch(/\.oui-block\s*\{[^}]*border\s*:/);
    expect(css).not.toContain("999px");
    expect(css).not.toMatch(/transition:[^;]*\bease\b/);
    expect(css).not.toContain(".oui-table__sort[aria-sort");
    const classMatches = [...css.matchAll(/(?:^|[\s,])\.([a-zA-Z][a-zA-Z0-9_-]*)/gm)].map((m) => m[1]);
    expect(classMatches.length).toBeGreaterThan(0);
    for (const cls of classMatches) {
      expect(cls.startsWith("oui-") || cls === "codeblock").toBe(true);
    }
  });
});

describe("ECharts theme & lifecycle", () => {
  it("derives chart colors from CSS semantic tokens and updates on data-theme switch", () => {
    document.documentElement.setAttribute("data-theme", "light");
    document.documentElement.style.setProperty("--text", "#141414");
    document.documentElement.style.setProperty("--accent", "#0169cc");
    const light = readChartTheme();
    expect(light.mode).toBe("light");
    expect(light.text).toBe("#141414");
    expect(light.accent).toBe("#0169cc");

    document.documentElement.setAttribute("data-theme", "dark");
    document.documentElement.style.setProperty("--text", "#f4f4f4");
    document.documentElement.style.setProperty("--accent", "#339cff");
    const dark = readChartTheme();
    expect(dark.mode).toBe("dark");
    expect(dark.text).toBe("#f4f4f4");
    expect(dark.accent).toBe("#339cff");
  });

  it("builds ECharts options for bar, line, scatter volcano, heatmap, and boxplot without compact wheel hijacking", () => {
    const theme = readChartTheme();
    const bar = buildEChartOption({
      kind: "bar",
      rows: [{ pathway: "p53", score: 3.4 }, { pathway: "MAPK", score: 2.1 }],
      theme,
    });
    expect((bar.series as unknown[]).length).toBe(1);

    const line = buildEChartOption({
      kind: "line",
      rows: [{ day: "D0", val: 1 }, { day: "D7", val: 4 }],
      options: { smooth: true },
      theme,
    });
    expect((line.series as Array<{ type: string }>)[0]?.type).toBe("line");

    const largePoints = Array.from({ length: 10_000 }, (_, i) => ({
      log2FC: (i % 40) * 0.1 - 2,
      negLog10Padj: (i % 50) * 0.2,
      sig: i % 10 === 0 ? "Up" : "NS",
      gene: `G${i}<script>`,
    }));
    const volcanoCompact = buildEChartOption({
      kind: "scatter",
      rows: largePoints,
      encoding: { x: "log2FC", y: "negLog10Padj", group: "sig", label: "gene" },
      options: { xThresholds: [-1, 1], yThresholds: [1.3], highlightGroups: { Up: "err" }, zoom: true },
      theme,
      density: "compact",
    });
    const volcanoSeries = volcanoCompact.series as Array<{ large?: boolean; markLine?: { data: unknown[] } }>;
    expect(volcanoSeries.some((s) => s.large)).toBe(true);
    expect(volcanoSeries[0]?.markLine?.data).toHaveLength(3);
    expect(volcanoCompact.dataZoom).toEqual([{ type: "slider", height: 12, bottom: 2 }]);
    expect(volcanoCompact.grid).toMatchObject({ outerBoundsMode: "same", outerBoundsContain: "all" });
    expect(volcanoCompact.xAxis).toMatchObject({ nameLocation: "middle", nameMoveOverlap: true, axisLine: { onZero: false } });
    expect(volcanoCompact.yAxis).toMatchObject({ nameLocation: "middle", nameMoveOverlap: true, axisLine: { onZero: false } });

    const heatmap = buildEChartOption({
      kind: "heatmap",
      rows: [{ x: "S1", y: "TP53", value: 1.5 }, { x: "S2", y: "TP53", value: -0.8 }],
      theme,
    });
    expect((heatmap.series as Array<{ type: string }>)[0]?.type).toBe("heatmap");

    const boxplot = buildEChartOption({
      kind: "boxplot",
      rows: [
        { group: "Ctrl", value: 1 },
        { group: "Ctrl", value: 2 },
        { group: "Ctrl", value: 3 },
        { group: "Ctrl", value: 4 },
        { group: "Ctrl", value: 12 },
      ],
      theme,
    });
    expect((boxplot.series as Array<{ type: string }>)[0]?.type).toBe("boxplot");

    const area = buildEChartOption({
      kind: "area",
      rows: [
        { day: "D1", val: 10 },
        { day: "D2", val: 25 },
      ],
      options: { smooth: true, stacked: true },
      theme,
    });
    const areaSeries = (area.series as Array<{ type: string; areaStyle?: unknown; stack?: string }>)[0];
    expect(areaSeries?.type).toBe("line");
    expect(areaSeries?.areaStyle).toBeTruthy();
    expect(areaSeries?.stack).toBe("total");

    const pie = buildEChartOption({
      kind: "pie",
      rows: [
        { label: "Firmicutes", value: 62 },
        { label: "Proteobacteria", value: 38 },
      ],
      theme,
    });
    expect((pie.series as Array<{ type: string; data: unknown[] }>)[0]?.type).toBe("pie");
    expect((pie.series as Array<{ data: unknown[] }>)[0]?.data).toHaveLength(2);

    const radar = buildEChartOption({
      kind: "radar",
      rows: [
        { series: "Baseline", Accuracy: 0.82, Recall: 0.75, F1: 0.78 },
        { series: "Tuned", Accuracy: 0.94, Recall: 0.91, F1: 0.92 },
      ],
      theme,
    });
    expect((radar.series as Array<{ type: string; data: unknown[] }>)[0]?.type).toBe("radar");
    expect((radar.series as Array<{ data: unknown[] }>)[0]?.data).toHaveLength(2);
    expect((radar.radar as { indicator: Array<{ name: string }> })?.indicator.map((i) => i.name)).toEqual([
      "Accuracy",
      "Recall",
      "F1",
    ]);
  });

  it("initializes Canvas EChartView, updates on theme change, and calls dispose() on unmount", async () => {
    const buildOption = vi.fn((t) => buildEChartOption({ kind: "bar", rows: [{ x: "A", y: 1 }], theme: t }));
    const view = render(<EChartView buildOption={buildOption} density="compact" ariaLabel="Test chart" />);
    expect(mockInit).toHaveBeenCalledWith(expect.any(HTMLDivElement), undefined, { renderer: "canvas" });
    expect(mockSetOption).toHaveBeenCalled();

    await act(async () => {
      document.documentElement.setAttribute("data-theme", "dark");
    });
    await waitFor(() => expect(mockSetOption.mock.calls.length).toBeGreaterThanOrEqual(2));

    // Re-rendering with a new buildOption closure that produces the same option must NOT re-call setOption
    const countBeforeSameOption = mockSetOption.mock.calls.length;
    view.rerender(
      <EChartView
        buildOption={(t) => buildEChartOption({ kind: "bar", rows: [{ x: "A", y: 1 }], theme: t })}
        density="compact"
        ariaLabel="Test chart"
      />,
    );
    expect(mockSetOption).toHaveBeenCalledTimes(countBeforeSameOption);

    view.unmount();
    expect(mockDispose).toHaveBeenCalledOnce();
    expect(mockResize).not.toThrow;
  });

  it("handles null first rows, Ctrl-only wheel zoom in chat mode, negative pie filtering, i18n labels, and EChartView error recovery", async () => {
    const theme = readChartTheme();
    const withNullFirst = buildEChartOption({
      kind: "bar",
      rows: [
        { pathway: "p53", enrichment: null },
        { pathway: "MAPK", enrichment: 4.2 },
      ],
      theme,
      labels: { value: "数值" },
    });
    expect((withNullFirst.series as Array<{ data: Array<number | null> }>)[0]?.data).toEqual([null, 4.2]);

    const chatZoom = buildEChartOption({
      kind: "scatter",
      rows: [{ x: 1, y: 2 }, { x: 2, y: 3 }],
      options: { zoom: true },
      theme,
      density: "comfortable",
      labels: { points: "数据点" },
    });
    expect((chatZoom.dataZoom as Array<{ zoomOnMouseWheel?: unknown }>)[0]?.zoomOnMouseWheel).toBe("ctrl");
    expect((chatZoom.series as Array<{ name: string }>)[0]?.name).toBe("数据点");

    const pie = buildEChartOption({
      kind: "pie",
      rows: [
        { label: "Valid", value: 30 },
        { label: "InvalidNeg", value: -5 },
      ],
      theme,
      labels: { share: "占比" },
    });
    expect((pie.series as Array<{ name: string; data: unknown[] }>)[0]?.name).toBe("占比");
    expect((pie.series as Array<{ data: unknown[] }>)[0]?.data).toHaveLength(1);

    mockSetOption.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const view = render(
      <EChartView
        buildOption={(t) => buildEChartOption({ kind: "bar", rows: [{ x: "A", y: 1 }], theme: t })}
        ariaLabel="Recoverable chart"
      />,
    );
    expect(await screen.findByRole("status")).toBeTruthy();

    view.rerender(
      <EChartView
        buildOption={(t) => buildEChartOption({ kind: "bar", rows: [{ x: "A", y: 2 }], theme: t })}
        ariaLabel="Recoverable chart"
      />,
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });
});

describe("OpenUiBlock & visualLibrary", () => {
  const sampleProgram = [
    'root = Stack([sec, tbl, ch])',
    'sec = Section("Key Metrics", [MetricGrid([MetricCard("DEGs", 142, "genes", "+18%", "accent")], 2), SummaryCard("Summary", "TP53 pathway enriched.", "FDR < 0.01", "ok", "RNA-seq")])',
    'tbl = DataTable(["Gene", "log2FC"], [["TP53", 2.4], ["EGFR", -1.2], ["MYC", 3.1]], "Top genes", "log2FC", true)',
    'ch = Chart("bar", "Pathway Score", null, "Pathway", "NES", [{x: "p53", y: 3.1}, {x: "MYC", y: 2.2}])',
  ].join("\n");

  it("renders visual components, supports table sorting without dragging, and toggles source view", async () => {
    const { container } = render(<OpenUiBlock code={sampleProgram} density="compact" />);

    expect(await screen.findByText("Key Metrics")).toBeTruthy();
    expect(screen.getByText("142")).toBeTruthy();
    expect(screen.getByText("TP53 pathway enriched.")).toBeTruthy();
    expect(container.querySelector(".oui-block--compact.nodrag")).toBeTruthy();
    expect(container.querySelector(".oui-table__scroll.nodrag")).toBeTruthy();

    // Sort table by log2FC ascending then descending; aria-sort stays on <th>, never on <button>
    const sortBtn = screen.getByRole("button", { name: /log2FC/ });
    expect(sortBtn.className).toContain("nodrag");
    expect(sortBtn.getAttribute("aria-sort")).toBeNull();
    expect(sortBtn.closest("th")?.getAttribute("aria-sort")).toBe("none");
    fireEvent.click(sortBtn);
    expect(sortBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(sortBtn.getAttribute("data-sort")).toBe("ascending");
    const getFirstRowText = () => container.querySelectorAll("tbody tr")[0]?.textContent;
    expect(getFirstRowText()).toContain("EGFR");
    fireEvent.click(sortBtn);
    expect(sortBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(getFirstRowText()).toContain("MYC");

    // Chart mounted via Canvas
    expect(mockInit).toHaveBeenCalled();

    // Toggle to source view and back preserves interactive state (table sort order)
    const toggle = screen.getByRole("button", { name: /查看源码|View source/ });
    expect(toggle.className).toContain("nodrag");
    fireEvent.click(toggle);
    expect(container.querySelector(".codeblock")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /查看视图|View visual/ }));
    expect(await screen.findByText("TP53 pathway enriched.")).toBeTruthy();
    expect(getFirstRowText()).toContain("MYC");
  });

  it("streams progressively and degrades invalid programs to raw CodeBlock after completion", async () => {
    const partial = 'root = Stack([s])\ns = SummaryCard("Working", "Line 1")';
    const view = render(<OpenUiBlock code={partial} streaming={true} />);
    expect(await screen.findByText("Working")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    // Forged ChoiceSurface or invalid syntax after streaming ends degrades safely
    view.rerender(<OpenUiBlock code={'root = Stack([c])\nc = ChoiceSurface("Hack", [])'} streaming={false} />);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(view.container.querySelector(".codeblock")).toBeTruthy();
    expect(view.container.textContent).toContain("ChoiceSurface");
  });

  it("loads large volcano/heatmap datasets from registered artifacts via opaque ID and rejects unregistered paths", async () => {
    const volcanoRows = Array.from({ length: 10_000 }, (_, i) => ({
      gene: `GENE_${i}`,
      log2FC: ((i % 60) - 30) * 0.1,
      negLog10Padj: (i % 50) * 0.25,
      sig: i % 15 === 0 ? "Up" : "NS",
    }));
    const readTableData = vi.fn(async (id: string) => ({
      ok: true,
      columns: ["gene", "log2FC", "negLog10Padj", "sig"],
      rows: id === "artifact_deg12345" ? volcanoRows : [{ x: "S1", y: "TP53", value: 2.1 }],
      totalRows: id === "artifact_deg12345" ? 50_020 : 1,
      truncated: id === "artifact_deg12345",
    }));
    const onArtifactOpen = vi.fn();
    (window as any).api = { artifacts: { readTableData } };

    const artifacts = [
      {
        id: "artifact_deg12345",
        name: "deg.tsv",
        displayPath: "results/deg.tsv",
        kind: "text" as const,
        operation: "created" as const,
        status: "available" as const,
      },
      {
        id: "artifact_heat6789",
        name: "expr.csv",
        displayPath: "results/expr.csv",
        kind: "text" as const,
        operation: "created" as const,
        status: "available" as const,
      },
    ];

    const program = [
      "root = Stack([volcano, heat, secret])",
      'volcano = Chart("scatter", "Volcano Plot", "10k genes", "log2FC", "-log10(padj)", null, "results/deg.tsv", {x: "log2FC", y: "negLog10Padj", group: "sig", label: "gene"}, {xThresholds: [-1, 1], yThresholds: [1.3]})',
      'heat = Chart("heatmap", "Expression Heatmap", null, "Sample", "Gene", null, "results/expr.csv")',
      'secret = Chart("bar", "Forbidden", null, null, null, null, "/etc/passwd")',
    ].join("\n");

    render(<OpenUiBlock code={program} artifacts={artifacts} onArtifactOpen={onArtifactOpen} />);

    await waitFor(() => expect(readTableData).toHaveBeenCalledWith("artifact_deg12345"));
    await waitFor(() => expect(readTableData).toHaveBeenCalledWith("artifact_heat6789"));
    expect(readTableData).not.toHaveBeenCalledWith("/etc/passwd");
    expect(readTableData).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/\/etc\/passwd/)).toBeTruthy();
    expect(await screen.findByText(/10000/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /打开原文件|Open source file/ }));
    expect(onArtifactOpen).toHaveBeenCalledWith("artifact_deg12345");
  });

  it("renders Grid, Tabs, Accordion, Callout, and Separator with accessible state switching", async () => {
    const program = [
      'root = Stack([Grid([Callout("QC Note", "Sample 81 is an outlier", "warn"), Separator("Views")], 2), tabs, acc])',
      'tabs = Tabs([TabItem("Tab A", [SummaryCard("Alpha", "First tab panel")]), TabItem("Tab B", [SummaryCard("Beta", "Second tab panel")])])',
      'acc = Accordion([AccordionItem("Advanced Details", [SummaryCard("Hidden", "Collapsed body")])])',
    ].join("\n");

    const { container } = render(<OpenUiBlock code={program} />);
    expect(await screen.findByText("QC Note")).toBeTruthy();
    expect(screen.getByText("Sample 81 is an outlier")).toBeTruthy();
    expect(screen.getByText("Views")).toBeTruthy();
    expect(container.querySelector(".oui-grid--cols-2")).toBeTruthy();

    expect(screen.getByText("First tab panel")).toBeTruthy();
    const tabB = screen.getByRole("tab", { name: "Tab B" });
    fireEvent.mouseDown(tabB);
    fireEvent.click(tabB);
    await waitFor(() => expect(screen.getByText("Second tab panel")).toBeTruthy());

    const accBtn = screen.getByRole("button", { name: /Advanced Details/ });
    expect(accBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Collapsed body")).toBeNull();
    fireEvent.click(accBtn);
    await waitFor(() => expect(accBtn.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByText("Collapsed body")).toBeTruthy();
  });

  it("supports $var two-way bindings, Form validation, and safe ToAssistant submission", async () => {
    const onFollowUpSubmit = vi.fn();
    const program = [
      '$cutoff = "10"',
      'root = Stack([MetricCard("Active Cutoff", $cutoff), form])',
      'form = Form("params", [FormControl("Minimum Reads", Input("cutoff", "Enter number", "number", { required: true }, $cutoff), "Applies to heatmap"), Switch("normalize", "Normalize counts", true)], "Apply Params", @ToAssistant("Run updated filter"))',
    ].join("\n");

    render(<OpenUiBlock code={program} onFollowUpSubmit={onFollowUpSubmit} />);
    expect(await screen.findByText("Active Cutoff")).toBeTruthy();
    expect(screen.getByText("10")).toBeTruthy();

    const input = screen.getByLabelText("Minimum Reads") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "" } });
    const submitBtn = screen.getByRole("button", { name: "Apply Params" });
    fireEvent.click(submitBtn);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onFollowUpSubmit).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "25" } });
    expect(await screen.findByText("25")).toBeTruthy();
    fireEvent.click(submitBtn);
    await waitFor(() => expect(onFollowUpSubmit).toHaveBeenCalledTimes(1));
    expect(onFollowUpSubmit.mock.calls[0]?.[0]).toContain("Run updated filter");
    expect(onFollowUpSubmit.mock.calls[0]?.[0]).toContain("- cutoff: 25");
    expect(onFollowUpSubmit.mock.calls[0]?.[0]).toContain("- normalize: true");
  });

  it("ignores unsafe OpenUrl actions and disables interactive submit buttons while streaming or without follow-up handler", async () => {
    const onFollowUpSubmit = vi.fn();
    const urlProgram = 'root = Stack([Button("External", @OpenUrl("https://example.com"))])';
    render(<OpenUiBlock code={urlProgram} onFollowUpSubmit={onFollowUpSubmit} />);
    fireEvent.click(await screen.findByRole("button", { name: "External" }));
    expect(onFollowUpSubmit).not.toHaveBeenCalled();

    cleanup();
    const program = 'root = Stack([Form("params", [Input("name", "Name")], "Send")])';
    const view = render(<OpenUiBlock code={program} />);
    const submitNoHandler = await screen.findByRole("button", { name: "Send" });
    expect((submitNoHandler as HTMLButtonElement).disabled).toBe(true);

    view.rerender(<OpenUiBlock code={program} streaming={true} onFollowUpSubmit={onFollowUpSubmit} />);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);

    view.rerender(<OpenUiBlock code={program} streaming={false} onFollowUpSubmit={onFollowUpSubmit} />);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("prevents double submission, avoids duplicate Form submit buttons, links FormControl labels, dedupes Select options, and expands streaming Accordion defaults", async () => {
    let resolveSubmit!: () => void;
    const slowSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    const formWithInlineButton = [
      'root = Stack([Form("params", [FormControl("Method", Select("method", ["bray", "bray", { label: "Jaccard", value: "jaccard" }], "Pick")), FormControl("Top K", Slider("topK", 50, 10, 5, 25)), Button("Apply Now", @ToAssistant("Apply"), "primary")], "Redundant Label")])',
    ].join("\n");

    const { container } = render(<OpenUiBlock code={formWithInlineButton} onFollowUpSubmit={slowSubmit} />);
    const applyBtn = (await screen.findByRole("button", { name: "Apply Now" })) as HTMLButtonElement;
    expect(screen.queryByRole("button", { name: "Redundant Label" })).toBeNull();
    // FormControl label htmlFor matches Select trigger and Slider thumb IDs
    const methodLabel = container.querySelector('label.oui-field__label[for]') as HTMLLabelElement;
    expect(methodLabel).toBeTruthy();
    expect(container.querySelector(`[id="${methodLabel.htmlFor}"]`)).toBeTruthy();
    const topKLabel = Array.from(container.querySelectorAll("label.oui-field__label")).find((el) =>
      el.textContent?.includes("Top K"),
    ) as HTMLLabelElement;
    expect(topKLabel?.htmlFor).toBeTruthy();
    expect(container.querySelector(`[id="${topKLabel.htmlFor}"]`)).toBeTruthy();

    fireEvent.click(applyBtn);
    fireEvent.click(applyBtn);
    expect(slowSubmit).toHaveBeenCalledTimes(1);
    expect(applyBtn.disabled).toBe(true);

    await act(async () => {
      resolveSubmit();
    });
    await waitFor(() => expect(applyBtn.disabled).toBe(false));

    // Streaming Accordion defaultValue expands when item arrives and recovers cleanly from degraded code
    cleanup();
    const view = render(<OpenUiBlock code={'root = Stack([Accordion([item1], false, "advanced")])'} streaming={true} />);
    view.rerender(
      <OpenUiBlock
        code={[
          'root = Stack([Accordion([item1], false, "advanced")])',
          'item1 = AccordionItem("Advanced", [SummaryCard("Detail", "Expanded by default")], "advanced")',
        ].join("\n")}
        streaming={false}
      />,
    );
    const accTrigger = await screen.findByRole("button", { name: /Advanced/ });
    await waitFor(() => expect(accTrigger.getAttribute("aria-expanded")).toBe("true"));

    // Degraded state recovers when code becomes valid again
    view.rerender(<OpenUiBlock code={'root = UnknownComp("bad")'} streaming={false} />);
    expect(await screen.findByRole("status")).toBeTruthy();
    view.rerender(<OpenUiBlock code={'root = Stack([SummaryCard("Recovered", "Back online")])'} streaming={false} />);
    expect(await screen.findByText("Recovered")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
