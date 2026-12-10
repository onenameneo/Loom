import type { EChartsCoreOption } from "echarts/core";
import type { ChartEncoding, ChartOptions, OpenUiChartKind } from "../../../common/openui/spec";
import type { Density } from "../message/Message";
import { toneColor, type ChartTheme } from "./theme";

export type ChartDataRow = Record<string, unknown>;

export interface ChartDefaultLabels {
  value?: string;
  share?: string;
  series?: string;
  points?: string;
  defaultGroup?: string;
  distribution?: string;
  outliers?: string;
}

const SAMPLE_ROW_SCAN_LIMIT = 32;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function collectSampleKeys(rows: ChartDataRow[]): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const limit = Math.min(rows.length, SAMPLE_ROW_SCAN_LIMIT);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    if (!row) continue;
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
}

function firstNonEmptyValue(rows: ChartDataRow[], key: string): unknown {
  const limit = Math.min(rows.length, SAMPLE_ROW_SCAN_LIMIT);
  for (let i = 0; i < limit; i++) {
    const val = rows[i]?.[key];
    if (val !== null && val !== undefined && val !== "") return val;
  }
  return undefined;
}

function pickKey(rows: ChartDataRow[], preferred: string | undefined, candidates: string[]): string | undefined {
  if (preferred) return preferred;
  const keys = collectSampleKeys(rows);
  if (keys.length === 0) return undefined;
  const keySet = new Set(keys);
  for (const candidate of candidates) {
    if (keySet.has(candidate)) return candidate;
    const lower = candidate.toLowerCase();
    const matched = keys.find((key) => key.toLowerCase() === lower);
    if (matched) return matched;
  }
  return undefined;
}

function inferCategoryKey(rows: ChartDataRow[], preferred: string | undefined, exclude: Set<string>): string | undefined {
  const candidate = pickKey(rows, preferred, ["x", "category", "name", "label", "gene", "pathway", "group", "sample", "condition"]);
  if (candidate && !exclude.has(candidate)) return candidate;
  const keys = collectSampleKeys(rows);
  if (keys.length === 0) return undefined;
  return (
    keys.find((key) => {
      if (exclude.has(key)) return false;
      const sampleVal = firstNonEmptyValue(rows, key);
      return typeof sampleVal === "string" && toFiniteNumber(sampleVal) === null;
    }) ??
    keys.find((key) => !exclude.has(key) && typeof firstNonEmptyValue(rows, key) === "string") ??
    keys.find((key) => !exclude.has(key))
  );
}

function inferNumericKey(rows: ChartDataRow[], preferred: string | undefined, exclude: Set<string>, fallbacks: string[]): string | undefined {
  const candidate = pickKey(rows, preferred, fallbacks);
  if (candidate && !exclude.has(candidate)) return candidate;
  const keys = collectSampleKeys(rows);
  if (keys.length === 0) return undefined;
  return keys.find((key) => !exclude.has(key) && toFiniteNumber(firstNonEmptyValue(rows, key)) !== null);
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return next !== undefined ? sorted[base]! + rest * (next - sorted[base]!) : sorted[base]!;
}

function thresholdMarkLines(
  theme: ChartTheme,
  xThresholds?: number[],
  yThresholds?: number[],
) {
  const data: Array<{ xAxis?: number; yAxis?: number }> = [];
  for (const x of xThresholds ?? []) {
    if (Number.isFinite(x)) data.push({ xAxis: x });
  }
  for (const y of yThresholds ?? []) {
    if (Number.isFinite(y)) data.push({ yAxis: y });
  }
  if (data.length === 0) return undefined;
  return {
    silent: true,
    symbol: ["none", "none"],
    lineStyle: { color: theme.borderStrong, type: "dashed" as const, width: 1 },
    label: { color: theme.muted, fontSize: 10 },
    data,
  };
}

