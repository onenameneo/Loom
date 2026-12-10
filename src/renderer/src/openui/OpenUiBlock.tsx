import "./runtimeGuard";
import { Component, memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { BuiltinActionType, createParser, type ActionEvent, type OpenUIError, type ParseResult } from "@openuidev/lang-core";
import { Renderer } from "@openuidev/react-lang";
import { Code2, Eye } from "lucide-react";
import type { FileArtifactRef } from "../../../common/fileArtifacts";
import { useI18n } from "../i18n/I18nProvider";
import { CodeBlock } from "../message/CodeBlock";
import type { Density } from "../message/Message";
import { OpenUiVisualContext, visualLibrary } from "./visualLibrary";

const visualStaticParser = createParser(visualLibrary.toJSONSchema(), visualLibrary.root);

class OpenUiErrorBoundary extends Component<
  { fallback: ReactNode; resetKey: string; onError?: () => void; children: ReactNode },
  { failed: boolean; prevResetKey: string }
> {
  state = { failed: false, prevResetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    nextProps: { resetKey: string },
    prevState: { failed: boolean; prevResetKey: string },
  ) {
    if (nextProps.resetKey !== prevState.prevResetKey) {
      return { failed: false, prevResetKey: nextProps.resetKey };
    }
    return null;
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function hasFatalParseErrors(result: ParseResult | null): boolean {
  if (!result || !result.root) return true;
  return result.meta.errors.some((error) => error.severity !== "warning");
}

function formatFormStateLines(formState: Record<string, unknown> | undefined, formName?: string): string[] {
  if (!formState) return [];
  const bucket =
    formName &&
    formState[formName] &&
    typeof formState[formName] === "object" &&
    !Array.isArray(formState[formName])
      ? (formState[formName] as Record<string, unknown>)
      : formState;
  const lines: string[] = [];
  for (const [key, raw] of Object.entries(bucket)) {
    const val =
      raw && typeof raw === "object" && !Array.isArray(raw) && "value" in raw && "componentType" in raw
        ? (raw as { value: unknown }).value
        : raw;
    if (val === undefined || val === null || val === "") continue;
    lines.push(`- ${key}: ${typeof val === "object" ? JSON.stringify(val) : String(val)}`);
  }
  return lines;
}

function formatFollowUpMessage(event: ActionEvent): string {
  const header = event.humanFriendlyMessage?.trim() || (event.formName ? `Submitted ${event.formName}` : "Continue");
  const lines = formatFormStateLines(event.formState, event.formName);
  const rawContext = event.params?.context;
  if (typeof rawContext === "string" && rawContext.trim()) {
    lines.unshift(`- context: ${rawContext.trim()}`);
  }
  return lines.length > 0 ? `${header}\n\n${lines.join("\n")}` : header;
}

export const OpenUiBlock = memo(function OpenUiBlock({
  code,
  streaming = false,
  density = "comfortable",
  artifacts = [],
  onArtifactOpen,
  onFollowUpSubmit,
}: {
  code: string;
  streaming?: boolean;
  density?: Density;
  artifacts?: FileArtifactRef[];
  onArtifactOpen?: (id: string) => void;
  onFollowUpSubmit?: (text: string) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [showSource, setShowSource] = useState(false);
  const [runtimeFailedCode, setRuntimeFailedCode] = useState<string | null>(null);
  const [parseFailedCode, setParseFailedCode] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const onArtifactOpenRef = useRef(onArtifactOpen);
  onArtifactOpenRef.current = onArtifactOpen;
  const stableOnArtifactOpen = useCallback((id: string) => {
    onArtifactOpenRef.current?.(id);
  }, []);
  const onFollowUpSubmitRef = useRef(onFollowUpSubmit);
  onFollowUpSubmitRef.current = onFollowUpSubmit;

  const staticCheck = useMemo(() => {
    if (streaming) return null;
    try {
      return visualStaticParser.parse(code);
    } catch {
      return null;
    }
  }, [code, streaming]);

  const staticInvalid = !streaming && hasFatalParseErrors(staticCheck);
  const runtimeFailed = runtimeFailedCode === code;
  const parseFailed = parseFailedCode === code;

  const handleParseResult = useCallback(
    (result: ParseResult | null) => {
      if (streaming) {
        if (result?.root) {
          setParseFailedCode((prev) => (prev === code ? null : prev));
        }
        return;
      }
      setParseFailedCode(hasFatalParseErrors(result) ? code : null);
    },
    [code, streaming],
  );

  const handleError = useCallback(
    (errors: OpenUIError[]) => {
      if (streaming) return;
      if (errors.some((error) => error.severity !== "warning")) {
        setParseFailedCode(code);
      }
    },
    [code, streaming],
  );

  const hasArtifactOpen = Boolean(onArtifactOpen);
  const canSubmitFollowUp = Boolean(onFollowUpSubmit) && !streaming && !submitting;

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (streaming || submittingRef.current) return;
      if (event.type !== BuiltinActionType.ContinueConversation) return;
      const submitFn = onFollowUpSubmitRef.current;
      if (!submitFn) return;
      const text = formatFollowUpMessage(event);
      if (!text) return;
      submittingRef.current = true;
      setSubmitting(true);
      void Promise.resolve(submitFn(text)).finally(() => {
        submittingRef.current = false;
        setSubmitting(false);
      });
    },
    [streaming],
  );

  const contextValue = useMemo(
    () => ({
      density,
      artifacts,
      onArtifactOpen: hasArtifactOpen ? stableOnArtifactOpen : undefined,
      canSubmitFollowUp,
    }),
    [artifacts, canSubmitFollowUp, density, hasArtifactOpen, stableOnArtifactOpen],
  );

  const degraded = !streaming && (staticInvalid || parseFailed || runtimeFailed);

  const fallbackView = (
    <div className="oui-block__source">
      <div className="oui-block__fallback-notice" role="status">
        {t("message.openuiFallback")}
      </div>
      <CodeBlock code={code} lang="openui" />
    </div>
  );

  if (degraded) {
    return (
      <div className={`oui-block oui-block--${density} nodrag`}>
        {fallbackView}
      </div>
    );
  }

  const toggleButton = (
    <button
      type="button"
      className="oui-block__toggle nodrag"
      aria-pressed={showSource}
      onClick={() => setShowSource((prev) => !prev)}
    >
      {showSource ? <Eye size={12} aria-hidden="true" /> : <Code2 size={12} aria-hidden="true" />}
      <span>{showSource ? t("message.openuiViewVisual") : t("message.openuiViewSource")}</span>
    </button>
  );

  return (
    <div className={`oui-block oui-block--${density} nodrag`}>
      {streaming && (
        <div className="oui-block__header">
          <span className="oui-block__title">
            <span className="oui-block__streaming-dot" aria-hidden="true" />
            <span>{t("message.openuiStreaming")}</span>
          </span>
          <div className="oui-block__actions">{toggleButton}</div>
        </div>
      )}

      {showSource && (
        <div className="oui-block__source">
          <CodeBlock code={code} lang="openui" />
        </div>
      )}

      <div className="oui-block__body" hidden={showSource} aria-hidden={showSource || undefined}>
        <OpenUiErrorBoundary
          resetKey={`${code}:${streaming ? "1" : "0"}`}
          fallback={fallbackView}
          onError={() => setRuntimeFailedCode(code)}
        >
          <OpenUiVisualContext.Provider value={contextValue}>
            <Renderer
              response={code}
              library={visualLibrary}
              isStreaming={streaming}
              onAction={handleAction}
              onParseResult={handleParseResult}
              onError={handleError}
              publishObservability={false}
            />
          </OpenUiVisualContext.Provider>
        </OpenUiErrorBoundary>
      </div>

      {!streaming && <div className="oui-block__footer">{toggleButton}</div>}
    </div>
  );
});
