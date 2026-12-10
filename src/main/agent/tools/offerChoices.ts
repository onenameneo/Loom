import { Type } from "typebox";
import type { ResearchChoiceCardData } from "../../../common/researchChoices";
import { textResult, type AgentTool } from "../core/tool";

type Offer = Pick<ResearchChoiceCardData, "question" | "options">;
type OfferDetailsKind = "researchChoices" | "researchBranches";
const QUESTION_LIMIT = 512;
const OPTION_LIMIT = 512;

function boundedText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

function parseOfferDetails(value: unknown, kind: OfferDetailsKind): Offer | undefined {
  if (!value || typeof value !== "object") return;
  const d = value as Record<string, unknown>;
  if (d.kind !== kind || d.version !== 1 || !boundedText(d.question, QUESTION_LIMIT)
    || !Array.isArray(d.options) || d.options.length < 2 || d.options.length > 4) return;
  const options: Offer["options"] = [];
  for (const o of d.options) {
    if (!o || !boundedText(o.id, 128) || !boundedText(o.text, OPTION_LIMIT)) return;
    const text = o.text.trim();
    if (options.some(option => option.text === text || option.id === o.id)) return;
    options.push({ id: o.id, text });
  }
  return { question: d.question.trim(), options };
}

export function parseResearchChoiceDetails(value: unknown): Offer | undefined {
  return parseOfferDetails(value, "researchChoices");
}

export function parseResearchBranchDetails(value: unknown): Offer | undefined {
  return parseOfferDetails(value, "researchBranches");
}

type OfferArgs = { question: string; options: string[] };

function createOfferTool(input: {
  name: string;
  detailsKind: OfferDetailsKind;
  label: string;
  description: string;
}): AgentTool<OfferArgs> {
  return {
    name: input.name,
    label: input.label,
    readOnly: true,
    description: input.description,
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: QUESTION_LIMIT }),
      options: Type.Array(Type.String({ minLength: 1, maxLength: OPTION_LIMIT }), { minItems: 2, maxItems: 4 }),
    }, { additionalProperties: false }),
    async execute({ args }) {
      const data = parseOfferDetails({
        kind: input.detailsKind,
        version: 1,
        question: args?.question,
        options: Array.isArray(args?.options) && args.options.length <= 4
          ? args.options.map((text, i) => ({ id: `option-${i + 1}`, text }))
          : undefined,
      }, input.detailsKind);
      if (!data) return textResult("Expected a question and 2–4 distinct, non-empty directions (512 characters each at most).", {}, true);
      return textResult([data.question, ...data.options.map(o => `- ${o.text}`)].join("\n"), {
        kind: input.detailsKind,
        version: 1,
        ...data,
      });
    },
  };
}

export const offerChoicesTool = createOfferTool({
  name: "offer_choices",
  detailsKind: "researchChoices",
  label: "Offer research directions",
  description: "Offer 2–4 distinct research directions as self-contained follow-ups. Do not wait for a choice or repeat the options.",
});

export const offerBranchesTool = createOfferTool({
  name: "offer_branches",
  detailsKind: "researchBranches",
  label: "Offer research branches",
  description: "Offer 2–4 distinct research directions as independent canvas branches. Each direction can start a clean branch from this node. Do not wait for a choice or repeat the options.",
});
