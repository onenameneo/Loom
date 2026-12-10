export type ResearchCardKind = "choices" | "branches";

export interface ResearchChoiceCardData {
  kind?: ResearchCardKind;
  sourceId: string;
  question: string;
  options: { id: string; text: string }[];
  selectedId?: string;
  interactive: boolean;
  fallbackText?: string;
  /** optionId → canvas child node id, for branch cards. */
  branches?: Record<string, string>;
}
