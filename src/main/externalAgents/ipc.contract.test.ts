import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

const source = () =>
  readFileSync(join(process.cwd(), "src/main/externalAgents/ipc.ts"), "utf-8");

describe("external agent IPC contract", () => {
  it("registers project and history channels", () => {
    const text = source();
    for (const channel of [
      "externalAgent:projects:list",
      "externalAgent:projects:discover",
      "externalAgent:projects:add",
      "externalAgent:projects:remove",
      "externalAgent:history:list",
      "externalAgent:history:open",
    ]) {
      expect(text).toContain(`"${channel}"`);
    }
  });

  it("rejects missing arguments instead of guessing", () => {
    const text = source();
    expect(text).toContain("if (!cwds.length)");
    expect(text).toContain("if (!arg?.cwd)");
    expect(text).toContain("if (!arg?.nativeSessionId || !arg?.cwd)");
  });
});
