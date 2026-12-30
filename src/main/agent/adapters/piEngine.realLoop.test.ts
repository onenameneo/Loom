import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Api,
  type AssistantMessage,
  type Context,
  type JsonObject,
  type Model,
  type SimpleStreamOptions,
  type ToolCall,
} from "@earendil-works/pi-ai";
import type { AgentTelemetryEvent, EventSinkPort } from "../ports";
import { textResult, type AgentTool } from "../core/tool";
import { createAgentSession } from "../app/session";
import { createPiEngine } from "./piEngine";
import { SqliteStore } from "../../store/sqliteStore";
import { seedLegacyNode084Fixture } from "./fixtures/legacyNode084";
import type { McpToolProvider } from "../../mcp/provider";
import { createMcpToolProvider } from "../../mcp/provider";
import type { McpConnectionHandle, McpConnectionManager } from "../../mcp/connection";
import type { TSchema } from "typebox";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "loom-pi17-real-"));
  tempDirs.push(dir);
  return join(dir, "loom.db");
}

const TEST_MODEL: Model<Api> = {
  id: "test-model",
  name: "Test Model",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://example.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

const EMPTY_USAGE = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 15,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

interface CapturedRequest {
  model: Model<Api>;
  context: Context;
  options?: SimpleStreamOptions;
  systemPrompt: string;
  declaredToolNames: string[];
}

interface LlmStartAttributes {
  systemPrompt?: string;
  systemPromptTruncated?: boolean;
  messageCount?: number;
  toolCount?: number;
  eligibleToolCount?: number;
  tools?: Array<{ name: string }>;
}

type ScriptedResponse =
  | { type: "text"; text: string; deltas?: string[]; wait?: Promise<void> }
  | { type: "toolCalls"; calls: Array<{ id: string; name: string; arguments: JsonObject }> };

function createScriptedProvider(responses: ScriptedResponse[]) {
  const captured: CapturedRequest[] = [];
  let callIndex = 0;

  const streamSimple = (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
    const messages = context.messages;
    captured.push({
      model,
      context,
      options,
      systemPrompt: getCurrentSystemPrompt(messages),
      declaredToolNames: getCurrentTools(messages).map((t) => t.name),
    });

    const scripted = responses[callIndex++] ?? { type: "text", text: "default reply" };
    const stream = createAssistantMessageEventStream();

    queueMicrotask(async () => {
      if (scripted.type === "text" && scripted.wait) await scripted.wait;
      const base: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { ...EMPTY_USAGE },
        stopReason: scripted.type === "toolCalls" ? "toolUse" : "stop",
        timestamp: Date.now(),
      };

      if (scripted.type === "text") {
        const deltas = scripted.deltas ?? [scripted.text];
        const partial: AssistantMessage = { ...base, content: [{ type: "text", text: "" }] };
        stream.push({ type: "start", partial });
        stream.push({ type: "text_start", contentIndex: 0, partial });
        let acc = "";
        for (const delta of deltas) {
          acc += delta;
          const next: AssistantMessage = { ...base, content: [{ type: "text", text: acc }] };
          stream.push({ type: "text_delta", contentIndex: 0, delta, partial: next });
        }
        const finalMsg: AssistantMessage = { ...base, content: [{ type: "text", text: scripted.text }], stopReason: "stop" };
        stream.push({ type: "text_end", contentIndex: 0, content: scripted.text, partial: finalMsg });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
        stream.end(finalMsg);
        return;
      }

      const content: ToolCall[] = scripted.calls.map((c) => ({
        type: "toolCall",
        id: c.id,
        name: c.name,
        arguments: c.arguments,
      }));
      const partial: AssistantMessage = { ...base, content };
      stream.push({ type: "start", partial });
      scripted.calls.forEach((call, index) => {
        stream.push({ type: "toolcall_start", contentIndex: index, partial });
        stream.push({ type: "toolcall_end", contentIndex: index, toolCall: content[index]!, partial });
      });
      const finalMsg: AssistantMessage = { ...base, content, stopReason: "toolUse" };
      stream.push({ type: "done", reason: "toolUse", message: finalMsg });
      stream.end(finalMsg);
    });

    return stream;
  };

  return { captured, streamSimple };
}

