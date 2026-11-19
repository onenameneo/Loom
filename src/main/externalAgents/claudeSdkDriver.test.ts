import { describe, expect, it, vi } from "vitest";
import type { ExternalAgentEvent } from "../../common/externalAgents";
import { ClaudeSdkDriver, type ClaudeSdkModule } from "./claudeSdkDriver";

type Captured = {
  options?: Record<string, unknown>;
  interrupt: ReturnType<typeof vi.fn>;
};

function sdkWith(messages: unknown[], captured: Captured): ClaudeSdkModule {
  return {
    query: (params) => {
      captured.options = params.options;
      return {
        interrupt: captured.interrupt,
        close: () => {},
        async *[Symbol.asyncIterator]() {
          for (const message of messages) yield message;
          await new Promise(() => {});
        },
      };
    },
  };
}

function init(sessionId = "native-1"): unknown {
  return { type: "system", subtype: "init", session_id: sessionId, model: "claude-test" };
}

describe("ClaudeSdkDriver", () => {
  it("starts a session and reports the native id", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => sdkWith([init()], captured),
    );

    const session = await driver.start({ cwd: "/tmp/project" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(session.nativeSessionId).toBe("native-1");
    expect(session.model).toBe("claude-test");
    expect(captured.options?.permissionMode).toBe("default");
    expect(captured.options?.includePartialMessages).toBe(true);
    expect(events.some((event) => event.type === "session")).toBe(true);
    await driver.dispose(session);
  });

  it("maps streaming deltas and turn completion", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () =>
        sdkWith(
          [
            init(),
            {
              type: "stream_event",
              event: { type: "content_block_delta", delta: { type: "text_delta", text: "hello" } },
            },
            {
              type: "stream_event",
              event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hmm" } },
            },
            {
              type: "assistant",
              message: {
                content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } }],
              },
            },
            {
              type: "user",
              message: {
                content: [{ type: "tool_result", tool_use_id: "tool-1", content: "ok", is_error: false }],
              },
            },
            { type: "result", subtype: "success" },
          ],
          captured,
        ),
    );

    const session = await driver.start({ cwd: "/tmp/project" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual(
      expect.arrayContaining([
        { type: "assistant_delta", sessionId: session.id, text: "hello" },
        { type: "thought_delta", sessionId: session.id, text: "hmm" },
        expect.objectContaining({ type: "tool_start", toolCallId: "tool-1", name: "Bash" }),
        expect.objectContaining({ type: "tool_end", toolCallId: "tool-1", output: "ok", isError: false }),
        { type: "turn_end", sessionId: session.id, reason: "completed" },
      ]),
    );
    await driver.dispose(session);
  });

  it("bridges canUseTool to a permission request", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => sdkWith([init()], captured),
    );
    const session = await driver.start({ cwd: "/tmp/project" });
    const canUseTool = captured.options?.canUseTool as (
      toolName: string,
      input: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => Promise<unknown>;

    const pending = canUseTool("Bash", { command: "rm -rf /tmp/x" }, {
      signal: new AbortController().signal,
      toolUseID: "tool-9",
      title: "运行命令",
      suggestions: [{ type: "addRules" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const permission = events.find((event) => event.type === "permission");
    expect(permission).toMatchObject({
      type: "permission",
      requestId: "perm:tool-9",
      title: "运行命令",
    });

    await driver.respondPermission(session, "perm:tool-9", "allow-session");
    await expect(pending).resolves.toMatchObject({
      behavior: "allow",
      updatedInput: { command: "rm -rf /tmp/x" },
    });
    await driver.dispose(session);
  });

  it("denies when the user declines or aborts", async () => {
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      () => {},
      async () => sdkWith([init()], captured),
    );
    const session = await driver.start({ cwd: "/tmp/project" });
    const canUseTool = captured.options?.canUseTool as (
      toolName: string,
      input: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => Promise<unknown>;

    const pending = canUseTool("Write", { path: "/tmp/x" }, {
      signal: new AbortController().signal,
      toolUseID: "tool-10",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await driver.respondPermission(session, "perm:tool-10", "deny");

    await expect(pending).resolves.toMatchObject({ behavior: "deny" });
    await driver.dispose(session);
  });

  it("bridges AskUserQuestion to a question request", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => sdkWith([init()], captured),
    );
    const session = await driver.start({ cwd: "/tmp/project" });
    const canUseTool = captured.options?.canUseTool as (
      toolName: string,
      input: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => Promise<unknown>;

    const pending = canUseTool(
      "AskUserQuestion",
      { questions: [{ question: "Pick one", header: "Pick", options: [{ label: "A" }, { label: "B" }] }] },
      { signal: new AbortController().signal, toolUseID: "q-1" },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toContainEqual(
      expect.objectContaining({ type: "question", requestId: "perm:q-1" }),
    );

    await driver.answerQuestion(session, "perm:q-1", { "Pick one": ["A"] });
    await expect(pending).resolves.toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "Pick one": "A" } },
    });
    await driver.dispose(session);
  });

  it("discovers projects and reads minimal history", async () => {
    const driver = new ClaudeSdkDriver(
      () => {},
      async () => ({
        query: () => {
          throw new Error("not used");
        },
        listSessions: async (options) =>
          options?.dir
            ? [{ sessionId: "h1", summary: "History", cwd: options.dir, lastModified: 123 }]
            : [
                { sessionId: "a", summary: "A", cwd: "/tmp/project", lastModified: 1 },
                { sessionId: "b", summary: "B", cwd: "/tmp/project/", lastModified: 2 },
              ],
        getSessionMessages: async () => [
          { type: "user", message: { content: [{ type: "text", text: "hi" }] } },
          {
            type: "assistant",
            message: {
              content: [
                { type: "text", text: "hello" },
                { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
              ],
            },
          },
          { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
        ],
      }),
    );

    const candidates = await driver.discoverProjects();
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ cwd: "/tmp/project", sessionCount: 2 });

    const history = await driver.listHistory({ cwd: "/tmp/project" });
    expect(history[0]).toMatchObject({ nativeSessionId: "h1", title: "History" });

    const events = await driver.readHistory({
      id: "s1",
      tool: "claude",
      nativeSessionId: "h1",
      cwd: "/tmp/project",
      source: "history",
      projectCwd: "/tmp/project",
      status: "stopped",
      createdAt: 1,
      updatedAt: 2,
    });
    expect(events).toEqual(
      expect.arrayContaining([
        { type: "user_message", sessionId: "s1", text: "hi" },
        { type: "assistant_delta", sessionId: "s1", text: "hello" },
        expect.objectContaining({ type: "tool_start", toolCallId: "t1", name: "Bash" }),
        expect.objectContaining({ type: "tool_end", toolCallId: "t1", output: "ok" }),
      ]),
    );
  });

  it("interrupts the query on cancel", async () => {
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      () => {},
      async () => sdkWith([init()], captured),
    );
    const session = await driver.start({ cwd: "/tmp/project" });

    await driver.cancel(session);

    expect(captured.interrupt).toHaveBeenCalledOnce();
    await driver.dispose(session);
  });
});
