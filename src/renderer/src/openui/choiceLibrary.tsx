import "./runtimeGuard";
import { Fragment } from "react";
import { createLibrary, defineComponent, useTriggerAction } from "@openuidev/react-lang";
import type { ResearchChoiceCardData } from "../../../common/researchChoices";
import {
  choiceComponentSpecs,
  ChoiceOptionPropsSchema,
  ChoiceSurfacePropsSchema,
  OPENUI_CHOICE_ROOT,
  selectResearchChoiceAction,
} from "../../../common/openui/spec";
import { useI18n } from "../i18n/I18nProvider";

const ChoiceSurfaceDef = defineComponent({
  name: choiceComponentSpecs.ChoiceSurface.name,
  props: ChoiceSurfacePropsSchema,
  description: choiceComponentSpecs.ChoiceSurface.description,
  component: ({ props, renderNode, bindSource }) => (
    <div {...bindSource?.()}>
      <strong className="m__choice-question" {...bindSource?.("question")}>
        {props.question}
      </strong>
      {props.options.map((option, index) => {
        const optionId = (option as { props?: { optionId?: string } })?.props?.optionId;
        return <Fragment key={optionId ?? index}>{renderNode(option)}</Fragment>;
      })}
    </div>
  ),
});

const ChoiceOptionDef = defineComponent({
  name: choiceComponentSpecs.ChoiceOption.name,
  props: ChoiceOptionPropsSchema,
  description: choiceComponentSpecs.ChoiceOption.description,
  component: ({ props, bindSource }) => {
    const { t } = useI18n();
    const triggerAction = useTriggerAction();
    const selected = Boolean(props.selected);
    const disabled = Boolean(props.disabled);
    return (
      <button
        type="button"
        aria-pressed={props.actionLabel ? undefined : selected}
        disabled={disabled}
        className="m__choice-option"
        onClick={() => void triggerAction(props.text, undefined, props.action)}
        {...bindSource?.()}
      >
        <span>{props.text}</span>
        {props.actionLabel ? (
          <small className="m__choice-action">{props.actionLabel}</small>
        ) : selected ? (
          <small className="m__choice-selected">{t("message.choiceSelected")}</small>
        ) : null}
      </button>
    );
  },
});

export const choiceLibrary = createLibrary({
  id: "loom-research-choices",
  root: OPENUI_CHOICE_ROOT,
  actions: [selectResearchChoiceAction],
  components: [ChoiceSurfaceDef, ChoiceOptionDef],
});

function formatStringLiteral(value: string): string {
  return JSON.stringify(value);
}

export function serializeResearchChoiceProgram({
  card,
  branches,
  pending,
  getBranchActionLabel,
}: {
  card: ResearchChoiceCardData;
  branches?: Record<string, string>;
  pending?: boolean;
  getBranchActionLabel: (linked: boolean) => string;
}): string {
  if (!card.question.trim() || card.options.length === 0) {
    throw new Error("Missing research choice question or options");
  }
  const isBranches = card.kind === "branches";
  const optionIds = card.options.map((_, index) => `option${index}`);
  const rootLine = `root = ChoiceSurface(${formatStringLiteral(card.question)}, [${optionIds.join(", ")}])`;
  const optionLines = card.options.map(({ id, text }, index) => {
    const linked = isBranches && Boolean(branches?.[id]);
    const selected = !isBranches && id === card.selectedId;
    const disabled = Boolean(pending) || (isBranches ? (!linked && !card.interactive) : (!card.interactive || Boolean(card.selectedId)));
    const actionLabel = isBranches ? formatStringLiteral(getBranchActionLabel(linked)) : "null";
    return `${optionIds[index]} = ChoiceOption(${formatStringLiteral(id)}, ${formatStringLiteral(text)}, ${selected}, ${disabled}, ${actionLabel}, @select(${formatStringLiteral(id)}))`;
  });
  return [rootLine, ...optionLines].join("\n");
}

export const choiceSerializer = {
  serializeResearchChoiceProgram,
};
