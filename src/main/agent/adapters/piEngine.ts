import type {
  AfterToolCallContext,
  Agent,
  AgentEvent,
  AgentMessage,
  BeforeToolCallContext,
} from "@earendil-works/pi-agent-core";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Api, Message, Model, Models, SystemMessage } from "@earendil-works/pi-ai";
import type { AgentTool } from "../core/tool";
import type { EngineCacheEntry, EngineFactory, EngineHandle, EventSinkPort, HookDispatcher, NodeInit } from "../ports";
import { adaptAgentToolsToPi } from "./piTools";
import type { StoredModelSelection } from "../../modelConfig/modelRef";
import { ModelRegistry } from "../../modelConfig/registry";
import { createRuntimeModelsFromRegistry } from "../../modelConfig/runtimeModels";
import { loadScopedModelSettings, resolveStoredModelSelection } from "../../modelConfig/scopes";
import { globalSettingsPath, modelsJsonPath } from "../../modelConfig/paths";
import { attributeModelError } from "../../modelConfig/errors";
import type { RegistryProvider } from "../../modelConfig/types";
import { normalizeLlmUsage } from "../core/usage";
import { defaultSystemPrompt, type SystemPromptLocale } from "../../../common/systemPrompt";

// ---------------------------------------------------------------------------
// ④ 适配器 · pi 引擎：pi（pi-agent-core / pi-ai）的全部使用收敛于此，实现 EngineFactory。
// 无状态：不持有 per-node 缓存；构建出的 EngineCacheEntry 由应用编排持有于
// NodeRuntime 记录上（session 再包装成 LlmEnginePort）。
// ② 不直接依赖 pi；分支上下文装配经 buildContext 回调转交 ① 领域核心。
// ---------------------------------------------------------------------------

const TRACE_TEXT_PREVIEW = 600;
const TRACE_SYSTEM_PROMPT_PREVIEW = 1_200;
const TRACE_TOOL_NAMES_LIMIT = 32;
const TRACE_MESSAGE_HEAD = 8;
const TRACE_MESSAGE_TAIL = 12;
const MAX_ENDED_LLM_REQUESTS = 128;

function previewText(value: unknown, max = TRACE_TEXT_PREVIEW): string | undefined {
  if (typeof value === "string") return value.length <= max ? value : `${value.slice(0, max)}...`;
  if (Array.isArray(value)) {
    const text = value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "text" in item && typeof (item as any).text === "string") return (item as any).text;
        if (item && typeof item === "object" && "type" in item) return `[${String((item as any).type)}]`;
        return "";
      })
      .filter(Boolean)
      .join("");
    return text.length <= max ? text : `${text.slice(0, max)}...`;
  }
  return undefined;
}

/** Bounded assistant output for the trace end event; TraceRepository applies its shared redaction sanitizer on write. */
export function summarizeAssistantResponse(message: unknown): { text: string; truncated: boolean } | undefined {
  const content = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
  const text = previewText(content);
  if (!text) return undefined;
  return { text, truncated: text.length > TRACE_TEXT_PREVIEW };
}

function summarizeMessage(message: unknown) {
  const msg = message as { role?: unknown; content?: unknown; usage?: unknown } | undefined;
  if (!msg || typeof msg !== "object") return { type: typeof message };
  const content = Array.isArray(msg.content) ? msg.content : undefined;
  return {
    role: typeof msg.role === "string" ? msg.role : undefined,
    text: previewText(msg.content),
    contentParts: content?.map((part) => typeof part === "object" && part ? (part as any).type ?? typeof part : typeof part),
    usage: msg.usage,
  };
}

function summarizeMessages(messages: unknown[]) {
  const omittedMiddle = Math.max(0, messages.length - TRACE_MESSAGE_HEAD - TRACE_MESSAGE_TAIL);
  const selected = omittedMiddle > 0
    ? [...messages.slice(0, TRACE_MESSAGE_HEAD), { role: "trace", content: `[${omittedMiddle} messages omitted]` }, ...messages.slice(-TRACE_MESSAGE_TAIL)]
    : messages;
  return selected.map(summarizeMessage);
}

