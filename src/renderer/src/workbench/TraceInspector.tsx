import { ChevronRight, Copy, History, ListFilter } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readUsageFacts, type AgentMetricTotals } from "../../../common/telemetry";
import { useI18n, type TranslationKey } from "../i18n/I18nProvider";
import { LoomSearchableSelect } from "../ui/controls";
import { Disclosure } from "../ui/Disclosure";
import type { TraceClientState, TraceRecordDto, TraceSpanDto } from "./traceState";
import "./traceInspector.css";

function spanDurationMs(span: Pick<TraceSpanDto, "startedAt" | "endedAt">) {
  if (typeof span.startedAt !== "number" || typeof span.endedAt !== "number") return "…";
  const ms = span.endedAt - span.startedAt;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function modelLabel(span: TraceSpanDto) {
  const model = span.attributes?.model as { provider?: string; id?: string } | undefined;
  if (model?.provider && model?.id) return `${model.provider}/${model.id}`;
  return span.name;
}

function formatTokenCount(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000) return `${(Math.round((value / 1_000_000 + Number.EPSILON) * 100) / 100).toFixed(2)}M`;
  if (absolute >= 1_000) return `${(Math.round((value / 1_000 + Number.EPSILON) * 100) / 100).toFixed(2)}K`;
  return Math.round(value).toLocaleString();
}

function traceText(value: unknown, fallback = "—") {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "text" in value && typeof (value as { text?: unknown }).text === "string") {
    const { text, truncated } = value as { text: string; truncated?: boolean };
    return `${text}${truncated ? "\n[TRUNCATED]" : ""}`;
  }
  if (value == null) return fallback;
  return JSON.stringify(value, null, 2);
}

function textFromContent(content: unknown) {
  if (!Array.isArray(content)) return traceText(content);
  return content.map((part: any) => {
    if (part?.type === "text") return traceText(part.text, "");
    if (part?.type === "image") return `[image: ${part.mimeType ?? "unknown"}]`;
    if (part?.type === "toolCall") return `tool call: ${traceText(part.name, "tool")}\nid: ${traceText(part.id, "—")}\narguments: ${JSON.stringify(part.arguments ?? {}, null, 2)}`;
    return JSON.stringify(part);
  }).join("\n");
}

function textFromTraceMessage(message: any) {
  const preview = traceText(message?.text, "");
  const content = textFromContent(message?.content);
  const body = [preview, content === "—" ? "" : content].filter((line) => typeof line === "string" && line.trim().length > 0);
  if (body.length > 0) return body.join("\n");
  if (Array.isArray(message?.contentParts) && message.contentParts.length > 0) return `[content parts: ${message.contentParts.join(", ")}]`;
  return "—";
}

function isSkillMessage(message: any) {
  return message?.role === "user" && typeof message?.content === "string" && message.content.startsWith("[Loom skill context]");
}

function CopyButton({ value, label }: { value: unknown; label: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(typeof value === "string" ? value : JSON.stringify(value, null, 2));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };
  return <button type="button" className="workbench-trace__action" aria-label={t("trace.copy", { label })} onClick={copy}><Copy size={13} aria-hidden="true" />{copied ? t("common.copied") : t("common.copy")}</button>;
}

type Translate = ReturnType<typeof useI18n>["t"];
const statusKeys: Record<string, TranslationKey> = { ok: "workbench.completed", pending: "trace.pending", aborted: "trace.aborted", error: "trace.failed", failed: "trace.failed" };
const operationKeys: Record<string, TranslationKey> = { send: "trace.send", regenerate: "trace.regenerate", "edit-resend": "trace.edit" };
const failed = (status: string) => ["error", "failed", "aborted"].includes(status);

function runLabel(run: TraceRecordDto, t: Translate) {
  const messages = run.spans.find(span => span.kind === "llm_call")?.attributes.messages;
  const prompt = Array.isArray(messages) && [...messages].reverse().find(message => message?.role === "user" && !isSkillMessage(message) && !traceText(message.text, "").startsWith("[Loom skill context]"));
  const title = prompt && textFromTraceMessage(prompt).split("\n").find(line => line.trim());
  return title && title !== "—" ? title : operationKeys[run.operation] ? t(operationKeys[run.operation]) : run.operation;
}

function stepLabel(span: TraceSpanDto, t: Translate) {
  if (span.kind === "llm_call") return `${t("workbench.llmCall")} · ${modelLabel(span)}`;
  if (span.kind === "compaction") return t("trace.compaction");
  return span.name;
}

