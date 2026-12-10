import { Component, lazy, Suspense, useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ResearchChoiceCardData } from "../../../common/researchChoices";
import type { CanvasNodeDto } from "../env";
import { useI18n } from "../i18n/I18nProvider";

const Surface = lazy(() => import("./ResearchChoiceSurface"));

class SurfaceBoundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function ResearchChoiceCard({
  card,
  nodeId,
  onOpenChild,
}: {
  card: ResearchChoiceCardData;
  nodeId?: string;
  onOpenChild?: (nodeId: string, node?: CanvasNodeDto) => void;
}) {
  const { t } = useI18n();
  const labelId = useId();
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [created, setCreated] = useState<Record<string, string>>({});
  const isBranches = card.kind === "branches";
  const branches = useMemo(() => ({ ...card.branches, ...created }), [card.branches, created]);
  const select = useCallback(async (optionId: string) => {
    if (sending.current) return;
    if (isBranches) {
      const linked = branches[optionId];
      if (linked) {
        onOpenChild?.(linked);
        return;
      }
      if (!card.interactive || !nodeId) return;
      sending.current = true;
      setPending(true);
      setFailed(false);
      try {
        const result = await window.api.canvas.createResearchBranch(nodeId, card.sourceId, optionId);
        if (result.ok && result.nodeId) {
          setCreated((current) => ({ ...current, [optionId]: result.nodeId! }));
          const option = card.options.find(option => option.id === optionId);
          if (option) localStorage.setItem(`loom:draft:${result.nodeId}`, option.text);
          onOpenChild?.(result.nodeId, result.node);
        } else {
          setFailed(true);
        }
      } catch {
        setFailed(true);
      } finally {
        sending.current = false;
        setPending(false);
      }
      return;
    }
    if (!card.interactive || card.selectedId || !nodeId) return;
    sending.current = true;
    setPending(true);
    setFailed(false);
    try {
      const result = await window.api.canvas.selectResearchChoice(nodeId, card.sourceId, optionId);
      setFailed(!result.ok);
    } catch {
      setFailed(true);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }, [branches, card, isBranches, nodeId, onOpenChild]);

  let hint = isBranches ? t("message.branchReady") : t("message.choiceReady");
  if (isBranches) {
    if (pending) hint = t("message.branchSubmitting");
    else if (!card.interactive) hint = Object.keys(branches).length ? t("message.branchHistory") : t("message.choiceHistory");
    else if (!nodeId) hint = t("message.choiceBusy");
  } else if (card.selectedId || !card.interactive) {
    hint = t("message.choiceHistory");
  } else if (pending) {
    hint = t("message.choiceSubmitting");
  } else if (!nodeId) {
    hint = t("message.choiceBusy");
  }

  const fallback = <div className="m__choice-fallback whitespace-pre-wrap">{card.fallbackText || [card.question, ...card.options.map(o => o.text)].join("\n")}</div>;
  return <fieldset aria-labelledby={labelId} aria-busy={pending} className="m__choice-card nodrag">
    <div id={labelId} className="m__choice-label">{isBranches ? t("message.branchLabel") : t("message.choiceLabel")}</div>
    {card.options.length ? (
      <SurfaceBoundary fallback={fallback}>
        <Suspense fallback={fallback}>
          <Surface card={card} branches={branches} pending={pending} onSelect={select} />
          <div className="m__choice-hint" role="status">{hint}</div>
        </Suspense>
      </SurfaceBoundary>
    ) : fallback}
    {failed && <span className="m__choice-error" role="alert">{t(isBranches ? "message.branchFailed" : "message.choiceFailed")}</span>}
  </fieldset>;
}