export function buildEChartOption({
  kind,
  rows,
  xLabel,
  yLabel,
  encoding,
  options,
  theme,
  density = "comfortable",
  labels,
}: {
  kind: OpenUiChartKind;
  rows: ChartDataRow[];
  xLabel?: string;
  yLabel?: string;
  encoding?: ChartEncoding;
  options?: ChartOptions;
  theme: ChartTheme;
  density?: Density;
  labels?: ChartDefaultLabels;
}): EChartsCoreOption {
  const defaultValueLabel = labels?.value ?? "Value";
  const defaultShareLabel = labels?.share ?? "Share";
  const defaultSeriesLabel = labels?.series ?? "Series";
  const defaultPointsLabel = labels?.points ?? "Points";
  const defaultGroupLabel = labels?.defaultGroup ?? "Default";
  const defaultDistributionLabel = labels?.distribution ?? "Distribution";
  const defaultOutliersLabel = labels?.outliers ?? "Outliers";
  const compact = density === "compact";
  const axisLabelFontSize = compact ? 10 : 11;
  const baseTextStyle = {
    color: theme.text,
    fontFamily: theme.fontUi,
    fontSize: axisLabelFontSize,
  };
  const baseTooltip = {
    confine: true,
    renderMode: "richText" as const,
    backgroundColor: theme.surface,
    borderColor: theme.borderStrong,
    borderWidth: 1,
    textStyle: { color: theme.text, fontFamily: theme.fontUi, fontSize: compact ? 11 : 12 },
  };
  const baseAxis = {
    axisLine: { onZero: false, lineStyle: { color: theme.borderStrong } },
    axisTick: { lineStyle: { color: theme.borderStrong } },
    axisLabel: { color: theme.muted, fontFamily: theme.fontMono, fontSize: axisLabelFontSize },
    nameTextStyle: { color: theme.muted, fontFamily: theme.fontUi, fontSize: axisLabelFontSize },
    nameMoveOverlap: true,
    splitLine: { lineStyle: { color: theme.border } },
  };
  const xNameGap = compact ? 22 : 26;
  const yNameGap = compact ? 30 : 36;

  if (kind === "bar" || kind === "line" || kind === "area") {
    const used = new Set<string>();
    const xKey = inferCategoryKey(rows, encoding?.x, used);
    if (xKey) used.add(xKey);
    const yKey = inferNumericKey(rows, encoding?.y ?? encoding?.value, used, ["y", "value", "count", "score", "log2FC"]);
    if (yKey) used.add(yKey);
    const seriesKey = pickKey(rows, encoding?.series ?? encoding?.group, ["series", "group", "condition"]);

    const categories: string[] = [];
    const categoryIndex = new Map<string, number>();
    for (const row of rows) {
      const cat = xKey ? toText(row[xKey]) : String(categories.length + 1);
      if (!categoryIndex.has(cat)) {
        categoryIndex.set(cat, categories.length);
        categories.push(cat);
      }
    }

    const grouped = new Map<string, Array<number | null>>();
    const defaultSeriesName = yLabel || yKey || defaultValueLabel;
    for (const row of rows) {
      const sName = seriesKey ? toText(row[seriesKey]) || defaultSeriesName : defaultSeriesName;
      let arr = grouped.get(sName);
      if (!arr) {
        arr = new Array<number | null>(categories.length).fill(null);
        grouped.set(sName, arr);
      }
      const cat = xKey ? toText(row[xKey]) : "";
      const idx = categoryIndex.get(cat);
      const val = yKey ? toFiniteNumber(row[yKey]) : null;
      if (idx !== undefined && val !== null) arr[idx] = val;
    }

    const isArea = kind === "area";
    const seriesType = kind === "bar" ? ("bar" as const) : ("line" as const);
    const markLine = thresholdMarkLines(theme, options?.xThresholds, options?.yThresholds);
    const series = Array.from(grouped.entries()).map(([name, data], index) => ({
      name,
      type: seriesType,
      data,
      stack: options?.stacked ? "total" : undefined,
      smooth: seriesType === "line" ? Boolean(options?.smooth) : undefined,
      areaStyle: isArea ? { opacity: options?.stacked ? 0.26 : 0.18 } : undefined,
      itemStyle: { color: theme.palette[index % theme.palette.length] },
      label: options?.showLabels ? { show: true, position: options?.horizontal ? "right" : "top", color: theme.muted, fontSize: 10 } : undefined,
      markLine: index === 0 ? markLine : undefined,
    }));

    const showLegend = options?.showLegend ?? grouped.size > 1;
    const horizontal = Boolean(options?.horizontal);
    const categoryAxis = {
      ...baseAxis,
      type: "category" as const,
      data: categories,
      name: horizontal ? yLabel : xLabel,
      nameLocation: "middle" as const,
      nameGap: horizontal ? yNameGap : xNameGap,
    };
    const valueAxis = {
      ...baseAxis,
      type: "value" as const,
      name: horizontal ? xLabel : yLabel,
      nameLocation: "middle" as const,
      nameGap: horizontal ? xNameGap : yNameGap,
    };

    return {
      color: theme.palette,
      textStyle: baseTextStyle,
      tooltip: { ...baseTooltip, trigger: "axis" },
      legend: showLegend ? { top: 0, textStyle: { color: theme.muted, fontSize: axisLabelFontSize } } : undefined,
      grid: {
        left: 12,
        right: 16,
        top: showLegend ? 34 : 16,
        bottom: 14,
        outerBoundsMode: "same" as const,
        outerBoundsContain: "all" as const,
      },
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxis,
      series,
    };
  }

  if (kind === "pie") {
    const used = new Set<string>();
    const labelKey = inferCategoryKey(rows, encoding?.label ?? encoding?.x, used);
    if (labelKey) used.add(labelKey);
    const valKey = inferNumericKey(rows, encoding?.value ?? encoding?.y, used, ["value", "y", "count", "score", "percent"]);

    const pieData: Array<{ name: string; value: number }> = [];
    for (const row of rows) {
      const val = valKey ? toFiniteNumber(row[valKey]) : null;
      if (val === null || val < 0) continue;
      const name = labelKey ? toText(row[labelKey]) || `#${pieData.length + 1}` : `#${pieData.length + 1}`;
      pieData.push({ name, value: val });
    }

    const showLegend = options?.showLegend ?? (pieData.length > 0 && pieData.length <= 12);
    const showLabels = options?.showLabels ?? true;

    return {
      color: theme.palette,
      textStyle: baseTextStyle,
      tooltip: {
        ...baseTooltip,
        trigger: "item",
        formatter: "{b}: {c} ({d}%)",
      },
      legend: showLegend
        ? { top: 0, type: "scroll", textStyle: { color: theme.muted, fontSize: axisLabelFontSize } }
        : undefined,
      series: [
        {
          name: yLabel || xLabel || defaultShareLabel,
          type: "pie" as const,
          radius: compact ? ["36%", "66%"] : ["42%", "72%"],
          center: ["50%", showLegend ? "55%" : "50%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: theme.surface, borderWidth: 1.5 },
          label: showLabels
            ? {
                show: true,
                color: theme.muted,
                fontSize: axisLabelFontSize,
                formatter: "{b}: {d}%",
              }
            : { show: false },
          data: pieData,
        },
      ],
    };
  }

  if (kind === "radar") {
    const used = new Set<string>();
    const seriesKey = pickKey(rows, encoding?.series ?? encoding?.group, ["series", "group", "model", "sample", "condition"]);
    if (seriesKey) used.add(seriesKey);
    const xKey = pickKey(rows, encoding?.x ?? encoding?.label, ["x", "axis", "metric", "dimension", "category", "label"]);
    const yKey = pickKey(rows, encoding?.y ?? encoding?.value, ["y", "value", "score"]);

    const indicators: string[] = [];
    const indicatorMax = new Map<string, number>();
    const seriesMap = new Map<string, Map<string, number>>();

    if (xKey && yKey) {
      for (const row of rows) {
        const ind = toText(row[xKey]);
        const val = toFiniteNumber(row[yKey]);
        if (!ind || val === null) continue;
        if (!indicatorMax.has(ind)) {
          indicators.push(ind);
          indicatorMax.set(ind, val);
        } else {
          indicatorMax.set(ind, Math.max(indicatorMax.get(ind)!, val));
        }
        const sName = seriesKey ? toText(row[seriesKey]) || defaultSeriesLabel : yLabel || defaultSeriesLabel;
        let values = seriesMap.get(sName);
        if (!values) {
          values = new Map<string, number>();
          seriesMap.set(sName, values);
        }
        values.set(ind, val);
      }
    } else {
      const allKeys = collectSampleKeys(rows);
      const nameKey = seriesKey ?? pickKey(rows, undefined, ["name", "label", "x"]) ?? undefined;
      if (nameKey) used.add(nameKey);
      for (const key of allKeys) {
        if (used.has(key)) continue;
        if (rows.some((r) => toFiniteNumber(r[key]) !== null)) {
          indicators.push(key);
          indicatorMax.set(key, 0);
        }
      }
      rows.forEach((row, index) => {
        const sName = nameKey
          ? toText(row[nameKey]) || `${defaultSeriesLabel} ${index + 1}`
          : `${defaultSeriesLabel} ${index + 1}`;
        const values = new Map<string, number>();
        for (const ind of indicators) {
          const val = toFiniteNumber(row[ind]) ?? 0;
          values.set(ind, val);
          indicatorMax.set(ind, Math.max(indicatorMax.get(ind) ?? 0, val));
        }
        seriesMap.set(sName, values);
      });
    }

    const radarIndicators = indicators.map((name) => {
      const rawMax = indicatorMax.get(name) ?? 0;
      const computedMax =
        rawMax <= 0
          ? 1
          : rawMax <= 1 && rawMax > 0.25
            ? 1
            : rawMax <= 1
              ? Number((rawMax * 1.15).toPrecision(3))
              : Math.ceil(rawMax * 1.15);
      return { name, max: computedMax };
    });

    const radarData = Array.from(seriesMap.entries()).map(([name, vals], index) => {
      const color = theme.palette[index % theme.palette.length];
      return {
        name,
        value: indicators.map((ind) => vals.get(ind) ?? 0),
        itemStyle: { color },
        lineStyle: { color, width: 1.75 },
        areaStyle: { color, opacity: 0.14 },
      };
    });

    const showLegend = options?.showLegend ?? radarData.length > 1;

    return {
      color: theme.palette,
      textStyle: baseTextStyle,
      tooltip: { ...baseTooltip, trigger: "item" },
      legend: showLegend
        ? { top: 0, textStyle: { color: theme.muted, fontSize: axisLabelFontSize } }
        : undefined,
      radar: {
        indicator: radarIndicators.length > 0 ? radarIndicators : [{ name: "Metric", max: 1 }],
        center: ["50%", showLegend ? "56%" : "52%"],
        radius: compact ? "60%" : "66%",
        axisName: { color: theme.muted, fontFamily: theme.fontUi, fontSize: axisLabelFontSize },
        splitLine: { lineStyle: { color: theme.border } },
        splitArea: { show: false },
        axisLine: { lineStyle: { color: theme.borderStrong } },
      },
      series: [
        {
          type: "radar" as const,
          symbolSize: compact ? 4 : 5,
          data: radarData,
        },
      ],
    };
  }

  if (kind === "scatter") {
    const used = new Set<string>();
    const xKey = inferNumericKey(rows, encoding?.x, used, ["x", "log2FC", "log2FoldChange", "PC1", "UMAP_1"]);
    if (xKey) used.add(xKey);
    const yKey = inferNumericKey(rows, encoding?.y ?? encoding?.value, used, ["y", "negLog10Padj", "log10p", "score", "PC2", "UMAP_2"]);
    if (yKey) used.add(yKey);
    const groupKey = pickKey(rows, encoding?.group ?? encoding?.series, ["group", "sig", "significance", "cluster", "series"]);
    const labelKey = pickKey(rows, encoding?.label, ["label", "gene", "name", "symbol", "id"]);
    const sizeKey = pickKey(rows, encoding?.size, ["size", "weight", "count"]);

    const grouped = new Map<string, Array<{ value: [number, number, string, number]; name: string }>>();
    for (const row of rows) {
      const x = xKey ? toFiniteNumber(row[xKey]) : null;
      const y = yKey ? toFiniteNumber(row[yKey]) : null;
      if (x === null || y === null) continue;
      const group = groupKey ? toText(row[groupKey]) || defaultGroupLabel : defaultPointsLabel;
      const label = labelKey ? toText(row[labelKey]) : "";
      const size = sizeKey ? toFiniteNumber(row[sizeKey]) ?? 1 : 1;
      let list = grouped.get(group);
      if (!list) {
        list = [];
        grouped.set(group, list);
      }
      list.push({ value: [x, y, label, size], name: label });
    }

    const markLine = thresholdMarkLines(theme, options?.xThresholds, options?.yThresholds);
    const series = Array.from(grouped.entries()).map(([groupName, points], index) => {
      const tone = options?.highlightGroups?.[groupName];
      const color = tone ? toneColor(theme, tone) : theme.palette[index % theme.palette.length];
      return {
        name: groupName,
        type: "scatter" as const,
        data: points.map((p) => p.value),
        large: points.length > 1_500,
        largeThreshold: 1_500,
        symbolSize: sizeKey ? (val: number[]) => Math.max(4, Math.min(18, Math.sqrt(Math.max(1, val[3] ?? 1)) * 3)) : compact ? 5 : 6,
        itemStyle: { color, opacity: points.length > 2_000 ? 0.72 : 0.85 },
        label: options?.showLabels && points.length <= 40
          ? {
              show: true,
              position: "top" as const,
              color: theme.muted,
              fontSize: 10,
              formatter: (p: unknown) => {
                const val = (p as { value?: unknown[] })?.value;
                return Array.isArray(val) ? toText(val[2]) : "";
              },
            }
          : undefined,
        markLine: index === 0 ? markLine : undefined,
      };
    });

    const showLegend = options?.showLegend ?? grouped.size > 1;
    // Never hijack plain wheel scrolling in either view; require Ctrl+wheel in chat mode and keep slider zoom explicit.
    const dataZoom =
      options?.zoom && !compact
        ? [{ type: "inside" as const, zoomOnMouseWheel: "ctrl" as const, moveOnMouseWheel: false }, { type: "slider" as const, height: 14, bottom: 2 }]
        : options?.zoom && compact
          ? [{ type: "slider" as const, height: 12, bottom: 2 }]
          : undefined;

    return {
      color: theme.palette,
      textStyle: baseTextStyle,
      tooltip: {
        ...baseTooltip,
        trigger: "item",
        formatter: (params: unknown) => {
          const item = params as { seriesName?: string; value?: unknown[] };
          const val = Array.isArray(item?.value) ? item.value : [];
          const label = toText(val[2]);
          const xText = typeof val[0] === "number" ? val[0].toFixed(3).replace(/\.?0+$/, "") : toText(val[0]);
          const yText = typeof val[1] === "number" ? val[1].toFixed(3).replace(/\.?0+$/, "") : toText(val[1]);
          const header = label ? `${label} (${item.seriesName ?? ""})` : item.seriesName ?? "";
          return `${header ? `${header}\n` : ""}${xLabel || xKey || "x"}: ${xText}\n${yLabel || yKey || "y"}: ${yText}`;
        },
      },
      legend: showLegend ? { top: 0, textStyle: { color: theme.muted, fontSize: axisLabelFontSize } } : undefined,
      grid: {
        left: 12,
        right: 16,
        top: showLegend ? 34 : 16,
        bottom: dataZoom ? 42 : 14,
        outerBoundsMode: "same" as const,
        outerBoundsContain: "all" as const,
      },
      xAxis: {
        ...baseAxis,
        type: "value" as const,
        name: xLabel || xKey,
        nameLocation: "middle" as const,
        nameGap: xNameGap,
      },
      yAxis: {
        ...baseAxis,
        type: "value" as const,
        name: yLabel || yKey,
        nameLocation: "middle" as const,
        nameGap: yNameGap,
      },
      dataZoom,
      series,
    };
  }

  if (kind === "heatmap") {
    const used = new Set<string>();
    const xKey = inferCategoryKey(rows, encoding?.x, used);
    if (xKey) used.add(xKey);
    const yKey = inferCategoryKey(rows, encoding?.y, used);
    if (yKey) used.add(yKey);
    const valKey = inferNumericKey(rows, encoding?.value, used, ["value", "expr", "expression", "z", "score", "corr"]);

    const xCats: string[] = [];
    const yCats: string[] = [];
    const xMap = new Map<string, number>();
    const yMap = new Map<string, number>();
    const points: Array<[number, number, number]> = [];
    let min = Infinity;
    let max = -Infinity;

    for (const row of rows) {
      const xVal = xKey ? toText(row[xKey]) : "";
      const yVal = yKey ? toText(row[yKey]) : "";
      const num = valKey ? toFiniteNumber(row[valKey]) : null;
      if (!xVal || !yVal || num === null) continue;
      let xi = xMap.get(xVal);
      if (xi === undefined) {
        xi = xCats.length;
        xMap.set(xVal, xi);
        xCats.push(xVal);
      }
      let yi = yMap.get(yVal);
      if (yi === undefined) {
        yi = yCats.length;
        yMap.set(yVal, yi);
        yCats.push(yVal);
      }
      points.push([xi, yi, num]);
      if (num < min) min = num;
      if (num > max) max = num;
    }

    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 1;
    } else if (min === max) {
      max = min + 1;
    }

    return {
      textStyle: baseTextStyle,
      tooltip: {
        ...baseTooltip,
        trigger: "item",
        formatter: (params: unknown) => {
          const item = params as { value?: unknown[] };
          const val = Array.isArray(item?.value) ? item.value : [];
          const xName = xCats[Number(val[0])] ?? "";
          const yName = yCats[Number(val[1])] ?? "";
          return `${yName} × ${xName}: ${toText(val[2])}`;
        },
      },
      grid: {
        left: 12,
        right: 16,
        top: 16,
        bottom: compact ? 46 : 54,
        outerBoundsMode: "same" as const,
        outerBoundsContain: "all" as const,
      },
      xAxis: {
        ...baseAxis,
        type: "category" as const,
        data: xCats,
        name: xLabel,
        nameLocation: "middle" as const,
        nameGap: xNameGap,
        splitArea: { show: false },
      },
      yAxis: {
        ...baseAxis,
        type: "category" as const,
        data: yCats,
        name: yLabel,
        nameLocation: "middle" as const,
        nameGap: yNameGap,
        splitArea: { show: false },
      },
      visualMap: {
        min,
        max,
        calculable: !compact,
        orient: "horizontal",
        left: "center",
        bottom: 0,
        itemHeight: compact ? 80 : 120,
        itemWidth: 10,
        textStyle: { color: theme.muted, fontSize: 10 },
        inRange: {
          color: [theme.accentSoft || theme.surface2, theme.accent, theme.err],
        },
      },
      series: [
        {
          type: "heatmap",
          data: points,
          label: options?.showLabels ? { show: true, color: theme.text, fontSize: 10 } : undefined,
        },
      ],
    };
  }

  // boxplot: supports both pre-computed [min, q1, median, q3, max] rows and raw {group, value} observations
  const used = new Set<string>();
  const xKey = inferCategoryKey(rows, encoding?.x ?? encoding?.group, used);
  if (xKey) used.add(xKey);
  const minKey = pickKey(rows, encoding?.min, ["min"]);
  const q1Key = pickKey(rows, encoding?.q1, ["q1", "Q1"]);
  const medKey = pickKey(rows, encoding?.median, ["median", "med"]);
  const q3Key = pickKey(rows, encoding?.q3, ["q3", "Q3"]);
  const maxKey = pickKey(rows, encoding?.max, ["max"]);
  const precomputed = Boolean(minKey && q1Key && medKey && q3Key && maxKey);

  const categories: string[] = [];
  const boxData: Array<[number, number, number, number, number]> = [];
  const outliers: Array<[number, number]> = [];

  if (precomputed) {
    for (const row of rows) {
      const cat = xKey ? toText(row[xKey]) : String(categories.length + 1);
      const vMin = toFiniteNumber(row[minKey!]);
      const vQ1 = toFiniteNumber(row[q1Key!]);
      const vMed = toFiniteNumber(row[medKey!]);
      const vQ3 = toFiniteNumber(row[q3Key!]);
      const vMax = toFiniteNumber(row[maxKey!]);
      if (vMin === null || vQ1 === null || vMed === null || vQ3 === null || vMax === null) continue;
      categories.push(cat);
      boxData.push([vMin, vQ1, vMed, vQ3, vMax]);
    }
  } else {
    const valKey = inferNumericKey(rows, encoding?.y ?? encoding?.value, used, ["y", "value", "score", "expression"]);
    const groups = new Map<string, number[]>();
    for (const row of rows) {
      const cat = xKey ? toText(row[xKey]) : "All";
      const val = valKey ? toFiniteNumber(row[valKey]) : null;
      if (val === null) continue;
      let list = groups.get(cat);
      if (!list) {
        list = [];
        groups.set(cat, list);
      }
      list.push(val);
    }
    Array.from(groups.entries()).forEach(([cat, vals], catIdx) => {
      vals.sort((a, b) => a - b);
      const q1 = quantile(vals, 0.25);
      const med = quantile(vals, 0.5);
      const q3 = quantile(vals, 0.75);
      const iqr = q3 - q1;
      const lowFence = q1 - 1.5 * iqr;
      const highFence = q3 + 1.5 * iqr;
      const inliers = vals.filter((v) => v >= lowFence && v <= highFence);
      const low = inliers.length > 0 ? inliers[0]! : vals[0]!;
      const high = inliers.length > 0 ? inliers[inliers.length - 1]! : vals[vals.length - 1]!;
      for (const v of vals) {
        if (v < lowFence || v > highFence) outliers.push([catIdx, v]);
      }
      categories.push(cat);
      boxData.push([low, q1, med, q3, high]);
    });
  }

  return {
    color: theme.palette,
    textStyle: baseTextStyle,
    tooltip: { ...baseTooltip, trigger: "item" },
    grid: {
      left: 12,
      right: 16,
      top: 16,
      bottom: 14,
      outerBoundsMode: "same" as const,
      outerBoundsContain: "all" as const,
    },
    xAxis: {
      ...baseAxis,
      type: "category" as const,
      data: categories,
      name: xLabel,
      nameLocation: "middle" as const,
      nameGap: xNameGap,
    },
    yAxis: {
      ...baseAxis,
      type: "value" as const,
      name: yLabel,
      nameLocation: "middle" as const,
      nameGap: yNameGap,
    },
    series: [
      {
        name: yLabel || defaultDistributionLabel,
        type: "boxplot",
        data: boxData,
        itemStyle: { color: theme.accentSoft, borderColor: theme.accent },
      },
      ...(outliers.length > 0
        ? [
            {
              name: defaultOutliersLabel,
              type: "scatter" as const,
              data: outliers,
              symbolSize: 4,
              itemStyle: { color: theme.warn },
            },
          ]
        : []),
    ],
  };
}
