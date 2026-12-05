import type { ExternalPromptImage } from "../../common/externalPrompt";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  CanUseTool,
  PermissionResult,
  SDKUserMessage,
  SpawnOptions,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import {
  boundedText,
  externalContextUsage,
  type ExternalPlanStep,
  type ExternalAgentCapabilities,
  type ExternalAgentEvent,
  type ExternalAgentHistorySession,
  type ExternalAgentProjectCandidate,
  type ExternalAgentQuestion,
  type ExternalAgentSessionRecord,
  type ExternalAgentTool,
  type ExternalModelOption,
} from "../../common/externalAgents";
import type { AgentProtocolDriver, EmitExternalAgentEvent, ExternalAgentStartInput } from "./contract";
import { newSessionId } from "./contract";
import { normalizeCwd, projectName } from "./paths";

const STDERR_TAIL = 12_000;
const CLAUDE_DEFAULT_SETTING_SOURCES = ["user", "project", "local"] as const;
const CLAUDE_SETTINGS_TIMEOUT_MS = 3_000;
const CLAUDE_TIER_ALIASES = new Set(["opus", "sonnet", "haiku"]);

function unpackedWindowsClaudeExecutable(): string | undefined {
  if (process.platform !== "win32" || !process.resourcesPath) return undefined;
  // Electron's virtual ASAR paths can be read but cannot be passed to spawn on Windows.
  const binary = join(process.resourcesPath, "app.asar.unpacked", "node_modules", "@anthropic-ai",
    `claude-agent-sdk-win32-${process.arch}`, "claude.exe");
  return existsSync(binary) ? binary : undefined;
}

type Json = Record<string, unknown>;

interface ClaudeSessionState {
  record: ExternalAgentSessionRecord;
  queue: AsyncMessageQueue<SDKUserMessage>;
  query: ClaudeQueryLike;
  child?: ChildProcessWithoutNullStreams;
  pending: Map<string, (value: string | null | Record<string, string[]>) => void>;
  stderr: string;
  interrupted: boolean;
  sawStreamText: boolean;
  contextRevision: number;
  plan: Map<string, ExternalPlanStep>;
  pendingPlanTools: Map<string, { name: string; input: Json }>;
  disposed: boolean;
}

type ClaudeSupportedModel = {
  value?: string;
  resolvedModel?: string;
  displayName?: string;
  name?: string;
  description?: string;
  isDefault?: boolean;
  legacy?: boolean;
  disabled?: boolean;
};

type ClaudeQueryLike = AsyncIterable<unknown> & {
  interrupt(): Promise<unknown>;
  close(): void;
  setModel?(model?: string): Promise<void>;
  supportedModels?(): Promise<ClaudeSupportedModel[]>;
  getSettings?(): Promise<unknown>;
  getContextUsage?(options: { detail: "summary" }): Promise<{ totalTokens: number; rawMaxTokens: number }>;
};

interface ClaudeSessionInfo {
  sessionId: string;
  summary?: string;
  customTitle?: string;
  firstPrompt?: string;
  cwd?: string;
  lastModified: number;
}

interface ClaudeSessionMessage {
  type: string;
  message: unknown;
}

export interface ClaudeSdkModule {
  query(params: { prompt: unknown; options?: Record<string, unknown> }): unknown;
  listSessions?(options?: {
    dir?: string;
    limit?: number;
    offset?: number;
    includeProgrammatic?: boolean;
  }): Promise<ClaudeSessionInfo[]>;
  getSessionMessages?(
    sessionId: string,
    options?: { dir?: string; limit?: number; offset?: number },
  ): Promise<ClaudeSessionMessage[]>;
}

/** SDK 的 prompt 需要一个长驻 async iterable；用队列把后续消息喂进去。 */
class AsyncMessageQueue<T> {
  private values: T[] = [];
  private resolve?: (result: IteratorResult<T>) => void;
  private closed = false;

  push(value: T): void {
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = undefined;
      resolve({ value, done: false });
      return;
    }
    this.values.push(value);
  }

  close(): void {
    this.closed = true;
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = undefined;
      resolve({ value: undefined as never, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      if (this.values.length) {
        yield this.values.shift()!;
        continue;
      }
      if (this.closed) return;
      const result = await new Promise<IteratorResult<T>>((resolve) => {
        this.resolve = resolve;
      });
      if (result.done) return;
      yield result.value;
    }
  }
}

