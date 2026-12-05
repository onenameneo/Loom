import { describe, expect, it, vi } from "vitest";
import type { ExternalAgentEvent } from "../../common/externalAgents";
import { ClaudeSdkDriver, type ClaudeSdkModule } from "./claudeSdkDriver";

type Captured = {
  options?: Record<string, unknown>;
  interrupt: ReturnType<typeof vi.fn>;
  getContextUsage?: ReturnType<typeof vi.fn>;
};

function sdkWith(messages: unknown[], captured: Captured): ClaudeSdkModule {
  return {
    query: (params) => {
      captured.options = params.options;
      return {
        interrupt: captured.interrupt,
        getContextUsage: captured.getContextUsage,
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
  it("projects successful native checklist updates and queries context after a turn", async () => {
    const events: ExternalAgentEvent[] = [];
    const getContextUsage = vi.fn(async () => ({ totalTokens: 6000, rawMaxTokens: 100000 }));
    const call = (id: string, name: string, input: unknown) => ({
      type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] },
    });
    const result = (id: string, tool_use_result?: unknown, is_error = false) => ({
      type: "user", tool_use_result, message: { content: [{ type: "tool_result", tool_use_id: id, is_error }] },
    });
    const driver = new ClaudeSdkDriver((event) => events.push(event), async () => sdkWith([
      init(),
      call("1", "TodoWrite", { todos: [{ content: "Inspect project", status: "completed" }] }), result("1"),
      call("2", "TaskCreate", { subject: "Write tests" }), result("2", { task: { id: "1", subject: "Write tests" } }),
      call("3", "TaskUpdate", { taskId: "1", status: "completed" }), result("3", undefined, true),
      call("4", "TaskUpdate", { taskId: "1", status: "in_progress" }), result("4"),
      { type: "result", subtype: "success" },
    ], { interrupt: vi.fn(), getContextUsage }));
    const session = await driver.start({ cwd: "/tmp/project" });
    try {
      await vi.waitFor(() => expect(events).toContainEqual({
        type: "context_usage", sessionId: session.id, usage: { usedTokens: 6000, windowTokens: 100000 },
      }));
      expect(getContextUsage).toHaveBeenCalledWith({ detail: "summary" });
      expect(events.flatMap((event) => event.type === "plan" ? [event.steps.map((step) => step.status)] : [])).toEqual([
        ["completed"], ["completed", "pending"], ["completed", "in_progress"],
      ]);
    } finally {
      await driver.dispose(session);
    }
  });

  it("lists native models through supportedModels", async () => {
    const driver = new ClaudeSdkDriver(() => {}, async () => ({
      query: () => ({
        supportedModels: async () => [
          { value: "claude-sonnet-4-5", displayName: "Sonnet", description: "balanced" },
          { value: "", displayName: "Ignored" },
        ],
        interrupt: async () => {},
        close: () => {},
        async *[Symbol.asyncIterator]() {},
      }),
    }));
    expect(await driver.listModels({ cwd: "/tmp/project" })).toEqual([
      { id: "claude-sonnet-4-5", name: "Sonnet", detail: "balanced" },
    ]);
  });

  it("uses the unpacked native executable for both model probes and session startup", async () => {
    const executable = "C:\\Loom\\resources\\app.asar.unpacked\\claude.exe";
    const query = vi.fn<ClaudeSdkModule["query"]>(() => ({
      supportedModels: async () => [{ value: "sonnet", displayName: "Sonnet" }],
      interrupt: async () => {},
      close: () => {},
      async *[Symbol.asyncIterator]() { yield init(); },
    }));
    const driver = new ClaudeSdkDriver(() => {}, async () => ({ query }), () => executable);
    expect(await driver.listModels({ cwd: "/tmp/project" })).toEqual([{ id: "sonnet", name: "Sonnet" }]);
    const session = await driver.start({ cwd: "/tmp/project" });
    try {
      expect(query).toHaveBeenCalledTimes(2);
      for (const [params] of query.mock.calls) {
        expect(params.options?.pathToClaudeCodeExecutable).toBe(executable);
      }
    } finally {
      await driver.dispose(session);
    }
  });

  it("queues a native image content block without an empty text block", async () => {
    let source!: AsyncIterable<unknown>;
    const sdk = sdkWith([], { interrupt: vi.fn() });
    const driver = new ClaudeSdkDriver(() => {}, async () => ({ query: (params) => {
      source = params.prompt as AsyncIterable<unknown>;
      return sdk.query(params);
    } }));
    const session = await driver.start({ cwd: "/tmp/project" });
    try {
      await driver.prompt(session, "", [{ data: "iVBORw0KGgo=", mimeType: "image/png" }]);
      expect((await source[Symbol.asyncIterator]().next()).value).toMatchObject({
        message: { content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }] },
      });
    } finally { await driver.dispose(session); }
  });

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

  it("preserves registry metadata when init refreshes the session", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => sdkWith([init("native-init")], captured),
    );

    const session = await driver.start({
      cwd: "/tmp/project",
      resume: "native-old",
      source: "history",
      title: "History",
      projectCwd: "/tmp/history",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const sessionEvents = events.filter((event) => event.type === "session");
    expect(sessionEvents.length).toBeGreaterThan(1);
    for (const event of sessionEvents) {
      expect(event.session).toMatchObject({ source: "history", title: "History", projectCwd: "/tmp/history" });
    }
    expect(sessionEvents.at(-1)?.session.nativeSessionId).toBe("native-init");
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

  it("marks the session stopped and clears pending approvals when the stream closes", async () => {
    const events: ExternalAgentEvent[] = [];
    let fail!: (error: Error) => void;
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => ({
        query: () => ({
          interrupt: async () => {},
          close: () => {},
          async *[Symbol.asyncIterator]() {
            await new Promise<never>((_, reject) => { fail = reject; });
          },
        }),
      }),
    );
    const session = await driver.start({ cwd: "/tmp/project" });
    let answered = false;
    queueMicrotask(async () => {
      answered = await driver.respondPermission(session, "perm:missing", "allow").then(() => true);
    });
    fail(new Error("stream closed"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "error", disconnected: true })]),
    );
    expect(events.some((event) => event.type === "turn_end")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answered).toBe(true);

    await expect(driver.prompt(session, "retry")).rejects.toThrow(/not running/);
  });

  it("keeps the confirmed native id when the stream closes", async () => {
    const events: ExternalAgentEvent[] = [];
    let fail!: (error: Error) => void;
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => ({
        query: () => ({
          interrupt: async () => {},
          close: () => {},
          async *[Symbol.asyncIterator]() {
            yield init("native-confirmed");
            await new Promise<never>((_, reject) => { fail = reject; });
          },
        }),
      }),
    );
    const session = await driver.start({ cwd: "/tmp/project" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.nativeSessionId).toBe("native-confirmed");

    fail(new Error("stream closed"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(session.nativeSessionId).toBe("native-confirmed");
    expect(events).toContainEqual(expect.objectContaining({ type: "error", disconnected: true }));
  });

  it("reuses a live same-cwd query for listModels and falls back to a probe when reuse fails", async () => {
    let queryCount = 0;
    let liveShouldFail = false;
    const liveSupportedModels = vi.fn(async () => {
      if (liveShouldFail) throw new Error("live rpc busy");
      return [{ value: "claude-sonnet-4-5", displayName: "Sonnet", isDefault: true }];
    });
    const probeSupportedModels = vi.fn(async () => [
      { value: "claude-opus-5", displayName: "Opus", description: "fallback probe" },
    ]);
    const driver = new ClaudeSdkDriver(() => {}, async () => ({
      query: () => {
        queryCount += 1;
        if (queryCount === 1) {
          return {
            supportedModels: liveSupportedModels,
            interrupt: async () => {},
            close: () => {},
            async *[Symbol.asyncIterator]() { await new Promise(() => {}); },
          };
        }
        return {
          supportedModels: probeSupportedModels,
          interrupt: async () => {},
          close: () => {},
          async *[Symbol.asyncIterator]() {},
        };
      },
    }));

    const session = await driver.start({ cwd: "/tmp/project" });
    try {
      expect(await driver.listModels({ cwd: "/tmp/project" })).toEqual([
        { id: "claude-sonnet-4-5", name: "Sonnet", isDefault: true },
      ]);
      expect(queryCount).toBe(1);
      expect(liveSupportedModels).toHaveBeenCalledTimes(1);

      liveShouldFail = true;
      expect(await driver.listModels({ cwd: "/tmp/project" })).toEqual([
        { id: "claude-opus-5", name: "Opus", detail: "fallback probe" },
      ]);
      expect(queryCount).toBe(2);
      expect(probeSupportedModels).toHaveBeenCalledTimes(1);
      // Original live session remains runnable after fallback.
      await expect(driver.prompt(session, "still alive")).resolves.toBeUndefined();
    } finally {
      await driver.dispose(session);
    }
  });

  it("broadcasts reported model from system/init even when nativeSessionId is unchanged", async () => {
    const events: ExternalAgentEvent[] = [];
    const captured: Captured = { interrupt: vi.fn(async () => undefined) };
    const driver = new ClaudeSdkDriver(
      (event) => events.push(event),
      async () => sdkWith([init("native-same")], captured),
    );

    const session = await driver.start({ cwd: "/tmp/project", resume: "native-same" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const sessionEvents = events.filter(
      (event): event is Extract<ExternalAgentEvent, { type: "session" }> => event.type === "session",
    );
    expect(sessionEvents.length).toBe(2);
    expect(sessionEvents.at(-1)?.session).toMatchObject({
      nativeSessionId: "native-same",
      model: "claude-test",
      modelSource: "reported",
    });
    await driver.dispose(session);
  });

  it("passes user/project/local settingSources when probing and normalizes resolved defaults without alias duplicates", async () => {
    const queryOptions: Record<string, unknown>[] = [];
    const driver = new ClaudeSdkDriver(() => {}, async () => ({
      query: ({ options }: { prompt: unknown; options?: Record<string, unknown> }) => {
        if (options) queryOptions.push(options);
        return {
          supportedModels: async () => [
            { value: "default", resolvedModel: "opencode-go/deepseek-v4.1-flash[1m]", displayName: "Default (recommended)" },
            { value: "opus", resolvedModel: "opencode-go/deepseek-v4.1-flash[1m]", displayName: "opencode-go/deepseek-v4.1-flash[1m]" },
            { value: "sonnet", resolvedModel: "claude-sonnet-4-6", displayName: "Sonnet" },
            { value: "cc-update-required-1", displayName: "Update", disabled: true },
            { value: "opencode-go/deepseek-v4.1-flash[1m]", resolvedModel: "opencode-go/deepseek-v4.1-flash[1m]", displayName: "DeepSeek V4.1 Flash", description: "via magpie" },
            { value: "agy-cli/claude-opus-5-5[1m]", resolvedModel: "agy-cli/claude-opus-5-5", displayName: "Claude Opus 5.5" },
          ],
          getSettings: async () => ({ applied: { model: "agy-cli/claude-opus-5-5" } }),
          interrupt: async () => {},
          close: () => {},
          async *[Symbol.asyncIterator]() {},
        };
      },
    }));

    const models = await driver.listModels({ cwd: "/tmp/project" });
    expect(queryOptions[0]?.settingSources).toEqual(["user", "project", "local"]);
    expect(models).toEqual([
      { id: "opencode-go/deepseek-v4.1-flash[1m]", name: "DeepSeek V4.1 Flash", detail: "via magpie" },
      { id: "agy-cli/claude-opus-5-5[1m]", name: "Claude Opus 5.5", isDefault: true },
      { id: "claude-sonnet-4-6", name: "Sonnet" },
    ]);
  });

  it("switches the live query model", async () => {
    const setModel = vi.fn(async () => {});
    const driver = new ClaudeSdkDriver(() => {}, async () => ({
      query: () => ({
        setModel,
        interrupt: async () => {},
        close: () => {},
        async *[Symbol.asyncIterator]() { await new Promise(() => {}); },
      }),
    }));
    const session = await driver.start({ cwd: "/tmp/project" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await driver.setModel(session, "claude-opus-5");
    expect(setModel).toHaveBeenCalledWith("claude-opus-5");
    await driver.dispose(session);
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
