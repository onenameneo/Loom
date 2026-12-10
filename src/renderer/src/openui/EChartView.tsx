import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import {
  BarChart,
  BoxplotChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
} from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { useI18n } from "../i18n/I18nProvider";
import type { Density } from "../message/Message";
import { useChartTheme, type ChartTheme } from "./theme";

echarts.use([
  CanvasRenderer,
  BarChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  HeatmapChart,
  BoxplotChart,
  GridComponent,
  RadarComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  DataZoomComponent,
  MarkLineComponent,
]);

const LARGE_ARRAY_SAMPLE_THRESHOLD = 200;

function computeBoundedOptionSignature(option: EChartsCoreOption, theme: ChartTheme): string | null {
  try {
    return JSON.stringify(
      {
        option,
        theme: [theme.mode, theme.text, theme.muted, theme.surface, theme.border, theme.accent, theme.ok, theme.warn, theme.err],
      },
      (_key, value) => {
        if (typeof value === "function") return `[fn:${value.name || "anon"}]`;
        if (Array.isArray(value) && value.length > LARGE_ARRAY_SAMPLE_THRESHOLD) {
          const mid = value[Math.floor(value.length / 2)];
          return {
            __sampledArray: value.length,
            head: value.slice(0, 4),
            mid,
            tail: value.slice(-4),
          };
        }
        return value;
      },
    );
  } catch {
    return null;
  }
}

export function EChartView({
  buildOption,
  density = "comfortable",
  height,
  ariaLabel,
}: {
  buildOption: (theme: ChartTheme) => EChartsCoreOption;
  density?: Density;
  height?: number;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const lastOptionSigRef = useRef<string | null>(null);
  const theme = useChartTheme();
  const [initError, setInitError] = useState(false);

  const resolvedHeight = height ?? (density === "compact" ? 210 : 280);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let instance: EChartsType | null = null;
    try {
      instance = echarts.init(el, undefined, { renderer: "canvas" });
      chartRef.current = instance;
      lastOptionSigRef.current = null;
      setInitError(false);
    } catch {
      setInitError(true);
      return;
    }

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            instance?.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      chartRef.current = null;
      lastOptionSigRef.current = null;
      instance?.dispose();
    };
  }, []);

  useEffect(() => {
    let instance = chartRef.current;
    if (!instance && containerRef.current) {
      try {
        instance = echarts.init(containerRef.current, undefined, { renderer: "canvas" });
        chartRef.current = instance;
        lastOptionSigRef.current = null;
      } catch {
        setInitError(true);
        return;
      }
    }
    if (!instance) return;
    try {
      const option = buildOption(theme);
      const sig = computeBoundedOptionSignature(option, theme);
      if (sig !== null && sig === lastOptionSigRef.current) {
        setInitError(false);
        return;
      }
      lastOptionSigRef.current = sig;
      instance.setOption(option, { notMerge: true });
      setInitError(false);
    } catch {
      lastOptionSigRef.current = null;
      setInitError(true);
    }
  }, [buildOption, theme]);

  return (
    <div className="oui-chart__viewport">
      <div
        ref={containerRef}
        className="oui-chart__canvas nodrag"
        role="img"
        aria-label={ariaLabel}
        hidden={initError}
        style={{ height: resolvedHeight }}
      />
      {initError && (
        <div
          className="oui-chart__unavailable"
          role="status"
          aria-label={ariaLabel}
          style={{ height: resolvedHeight }}
        >
          <span>{t("message.openuiChartRenderError")}</span>
        </div>
      )}
    </div>
  );
}