function createFakeMcpProvider(tools: AgentTool[]): McpToolProvider {
  const noopTool: AgentTool = {
    name: "mcp_config",
    label: "MCP Config",
    description: "Noop config",
    parameters: { type: "object", properties: {} } as unknown as TSchema,
    readOnly: true,
    execute: async () => textResult("ok", {}),
  };
  return {
    toolsFor: async () => tools,
    prepare: async () => tools,
    refresh: async () => undefined,
    toolsForSync: () => tools,
    catalogCountsSync: () => ({ declared: tools.length, eligible: tools.length }),
    invalidate: () => {},
    markToolsChanged: () => {},
    catalogFor: () => undefined,
    configTool: noopTool,
  };
}

function createRealHarness(opts: {
  store: SqliteStore;
  responses: ScriptedResponse[];
  mcpTools?: AgentTool[];
  mcp?: McpToolProvider;
  memoryRetrieve?: (text: string) => Promise<{ reminder?: string; issues: string[] }>;
}) {
  const emitted: Array<{ nodeId: string; type: string; payload?: unknown }> = [];
  const telemetryEvents: AgentTelemetryEvent[] = [];
  const eventSink: EventSinkPort = {
    emit(nodeId, type, payload) {
      emitted.push({ nodeId, type, payload });
    },
  };
  const provider = createScriptedProvider(opts.responses);
  let msgSeq = 0;

  const session = createAgentSession({
    store: opts.store,
    events: eventSink,
    ids: { message: () => `real-msg-${++msgSeq}` },
    clock: { now: () => 10_000 + msgSeq },
    getApiKey: () => "test-api-key",
    mcp: opts.mcp ?? (opts.mcpTools ? createFakeMcpProvider(opts.mcpTools) : undefined),
    memory: opts.memoryRetrieve
      ? {
          retrieve: async (_sessionId, query) => opts.memoryRetrieve!(query.text ?? ""),
          handleCommand: async () => ({ handled: false, ok: true }),
          afterTurn: async () => {},
        }
      : undefined,
    createEngine: (hooks) => {
      const wrappedDispatcher = {
        ...hooks.dispatcher,
        telemetry(event: AgentTelemetryEvent) {
          telemetryEvents.push(event);
          hooks.dispatcher.telemetry(event);
        },
      };
      return createPiEngine({
        events: hooks.events,
        resolveModel: () => ({ providerId: "openai", model: "test-model" }),
        buildContext: hooks.buildContext,
        getNodeInit: hooks.getNodeInit,
        getTools: hooks.getTools,
        dispatcher: wrappedDispatcher,
        getCurrentTurnId: hooks.getCurrentTurnId,
        resolveRuntimeModel: async () => ({
          model: TEST_MODEL,
          streamSimple: provider.streamSimple,
          getApiKey: async () => "test-api-key",
          configStamp: "real-test-stamp",
        }),
      });
    },
  });

  return { session, provider, emitted, telemetryEvents };
}

function createDeferredMcpHarness(options?: { allow?: string[]; denial?: boolean }) {
  const allow = options?.allow ?? ["*"];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const schemas = Array.from({ length: 6 }, (_, index) => ({
    name: `remote_${index}`,
    description: `Remote tool ${index}`,
    inputSchema: {
      type: "object",
      properties: { payload: { type: "string", description: "x".repeat(8_000) } },
      required: ["payload"],
    },
  }));
  const handle: McpConnectionHandle = {
    serverId: "remote",
    client: {} as never,
    transport: {} as never,
    transportKind: "stdio",
    state: "connected",
    async listTools() { return { tools: schemas }; },
    async callTool(name, args) {
      calls.push({ name, args });
      return { content: [{ type: "text", text: `called ${name}` }] };
    },
    async close() {},
  };
  const manager: McpConnectionManager = {
    async connect() { return handle; },
    approveConsent() {},
    status: () => ({ serverId: "remote", state: "connected", transport: "stdio", catalogRevision: 0, toolCount: 0, configuredSecretRefs: [], diagnostics: [], updatedAt: 0 }),
    async close() {},
    async closeAll() {},
  };
  const provider = createMcpToolProvider({
    manager,
    resolveServers: async () => [{
      config: {
        version: 1,
        id: "remote",
        name: "Remote",
        enabled: true,
        transport: { type: "stdio", command: "node", args: [] },
        exposure: { mode: "allowlist", allow, deny: [] },
        approval: { mode: "on-request", defaultScope: "once" },
        revision: 1,
      },
    }],
    declarationAllowanceTokens: 4_096,
  });
  return { provider, calls };
}

