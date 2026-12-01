import { describe, expect, it } from "vitest";
import { EXTERNAL_MAX_IMAGES } from "../../common/externalPrompt";
import { parsePromptImages } from "./promptImages";

const png = (bytes = 68) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(Math.max(0, bytes - 8))]).toString("base64");

describe("parsePromptImages", () => {
  it("accepts an omitted image list and a matching PNG", () => {
    expect(parsePromptImages(undefined)).toEqual([]);
    expect(parsePromptImages([{ mimeType: "image/png", data: png() }])).toEqual([{ mimeType: "image/png", data: png() }]);
  });

  it("rejects count, declared type, encoding and signature mismatches before any prompt is sent", () => {
    const valid = { mimeType: "image/png", data: png() };
    for (const invalid of [
      Array(EXTERNAL_MAX_IMAGES + 1).fill(valid),
      [{ ...valid, mimeType: "image/jpeg" }],
      [{ ...valid, mimeType: "image/svg+xml" }],
      [{ ...valid, data: "@@@=" }],
      [{ ...valid, data: "aGVsbG8=" }],
      "not-an-array",
    ]) {
      expect(parsePromptImages(invalid)).toBeNull();
    }
  });
});
