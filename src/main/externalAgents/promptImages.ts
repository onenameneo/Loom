import { EXTERNAL_IMAGE_MIMES, EXTERNAL_MAX_IMAGE_BYTES, EXTERNAL_MAX_IMAGES, type ExternalPromptImage } from "../../common/externalPrompt";

/** Reject the whole submission before resuming a process or journaling any user input. */
export function parsePromptImages(input: unknown): ExternalPromptImage[] | null {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > EXTERNAL_MAX_IMAGES) return null;
  const images: ExternalPromptImage[] = [];
  let remaining = EXTERNAL_MAX_IMAGE_BYTES;
  for (const image of input) {
    if (!image || !EXTERNAL_IMAGE_MIMES.includes(image.mimeType) || typeof image.data !== "string") return null;
    const data: string = image.data;
    if (!data || data.length > Math.ceil(remaining / 3) * 4 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    remaining -= Buffer.byteLength(data, "base64");
    if (remaining < 0) return null;
    const header = Buffer.from(data.slice(0, 16), "base64");
    const hex = header.toString("hex");
    const type = hex.startsWith("89504e470d0a1a0a") ? "image/png" : hex.startsWith("ffd8ff") ? "image/jpeg"
      : /^47494638(37|39)61/.test(hex) ? "image/gif"
      : /^52494646.{8}57454250/.test(hex) ? "image/webp" : null;
    if (!type || type !== image.mimeType) return null;
    images.push({ mimeType: type, data });
  }
  return images;
}
