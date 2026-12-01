import { describe, expect, it } from "vitest";
import type { ExternalAgentSessionDto } from "../../../common/externalAgents";
import {
  applyExternalEvent,
  initialExternalAgentState,
  mergeProjectSessions,
} from "./externalAgentState";

const session: ExternalAgentSessionDto = {
  id: "s1",
  tool: "claude",
  nativeSessionId: "n1",
  cwd: "/tmp/project",
  source: "loom",
  projectCwd: "/tmp/project",
  status: "ready",
  createdAt: 1,
  updatedAt: 1,
  capabilities: {
    resume: true,
    fork: true,
    steer: false,
    subagents: true,
    usage: true,
    plan: true,
    modelSwitch: "live",
    images: true,
  },
};

describe("externalAgentState", () => {
  it("retains only the latest composer snapshots after trimming chat history", () => {
    let state = initialExternalAgentState([session]);
    state = applyExternalEvent(state, { type: "plan", sessionId: "s1", planId: "first", steps: [] });
    state = applyExternalEvent(state, { type: "plan", sessionId: "s1", planId: "second", steps: [] });
    state = applyExternalEvent(state, { type: "context_usage", sessionId: "s1", usage: { usedTokens: 6, windowTokens: 100 } });
    expect(state.sessions[0]).toEqual(session);
    for (let index = 0; index < 350; index++) {
      state = applyExternalEvent(state, { type: "user_message", sessionId: "s1", text: String(index) });
    }
    expect(state.events.s1).toHaveLength(300);
    expect(state.events.s1.filter((event) => event.type === "plan")).toEqual([
      { type: "plan", sessionId: "s1", planId: "second", steps: [] },
    ]);
    expect(state.events.s1.some((event) => event.type === "context_usage")).toBe(true);
  });

  it("coalesces consecutive assistant deltas", () => {
    let state = initialExternalAgentState([session]);
    state = applyExternalEvent(state, { type: "assistant_delta", sessionId: "s1", text: "he" });
    state = applyExternalEvent(state, { type: "assistant_delta", sessionId: "s1", text: "llo" });

    expect(state.events.s1).toEqual([
      { type: "assistant_delta", sessionId: "s1", text: "hello" },
    ]);
    expect(state.sessions[0].status).toBe("thinking");
  });

  it("moves to waiting on permission and back to ready on turn end", () => {
    let state = initialExternalAgentState([session]);
    state = applyExternalEvent(state, {
      type: "permission",
      sessionId: "s1",
      requestId: "r1",
      title: "需要批准",
      options: [{ id: "allow", label: "允许" }],
    });
    expect(state.sessions[0].status).toBe("waiting");

    state = applyExternalEvent(state, { type: "turn_end", sessionId: "s1", reason: "completed" });
    expect(state.sessions[0].status).toBe("ready");
  });

  it("merges history under a project, dedupes native ids and puts live first", () => {
    const live = { ...session, id: "live", nativeSessionId: "n1", status: "thinking" as const };
    const other = {
      ...session,
      id: "other",
      nativeSessionId: "n2",
      status: "stopped" as const,
      updatedAt: 10,
    };
    const merged = mergeProjectSessions(
      [other, live],
      [
        { tool: "claude", nativeSessionId: "n1", title: "history duplicate", cwd: "/tmp/project", lastActiveAt: 99 },
        { tool: "claude", nativeSessionId: "n3", title: "history only", cwd: "/tmp/project", lastActiveAt: 20 },
      ],
      "/tmp/project",
    );

    expect(merged.map((entry) => entry.key)).toEqual(["claude:n1", "claude:n3", "claude:n2"]);
    expect(merged[0]).toMatchObject({ title: live.title ?? live.cwd, live: true, sessionId: "live" });
    expect(merged[1]).toMatchObject({ title: "history only", live: false, source: "history" });
  });

  it("updates sessions from session events and caps event history", () => {
    let state = initialExternalAgentState([]);
    state = applyExternalEvent(state, { type: "session", session });
    expect(state.activeId).toBe("s1");

    for (let index = 0; index < 320; index += 1) {
      state = applyExternalEvent(state, {
        type: "tool_update",
        sessionId: "s1",
        toolCallId: `t${index}`,
        status: "in_progress",
      });
    }
    expect(state.events.s1.length).toBe(300);
  });
});