export class ClaudeSdkDriver implements AgentProtocolDriver {
  readonly tool: ExternalAgentTool = "claude";
  readonly capabilities: ExternalAgentCapabilities = {
    resume: true,
    fork: true,
    steer: false,
    subagents: true,
    usage: true,
    plan: true,
    modelSwitch: "live",
    images: true,
  };

  private readonly sessions = new Map<string, ClaudeSessionState>();

  constructor(
    private readonly emit: EmitExternalAgentEvent,
    private readonly loadSdk: () => Promise<ClaudeSdkModule> = loadSdkDefault,
    private readonly resolveBundledExecutable: () => string | undefined = unpackedWindowsClaudeExecutable,
  ) {}

  async start(input: ExternalAgentStartInput): Promise<ExternalAgentSessionRecord> {
    const sdk = await this.loadSdk();
    const queue = new AsyncMessageQueue<SDKUserMessage>();
    const state: ClaudeSessionState = {
      record: {
        id: input.sessionId ?? newSessionId(),
        tool: "claude",
        nativeSessionId: input.resume ?? "",
        cwd: input.cwd,
        ...(input.model ? { model: input.model, modelSource: "selected" as const } : {}),
        ...(input.title ? { title: input.title } : {}),
        source: input.source ?? "loom",
        projectCwd: input.projectCwd ?? input.cwd,
        status: "starting",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      queue,
      pending: new Map(),
      stderr: "",
      interrupted: false,
      sawStreamText: false,
      contextRevision: 0,
      plan: new Map(),
      pendingPlanTools: new Map(),
      disposed: false,
      query: undefined as unknown as ClaudeQueryLike,
    };

    const spawnClaudeCodeProcess = (options: SpawnOptions): SpawnedProcess => {
      const child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        signal: options.signal,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      state.child = child;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        state.stderr = (state.stderr + chunk).slice(-STDERR_TAIL);
      });
      return child;
    };

    const canUseTool: CanUseTool = (toolName, toolInput, options) =>
      this.canUseTool(state, toolName, toolInput, options);

