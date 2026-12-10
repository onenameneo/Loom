import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { isElementNode } from "@openuidev/lang-core";
import { defineComponent } from "@openuidev/react-lang";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  ChartPropsSchema,
  DataTablePropsSchema,
  MetricCardPropsSchema,
  MetricGridPropsSchema,
  SummaryCardPropsSchema,
  visualComponentSpecs,
  type DataTableCell,
  type DataTableColumn,
  type DataTableRow,
  type MetricCardProps,
} from "../../../common/openui/spec";
import { useI18n } from "../i18n/I18nProvider";
import { artifactForPath } from "../message/fileArtifacts";
import { EChartView } from "./EChartView";
import { buildEChartOption, type ChartDataRow, type ChartDefaultLabels } from "./chartOptions";
import type { ChartTheme } from "./theme";
import { useOpenUiVisualContext } from "./visualContext";

function MetricCardView({ label, value, unit, delta, tone = "neutral" }: MetricCardProps) {
  return (
    <div className={`oui-metric oui-metric--tone-${tone}`}>
      <div className="oui-metric__label">{label}</div>
      <div className="oui-metric__value-row">
        <span className="oui-metric__value">{String(value)}</span>
        {unit && <span className="oui-metric__unit">{unit}</span>}
      </div>
      {delta && <div className="oui-metric__delta">{delta}</div>}
    </div>
  );
}

export const MetricCardDef = defineComponent({
  name: visualComponentSpecs.MetricCard.name,
  props: MetricCardPropsSchema,
  description: visualComponentSpecs.MetricCard.description,
  component: ({ props, bindSource }) => (
    <div {...bindSource?.()}>
      <MetricCardView {...props} />
    </div>
  ),
});

export const MetricGridDef = defineComponent({
  name: visualComponentSpecs.MetricGrid.name,
  props: MetricGridPropsSchema,
  description: visualComponentSpecs.MetricGrid.description,
  component: ({ props, renderNode, bindSource }) => {
    const cols = props.columns ? `oui-metric-grid--cols-${Math.min(4, Math.max(1, props.columns))}` : "";
    return (
      <div className={`oui-metric-grid ${cols}`.trim()} {...bindSource?.()}>
        {props.items.map((item, index) => (
          <Fragment key={index}>
            {isElementNode(item) ? renderNode(item) : <MetricCardView {...item} />}
          </Fragment>
        ))}
      </div>
    );
  },
});

export const SummaryCardDef = defineComponent({
  name: visualComponentSpecs.SummaryCard.name,
  props: SummaryCardPropsSchema,
  description: visualComponentSpecs.SummaryCard.description,
  component: ({ props, bindSource }) => {
    const tone = props.tone ?? "neutral";
    return (
      <article className={`oui-summary oui-summary--tone-${tone}`} {...bindSource?.()}>
        <header className="oui-summary__header">
          <h5 className="oui-summary__title" {...bindSource?.("title")}>
            {props.title}
          </h5>
          {props.badge && <span className="oui-summary__badge">{props.badge}</span>}
        </header>
        <p className="oui-summary__body" {...bindSource?.("body")}>
          {props.body}
        </p>
        {props.source && <div className="oui-summary__source">{props.source}</div>}
      </article>
    );
  },
});

interface NormalizedCol {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  index: number;
}

function normalizeColumn(col: DataTableColumn, index: number): NormalizedCol {
  if (typeof col === "string") return { key: col, label: col, index };
  return { key: col.key, label: col.label, align: col.align, index };
}

function cellValue(row: DataTableRow, col: NormalizedCol): DataTableCell {
  if (Array.isArray(row)) return row[col.index] ?? null;
  return row[col.key] ?? row[col.label] ?? null;
}

