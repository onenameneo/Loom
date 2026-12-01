import type { ComposerBudgetImage } from "./composerBudget";

export const EXTERNAL_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const EXTERNAL_MAX_IMAGES = 4;
export const EXTERNAL_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type ExternalPromptImage = ComposerBudgetImage & { mimeType: typeof EXTERNAL_IMAGE_MIMES[number] };
export interface ExternalPromptInput {
  sessionId: string;
  text: string;
  images?: ComposerBudgetImage[];
}
