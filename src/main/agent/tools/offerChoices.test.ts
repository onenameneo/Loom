import { describe, expect, it } from "vitest";
import { offerBranchesTool, offerChoicesTool, parseResearchBranchDetails, parseResearchChoiceDetails } from "./offerChoices";

const offer = (question: string, options: string[]) => offerChoicesTool.execute({ toolCallId: "call", args: { question, options } });
const branch = (question: string, options: string[]) => offerBranchesTool.execute({ toolCallId: "call", args: { question, options } });

describe("offer_choices", () => {
  it("returns normalized plain text and stable, bounded choices without waiting", async () => {
    const result = await offer(" Next? ", [" Compare ", "Look for exceptions"]);
    expect(result.content).toEqual([{ type: "text", text: "Next?\n- Compare\n- Look for exceptions" }]);
    expect(parseResearchChoiceDetails(result.details)).toEqual({ question: "Next?", options: [{ id: "option-1", text: "Compare" }, { id: "option-2", text: "Look for exceptions" }] });
  });
  it.each([[""], ["a", " "], ["a", " a "], ["1", "2", "3", "4", "5"], ["a", "b".repeat(513)]].map(options => ({ options })))("rejects invalid directions", async ({ options }) => {
    expect((await offer("Next?", options)).isError).toBe(true);
  });
  it("rejects blank or oversized questions, unknown versions and ambiguous historical IDs", async () => {
    for (const question of [" ", "q".repeat(513)]) expect((await offer(question, ["a", "b"])).isError).toBe(true);
    const value = { kind: "researchChoices", version: 1, question: "Next?", options: [{ id: "x", text: "a" }, { id: "x", text: "b" }] };
    expect(parseResearchChoiceDetails(value)).toBeUndefined();
    expect(parseResearchChoiceDetails({ ...value, version: 2, options: [{ id: "x", text: "a" }, { id: "y", text: "b" }] })).toBeUndefined();
  });
});

describe("offer_branches", () => {
  it("returns the same bounded offer under a branch-specific kind", async () => {
    const result = await branch(" Where next? ", ["Branch A", "Branch B"]);
    expect(result.content).toEqual([{ type: "text", text: "Where next?\n- Branch A\n- Branch B" }]);
    expect(result.details).toMatchObject({ kind: "researchBranches", version: 1, question: "Where next?" });
    expect(parseResearchBranchDetails(result.details)).toEqual({
      question: "Where next?",
      options: [{ id: "option-1", text: "Branch A" }, { id: "option-2", text: "Branch B" }],
    });
    expect(parseResearchChoiceDetails(result.details)).toBeUndefined();
  });

  it("rejects invalid directions and unknown versions without creating a branch offer", async () => {
    for (const options of [["a"], ["a", " a "], ["1", "2", "3", "4", "5"]]) {
      expect((await branch("Where next?", options)).isError).toBe(true);
    }
    const value = { kind: "researchBranches", version: 2, question: "Where next?", options: [{ id: "x", text: "a" }, { id: "y", text: "b" }] };
    expect(parseResearchBranchDetails(value)).toBeUndefined();
  });
});