function formatCell(value: DataTableCell): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function numericValue(value: DataTableCell): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export const DataTableDef = defineComponent({
  name: visualComponentSpecs.DataTable.name,
  props: DataTablePropsSchema,
  description: visualComponentSpecs.DataTable.description,
  component: ({ props, bindSource }) => {
    const { t } = useI18n();
    const sortable = props.sortable ?? true;
    const [sort, setSort] = useState<{ index: number; dir: "asc" | "desc" } | null>(null);

    const columns = useMemo(
      () => props.columns.map((col, idx) => normalizeColumn(col, idx)),
      [props.columns],
    );

    const numericColumns = useMemo(() => {
      const result = new Set<number>();
      for (const col of columns) {
        if (col.align === "right") {
          result.add(col.index);
          continue;
        }
        if (col.align) continue;
        const nonNull = props.rows.map((r) => cellValue(r, col)).filter((v) => v !== null && v !== undefined && v !== "");
        if (nonNull.length > 0 && nonNull.every((v) => numericValue(v) !== null)) {
          result.add(col.index);
        }
      }
      return result;
    }, [columns, props.rows]);

    const sortedRows = useMemo(() => {
      if (!sort) return props.rows;
      const col = columns[sort.index];
      if (!col) return props.rows;
      const factor = sort.dir === "asc" ? 1 : -1;
      return [...props.rows].sort((a, b) => {
        const av = cellValue(a, col);
        const bv = cellValue(b, col);
        if (av === null || av === undefined) return bv === null || bv === undefined ? 0 : 1;
        if (bv === null || bv === undefined) return -1;
        const an = numericValue(av);
        const bn = numericValue(bv);
        if (an !== null && bn !== null) return (an - bn) * factor;
        return String(av).localeCompare(String(bv), undefined, { numeric: true }) * factor;
      });
    }, [columns, props.rows, sort]);

    const cycleSort = (index: number) => {
      if (!sortable) return;
      setSort((prev) => {
        if (!prev || prev.index !== index) return { index, dir: "asc" };
        if (prev.dir === "asc") return { index, dir: "desc" };
        return null;
      });
    };

    return (
      <div className="oui-table" {...bindSource?.()}>
        {props.caption && <div className="oui-table__caption">{props.caption}</div>}
        <div className="oui-table__scroll nodrag">
          <table className="oui-table__grid">
            <thead>
              <tr>
                {columns.map((col) => {
                  const isHighlighted =
                    props.highlightColumn !== undefined &&
                    (props.highlightColumn === col.key || props.highlightColumn === col.label);
                  const isNumeric = numericColumns.has(col.index);
                  const alignClass = col.align === "center" ? "oui-table__cell--center" : isNumeric ? "oui-table__cell--num" : "";
                  const sortDir = sort?.index === col.index ? sort.dir : null;
                  const ariaSort = sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : "none";
                  return (
                    <th
                      key={`${col.key}-${col.index}`}
                      scope="col"
                      aria-sort={sortable ? ariaSort : undefined}
                      className={`${alignClass} ${isHighlighted ? "oui-table__cell--highlight" : ""}`.trim()}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          className="oui-table__sort nodrag"
                          aria-label={t("message.openuiTableSort", { column: col.label })}
                          data-sort={ariaSort}
                          onClick={() => cycleSort(col.index)}
                        >
                          <span>{col.label}</span>
                          <span className="oui-table__sort-icon" aria-hidden="true">
                            {sortDir === "asc" ? (
                              <ArrowUp size={12} />
                            ) : sortDir === "desc" ? (
                              <ArrowDown size={12} />
                            ) : (
                              <ArrowUpDown size={11} />
                            )}
                          </span>
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {columns.map((col) => {
                    const isHighlighted =
                      props.highlightColumn !== undefined &&
                      (props.highlightColumn === col.key || props.highlightColumn === col.label);
                    const isNumeric = numericColumns.has(col.index);
                    const alignClass = col.align === "center" ? "oui-table__cell--center" : isNumeric ? "oui-table__cell--num" : "";
                    return (
                      <td
                        key={`${col.key}-${col.index}`}
                        className={`${alignClass} ${isHighlighted ? "oui-table__cell--highlight" : ""}`.trim()}
                      >
                        {formatCell(cellValue(row, col))}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  },
});

export const ChartDef = defineComponent({
  name: visualComponentSpecs.Chart.name,
  props: ChartPropsSchema,
  description: visualComponentSpecs.Chart.description,
  component: ({ props, bindSource }) => {
    const { t } = useI18n();
    const { density, artifacts, onArtifactOpen } = useOpenUiVisualContext();
    const inlineRows: ChartDataRow[] = useMemo(() => (Array.isArray(props.data) ? props.data : []), [props.data]);

    const resolvedArtifact = useMemo(() => {
      if (!props.dataRef) return undefined;
      const trimmed = props.dataRef.trim();
      if (!trimmed) return undefined;
      return artifacts.find((item) => item.id === trimmed) ?? artifactForPath(trimmed, artifacts);
    }, [artifacts, props.dataRef]);

    const [remoteState, setRemoteState] = useState<{
      status: "idle" | "loading" | "ready" | "error";
      rows: ChartDataRow[];
      truncated?: boolean;
      error?: string;
    }>({ status: "idle", rows: [] });

    useEffect(() => {
      if (!props.dataRef) {
        setRemoteState({ status: "idle", rows: [] });
        return;
      }
      if (!resolvedArtifact) {
        setRemoteState({
          status: "error",
          rows: [],
          error: t("message.openuiChartUnregistered", { ref: props.dataRef }),
        });
        return;
      }
      if (resolvedArtifact.status !== "available") {
        setRemoteState({
          status: "error",
          rows: [],
          error: t("message.openuiChartDataError", { reason: resolvedArtifact.error || resolvedArtifact.status }),
        });
        return;
      }
      const readTableData = window.api?.artifacts?.readTableData;
      if (!readTableData) {
        setRemoteState({
          status: "error",
          rows: [],
          error: t("message.openuiChartDataError", { reason: "bridge-unavailable" }),
        });
        return;
      }

      let cancelled = false;
      setRemoteState({ status: "loading", rows: [] });
      void readTableData(resolvedArtifact.id)
        .then((result) => {
          if (cancelled) return;
          if (!result.ok || !result.rows) {
            setRemoteState({
              status: "error",
              rows: [],
              error: t("message.openuiChartDataError", { reason: result.message || result.error || "invalid-data" }),
            });
            return;
          }
          setRemoteState({
            status: "ready",
            rows: result.rows,
            truncated: result.truncated,
          });
        })
        .catch((error) => {
          if (cancelled) return;
          setRemoteState({
            status: "error",
            rows: [],
            error: t("message.openuiChartDataError", {
              reason: error instanceof Error ? error.message : String(error),
            }),
          });
        });

      return () => {
        cancelled = true;
      };
    }, [props.dataRef, resolvedArtifact, t]);

    const rows = props.dataRef ? remoteState.rows : inlineRows;

    const chartLabels = useMemo<ChartDefaultLabels>(
      () => ({
        value: t("message.openuiChartDefaultValue"),
        share: t("message.openuiChartDefaultShare"),
        series: t("message.openuiChartDefaultSeries"),
        points: t("message.openuiChartDefaultPoints"),
        defaultGroup: t("message.openuiChartDefaultGroup"),
        distribution: t("message.openuiChartDefaultDistribution"),
        outliers: t("message.openuiChartDefaultOutliers"),
      }),
      [t],
    );

    const buildOption = useCallback(
      (theme: ChartTheme) =>
        buildEChartOption({
          kind: props.kind,
          rows,
          xLabel: props.xLabel,
          yLabel: props.yLabel,
          encoding: props.encoding,
          options: props.options,
          theme,
          density,
          labels: chartLabels,
        }),
      [chartLabels, density, props.encoding, props.kind, props.options, props.xLabel, props.yLabel, rows],
    );

    return (
      <section className="oui-chart" {...bindSource?.()}>
        <header className="oui-chart__header">
          <h5 className="oui-chart__title" {...bindSource?.("title")}>
            {props.title}
          </h5>
          {props.subtitle && (
            <p className="oui-chart__subtitle" {...bindSource?.("subtitle")}>
              {props.subtitle}
            </p>
          )}
        </header>
        {props.dataRef && remoteState.status === "loading" ? (
          <div className="oui-chart__status" role="status">
            <span>{t("message.openuiChartLoading")}</span>
          </div>
        ) : props.dataRef && remoteState.status === "error" ? (
          <div className="oui-chart__status oui-chart__status--error" role="status">
            <span>{remoteState.error}</span>
            {resolvedArtifact && resolvedArtifact.status === "available" && onArtifactOpen && (
              <button
                type="button"
                className="oui-chart__status-action nodrag"
                onClick={() => onArtifactOpen(resolvedArtifact.id)}
              >
                {t("message.openuiOpenSourceFile")}
              </button>
            )}
          </div>
        ) : rows.length > 0 ? (
          <>
            <EChartView
              buildOption={buildOption}
              density={density}
              height={props.options?.height}
              ariaLabel={props.title}
            />
            {remoteState.truncated && (
              <div className="oui-chart__status" role="status">
                <span>{t("message.openuiChartTruncated", { rows: rows.length })}</span>
                {resolvedArtifact && onArtifactOpen && (
                  <button
                    type="button"
                    className="oui-chart__status-action nodrag"
                    onClick={() => onArtifactOpen(resolvedArtifact.id)}
                  >
                    {t("message.openuiOpenSourceFile")}
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="oui-chart__status" role="status">
            <span>{t("message.openuiChartEmpty")}</span>
          </div>
        )}
      </section>
    );
  },
});
