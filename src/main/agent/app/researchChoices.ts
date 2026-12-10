import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ResearchChoiceCardData } from "../../../common/researchChoices";
import { roleOf, textOf } from "../core/context";
import {
  offerBranchesTool,
  offerChoicesTool,
  parseResearchBranchDetails,
  parseResearchChoiceDetails,
} from "../tools/offerChoices";

type Offer = Pick<ResearchChoiceCardData, "kind" | "question" | "options"> & { fallbackText: string };

function offerFrom(message: AgentMessage): Offer | undefined {
  if (message.role !== "toolResult" || message.isError !== false) return;
  const tool = message.toolName === offerChoicesTool.name
    ? { kind: "choices" as const, detailsKind: "researchChoices" as const, parse: parseResearchChoiceDetails }
    : message.toolName === offerBranchesTool.name
      ? { kind: "branches" as const, detailsKind: "researchBranches" as const, parse: parseResearchBranchDetails }
      : undefined;
  if (!tool) return;
  const offer = tool.parse(message.details);
  if (offer) return { kind: tool.kind, ...offer, fallbackText: textOf(message) };
  const details = message.details;
  if (details && typeof details === "object" && "kind" in details && details.kind === tool.detailsKind && typeof details.version === "number" && details.version !== 1 && textOf(message)) {
    return { kind: tool.kind, question: "", options: [], fallbackText: textOf(message) };
  }
}

export function lastOfferIndex(messages: AgentMessage[]) {
  let fallback = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    const offer = offerFrom(messages[index]);
    if (offer?.options.length) return index;
    if (offer && fallback < 0) fallback = index;
  }
  return fallback;
}

// Only a successfully finalized built-in tool result has a host-issued source ID.
export function projectResearchChoices(
  messages: AgentMessage[],
  metadata: unknown[],
  eligibleId?: string,
  branchLinks?: Map<string, Record<string, string>>,
) {
  const cards = new Map<number, ResearchChoiceCardData>();
  let card: ResearchChoiceCardData | undefined;
  let target = -1;
  for (let seq = 0; seq < messages.length; seq++) {
    const message = messages[seq];
    const meta = metadata[seq] as { researchChoiceSourceId?: unknown; researchChoice?: { sourceId?: unknown; optionId?: unknown } } | undefined;
    if (roleOf(message) === "user") {
      if (card) {
        const link = meta?.researchChoice;
        const selected = link?.sourceId === card.sourceId && card.options.find(option => option.id === link.optionId);
        if (selected) card.selectedId = selected.id;
        cards.set(target, card);
      }
      card = undefined;
    } else {
      if (typeof meta?.researchChoiceSourceId === "string") {
        const offer = offerFrom(message);
        if (offer) {
          const { kind, ...offerData } = offer;
          const links = kind === "branches" ? branchLinks?.get(meta.researchChoiceSourceId) : undefined;
          card = {
            ...offerData,
            ...(kind === "branches" ? { kind } : {}),
            sourceId: meta.researchChoiceSourceId,
            interactive: false,
            ...(links ? { branches: links } : {}),
          };
        }
      }
      if (card && (message.role === "assistant" || message.role === "toolResult")) target = seq;
    }
  }
  if (card) {
    card.interactive = card.options.length > 0 && card.sourceId === eligibleId;
    cards.set(target, card);
  }
  return cards;
}