function Fold({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <Disclosure open={open} onOpenChange={setOpen} trigger={<button type="button" className="workbench-trace__fold"><ChevronRight size={14} aria-hidden="true" />{label}</button>}>
    {open && children}
  </Disclosure>;
}

function Reading({ label, value, code = false }: { label: string; value: string; code?: boolean }) {
  return <section aria-label={label} className="workbench-trace__reading">
    <header><h4>{label}</h4><CopyButton label={label} value={value} /></header>
    <pre data-code={code}>{value}</pre>
  </section>;
}

function Usage({ value }: { value: unknown }) {
  const { t } = useI18n();
  const usage = readUsageFacts(value);
  if (!usage) return null;
  return <dl className="workbench-trace__facts">
    {(["total", "input", "output", "cacheRead", "cacheWrite", "reasoning"] as const).map(key => usage[key] != null && <div key={key}><dt>{t(`trace.${key}`)}</dt><dd>{formatTokenCount(usage[key])}</dd></div>)}
    {usage.cost && <div><dt>{t("trace.cost")}</dt><dd>${usage.cost.total.toFixed(4)}</dd></div>}
    <div><dt>{t("trace.accounting")}</dt><dd>{t(usage.source === "estimated" ? "trace.estimated" : "trace.provider")}</dd></div>
  </dl>;
}

function StepDetail({ span, index }: { span: TraceSpanDto; index: number }) {
  const { t } = useI18n();
  const attrs = span.attributes;
  const llm = span.kind === "llm_call";
  const messages = Array.isArray(attrs.messages) ? attrs.messages : [];
  const latest = messages[messages.length - 1];
  const output = llm ? attrs.response : attrs.result;
  return <article className="workbench-trace__detail" aria-label={t("trace.step", { n: index + 1 })}>
    <small>{t("trace.step", { n: index + 1 })}</small><h3>{stepLabel(span, t)}</h3>
    {llm || span.kind === "tool" ? <>
      <Reading label={t("trace.input")} code={!llm} value={llm ? latest ? textFromTraceMessage(latest) : traceText(attrs.systemPrompt) : JSON.stringify(attrs.arguments, null, 2) ?? "—"} />
      <Reading label={t("trace.output")} value={textFromContent(output ?? attrs.error ?? attrs.reason ?? t(span.status === "pending" ? "trace.waiting" : "trace.missing"))} />
      {llm && <Fold label={t("trace.context")}>
        {attrs.systemPrompt != null && <Reading label={t("workbench.copySystemPrompt")} value={traceText(attrs.systemPrompt)} />}
        {messages.map((message, i) => <Reading key={i} label={`${i + 1} · ${message?.role ?? t("workbench.copyMessage")}`} value={textFromTraceMessage(message)} />)}
        {attrs.tools != null && <Reading label={t("workbench.copyTools")} value={JSON.stringify(attrs.tools, null, 2)} code />}
        {attrs.options != null && <Reading label={t("trace.options")} value={JSON.stringify(attrs.options, null, 2)} code />}
      </Fold>}
    </> : <Reading label={t("trace.diagnostics")} value={JSON.stringify(attrs, null, 2)} code />}
    {attrs.usage != null && <Fold label={t("trace.usage")}><Usage value={attrs.usage} /></Fold>}
    <Fold label={t("trace.rawStep")}><Reading label={t("trace.rawStep")} value={JSON.stringify(span, null, 2)} code /></Fold>
  </article>;
}

function RunView({ run, jumpToFailure }: { run: TraceRecordDto; jumpToFailure: boolean }) {
  const { t, locale } = useI18n();
  const steps = run.spans.filter(span => span.kind !== "turn").sort((a, b) => a.startedAt - b.startedAt);
  const firstFailure = steps.find(span => failed(span.status));
  const failureCount = steps.filter(span => failed(span.status)).length;
  const [stepId, setStepId] = useState(() => (jumpToFailure ? firstFailure : undefined)?.spanId ?? steps[0]?.spanId);
  const step = steps.find(span => span.spanId === stepId) ?? steps[0];
  return <>
    <header className="workbench-trace__header"><div className="workbench-trace__meta"><span data-status={run.status}>{statusKeys[run.status] ? t(statusKeys[run.status]) : run.status}</span>{!failed(run.status) && failureCount > 0 && <span data-status="error">{t("trace.failedSteps", { count: failureCount })}</span>}<time dateTime={new Date(run.startedAt).toISOString()}>{new Date(run.startedAt).toLocaleString(locale)}</time><span>{spanDurationMs(run)}</span></div>
      <h2>{runLabel(run, t)}</h2>{run.truncated && <small>{t("trace.truncated")}</small>}
    </header>
    <div className="workbench-trace__workspace">
      <nav aria-label={t("trace.steps")}><header><h3>{t("trace.steps")} <small>{steps.length}</small></h3>{firstFailure && <button type="button" className="workbench-trace__action" onClick={() => setStepId(firstFailure.spanId)}>{t("trace.jump")}</button>}</header>
        <ol>{steps.map((item, index) => <li key={item.spanId}><button type="button" aria-current={step === item ? "step" : undefined} onClick={() => setStepId(item.spanId)}>
          <small>{String(index + 1).padStart(2, "0")}</small><span title={stepLabel(item, t)}>{stepLabel(item, t)}</span><small data-status={item.status}>{statusKeys[item.status] ? t(statusKeys[item.status]) : item.status}</small><small>{spanDurationMs(item)}</small>
        </button></li>)}</ol>
      </nav>
      {step ? <StepDetail key={step.spanId} span={step} index={steps.indexOf(step)} /> : <p>{t("trace.noSteps")}</p>}
    </div>
    <Fold label={t("trace.rawRun")}><Reading label={t("trace.rawRun")} value={JSON.stringify(run, null, 2)} code /></Fold>
  </>;
}

function RunBrowser({ runs }: { runs: TraceRecordDto[] }) {
  const { t, locale } = useI18n();
  const [errorsOnly, setErrorsOnly] = useState(false);
  const visible = errorsOnly ? runs.filter(run => failed(run.status) || run.spans.some(span => failed(span.status))) : runs;
  const [runId, setRunId] = useState(runs[0]?.turnId);
  const selected = visible.find(run => run.turnId === runId) ?? visible[0];
  const options = visible.map(run => ({ value: run.turnId, label: runLabel(run, t), secondary: `${new Date(run.startedAt).toLocaleString(locale)} · ${statusKeys[run.status] ? t(statusKeys[run.status]) : run.status}`, keywords: [run.turnId, run.operation, ...run.spans.map(span => span.name)].join(" ") }));
  const newest = runs[0]?.turnId;
  return <>
    <div className="workbench-trace__history">
      <header><h3><History size={14} aria-hidden="true" />{t("trace.runs")} <small>{visible.length}</small></h3>
        <div className="workbench-trace__actions">
          {newest && selected?.turnId !== newest && <button type="button" className="workbench-trace__action" onClick={() => { setErrorsOnly(false); setRunId(newest); }}>{t("trace.latest")}</button>}
          <button type="button" className="workbench-trace__action" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}><ListFilter size={14} aria-hidden="true" />{t("trace.failures")}</button>
        </div>
      </header>
      <LoomSearchableSelect value={selected?.turnId ?? ""} options={options} onValueChange={setRunId} ariaLabel={t("trace.runs")} placeholder={t("trace.empty")} emptyLabel={t("trace.empty")} searchPlaceholder={t("trace.search")} />
    </div>
    {selected ? <RunView key={`${errorsOnly}-${selected.turnId}`} run={selected} jumpToFailure={errorsOnly} /> : <p>{t("trace.empty")}</p>}
  </>;
}