    try {
      const executable = this.resolveBundledExecutable();
      const query = sdk.query({
        prompt: queue,
        options: {
          cwd: input.cwd,
          ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
          settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],
          ...(input.model ? { model: input.model } : {}),
          ...(input.resume ? { resume: input.resume } : {}),
          includePartialMessages: true,
          permissionMode: "default",
          canUseTool,
          spawnClaudeCodeProcess,
        },
      }) as unknown as ClaudeQueryLike;
      state.query = query;

    } catch (error) {
      throw new Error(this.explain(error, state.stderr));
    }

    state.record.status = "ready";
    state.record.updatedAt = Date.now();
    this.sessions.set(state.record.id, state);
    this.emit({ type: "session", session: { ...state.record, capabilities: this.capabilities } });
    void this.consume(state, state.query);
    return state.record;
  }

  async prompt(session: ExternalAgentSessionRecord, text: string, images: ExternalPromptImage[] = []): Promise<void> {
    const state = this.require(session.id);
    state.interrupted = false;
    state.sawStreamText = false;
    state.contextRevision++;
    state.pendingPlanTools.clear();
    state.queue.push({
      type: "user",
      message: { role: "user", content: [
        ...(text ? [{ type: "text" as const, text }] : []),
        ...images.map(({ mimeType, data }) => ({ type: "image" as const, source: { type: "base64" as const, media_type: mimeType, data } })),
      ] },
      parent_tool_use_id: null,
    });
  }

  async setModel(session: ExternalAgentSessionRecord, model: string): Promise<void> {
    const state = this.require(session.id);
    await state.query.setModel?.(model);
    state.record.model = model;
    state.record.modelSource = "selected";
  }

  async cancel(session: ExternalAgentSessionRecord): Promise<void> {
    const state = this.sessions.get(session.id);
    if (!state) return;
    state.interrupted = true;
    try {
      await state.query.interrupt();
    } catch {
      // Best effort; the result message still reports the turn outcome.
    }
  }

  async respondPermission(
    session: ExternalAgentSessionRecord,
    requestId: string,
    optionId: string | null,
  ): Promise<void> {
    const state = this.require(session.id);
    const resolve = state.pending.get(requestId);
    if (!resolve) return;
    state.pending.delete(requestId);
    resolve(optionId);
  }

  async answerQuestion(
    session: ExternalAgentSessionRecord,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<void> {
    const state = this.require(session.id);
    const resolve = state.pending.get(requestId);
    if (!resolve) return;
    state.pending.delete(requestId);
    resolve(answers);
  }

  async dispose(session: ExternalAgentSessionRecord): Promise<void> {
    const state = this.sessions.get(session.id);
    if (!state) return;
    state.disposed = true;
    this.sessions.delete(session.id);
    for (const settle of state.pending.values()) settle(null);
    state.pending.clear();
    state.queue.close();
    try {
      state.query.close();
    } catch {
      // Already closed.
    }
    await killGroup(state.child);
  }

  managedPids(): number[] {
    return [...this.sessions.values()].flatMap((state) => (state.child?.pid ? [state.child.pid] : []));
  }

  async discoverProjects(limit = 200): Promise<ExternalAgentProjectCandidate[]> {
    const sdk = await this.loadSdk();
    const rows = (await sdk.listSessions?.({ limit, includeProgrammatic: true })) ?? [];
    const byCwd = new Map<string, { count: number; lastActiveAt: number }>();
    for (const row of rows) {
      if (!row.cwd) continue;
      const cwd = normalizeCwd(row.cwd);
      const entry = byCwd.get(cwd) ?? { count: 0, lastActiveAt: 0 };
      entry.count += 1;
      entry.lastActiveAt = Math.max(entry.lastActiveAt, row.lastModified ?? 0);
      byCwd.set(cwd, entry);
    }
    return [...byCwd.entries()]
      .map(([cwd, entry]) => ({
        cwd,
        name: projectName(cwd),
        tools: ["claude" as const],
        sessionCount: entry.count,
        lastActiveAt: entry.lastActiveAt,
      }))
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }

  async listHistory(input: { cwd: string; limit?: number }): Promise<ExternalAgentHistorySession[]> {
    const sdk = await this.loadSdk();
    const target = normalizeCwd(input.cwd);
    const rows =
      (await sdk.listSessions?.({
        dir: target,
        limit: input.limit ?? 20,
        includeProgrammatic: true,
      })) ?? [];
    return rows.map((row) => ({
      tool: "claude" as const,
      nativeSessionId: row.sessionId,
      title: claudeTitle(row),
      cwd: target,
      lastActiveAt: row.lastModified ?? 0,
    }));
  }

  async listModels(input?: { cwd?: string }): Promise<ExternalModelOption[]> {
    const targetCwd = normalizeCwd(input?.cwd ?? process.cwd());
    for (const state of this.sessions.values()) {
      if (state.disposed || !state.query.supportedModels) continue;
      if (normalizeCwd(state.record.cwd) !== targetCwd) continue;
      try {
        const [models, appliedModel] = await Promise.all([
          raceWithTimeout(
            state.query.supportedModels(),
            15_000,
            "Claude model catalog timed out.",
          ),
          readClaudeAppliedModel(state.query),
        ]);
        return normalizeClaudeModels(models, appliedModel);
      } catch {
        // Reuse failed; fall back to a one-shot probe without disturbing the live session.
        break;
      }
    }

    const sdk = await this.loadSdk();
    const controller = new AbortController();
    const executable = this.resolveBundledExecutable();
    const query = sdk.query({
      prompt: (async function* () { await new Promise(() => {}); })(),
      options: {
        cwd: input?.cwd ?? process.cwd(),
        ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
        settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],
        abortController: controller,
      },
    }) as ClaudeQueryLike;
    try {
      if (!query.supportedModels) return [];
      const [models, appliedModel] = await Promise.all([
        raceWithTimeout(
          query.supportedModels(),
          15_000,
          "Claude model catalog timed out.",
        ),
        readClaudeAppliedModel(query),
      ]);
      return normalizeClaudeModels(models, appliedModel);
    } finally {
      query.close();
      controller.abort();
    }
  }

  async readHistory(session: ExternalAgentSessionRecord, limit = 200): Promise<ExternalAgentEvent[]> {
    const sdk = await this.loadSdk();
    if (!sdk.getSessionMessages) return [];
    const messages = await sdk.getSessionMessages(session.nativeSessionId, {
      dir: session.cwd,
      limit,
    });
    return claudeHistoryEvents(session, messages);
  }

  private async consume(state: ClaudeSessionState, query: ClaudeQueryLike): Promise<void> {
    const sessionId = state.record.id;
    try {
      for await (const raw of query) {
        if (state.disposed) return;
        const message = raw as Json;
        if (message.type === "system" && message.subtype === "init") {
          const nativeId = typeof message.session_id === "string" ? message.session_id : "";
          const reportedModel = typeof message.model === "string" ? message.model.trim() : "";
          let changed = false;
          if (
            reportedModel &&
            (!state.record.model || state.record.modelSource === "default") &&
            state.record.model !== reportedModel
          ) {
            state.record.model = reportedModel;
            state.record.modelSource = "reported";
            changed = true;
          }
          if (nativeId && nativeId !== state.record.nativeSessionId) {
            state.record.nativeSessionId = nativeId;
            changed = true;
          }
          if (changed) {
            state.record.updatedAt = Date.now();
            // 首次提示或恢复握手后补发会话事件，让 registry 同步原生 session id 与实报模型。
            this.emit({ type: "session", session: { ...state.record, capabilities: this.capabilities } });
          }
          continue;
        }
        if (message.type === "stream_event") {
          this.streamEvent(state, message);
          continue;
        }
        if (message.type === "assistant") {
          this.assistantMessage(state, message);
          continue;
        }
        if (message.type === "user") {
          this.toolResults(state, message);
          continue;
        }
        if (message.type === "result") {
          state.record.status = "ready";
          const subtype = String(message.subtype ?? "");
          if (state.interrupted) {
            this.emit({ type: "turn_end", sessionId, reason: "cancelled" });
          } else if (subtype.startsWith("error")) {
            const messageText = boundedText(message.result ?? message.error) ?? "Claude 回合失败。";
            this.emit({ type: "turn_end", sessionId, reason: "failed", message: messageText });
          } else {
            this.emit({ type: "turn_end", sessionId, reason: "completed" });
          }
          void this.refreshContextUsage(state);
          continue;
        }
        if (message.type === "auth_status" && message.error) {
          this.emit({
            type: "error",
            sessionId,
            message: boundedText(message.error) ?? "Claude 认证失败。",
            hint: "请先在终端完成 claude 登录，然后重试。",
          });
        }
      }
      if (!state.disposed && this.sessions.get(sessionId) === state) {
        this.closeSession(state, "Claude Code closed its message stream.");
      }
      return;
    } catch (error) {
      if (state.disposed || this.sessions.get(sessionId) !== state) return;
      this.closeSession(state, this.explain(error, state.stderr));
    }
  }

  private async refreshContextUsage(state: ClaudeSessionState): Promise<void> {
    if (!state.query.getContextUsage) return;
    const revision = ++state.contextRevision;
    const result = await Promise.resolve().then(() => state.query.getContextUsage?.({ detail: "summary" })).catch(() => undefined);
    if (state.disposed || revision !== state.contextRevision) return;
    this.emit({
      type: "context_usage", sessionId: state.record.id,
      usage: externalContextUsage(result?.totalTokens, result?.rawMaxTokens) ?? null,
    });
  }

  private streamEvent(state: ClaudeSessionState, message: Json): void {
    const event = message.event as Json | undefined;
    if (!event || event.type !== "content_block_delta") return;
    const delta = event.delta as Json | undefined;
    if (!delta) return;
    if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
      state.sawStreamText = true;
      this.emit({ type: "assistant_delta", sessionId: state.record.id, text: delta.text });
    } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
      this.emit({ type: "thought_delta", sessionId: state.record.id, text: delta.thinking });
    }
  }

  private assistantMessage(state: ClaudeSessionState, message: Json): void {
    const content = (message.message as Json | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Json[]) {
      if (block.type === "tool_use") {
        const toolCallId = typeof block.id === "string" ? block.id : undefined;
        if (!toolCallId) continue;
        if (!message.parent_tool_use_id && typeof block.name === "string"
          && ["TodoWrite", "TaskCreate", "TaskUpdate"].includes(block.name)
          && block.input && typeof block.input === "object" && state.pendingPlanTools.size < 50) {
          state.pendingPlanTools.set(toolCallId, { name: block.name, input: block.input as Json });
        }
        const input = boundedText(block.input, 1_200);
        this.emit({
          type: "tool_start",
          sessionId: state.record.id,
          toolCallId,
          name: String(block.name ?? "tool"),
          ...(input ? { input } : {}),
        });
      } else if (block.type === "text" && !state.sawStreamText && typeof block.text === "string" && block.text) {
        // 老版本 CLI 不产生 partial message 时，用完整 assistant 消息兜底。
        this.emit({ type: "assistant_delta", sessionId: state.record.id, text: block.text });
      }
    }
  }

  private toolResults(state: ClaudeSessionState, message: Json): void {
    const content = (message.message as Json | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Json[]) {
      if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
      const planTool = state.pendingPlanTools.get(block.tool_use_id);
      state.pendingPlanTools.delete(block.tool_use_id);
      if (planTool && block.is_error !== true) this.updatePlan(state, planTool, message.tool_use_result);
      const output = boundedText(block.content);
      this.emit({
        type: "tool_end",
        sessionId: state.record.id,
        toolCallId: block.tool_use_id,
        ...(output ? { output } : {}),
        isError: block.is_error === true,
      });
    }
  }

  private updatePlan(state: ClaudeSessionState, tool: { name: string; input: Json }, result: unknown): void {
    const text = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 500) : "";
    const status = (value: unknown) => value === "pending" || value === "in_progress" || value === "completed" ? value : undefined;
    const { name, input } = tool;
    if (name === "TodoWrite" && Array.isArray(input.todos)) {
      state.plan.clear();
      for (const [index, todo] of input.todos.slice(0, 50).entries()) {
        const content = text(todo?.content);
        const stepStatus = status(todo?.status);
        const id = `todo:${index}`;
        if (content && stepStatus) state.plan.set(id, { id, content, status: stepStatus });
      }
    } else if (name === "TaskCreate") {
      const task = (result as { task?: Json } | undefined)?.task;
      const content = text(task?.subject ?? input.subject);
      if (typeof task?.id !== "string" || !task.id || task.id.length > 100 || !content || state.plan.size >= 50) return;
      const id = `task:${task.id}`;
      state.plan.set(id, { id, content, status: "pending" });
    } else if (name === "TaskUpdate") {
      const taskId = input.taskId ?? input.task_id ?? input.id;
      const id = `task:${typeof taskId === "string" ? taskId : ""}`;
      const step = state.plan.get(id);
      if (!step) return;
      if (input.status === "deleted") state.plan.delete(id);
      else state.plan.set(id, { id, content: text(input.subject) || step.content, status: status(input.status) ?? step.status });
    } else return;
    this.emit({ type: "plan", sessionId: state.record.id, planId: state.record.id, steps: [...state.plan.values()] });
  }

  private async canUseTool(
    state: ClaudeSessionState,
    toolName: string,
    input: Record<string, unknown>,
    options: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    if (state.disposed || options.signal.aborted) return { behavior: "deny", message: "Session or request closed." };
    const requestId = `perm:${options.toolUseID}`;

    if (toolName === "AskUserQuestion") {
      const questions = claudeQuestions(input);
      const answers = await new Promise<Record<string, string[]> | null>((resolve) => {
        const onAbort = () => {
          state.pending.delete(requestId);
          resolve(null);
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        state.pending.set(requestId, (value) => {
          options.signal.removeEventListener("abort", onAbort);
          resolve(value && typeof value === "object" ? value : null);
        });
        this.emit({
          type: "question",
          sessionId: state.record.id,
          requestId,
          questions,
        });
      });
      if (!answers) return { behavior: "deny", message: "User cancelled the question." };
      return {
        behavior: "allow",
        updatedInput: {
          questions: input.questions,
          answers: Object.fromEntries(
            Object.entries(answers).map(([question, answer]) => [question, answer.join(", ")]),
          ),
        },
        toolUseID: options.toolUseID,
      };
    }

    const allowSession = Boolean(options.suggestions?.length);
    const title =
      typeof options.title === "string" && options.title
        ? options.title
        : `Claude 请求使用 ${toolName}`;
    const detail = boundedText(options.description ?? input, 600);

    const optionId = await new Promise<string | null>((resolve) => {
      const onAbort = () => {
        state.pending.delete(requestId);
        resolve(null);
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      state.pending.set(requestId, (value) => {
        options.signal.removeEventListener("abort", onAbort);
        resolve(typeof value === "string" ? value : null);
      });
      this.emit({
        type: "permission",
        sessionId: state.record.id,
        requestId,
        title,
        ...(detail ? { detail } : {}),
        options: [
          { id: "allow", label: "允许" },
          ...(allowSession ? [{ id: "allow-session", label: "本会话允许" }] : []),
          { id: "deny", label: "拒绝", kind: "deny" },
        ],
      });
    });

    if (optionId === "allow" || optionId === "allow-session") {
      return {
        behavior: "allow",
        updatedInput: input,
        ...(optionId === "allow-session" && options.suggestions
          ? { updatedPermissions: options.suggestions }
          : {}),
      };
    }
    return { behavior: "deny", message: "User denied the request." };
  }

  /** Close the stream once; a confirmed native id stays available for resume. */
  private closeSession(state: ClaudeSessionState, message: string): void {
    state.disposed = true;
    const cleanup = this.dispose(state.record);
    this.emit({ type: "error", sessionId: state.record.id, message, disconnected: true });
    void cleanup;
  }

  private require(id: string): ClaudeSessionState {
    const state = this.sessions.get(id);
    if (!state) throw new Error(`Claude session is not running: ${id}`);
    return state;
  }

  private explain(error: unknown, stderr: string): string {
    const message = String((error as Error)?.message ?? error);
    const lower = `${message}\n${stderr}`.toLowerCase();
    if (lower.includes("not logged in") || lower.includes("unauthorized") || lower.includes("authentication")) {
      return `${message}\n请先在终端完成 claude 登录，然后重试。`;
    }
    if (lower.includes("enoent")) return `${message}\n未找到 Claude Code 可执行文件。`;
    return message;
  }
}

let sdkPromise: Promise<ClaudeSdkModule> | undefined;

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function readClaudeAppliedModel(query: ClaudeQueryLike): Promise<string | undefined> {
  if (typeof query.getSettings !== "function") return undefined;
  try {
    const settings = await raceWithTimeout(
      query.getSettings(),
      CLAUDE_SETTINGS_TIMEOUT_MS,
      "Claude settings lookup timed out.",
    );
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return undefined;
    const applied = (settings as Json).applied;
    if (!applied || typeof applied !== "object" || Array.isArray(applied)) return undefined;
    const model = (applied as Json).model;
    return typeof model === "string" && model.trim() ? model.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeClaudeModels(
  models: ClaudeSupportedModel[],
  appliedModel?: string,
): ExternalModelOption[] {
  const valid = models.filter((row) => {
    if (!row || row.disabled === true) return false;
    return Boolean(String(row.value ?? row.name ?? "").trim());
  });

  const defaultRow = valid.find((row) => String(row.value ?? "").trim() === "default");
  const defaultResolved =
    typeof defaultRow?.resolvedModel === "string" && defaultRow.resolvedModel.trim()
      ? defaultRow.resolvedModel.trim()
      : undefined;
  const defaultTarget = (appliedModel?.trim() || undefined) ?? defaultResolved;

  type Candidate = {
    option: ExternalModelOption;
    resolvedModel?: string;
  };

  const candidates: Candidate[] = [];
  const seenIds = new Set<string>();
  const claimedResolved = new Set<string>();

  const concreteRows: ClaudeSupportedModel[] = [];
  const aliasRows: ClaudeSupportedModel[] = [];

  for (const row of valid) {
    const value = String(row.value ?? row.name ?? "").trim();
    if (value === "default") continue;
    const resolved =
      typeof row.resolvedModel === "string" && row.resolvedModel.trim()
        ? row.resolvedModel.trim()
        : undefined;
    if (CLAUDE_TIER_ALIASES.has(value) && resolved && resolved !== value) {
      aliasRows.push(row);
    } else {
      concreteRows.push(row);
    }
  }

  const pushRow = (row: ClaudeSupportedModel, id: string, resolved?: string) => {
    if (!id || id === "default" || seenIds.has(id)) return;
    seenIds.add(id);
    if (resolved) claimedResolved.add(resolved);
    const name =
      typeof row.displayName === "string" && row.displayName.trim()
        ? row.displayName.trim()
        : undefined;
    const detail =
      typeof row.description === "string" && row.description.trim()
        ? row.description.trim()
        : undefined;
    candidates.push({
      option: {
        id,
        ...(name ? { name } : {}),
        ...(detail ? { detail } : {}),
        ...(row.isDefault === true ? { isDefault: true } : {}),
        ...(row.legacy === true ? { legacy: true } : {}),
      },
      ...(resolved ? { resolvedModel: resolved } : {}),
    });
  };

  for (const row of concreteRows) {
    const value = String(row.value ?? row.name ?? "").trim();
    const resolved =
      typeof row.resolvedModel === "string" && row.resolvedModel.trim()
        ? row.resolvedModel.trim()
        : undefined;
    pushRow(row, value, resolved);
  }

  for (const row of aliasRows) {
    const value = String(row.value ?? row.name ?? "").trim();
    const resolved =
      typeof row.resolvedModel === "string" && row.resolvedModel.trim()
        ? row.resolvedModel.trim()
        : undefined;
    const canonicalId = resolved ?? value;
    if (seenIds.has(canonicalId) || (resolved && claimedResolved.has(resolved))) continue;
    pushRow(row, canonicalId, resolved);
  }

  if (defaultRow && defaultResolved && !seenIds.has(defaultResolved) && !claimedResolved.has(defaultResolved)) {
    pushRow(defaultRow, defaultResolved, defaultResolved);
  }

  if (!defaultTarget) {
    return candidates.map((entry) => entry.option);
  }

  const matchedIndex = candidates.findIndex(
    (entry) => entry.option.id === defaultTarget || entry.resolvedModel === defaultTarget,
  );
  if (matchedIndex === -1) {
    return candidates.map(({ option }) => {
      const { isDefault: _ignored, ...rest } = option;
      return rest;
    });
  }

  return candidates.map(({ option }, index) => {
    const { isDefault: _ignored, ...rest } = option;
    return index === matchedIndex ? { ...rest, isDefault: true } : rest;
  });
}

function loadSdkDefault(): Promise<ClaudeSdkModule> {
  // SDK 是 ESM-only；Electron 主进程为 CJS，必须动态 import。
  sdkPromise ??= import("@anthropic-ai/claude-agent-sdk") as unknown as Promise<ClaudeSdkModule>;
  return sdkPromise;
}

function claudeQuestions(input: Record<string, unknown>): ExternalAgentQuestion[] {
  const raw = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
  return raw.map((question) => {
    const text = String(question.question ?? "");
    return {
      id: text,
      ...(typeof question.header === "string" ? { header: question.header } : {}),
      question: text,
      ...(Array.isArray(question.options)
        ? {
            options: (question.options as Record<string, unknown>[]).map((option) => ({
              label: String(option.label ?? ""),
              ...(typeof option.description === "string" ? { description: option.description } : {}),
            })),
          }
        : {}),
    };
  });
}

async function killGroup(child: ChildProcessWithoutNullStreams | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      killer.once("exit", () => resolve());
      killer.once("error", () => resolve());
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

function claudeTitle(row: ClaudeSessionInfo): string {
  const raw = row.customTitle || row.summary || row.firstPrompt || row.sessionId;
  return boundedText(raw, 120) ?? "Claude";
}

function claudeHistoryEvents(
  session: ExternalAgentSessionRecord,
  messages: ClaudeSessionMessage[],
): ExternalAgentEvent[] {
  const events: ExternalAgentEvent[] = [];
  const sessionId = session.id;
  for (const entry of messages) {
    const message = entry.message as Json | undefined;
    const content = message?.content;
    if (entry.type === "user") {
      if (typeof content === "string") {
        const text = boundedText(content);
        if (text) events.push({ type: "user_message", sessionId, text });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content as Json[]) {
        if (block.type === "text") {
          const text = boundedText(block.text);
          if (text) events.push({ type: "user_message", sessionId, text });
        } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
          const output = boundedText(block.content);
          events.push({
            type: "tool_end",
            sessionId,
            toolCallId: block.tool_use_id,
            ...(output ? { output } : {}),
            isError: block.is_error === true,
          });
        }
      }
      continue;
    }
    if (entry.type !== "assistant" || !Array.isArray(content)) continue;
    for (const block of content as Json[]) {
      if (block.type === "text") {
        const text = boundedText(block.text);
        if (text) events.push({ type: "assistant_delta", sessionId, text });
      } else if (block.type === "thinking") {
        const text = boundedText(block.thinking);
        if (text) events.push({ type: "thought_delta", sessionId, text });
      } else if (block.type === "tool_use" && typeof block.id === "string") {
        const input = boundedText(block.input, 1_200);
        events.push({
          type: "tool_start",
          sessionId,
          toolCallId: block.id,
          name: String(block.name ?? "tool"),
          ...(input ? { input } : {}),
        });
      }
    }
  }
  return events;
}
