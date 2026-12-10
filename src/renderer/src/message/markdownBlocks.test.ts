import { describe, expect, it } from "vitest";
import { hasUnclosedCodeFence, splitMarkdownBlocks } from "./markdownBlocks";

describe("splitMarkdownBlocks", () => {
  it("keeps completed top-level blocks stable while a trailing block grows", () => {
    const blocks = splitMarkdownBlocks("First paragraph\n\n```ts\nconst value = 1;\n```\n\nSecond");
    expect(blocks).toEqual([
      "First paragraph",
      "```ts\nconst value = 1;\n```",
      "Second",
    ]);
  });

  it("does not split blank lines inside fenced code", () => {
    expect(splitMarkdownBlocks("```md\nline one\n\nline two\n```\n\nanswer")).toEqual([
      "```md\nline one\n\nline two\n```",
      "answer",
    ]);
  });

  it("keeps unclosed openui fences as one stable trailing block and detects closure", () => {
    const partial = 'Intro\n\n```openui\nroot = Stack([s])\n\ns = SummaryCard("A", "B")';
    const blocks = splitMarkdownBlocks(partial);
    expect(blocks).toEqual([
      "Intro",
      '```openui\nroot = Stack([s])\n\ns = SummaryCard("A", "B")',
    ]);
    expect(hasUnclosedCodeFence(blocks[1]!)).toBe(true);
    expect(hasUnclosedCodeFence(`${blocks[1]!}\n\`\`\``)).toBe(false);
  });
});
