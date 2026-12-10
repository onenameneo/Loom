import "../openui/runtimeGuard";
import { useCallback, useMemo, useState } from "react";
import { Renderer, type OpenUIError, type ParseResult } from "@openuidev/react-lang";
import type { ResearchChoiceCardData } from "../../../common/researchChoices";
import { useI18n } from "../i18n/I18nProvider";
import { choiceLibrary, choiceSerializer } from "../openui/choiceLibrary";

export default function ResearchChoiceSurface({
  card,
  branches,
  pending,
  onSelect,
}: {
  card: ResearchChoiceCardData;
  branches?: Record<string, string>;
  pending?: boolean;
  onSelect: (optionId: string) => void;
}) {
  const { t } = useI18n();
  const [renderFailed, setRenderFailed] = useState(false);

  const program = useMemo(
    () =>
      choiceSerializer.serializeResearchChoiceProgram({
        card,
        branches,
        pending,
        getBranchActionLabel: (linked) => t(linked ? "message.branchOpen" : "message.branchCreate"),
      }),
    [branches, card, pending, t],
  );

  const handleAction = useCallback(
    (event: { type: string; params?: Record<string, unknown> }) => {
      if (event.type !== "select") return;
      const optionId = event.params?.optionId;
      if (typeof optionId !== "string") return;
      if (!card.options.some((option) => option.id === optionId)) return;
      onSelect(optionId);
    },
    [card.options, onSelect],
  );

  const handleParseResult = useCallback((result: ParseResult | null) => {
    if (!result || !result.root || result.meta.errors.length > 0) {
      setRenderFailed(true);
    }
  }, []);

  const handleError = useCallback((errors: OpenUIError[]) => {
    if (errors.length > 0) setRenderFailed(true);
  }, []);

  if (renderFailed) {
    throw new Error("Invalid research choice surface");
  }

  return (
    <Renderer
      response={program}
      library={choiceLibrary}
      onAction={handleAction}
      onParseResult={handleParseResult}
      onError={handleError}
      publishObservability={false}
    />
  );
}
