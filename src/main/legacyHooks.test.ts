import { describe, expect, it } from "vitest";
import { stripLoomClaudeHooks } from "./legacyHooks";

const loomHook = {
  type: "http",
  url: "http://127.0.0.1:31581/claude",
  headers: { Authorization: "Bearer t", "X-Loom": "loom-agent-activity-stream" },
};
const userHook = { type: "command", command: "node user.js" };

describe("stripLoomClaudeHooks", () => {
  it("removes Loom hooks and keeps user hooks in the same group", () => {
    const settings = {
      hooks: {
        PostToolUse: [{ matcher: "Bash", hooks: [userHook, loomHook] }],
        Stop: [{ hooks: [loomHook] }],
        PreToolUse: [{ matcher: "Write", hooks: [userHook] }],
      },
      model: "keep-me",
    };

    const next = stripLoomClaudeHooks(settings);

    expect(next).toEqual({
      hooks: {
        PostToolUse: [{ matcher: "Bash", hooks: [userHook] }],
        PreToolUse: [{ matcher: "Write", hooks: [userHook] }],
      },
      model: "keep-me",
    });
  });

  it("drops flat Loom hooks written by early versions", () => {
    expect(stripLoomClaudeHooks({ hooks: { SessionStart: [loomHook] } })).toEqual({ hooks: {} });
  });

  it("returns the same object when nothing matches", () => {
    const settings = { hooks: { PostToolUse: [{ hooks: [userHook] }] } };
    expect(stripLoomClaudeHooks(settings)).toBe(settings);
  });
});