function LifetimeMetrics({ nodeId, lastCompleted }: { nodeId: string; lastCompleted: number }) {
  const { t } = useI18n();
  const [metrics, setMetrics] = useState<AgentMetricTotals | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    window.api.canvas.metrics(nodeId).then(result => {
      if (active) { setMetrics(result); setUnavailable(!result); }
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [nodeId, lastCompleted]);
  if (!metrics) return <p role="status">{t(unavailable ? "trace.unavailable" : "trace.loading")}</p>;
  return <><dl className="workbench-trace__facts">
      <div><dt>{t("trace.runs")}</dt><dd>{metrics.turns}</dd></div><div><dt>{t("workbench.llmCall")}</dt><dd>{metrics.llmRequests}</dd></div><div><dt>{t("trace.tools")}</dt><dd>{metrics.toolCalls}</dd></div>
      <div><dt>{t("trace.duration")}</dt><dd>{(metrics.durationMs / 1000).toFixed(1)}s</dd></div><div><dt>{t("telemetry.firstToken")}</dt><dd>{metrics.ttftSamples ? `${(metrics.ttftMs / metrics.ttftSamples / 1000).toFixed(1)}s` : "—"}</dd></div>
      <div><dt>{t("telemetry.outputRate")}</dt><dd>{metrics.outputTokensPerSecond.toFixed(1)} tok/s</dd></div>
    </dl><Usage value={metrics.usage} /></>;
}


export function TraceInspector({ trace }: { trace: TraceClientState }) {
  const { t } = useI18n();
  const runs = trace.order.map(id => trace.recordsByTurnId[id]).sort((a, b) => b.startedAt - a.startedAt);
  return <div className="workbench-trace">
    {runs.length ? <RunBrowser runs={runs} /> : <p>{t("workbench.noTrace")}</p>}
    {typeof window.api?.canvas?.metrics === "function" && <Fold label={t("trace.lifetime")}>
      <LifetimeMetrics nodeId={trace.nodeId} lastCompleted={Math.max(0, ...runs.map(run => run.endedAt ?? 0))} />
    </Fold>}
  </div>;
}