export function modelsForSwitching(providers: RegistryProvider[]) {
  return providers.flatMap((provider) =>
    provider.models
      .filter((model) => model.available && model.source !== "pi-builtin" && model.source !== "models-dev")
      .map((model) => ({
        id: `${provider.id}/${model.id}`,
        name: model.name,
        providerId: provider.id,
        modelId: model.id,
        available: model.available,
        availability: model.availability,
        capabilities: model.capabilities,
      })),
  );
}

/** 已解析的模型配置（结构性契约，避免耦合 settings 的具体类型）。 */
export interface ResolvedModelConfig {
  providerId?: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface PiRuntimeModelContext {
  model: Model<Api>;
  streamSimple: Models["streamSimple"];
  getApiKey?: () => Promise<string | undefined> | string | undefined;
  configStamp: string;
}

export interface PiEngineDeps {
  events: EventSinkPort;
  /** 读取旧 Settings access 兼容结构；实际模型由 registry/scoped settings 解析。 */
  resolveModel: () => ResolvedModelConfig;
  /** Current UI locale, used when a node has no custom system prompt. */
  getLocale?: () => SystemPromptLocale;
  /** convertToLlm 委托：某节点发送前，交 ① 核心装配上下文。返回 pi Message[]。 */
  buildContext: (nodeId: string, own: AgentMessage[]) => Message[] | Promise<Message[]>;
  /** 创建引擎时读取节点初值（系统提示 / 模型 / 初始转写）。 */
  getNodeInit: (nodeId: string) => NodeInit | undefined;
  /** 创建引擎时读取可用工具（中性契约，由 app 层提供）。 */
  getTools: (nodeId: string) => AgentTool[];
  /** 当前节点项目根目录；用于读取项目 .loom/settings.json。 */
  getProjectRoot?: (nodeId: string) => string | undefined;
  /** hook 分发器：pi 的 before/afterToolCall/transformContext/事件转发至此。 */
  dispatcher: HookDispatcher;
  /** 当前节点活跃 outer turn id；仅用于把工具调用与应用 turn 相关联。 */
  getCurrentTurnId?: (nodeId: string) => string | undefined;
  /** 可选模型运行时解析覆写（用于真实 Pi loop 集成测试注入捕获式假 provider）。 */
  resolveRuntimeModel?: (nodeId: string, selection?: StoredModelSelection) => Promise<PiRuntimeModelContext>;
}

export function createPiEngine(deps: PiEngineDeps): EngineFactory {
  const { events, resolveModel, getLocale, buildContext, getNodeInit, getTools, getProjectRoot, dispatcher, getCurrentTurnId, resolveRuntimeModel } = deps;

  function fileStamp(filePath: string | undefined) {
    if (!filePath || !existsSync(filePath)) return `${filePath ?? ""}:missing`;
    const stat = statSync(filePath);
    return `${filePath}:${stat.mtimeMs}:${stat.size}`;
  }

  function configStamp(nodeId?: string) {
    const home = homedir();
    const projectRoot = nodeId ? getProjectRoot?.(nodeId) : undefined;
    return [
      fileStamp(modelsJsonPath(home)),
      fileStamp(globalSettingsPath(home)),
      fileStamp(projectRoot ? join(projectRoot, ".loom", "settings.json") : undefined),
    ].join("|");
  }

  async function loadRegistryContext(nodeId?: string) {
    const registry = await ModelRegistry.load();
    const scoped = loadScopedModelSettings({ projectRoot: nodeId ? getProjectRoot?.(nodeId) : undefined });
    const models = await createRuntimeModelsFromRegistry(registry);
    return { registry, scoped, models, configStamp: configStamp(nodeId) };
  }

  // known 模型当接线模板；未知（自定义 endpoint）以其为壳改 id/baseUrl。
  async function buildModel(ctx: Awaited<ReturnType<typeof loadRegistryContext>>, selection?: StoredModelSelection) {
    const cfg = resolveModel();
    const selected = resolveStoredModelSelection({ registry: ctx.registry, scoped: ctx.scoped, explicit: selection });
    if (!selected.model || !selected.available) {
      const label = selected.ref.providerId && selected.ref.modelId ? `${selected.ref.providerId}/${selected.ref.modelId}` : cfg.model;
      throw attributeModelError(new Error(selected.diagnostic?.message || `模型不可用：${label}`), selected.ref);
    }
    const base = ctx.models.getModel(selected.ref.providerId, selected.ref.modelId);
    if (!base) throw attributeModelError(new Error(`未找到可用的模型模板（model=${selected.ref.providerId}/${selected.ref.modelId}）。`), selected.ref);
    const model = { ...base };
    return model;
  }

  function nonSystemMessages(messages: readonly AgentMessage[]): AgentMessage[] {
    return messages.filter((msg) => (msg as { role?: string })?.role !== "system");
  }

  function attributedStream(stream: any, ref: { providerId: string; modelId: string }) {
    return {
      ...stream,
      [Symbol.asyncIterator]() {
        const iterator = stream[Symbol.asyncIterator]();
        return {
          async next() {
            try {
              return await iterator.next();
            } catch (error) {
              throw attributeModelError(error, ref);
            }
          },
        };
      },
      result: async () => {
        try {
          return await stream.result();
        } catch (error) {
          throw attributeModelError(error, ref);
        }
      },
    };
  }

  async function resolveRuntime(nodeId: string, selection?: StoredModelSelection): Promise<PiRuntimeModelContext> {
    if (resolveRuntimeModel) return resolveRuntimeModel(nodeId, selection);
    const modelContext = await loadRegistryContext(nodeId);
    const model = await buildModel(modelContext, selection);
    return {
      model,
      streamSimple: (requestModel, context, options) => modelContext.models.streamSimple(requestModel, context, options),
      getApiKey: async () => modelContext.registry.requireProviderSecret(String(model.provider)).apiKey,
      configStamp: modelContext.configStamp,
    };
  }

  async function build(nodeId: string): Promise<EngineCacheEntry> {
    const init = getNodeInit(nodeId);
    const [{ Agent }, piAi, runtimeModel] = await Promise.all([
      import("@earendil-works/pi-agent-core"),
      import("@earendil-works/pi-ai"),
      resolveRuntime(nodeId, init?.model),
    ]);
    const { createInitialSystemMessage, getCurrentSystemMessage, getCurrentSystemPrompt, getCurrentTools, toToolDeclaration } = piAi;
    const { model } = runtimeModel;
    let currentSystemPrompt = init?.systemPrompt || defaultSystemPrompt(getLocale?.());
    let eligibleToolCount = getTools(nodeId).length;
    let requestSeq = 0;
    let activeLlmRequestId: string | undefined;
    let latestLlmRequestId: string | undefined;
    const llmStartedAt = new Map<string, number>();
    const llmFirstTokenAt = new Map<string, number>();
    const toolStartedAt = new Map<string, number>();
    const endedLlmRequests = new Set<string>();
    const now = () => Date.now();
    const endLlm = (requestId: string, message: unknown, status: "ok" | "error" | "aborted") => {
      if (endedLlmRequests.has(requestId)) return;
      endedLlmRequests.add(requestId);
      while (endedLlmRequests.size > MAX_ENDED_LLM_REQUESTS) {
        const oldest = endedLlmRequests.values().next().value;
        if (typeof oldest !== "string") break;
        endedLlmRequests.delete(oldest);
      }
      const startedAt = llmStartedAt.get(requestId);
      const firstTokenAt = llmFirstTokenAt.get(requestId);
      const usage = normalizeLlmUsage((message as { usage?: unknown } | undefined)?.usage, { source: "provider", exact: true });
      const response = summarizeAssistantResponse(message);
      dispatcher.telemetry({
        type: "llm_end",
        nodeId,
        turnId: getCurrentTurnId?.(nodeId),
        requestId,
        providerId: String((message as { provider?: unknown } | undefined)?.provider ?? ""),
        modelId: String((message as { model?: unknown } | undefined)?.model ?? ""),
        status,
        at: now(),
        ...(startedAt !== undefined ? { durationMs: Math.max(0, now() - startedAt) } : {}),
        ...(firstTokenAt !== undefined && startedAt !== undefined ? { ttftMs: Math.max(0, firstTokenAt - startedAt) } : {}),
        ...(usage ? { usage } : {}),
        ...(response ? { attributes: { response } } : {}),
      });
      llmStartedAt.delete(requestId);
      llmFirstTokenAt.delete(requestId);
      if (activeLlmRequestId === requestId) activeLlmRequestId = undefined;
    };
    const agent: Agent = new Agent({
      initialState: {
        systemPrompt: currentSystemPrompt,
        model,
        thinkingLevel: init?.thinkingLevel,
        messages: nonSystemMessages(init?.messages ?? []),
        tools: adaptAgentToolsToPi(getTools(nodeId)),
      },
      streamFn: (requestModel, context, options) => {
        const ref = { providerId: String(requestModel.provider), modelId: String(requestModel.id) };
        const requestId = `${nodeId}:llm:${++requestSeq}`;
        const startedAt = now();
        activeLlmRequestId = requestId;
        latestLlmRequestId = requestId;
        llmStartedAt.set(requestId, startedAt);
        // Observe the logical request actually dispatched: the transcript's system
        // messages declare the prompt and tools; no live catalog lookup is re-derived.
        const declaredTools = getCurrentTools(context.messages).map((tool) => tool.name);
        const toolCount = declaredTools.length;
        const messageCount = context.messages.length;
        const requestSystemPrompt = getCurrentSystemPrompt(context.messages);
        dispatcher.telemetry({
          type: "llm_start",
          nodeId,
          turnId: getCurrentTurnId?.(nodeId),
          requestId,
          providerId: ref.providerId,
          modelId: ref.modelId,
          at: startedAt,
          attributes: {
            model: { provider: ref.providerId, id: ref.modelId },
            systemPrompt: previewText(requestSystemPrompt, TRACE_SYSTEM_PROMPT_PREVIEW),
            systemPromptTruncated: requestSystemPrompt.length > TRACE_SYSTEM_PROMPT_PREVIEW,
            messages: summarizeMessages(context.messages),
            messageCount,
            tools: declaredTools.slice(0, TRACE_TOOL_NAMES_LIMIT).map((name) => ({ name })),
            toolCount,
            eligibleToolCount,
            options,
          },
        });
        try {
          return attributedStream(runtimeModel.streamSimple(requestModel, context, options), ref);
        } catch (error) {
          endLlm(requestId, { provider: ref.providerId, model: ref.modelId }, "error");
          throw attributeModelError(error, ref);
        }
      },
      getApiKey: async () => runtimeModel.getApiKey?.(),
      // Tool discovery can activate a different subset between requests in a turn.
      // `prepareNextTurn` runs before the loop announces tool changes, so the next
      // request declares the newly activated tools; `prepareRequest` keeps the
      // executable loadout in sync with what was declared.
      prepareNextTurnWithContext: async ({ context }) => {
        const tools = adaptAgentToolsToPi(getTools(nodeId));
        agent.state.tools = tools;
        return { context: { ...context, tools } };
      },
      prepareRequest: async ({ context }) => {
        const tools = adaptAgentToolsToPi(getTools(nodeId));
        agent.state.tools = tools;
        return { context: { ...context, tools } };
      },
      // ★ 分支上下文引擎：本节点发消息前，委托 ① 核心装配上下文，并保留 Pi 1.7 transcript 中的 system 消息。
      convertToLlm: async (own: AgentMessage[]): Promise<Message[]> => {
        const systemAtOffset: Array<{ llmOffset: number; message: SystemMessage }> = [];
        const nonSystem: AgentMessage[] = [];
        let llmCount = 0;
        for (const msg of own) {
          const role = (msg as { role?: string })?.role;
          if (role === "system") {
            systemAtOffset.push({ llmOffset: llmCount, message: msg as unknown as SystemMessage });
          } else {
            nonSystem.push(msg);
            if (role === "user" || role === "assistant" || role === "toolResult") llmCount += 1;
          }
        }
        const projected = (await buildContext(nodeId, nonSystem)).filter((msg) => msg.role !== "system");
        if (systemAtOffset.length === 0) {
          const head = createInitialSystemMessage(currentSystemPrompt, agent.state.tools.map(toToolDeclaration));
          return head ? [head, ...projected] : projected;
        }
        if (projected.length === llmCount) {
          const out: Message[] = [];
          let sysIndex = 0;
          for (let i = 0; i <= projected.length; i += 1) {
            while (sysIndex < systemAtOffset.length && systemAtOffset[sysIndex]!.llmOffset === i) {
              out.push(systemAtOffset[sysIndex]!.message);
              sysIndex += 1;
            }
            if (i < projected.length) out.push(projected[i]!);
          }
          return out;
        }
        const head = getCurrentSystemMessage(own as unknown as Message[])
          ?? createInitialSystemMessage(currentSystemPrompt, agent.state.tools.map(toToolDeclaration));
        return head ? [head, ...projected] : projected;
      },
      // ★ Hook 扩展面（装一次即冻结）：pi 的钩子映射成中性上下文，转交分发器。
      //   空注册表下：transformContext 恒等、before/after 返回 undefined → 行为中性。
      transformContext: (messages: AgentMessage[]) => dispatcher.contextTransform(messages),
      beforeToolCall: async ({ toolCall, args }: BeforeToolCallContext) => {
        const startedAt = now();
        toolStartedAt.set(toolCall.id, startedAt);
        dispatcher.telemetry({
          type: "tool_start",
          nodeId,
          turnId: getCurrentTurnId?.(nodeId),
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          parentRequestId: latestLlmRequestId,
          at: startedAt,
          attributes: { arguments: args, id: toolCall.id },
        });
        const d = await dispatcher.toolCall({
          nodeId,
          turnId: getCurrentTurnId?.(nodeId),
          toolName: toolCall.name,
          toolCallId: toolCall.id,
          args,
        });
        if (d) {
          toolStartedAt.delete(toolCall.id);
          dispatcher.telemetry({
            type: "tool_end",
            nodeId,
            turnId: getCurrentTurnId?.(nodeId),
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            status: "error",
            at: now(),
            durationMs: Math.max(0, now() - startedAt),
            attributes: { reason: d.reason, blocked: true },
          });
          return { block: true, reason: d.reason };
        }
        return undefined;
      },
      afterToolCall: async ({ toolCall, args, result, isError }: AfterToolCallContext) => {
        const startedAt = toolStartedAt.get(toolCall.id);
        toolStartedAt.delete(toolCall.id);
        const usage = normalizeLlmUsage(result.usage, { source: "provider", exact: true });
        const override = await dispatcher.toolResult({
          nodeId,
          toolName: toolCall.name,
          toolCallId: toolCall.id,
          args,
          content: result.content,
          details: result.details,
          isError,
          usage: result.usage,
        });
        const finalContent = override?.content ?? result.content;
        const finalDetails = "details" in (override ?? {}) ? override?.details : result.details;
        const finalIsError = override?.isError ?? isError;
        dispatcher.telemetry({
          type: "tool_end",
          nodeId,
          turnId: getCurrentTurnId?.(nodeId),
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          status: finalIsError ? "error" : "ok",
          at: now(),
          ...(startedAt !== undefined ? { durationMs: Math.max(0, now() - startedAt) } : {}),
          ...(usage ? { usage } : {}),
          attributes: { arguments: args, result: finalContent, details: finalDetails, isError: finalIsError },
        });
        if (!override) return undefined;
        return {
          ...override,
          isError: finalIsError,
        };
      },
    });

    agent.subscribe((event: AgentEvent) => {
      switch (event.type) {
        case "agent_start":
          events.emit(nodeId, "thinking");
          break;
        case "message_start":
          if (event.message?.role === "assistant") events.emit(nodeId, "assistant_start");
          break;
        case "message_update":
          if (activeLlmRequestId && !endedLlmRequests.has(activeLlmRequestId) && (event.assistantMessageEvent?.type === "text_delta" || event.assistantMessageEvent?.type === "thinking_delta" || event.assistantMessageEvent?.type === "toolcall_delta")) {
            const firstTokenAt = now();
            if (!llmFirstTokenAt.has(activeLlmRequestId)) {
              llmFirstTokenAt.set(activeLlmRequestId, firstTokenAt);
              const startedAt = llmStartedAt.get(activeLlmRequestId);
              dispatcher.telemetry({ type: "llm_first_token", nodeId, turnId: getCurrentTurnId?.(nodeId), requestId: activeLlmRequestId, at: firstTokenAt, ...(startedAt !== undefined ? { ttftMs: Math.max(0, firstTokenAt - startedAt) } : {}) });
            }
          }
          if (event.assistantMessageEvent?.type === "text_delta")
            events.emit(nodeId, "delta", event.assistantMessageEvent.delta);
          if (event.assistantMessageEvent?.type === "thinking_delta")
            events.emit(nodeId, "thinking_delta", event.assistantMessageEvent.delta);
          break;
        case "message_end":
          if (event.message?.role === "assistant") {
            if (activeLlmRequestId) {
              const stopReason = String((event.message as any).stopReason ?? "stop");
              endLlm(activeLlmRequestId, event.message, stopReason === "aborted" ? "aborted" : stopReason === "error" ? "error" : "ok");
            }
          }
          break;
        case "agent_end":
          events.emit(nodeId, "done");
          if (activeLlmRequestId) endLlm(activeLlmRequestId, { provider: "", model: "" }, "aborted");
          activeLlmRequestId = undefined;
          toolStartedAt.clear();
          break;
      }
      // Hook 观测面：把每个 pi 事件广播给已注册 hook（H1 工具时间线等）。
      dispatcher.event(nodeId, event);
    });

    const replaceTranscriptHead = (nextMessages: readonly AgentMessage[]) => {
      const head = createInitialSystemMessage(currentSystemPrompt, agent.state.tools.map(toToolDeclaration));
      const conversation = nonSystemMessages(nextMessages);
      agent.state.messages = head ? [head as unknown as AgentMessage, ...conversation] : conversation;
    };

    const handle: EngineHandle = {
      steer: async (msg) => {
        if (!agent.state.isStreaming) return false;
        // Enqueuing alone does not mean pi consumed the message. Never let a
        // late steer leak into a later prompt after abort or natural completion.
        return new Promise<boolean>((resolve) => {
          const off = agent.subscribe((event) => {
            if (event.type === "message_start" && event.message === msg) {
              off();
              resolve(true);
            } else if (event.type === "agent_end") {
              off();
              agent.clearSteeringQueue();
              resolve(false);
            }
          });
          agent.steer(msg);
        });
      },
      prompt: (msg) => agent.prompt(msg),
      continue: () => agent.continue(),
      abort: () => agent.abort?.(),
      reset: () => agent.reset?.(),
      get messages() {
        return nonSystemMessages(agent.state.messages as AgentMessage[]);
      },
      syncMessages: (msgs, declaration) => {
        if (declaration) eligibleToolCount = declaration.eligibleToolCount;
        replaceTranscriptHead(msgs);
      },
      setSystemPrompt: (prompt) => {
        currentSystemPrompt = prompt;
        replaceTranscriptHead(agent.state.messages as AgentMessage[]);
      },
    };
    return { agent, handle, configStamp: runtimeModel.configStamp };
  }

  return {
    build,
    configStamp,
    async listModels() {
      const { registry } = await loadRegistryContext();
      return modelsForSwitching(registry.listProviders());
    },
  };
}