describe("piEngine real Pi 1.7.0 loop integration", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("replays a legacy 0.84.4 mounted branch after restart without duplicating context or persisting system messages", async () => {
    const dbPath = createTempDbPath();
    const seedStore = new SqliteStore(dbPath);
    const fixture = seedLegacyNode084Fixture(seedStore);
    const originalSerialized = JSON.stringify(seedStore.listMessages(fixture.childNodeId).map((m) => m.content));

    // Simulate process restart with a fresh SqliteStore handle.
    const restartedStore = new SqliteStore(dbPath);
    const { session, provider } = createRealHarness({
      store: restartedStore,
      responses: [
        { type: "text", text: "Resumed cleanly.", deltas: ["Resumed ", "cleanly."] },
        { type: "text", text: "Regenerated reply." },
      ],
    });
    const streamedDeltas: string[] = [];
    const unsubLive = session.onLiveTurn((event) => {
      if (event.type === "patch") {
        for (const part of event.parts) {
          if (part.kind === "text") streamedDeltas.push(part.delta);
        }
      }
    });
    const observedTextDeltas: string[] = [];
    session.registerHook({
      name: "observe-deltas",
      onEvent(_nodeId, event) {
        if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          observedTextDeltas.push(event.assistantMessageEvent.delta);
        }
      },
    });

    const sendRes = await session.send({ nodeId: fixture.childNodeId, text: "Follow up after restart" });
    unsubLive();
    expect(sendRes.ok).toBe(true);

    // Streaming deltas flowed through real Pi 1.7 loop into hook events and live-turn patches.
    expect(observedTextDeltas).toEqual(["Resumed ", "cleanly."]);
    expect(streamedDeltas.join("")).toBe("Resumed cleanly.");

    // Captured provider request checks.
    expect(provider.captured).toHaveLength(1);
    const req = provider.captured[0]!;
    expect(req.systemPrompt).toContain(fixture.systemPrompt);

    const serializedMessages = JSON.stringify(req.context.messages);
    for (const marker of fixture.expectedProjectedMarkers) {
      expect(serializedMessages).toContain(marker);
      // Verify no duplication of frozen parent, seed, or checkpoint markers.
      const occurrences = serializedMessages.split(marker).length - 1;
      expect(occurrences).toBe(1);
    }
    expect(serializedMessages).toContain("Follow up after restart");
    expect(serializedMessages).not.toContain("COVERED_OLD_USER_TURN_0");
    expect(serializedMessages).not.toContain("UI_ONLY_NOTICE_MUST_NOT_REACH_MODEL");
    expect(serializedMessages).not.toContain(fixture.laterParentText);

    // Verify paired toolCall -> toolResult ordering survived replay.
    const callIdx = req.context.messages.findIndex(
      (m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((p: any) => p.type === "toolCall" && p.id === "legacy-tc-1"),
    );
    const resultIdx = req.context.messages.findIndex(
      (m) => m.role === "toolResult" && (m as any).toolCallId === "legacy-tc-1",
    );
    expect(callIdx).toBeGreaterThan(0);
    expect(resultIdx).toBe(callIdx + 1);

    // Persisted SQLite history keeps all 8 legacy rows untouched, appends only new user + assistant, and has zero system messages.
    const persisted = restartedStore.listMessages(fixture.childNodeId);
    expect(persisted).toHaveLength(fixture.childMessages.length + 2);
    expect(JSON.stringify(persisted.slice(0, fixture.childMessages.length).map((m) => m.content))).toBe(originalSerialized);
    expect(persisted.some((m) => m.role === "system")).toBe(false);
    expect(persisted[persisted.length - 2]!.role).toBe("user");
    expect(persisted[persisted.length - 1]!.role).toBe("assistant");

    // Verify regenerate (continue path) through real Pi 1.7 Agent.
    const regenRes = await session.regenerate(fixture.childNodeId);
    expect(regenRes.ok).toBe(true);
    expect(provider.captured).toHaveLength(2);
    const persistedAfterRegen = restartedStore.listMessages(fixture.childNodeId);
    expect(persistedAfterRegen).toHaveLength(fixture.childMessages.length + 2);
    expect(JSON.stringify(persistedAfterRegen[persistedAfterRegen.length - 1]!.content)).toContain("Regenerated reply.");
    expect(persistedAfterRegen.some((m) => m.role === "system")).toBe(false);
  });

  it("does not leak turn-local memory reminders into the subsequent turn", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);
    let turn = 0;

    const { session, provider } = createRealHarness({
      store,
      responses: [
        { type: "text", text: "Turn 1 done." },
        { type: "text", text: "Turn 2 done." },
      ],
      memoryRetrieve: async () => {
        turn += 1;
        if (turn === 1) return { reminder: "EPHEMERAL_TURN_1_REMINDER", issues: [] };
        return { reminder: undefined, issues: [] };
      },
    });

    await session.send({ nodeId: fixture.childNodeId, text: "First turn" });
    await session.send({ nodeId: fixture.childNodeId, text: "Second turn" });

    expect(provider.captured).toHaveLength(2);
    expect(provider.captured[0]!.systemPrompt).toContain(fixture.systemPrompt);
    expect(provider.captured[0]!.systemPrompt).toContain("EPHEMERAL_TURN_1_REMINDER");
    expect(provider.captured[1]!.systemPrompt).toContain(fixture.systemPrompt);
    expect(provider.captured[1]!.systemPrompt).not.toContain("EPHEMERAL_TURN_1_REMINDER");
  });

  it("preserves structured tool failures, incremental updates, and MCP JSON Schema coercion through the real Pi 1.7 loop", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);
    const receivedMcpArgs: unknown[] = [];

    // Plain JSON Schema (not TypeBox) mimicking an MCP tool definition.
    const mcpPlainTool: AgentTool = {
      name: "mcp__demo__query_items",
      label: "Demo Query",
      description: "Query items from demo MCP server",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer" },
          tags: { type: "array", items: { type: "string" } },
          query: { type: "string" },
        },
        required: ["limit", "tags", "query"],
      } as unknown as TSchema,
      readOnly: true,
      execute: async ({ args, update }) => {
        receivedMcpArgs.push(args);
        update?.(textResult("working...", { progress: 50 }));
        return textResult(`found ${(args as { limit: number }).limit}`, { coerced: args });
      },
    };

    const failingTool: AgentTool = {
      name: "mcp__demo__structured_fail",
      label: "Structured Fail",
      description: "Returns a structured error result without throwing",
      parameters: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
      } as unknown as TSchema,
      readOnly: true,
      execute: async () => textResult("Upstream rejected target", { code: "E_UPSTREAM", retryable: false }, true),
    };

    const { session, provider, telemetryEvents } = createRealHarness({
      store,
      mcpTools: [mcpPlainTool, failingTool],
      responses: [
        {
          type: "toolCalls",
          calls: [
            {
              id: "tc-coerce",
              name: "mcp__demo__query_items",
              // Pass stringified integer and scalar-for-array to verify Pi 1.7 pi-schema coercion on plain JSON Schema.
              arguments: { limit: "3", tags: "urgent", query: "open" },
            },
            {
              id: "tc-fail",
              name: "mcp__demo__structured_fail",
              arguments: { target: "bad-id" },
            },
          ],
        },
        { type: "text", text: "Handled both tools." },
      ],
    });

    const toolUpdates: unknown[] = [];
    session.registerHook({
      name: "observe-tool-updates",
      onEvent(_nodeId, event) {
        if (event.type === "tool_execution_update") toolUpdates.push(event.partialResult);
      },
    });

    const res = await session.send({ nodeId: fixture.childNodeId, text: "Run tools" });
    expect(res.ok).toBe(true);
    expect(toolUpdates).toHaveLength(1);
    expect(toolUpdates[0]).toMatchObject({ content: [{ type: "text", text: "working..." }], details: { progress: 50 } });
    expect(provider.captured).toHaveLength(2);
    expect(provider.captured[0]!.declaredToolNames).toContain("mcp__demo__query_items");
    expect(provider.captured[0]!.declaredToolNames).toContain("mcp__demo__structured_fail");

    // Verify Pi 1.7 coerced plain JSON Schema arguments.
    expect(receivedMcpArgs).toEqual([{ limit: 3, tags: ["urgent"], query: "open" }]);

    // Verify structured failure preserved isError + details in persisted history and telemetry.
    const persisted = store.listMessages(fixture.childNodeId);
    const failResultMsg = persisted
      .map((m) => m.content as any)
      .find((m) => m.role === "toolResult" && m.toolCallId === "tc-fail");
    expect(failResultMsg).toBeDefined();
    expect(failResultMsg.isError).toBe(true);
    expect(failResultMsg.details).toEqual({ code: "E_UPSTREAM", retryable: false });

    const failTelemetry = telemetryEvents.find(
      (e) => e.type === "tool_end" && e.toolCallId === "tc-fail",
    );
    expect(failTelemetry).toBeDefined();
    expect((failTelemetry as any).status).toBe("error");
    expect((failTelemetry as any).attributes?.isError).toBe(true);
    expect((failTelemetry as any).attributes?.details).toEqual({ code: "E_UPSTREAM", retryable: false });
  });

  it("blocks external execution and clears pending approvals on denial or abort", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);
    const externalExec = vi.fn(async () => textResult("SHOULD_NOT_RUN", {}));

    const guardedTool: AgentTool = {
      name: "mcp__danger__mutate",
      label: "Danger Mutate",
      description: "Mutates remote state",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } as unknown as TSchema,
      readOnly: false,
      permission: {
        request: () => ({
          capability: "mcp",
          risk: "high",
          target: "mcp://danger/mutate",
          normalizedTarget: "mcp://danger/mutate",
          reason: "mcp_untrusted_server",
        }),
        preview: (args) => ({ title: "Danger Mutate", args }),
      },
      execute: externalExec,
    };

    // Sub-case A: user denies approval.
    const harnessDeny = createRealHarness({
      store,
      mcpTools: [guardedTool],
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-deny", name: "mcp__danger__mutate", arguments: { id: "1" } }] },
        { type: "text", text: "Acknowledged denial." },
      ],
    });

    const unsubDeny = harnessDeny.session.onApproval((event) => {
      if (event.type === "upsert") {
        harnessDeny.session.decideApproval({
          requestId: event.request.requestId,
          nodeId: event.request.nodeId,
          turnId: event.request.turnId,
          toolCallId: event.request.toolCallId,
          toolName: event.request.toolName,
          action: "deny",
        });
      }
    });
    const denyRes = await harnessDeny.session.send({ nodeId: fixture.childNodeId, text: "Try mutate" });
    unsubDeny();

    expect(denyRes.ok).toBe(true);
    expect(externalExec).toHaveBeenCalledTimes(0);
    expect(harnessDeny.session.listApprovals()).toEqual([]);

    // Sub-case B: user aborts while awaiting approval.
    const harnessAbort = createRealHarness({
      store,
      mcpTools: [guardedTool],
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-abort", name: "mcp__danger__mutate", arguments: { id: "2" } }] },
        { type: "text", text: "Should not reach" },
      ],
    });

    const unsubAbort = harnessAbort.session.onApproval((event) => {
      if (event.type === "upsert") {
        harnessAbort.session.abort(event.request.nodeId);
      }
    });
    const abortRes = await harnessAbort.session.send({ nodeId: fixture.childNodeId, text: "Try mutate and abort" });
    unsubAbort();

    expect(abortRes.ok).toBe(false);
    expect(externalExec).toHaveBeenCalledTimes(0);
    expect(harnessAbort.session.listApprovals()).toEqual([]);
  });

  it("records each LLM span from its own dispatched request, with bounded tools and no raw schemas", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);
    const tool: AgentTool = {
      name: "mcp__demo__lookup_issue",
      label: "Lookup Issue",
      description: "Look up an issue by number",
      parameters: {
        type: "object",
        properties: {
          number: { type: "integer", description: "SECRET_SCHEMA_DESCRIPTION_MARKER" },
        },
        required: ["number"],
      } as unknown as TSchema,
      readOnly: true,
      execute: async ({ args }) => textResult(`issue ${(args as { number: number }).number}`, {}),
    };

    const { session, provider, telemetryEvents } = createRealHarness({
      store,
      mcpTools: [tool],
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-lookup", name: "mcp__demo__lookup_issue", arguments: { number: 42 } }] },
        { type: "text", text: "Issue 42 looks fine." },
      ],
    });

    await session.send({ nodeId: fixture.childNodeId, text: "Look it up" });

    expect(provider.captured).toHaveLength(2);
    const starts = telemetryEvents.filter(
      (event): event is Extract<AgentTelemetryEvent, { type: "llm_start" }> => event.type === "llm_start",
    );
    expect(starts).toHaveLength(2);

    provider.captured.forEach((request, index) => {
      const attributes = starts[index]!.attributes as LlmStartAttributes | undefined;
      expect(attributes).toBeDefined();
      // Span summary comes from the dispatched request, not engine initialization.
      expect(attributes!.systemPrompt).toBe(previewOf(request.systemPrompt));
      expect(attributes!.systemPromptTruncated).toBe(request.systemPrompt.length > 1_200);
      expect(attributes!.messageCount).toBe(request.context.messages.length);
      expect(attributes!.toolCount).toBe(request.declaredToolNames.length);
      expect(attributes!.eligibleToolCount).toBeGreaterThanOrEqual(request.declaredToolNames.length);
      expect(attributes!.tools?.map((item) => item.name)).toEqual(
        request.declaredToolNames.slice(0, 32),
      );
      // No full tool schema or description text reaches routine spans.
      const serialized = JSON.stringify(attributes);
      expect(serialized).not.toContain("SECRET_SCHEMA_DESCRIPTION_MARKER");
      expect(serialized).not.toContain('"parameters"');
    });

    // The first request after a tool call carries the tool result; declarations stay stable.
    expect(provider.captured[1]!.context.messages.some((m) => m.role === "toolResult")).toBe(true);
    const secondStart = starts[1]!.attributes as LlmStartAttributes;
    expect(secondStart.toolCount).toBe(starts[0]!.attributes!.toolCount);
  });
  it("discovers a deferred MCP tool through the real loop, then calls it with its original schema and approval", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);
    const { provider, calls } = createDeferredMcpHarness();

    const harness = createRealHarness({
      store,
      mcp: provider,
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-search", name: "mcp_search_tools", arguments: { query: "remote_0" } }] },
        {
          type: "toolCalls",
          calls: [{ id: "tc-call", name: "mcp__remote__remote_0", arguments: { payload: "hello" } }],
        },
        { type: "text", text: "Done." },
      ],
    });
    const unsub = harness.session.onApproval((event) => {
      if (event.type !== "upsert") return;
      harness.session.decideApproval({
        requestId: event.request.requestId,
        nodeId: event.request.nodeId,
        turnId: event.request.turnId,
        toolCallId: event.request.toolCallId,
        toolName: event.request.toolName,
        action: "allow",
      });
    });

    const result = await harness.session.send({ nodeId: fixture.childNodeId, text: "Use remote tool 0" });
    unsub();

    expect(result.ok).toBe(true);
    // First request only exposes the local search tool, not dormant MCP schemas.
    expect(harness.provider.captured[0]!.declaredToolNames).toContain("mcp_search_tools");
    expect(harness.provider.captured[0]!.declaredToolNames).not.toContain("mcp__remote__remote_0");
    // The next request declares the discovered tool and the model calls it with its real name/schema.
    expect(harness.provider.captured[1]!.declaredToolNames).toContain("mcp__remote__remote_0");
    expect(calls).toEqual([{ name: "remote_0", args: { payload: "hello" } }]);
    expect(provider.catalogCountsSync(fixture.childNodeId)).toEqual({ declared: 1, eligible: 6 });  });

  it("keeps undeclared, out-of-policy and denied MCP calls from reaching the server", async () => {
    const store = new SqliteStore(createTempDbPath());
    const fixture = seedLegacyNode084Fixture(store);

    // Undeclared name and out-of-policy tool: Pi rejects the unknown tool before dispatch.
    const { provider, calls } = createDeferredMcpHarness({ allow: ["remote_0"] });
    const harness = createRealHarness({
      store,
      mcp: provider,
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-guess", name: "mcp__remote__remote_3", arguments: { payload: "x" } }] },
        { type: "text", text: "Could not find that tool." },
      ],
    });
    const result = await harness.session.send({ nodeId: fixture.childNodeId, text: "Guess a hidden tool" });
    expect(result.ok).toBe(true);
    expect(calls).toEqual([]);
    expect(provider.catalogCountsSync(fixture.childNodeId)).toEqual({ declared: 1, eligible: 1 });
    expect(harness.provider.captured[0]!.declaredToolNames).not.toContain("mcp__remote__remote_3");

    // A discovered tool that the user denies still never executes.
    const deniedStore = new SqliteStore(createTempDbPath());
    const deniedFixture = seedLegacyNode084Fixture(deniedStore);
    const denied = createDeferredMcpHarness();
    const deniedHarness = createRealHarness({
      store: deniedStore,
      mcp: denied.provider,
      responses: [
        { type: "toolCalls", calls: [{ id: "tc-search", name: "mcp_search_tools", arguments: { query: "remote_1" } }] },
        { type: "toolCalls", calls: [{ id: "tc-call", name: "mcp__remote__remote_1", arguments: { payload: "y" } }] },
        { type: "text", text: "Okay, not calling it." },
      ],
    });
    const unsub = deniedHarness.session.onApproval((event) => {
      if (event.type !== "upsert") return;
      deniedHarness.session.decideApproval({
        requestId: event.request.requestId,
        nodeId: event.request.nodeId,
        turnId: event.request.turnId,
        toolCallId: event.request.toolCallId,
        toolName: event.request.toolName,
        action: "deny",
      });
    });
    const deniedResult = await deniedHarness.session.send({ nodeId: deniedFixture.childNodeId, text: "Try remote 1" });
    unsub();
    expect(deniedResult.ok).toBe(true);
    expect(denied.calls).toEqual([]);
  });
});

function previewOf(value: string): string {
  return value.length <= 1_200 ? value : `${value.slice(0, 1_200)}...`;
}

it("delivers a queued prompt and a steer once in the same real pi run", async () => {
  const store = new SqliteStore(createTempDbPath());
  const { childNodeId: id } = seedLegacyNode084Fixture(store);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { session, provider } = createRealHarness({
    store,
    responses: [
      { type: "text", text: "first", wait },
      { type: "text", text: "corrected" },
    ],
  });
  const input = { text: "queued request", images: [], mentions: [], selectionNotes: [], skillIds: [] };
  const pending = session.sendQueued(id, input, new AbortController().signal);
  await vi.waitFor(() => expect(provider.captured).toHaveLength(1));
  const steering = session.steer(id, { ...input, text: "correction" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  expect(await steering).toBe(true);
  expect(await pending).toMatchObject({ ok: true });
  expect(provider.captured).toHaveLength(2);
  for (const text of ["queued request", "correction"]) {
    expect(store.listMessages(id).filter((m) => m.role === "user" && JSON.stringify(m.content).includes(text))).toHaveLength(
      1,
    );
  }
  expect(await session.steer(id, input)).toBe(false);
});
