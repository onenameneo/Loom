import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import type {
  CanUseTool,
  PermissionResult,
  SDKUserMessage,
  SpawnOptions,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import {
  boundedText,
  type ExternalAgentCapabilities,
  type ExternalAgentEvent,
  type ExternalAgentHistorySession,
  type ExternalAgentProjectCandidate,
  type ExternalAgentQuestion,
  type ExternalAgentSessionRecord,
  type ExternalAgentTool,
} from "../../common/externalAgents";
import type { AgentProtocolDriver, EmitExternalAgentEvent, ExternalAgentStartInput } from "./contract";
import { newSessionId } from "./contract";
import { normalizeCwd, projectName } from "./paths";

const STDERR_TAIL = 12_000;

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
  disposed: boolean;
}

type ClaudeQueryLike = AsyncIterable<unknown> & {
  interrupt(): Promise<unknown>;
  close(): void;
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
  };

  private readonly sessions = new Map<string, ClaudeSessionState>();

  constructor(
    private readonly emit: EmitExternalAgentEvent,
    private readonly loadSdk: () => Promise<ClaudeSdkModule> = loadSdkDefault,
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
        ...(input.model ? { model: input.model } : {}),
        source: "loom",
        projectCwd: input.cwd,
        status: "starting",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      queue,
      pending: new Map(),
      stderr: "",
      interrupted: false,
      sawStreamText: false,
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
      const query = sdk.query({
        prompt: queue,
        options: {
          cwd: input.cwd,
          ...(input.model ? { model: input.model } : {}),
          ...(input.resume ? { resume: input.resume } : {}),
          includePartialMessages: true,
          permissionMode: "default",
          canUseTool,
          spawnClaudeCodeProcess,
        },
      }) as unknown as ClaudeQueryLike;
      state.query = query;
      // init 只有在首条用户消息之后才到达；不能阻塞 start。
      void this.consume(state, query);
    } catch (error) {
      throw new Error(this.explain(error, state.stderr));
    }

    state.record.status = "ready";
    state.record.updatedAt = Date.now();
    this.sessions.set(state.record.id, state);
    this.emit({ type: "session", session: { ...state.record, capabilities: this.capabilities } });
    return state.record;
  }

  async prompt(session: ExternalAgentSessionRecord, text: string): Promise<void> {
    const state = this.require(session.id);
    state.interrupted = false;
    state.sawStreamText = false;
    state.queue.push({
      type: "user",
      message: { role: "user", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
    });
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
        const message = raw as Json;
        if (message.type === "system" && message.subtype === "init") {
          const nativeId = typeof message.session_id === "string" ? message.session_id : "";
          if (typeof message.model === "string" && !state.record.model) state.record.model = message.model;
          if (nativeId && nativeId !== state.record.nativeSessionId) {
            state.record.nativeSessionId = nativeId;
            state.record.updatedAt = Date.now();
            // 首次提示后才知道原生 session id；补发一次会话事件让 registry 持久化。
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
    } catch (error) {
      if (!state.disposed) {
        const message = this.explain(error, state.stderr);
        this.emit({ type: "error", sessionId, message, hint: "请确认 Claude Code 已登录且网络可用。" });
        this.emit({ type: "turn_end", sessionId, reason: "failed", message });
      }
    }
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

  private async canUseTool(
    state: ClaudeSessionState,
    toolName: string,
    input: Record<string, unknown>,
    options: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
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
  if (!child?.pid) return;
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
