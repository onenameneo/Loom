import type { ExternalPromptImage } from "../../common/externalPrompt";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { existsSync } from "fs";
import { promisify } from "util";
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
import { createCodexRpc, type CodexRpc } from "./codexRpc";
import { normalizeCwd, projectName } from "./paths";

const execFileAsync = promisify(execFile);
const STDERR_TAIL = 12_000;
const CODEX_MODEL_PAGE_LIMIT = 100;
const CODEX_MAX_MODEL_PAGES = 20;
const CODEX_CONFIG_READ_TIMEOUT_MS = 3_000;
// shortcut: 0.20 之前没有稳定的 app-server 线程/审批方法；升级协议时再放宽。
const MIN_CODEX_MINOR = 20;

type Json = Record<string, unknown>;

interface CodexSessionState {
  record: ExternalAgentSessionRecord;
  child: ChildProcessWithoutNullStreams;
  rpc: CodexRpc;
  stderr: string;
  currentTurnId?: string;
  lastCompletedTurnId?: string;
  pending: Map<string, (value: unknown) => void>;
  disposed: boolean;
}

export class CodexAppServerDriver implements AgentProtocolDriver {
  readonly tool: ExternalAgentTool = "codex";
  readonly capabilities: ExternalAgentCapabilities = {
    resume: true,
    fork: false,
    steer: false,
    subagents: true,
    usage: true,
    plan: true,
    modelSwitch: "next_turn",
    images: true,
  };

  private readonly sessions = new Map<string, CodexSessionState>();

  constructor(private readonly emit: EmitExternalAgentEvent) {}

  async start(input: ExternalAgentStartInput): Promise<ExternalAgentSessionRecord> {
    await assertCodexVersion();
    const child = spawn(codexBinary(), ["app-server"], {
      cwd: input.cwd,
      env: codexEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });

    const record: ExternalAgentSessionRecord = {
      id: input.sessionId ?? newSessionId(),
      tool: "codex",
      nativeSessionId: input.resume ?? "",
      cwd: input.cwd,
      ...(input.model ? { model: input.model } : {}),
      ...(input.title ? { title: input.title } : {}),
      source: input.source ?? "loom",
      projectCwd: input.projectCwd ?? normalizeCwd(input.cwd),
      status: "starting",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const state: CodexSessionState = {
      record,
      child,
      stderr: "",
      pending: new Map(),
      disposed: false,
      rpc: undefined as unknown as CodexRpc,
    };

    state.rpc = createCodexRpc(child, {
      onNotification: (method, params) => this.notification(state, method, params),
      onRequest: (method, params) => this.serverRequest(state, method, params),
      onExit: (message) => {
        state.stderr = stderr;
        if (state.disposed) return;
        state.disposed = true;
        // Startup failures are returned to start(); only an acquired connection has a session to close.
        if (this.sessions.get(record.id) !== state) return;
        this.sessions.delete(record.id);
        void this.kill(state);
        this.emit({
          type: "error",
          sessionId: record.id,
          message,
          hint: hintFor(`${message}\n${state.stderr}`),
          disconnected: true,
        });

      },
    });

    try {
      await state.rpc.request("initialize", {
        clientInfo: { name: "loom", title: "Loom", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      state.rpc.notify("initialized");
      const response = input.resume
        ? await state.rpc.request("thread/resume", { threadId: input.resume, cwd: input.cwd })
        : await state.rpc.request("thread/start", {
            cwd: input.cwd,
            ...(input.model ? { model: input.model } : {}),
          });
      const thread = (response.thread ?? response) as Json;
      const threadId = typeof thread.id === "string" ? thread.id : input.resume;
      if (!threadId) throw new Error("Codex did not return a thread id.");
      if (state.disposed) throw new Error("Codex disconnected during startup.");
      record.nativeSessionId = threadId;
      const reportedModel = typeof thread.model === "string" && thread.model.trim() ? thread.model.trim() : undefined;
      if (input.model) {
        record.model = input.model;
        record.modelSource = "selected";
      } else if (reportedModel) {
        record.model = reportedModel;
        record.modelSource = "reported";
      }
    } catch (error) {
      await this.kill(state);
      throw new Error(this.explain(error, stderr));
    }

    record.status = "ready";
    record.updatedAt = Date.now();
    this.sessions.set(record.id, state);
    this.emit({ type: "session", session: { ...record, capabilities: this.capabilities } });
    return record;
  }

  async prompt(session: ExternalAgentSessionRecord, text: string, images: ExternalPromptImage[] = []): Promise<void> {
    const state = this.require(session.id);
    await state.rpc.request("turn/start", {
      threadId: session.nativeSessionId,
      input: [
        ...(text ? [{ type: "text", text }] : []),
        ...images.map(({ mimeType, data }) => ({ type: "image", url: `data:${mimeType};base64,${data}` })),
      ],
      ...(session.model ? { model: session.model } : {}),
    });
  }

  async setModel(session: ExternalAgentSessionRecord, _model: string): Promise<void> {
    // turn/start carries the model; registry updates the record before the next prompt.
    this.require(session.id);
  }

  async cancel(session: ExternalAgentSessionRecord): Promise<void> {
    const state = this.sessions.get(session.id);
    if (!state?.currentTurnId) return;
    await state.rpc.request("turn/interrupt", {
      threadId: session.nativeSessionId,
      turnId: state.currentTurnId,
    });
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
    await this.kill(state);
  }

  managedPids(): number[] {
    return [...this.sessions.values()].flatMap((state) => (state.child.pid ? [state.child.pid] : []));
  }

  async discoverProjects(limit = 200): Promise<ExternalAgentProjectCandidate[]> {
    const rows = await withCodexAppServer(process.cwd(), async (rpc) => {
      const response = await rpc.request("thread/list", {
        limit,
        sortKey: "updated_at",
        sortDirection: "desc",
      });
      return Array.isArray(response.data) ? (response.data as Json[]) : [];
    });
    return groupThreadsByCwd(rows);
  }

  async listHistory(input: { cwd: string; limit?: number }): Promise<ExternalAgentHistorySession[]> {
    const target = normalizeCwd(input.cwd);
    const rows = await withCodexAppServer(process.cwd(), async (rpc) => {
      const response = await rpc.request("thread/list", {
        cwd: target,
        limit: input.limit ?? 20,
        sortKey: "updated_at",
        sortDirection: "desc",
      });
      return Array.isArray(response.data) ? (response.data as Json[]) : [];
    });
    return rows
      .filter((row) => typeof row.id === "string" && (!row.cwd || normalizeCwd(String(row.cwd)) === target))
      .map((row) => ({
        tool: "codex" as const,
        nativeSessionId: String(row.id),
        title: codexTitle(row),
        cwd: target,
        lastActiveAt: codexTimestamp(row.updatedAt),
      }));
  }

  async listModels(input?: { cwd?: string }): Promise<ExternalModelOption[]> {
    const cwd = input?.cwd;
    for (const state of this.sessions.values()) {
      if (state.disposed) continue;
      try {
        return await fetchCodexModels(state.rpc, cwd, { timeoutMs: 15_000, fatalOnTimeout: false });
      } catch {
        // Reuse failed; fall back to a one-shot app-server probe without disturbing the live session.
        break;
      }
    }
    const probeCwd = cwd && existsSync(cwd) ? cwd : process.cwd();
    return withCodexAppServer(probeCwd, (rpc) =>
      fetchCodexModels(rpc, cwd, { timeoutMs: 15_000, fatalOnTimeout: false }),
    );
  }

  async readHistory(session: ExternalAgentSessionRecord, limit = 200): Promise<ExternalAgentEvent[]> {
    const live = this.sessions.get(session.id);
    if (live) {
      const response = await live.rpc.request("thread/read", {
        threadId: session.nativeSessionId,
        includeTurns: true,
      });
      return codexHistoryEvents(session, response.thread as Json | undefined, limit);
    }
    const response = await withCodexAppServer(session.cwd, (rpc) =>
      rpc.request("thread/read", { threadId: session.nativeSessionId, includeTurns: true }),
    );
    return codexHistoryEvents(session, response.thread as Json | undefined, limit);
  }

  private notification(state: CodexSessionState, method: string, params: Json): void {
    const sessionId = state.record.id;
    if (method === "turn/started") {
      const turn = params.turn as Json | undefined;
      if (typeof turn?.id === "string" && params.threadId === state.record.nativeSessionId) {
        state.currentTurnId = turn.id;
        this.emit({ type: "plan", sessionId, planId: turn.id, steps: [] });
      } else if (typeof turn?.id === "string" && params.threadId == null) state.currentTurnId = turn.id;
      return;
    }
    if (method === "turn/plan/updated") {
      const { threadId, turnId, plan } = params;
      if (threadId !== state.record.nativeSessionId || typeof turnId !== "string"
        || (state.currentTurnId && turnId !== state.currentTurnId) || !Array.isArray(plan)) return;
      const steps = plan.slice(0, 50).flatMap((row: Json | null, index): ExternalPlanStep[] => {
        const status = row?.status === "inProgress" ? "in_progress" : row?.status;
        const content = typeof row?.step === "string" ? row.step.trim().slice(0, 500) : "";
        return content && (status === "pending" || status === "in_progress" || status === "completed")
          ? [{ id: String(index), content, status }]
          : [];
      });
      this.emit({ type: "plan", sessionId, planId: turnId, steps });
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      if (params.threadId !== state.record.nativeSessionId) return;
      const usage = params.tokenUsage as { last?: { totalTokens?: unknown }; modelContextWindow?: unknown } | undefined;
      this.emit({
        type: "context_usage", sessionId,
        usage: externalContextUsage(usage?.last?.totalTokens, usage?.modelContextWindow) ?? null,
      });
      return;
    }
    if (method === "item/agentMessage/delta") {
      const text = boundedText(params.delta);
      if (text) this.emit({ type: "assistant_delta", sessionId, text });
      return;
    }
    if (method === "item/reasoning/textDelta" || method === "item/reasoning/summaryTextDelta") {
      const text = boundedText(params.delta);
      if (text) this.emit({ type: "thought_delta", sessionId, text });
      return;
    }
    if (method === "item/commandExecution/outputDelta" || method === "item/fileChange/outputDelta") {
      const summary = boundedText(params.delta, 400);
      if (summary && typeof params.itemId === "string") {
        this.emit({ type: "tool_update", sessionId, toolCallId: params.itemId, status: "in_progress", summary });
      }
      return;
    }
    if (method === "item/started") {
      const item = params.item as Json | undefined;
      const tool = item ? toolItem(item) : undefined;
      if (tool) this.emit({ type: "tool_start", sessionId, ...tool });
      return;
    }
    if (method === "item/completed") {
      const item = params.item as Json | undefined;
      const tool = item ? toolItem(item) : undefined;
      if (tool) {
        const isError = item?.status === "failed" || Boolean(item?.error);
        const output = boundedText(item?.aggregatedOutput ?? item?.result ?? item?.error);
        this.emit({
          type: "tool_end",
          sessionId,
          toolCallId: tool.toolCallId,
          ...(output ? { output } : {}),
          isError,
        });
      }
      return;
    }
    if (method === "turn/completed") {
      const turn = params.turn as Json | undefined;
      if (params.threadId && params.threadId !== state.record.nativeSessionId) return;
      if (turn?.id && state.currentTurnId && turn.id !== state.currentTurnId) return;
      if (typeof turn?.id === "string" && state.lastCompletedTurnId === turn.id) return;
      if (typeof turn?.id === "string") state.lastCompletedTurnId = turn.id;
      state.currentTurnId = undefined;
      const status = String(turn?.status ?? "completed");
      if (status === "completed") {
        this.emit({ type: "turn_end", sessionId, reason: "completed" });
      } else if (status === "interrupted" || status === "cancelled") {
        this.emit({ type: "turn_end", sessionId, reason: "cancelled" });
      } else {
        const error = turn?.error as Json | undefined;
        this.emit({
          type: "turn_end",
          sessionId,
          reason: "failed",
          ...(boundedText(error?.message) ? { message: boundedText(error?.message) } : {}),
        });
      }
      return;
    }
    if (method === "error") {
      const error = params.error as Json | undefined;
      const message = boundedText(error?.message ?? params.message) ?? "Codex reported an error.";
      this.emit({ type: "error", sessionId, message, hint: hintFor(message) });
    }
  }

  private async serverRequest(state: CodexSessionState, method: string, params: Json): Promise<unknown> {
    const sessionId = state.record.id;
    if (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") {
      return this.approval(state, params, "command", [
        { id: "accept", label: "允许" },
        { id: "acceptForSession", label: "本会话允许" },
        { id: "decline", label: "拒绝" },
        { id: "cancel", label: "拒绝并中断" },
      ]);
    }
    if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
      return this.approval(state, params, "fileChange", [
        { id: "accept", label: "允许" },
        { id: "acceptForSession", label: "本会话允许" },
        { id: "decline", label: "拒绝" },
        { id: "cancel", label: "拒绝并中断" },
      ]);
    }
    if (method === "item/permissions/requestApproval") {
      const decision = await this.waitPermission(state, params, "permissions", [
        { id: "accept", label: "允许" },
        { id: "decline", label: "拒绝" },
      ]);
      const requested = (params.permissions ?? {}) as Json;
      return decision === "accept" ? { permissions: requested } : { permissions: {} };
    }
    if (method === "item/tool/requestUserInput") {
      const questions = Array.isArray(params.questions)
        ? (params.questions as Json[]).map(
            (question): ExternalAgentQuestion => ({
              id: String(question.id ?? ""),
              ...(typeof question.header === "string" ? { header: question.header } : {}),
              question: String(question.question ?? ""),
              ...(Array.isArray(question.options)
                ? {
                    options: (question.options as Json[]).map((option) => ({
                      label: String(option.label ?? option.name ?? ""),
                      ...(typeof option.description === "string" ? { description: option.description } : {}),
                    })),
                  }
                : {}),
            }),
          )
        : [];
      const requestId = `question:${String(params.itemId ?? Date.now())}`;
      const answers = await new Promise<Record<string, string[]>>((resolve) => {
        state.pending.set(requestId, (value) => resolve((value ?? {}) as Record<string, string[]>));
        this.emit({ type: "question", sessionId, requestId, questions });
      });
      return {
        answers: Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, { answers: value }])),
      };
    }
    if (method === "mcpServer/elicitation/request") {
      return { action: "decline" };
    }
    throw new Error(`Unsupported Codex server request: ${method}`);
  }

  private approval(
    state: CodexSessionState,
    params: Json,
    kind: string,
    options: { id: string; label: string }[],
  ): Promise<unknown> {
    return this.waitPermission(state, params, kind, options).then((decision) => ({ decision }));
  }

  private waitPermission(
    state: CodexSessionState,
    params: Json,
    kind: string,
    options: { id: string; label: string }[],
  ): Promise<string> {
    const requestId = `${kind}:${String(params.approvalId ?? params.itemId ?? Date.now())}`;
    const detail = boundedText(params.reason ?? params.command ?? params.grantRoot, 400);
    return new Promise<string>((resolve) => {
      state.pending.set(requestId, (value) => resolve(typeof value === "string" ? value : "decline"));
      this.emit({
        type: "permission",
        sessionId: state.record.id,
        requestId,
        title: permissionTitle(kind),
        ...(detail ? { detail } : {}),
        options,
      });
    });
  }

  private require(id: string): CodexSessionState {
    const state = this.sessions.get(id);
    if (!state) throw new Error(`Codex session is not running: ${id}`);
    return state;
  }

  private async kill(state: CodexSessionState): Promise<void> {
    for (const settle of state.pending.values()) settle(null);
    state.pending.clear();
    state.rpc.close();
    await stopChild(state.child);
  }

  private explain(error: unknown, stderr: string): string {
    const message = String((error as Error)?.message ?? error);
    const hint = hintFor(`${message}\n${stderr}`);
    return hint ? `${message}\n${hint}` : message;
  }
}

function codexBinary(): string {
  return process.env.LOOM_CODEX_BINARY?.trim() || "codex";
}

function codexEnvironment(): NodeJS.ProcessEnv {
  // 外部 Codex 必须使用用户自己的登录与 CODEX_HOME，不透传 Loom 聊天侧的覆盖项。
  return { ...process.env };
}

async function assertCodexVersion(): Promise<void> {
  let output: string;
  try {
    const result = await execFileAsync(codexBinary(), ["--version"], { timeout: 10_000 });
    output = `${result.stdout}${result.stderr}`;
  } catch (error) {
    throw new Error(
      `找不到可用的 Codex CLI（${codexBinary()}）。请先安装 Codex 或在环境变量 LOOM_CODEX_BINARY 中指定路径。\n${String(
        (error as Error)?.message ?? error,
      )}`,
    );
  }
  const match = output.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 0 && minor < MIN_CODEX_MINOR) {
    throw new Error(`Codex ${match[0]} 过旧，Loom 需要 0.${MIN_CODEX_MINOR} 或更新的版本。请先升级 Codex。`);
  }
}

function toolItem(item: Json): { toolCallId: string; name: string; input?: string } | undefined {
  const id = typeof item.id === "string" ? item.id : undefined;
  if (!id) return undefined;
  const type = String(item.type ?? "");
  if (type === "commandExecution") {
    return { toolCallId: id, name: "command", ...(boundedText(item.command, 400) ? { input: boundedText(item.command, 400) } : {}) };
  }
  if (type === "fileChange") {
    const changes = Array.isArray(item.changes) ? (item.changes as Json[]) : [];
    const paths = changes
      .map((change) => (typeof change.path === "string" ? change.path : undefined))
      .filter((path): path is string => Boolean(path));
    return { toolCallId: id, name: "fileChange", ...(paths.length ? { input: paths.join(", ") } : {}) };
  }
  if (type === "mcpToolCall" || type === "dynamicToolCall") {
    const name = typeof item.tool === "string" ? item.tool : type;
    return { toolCallId: id, name, ...(boundedText(item.arguments, 400) ? { input: boundedText(item.arguments, 400) } : {}) };
  }
  if (type === "webSearch") {
    return { toolCallId: id, name: "webSearch", ...(boundedText(item.query, 400) ? { input: boundedText(item.query, 400) } : {}) };
  }
  if (type === "collabAgentToolCall") {
    return { toolCallId: id, name: typeof item.tool === "string" ? item.tool : "agent" };
  }
  return undefined;
}

function permissionTitle(kind: string): string {
  if (kind === "command") return "需要批准: 运行命令";
  if (kind === "fileChange") return "需要批准: 修改文件";
  if (kind === "permissions") return "需要批准: 额外权限";
  return "需要批准";
}

function hintFor(text: string): string | undefined {
  const lower = text.toLowerCase();
  if (lower.includes("not logged in") || lower.includes("login") || lower.includes("unauthorized") || lower.includes("auth")) {
    return "请先在终端完成 codex login，然后重试。";
  }
  if (lower.includes("enoent")) return "未找到 codex 可执行文件，请检查安装或 LOOM_CODEX_BINARY。";
  if (lower.includes("protocol") || lower.includes("method not found")) {
    return "当前 Codex 版本与 Loom 的 app-server 协议不兼容，请升级 Codex。";
  }
  if (lower.includes("active writer") || lower.includes("already has")) {
    return "该 Codex 会话正在另一个进程中运行，请先关闭那个会话再重试。";
  }
  return undefined;
}

async function withCodexAppServer<T>(cwd: string, fn: (rpc: CodexRpc) => Promise<T>): Promise<T> {
  await assertCodexVersion();
  const child = spawn(codexBinary(), ["app-server"], {
    cwd,
    env: codexEnvironment(),
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  child.stderr.resume();
  const rpc = createCodexRpc(child, {
    onNotification: () => {},
    onRequest: async () => ({}),
    onExit: () => {},
  });
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "loom", title: "Loom", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    rpc.notify("initialized");
    return await fn(rpc);
  } finally {
    rpc.close();
    await stopChild(child);
  }
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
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
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // Already gone.
      }
      resolve();
    }, 2_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function groupThreadsByCwd(rows: Json[]): ExternalAgentProjectCandidate[] {
  const byCwd = new Map<string, { count: number; lastActiveAt: number }>();
  for (const row of rows) {
    if (typeof row.cwd !== "string" || !row.cwd) continue;
    const cwd = normalizeCwd(row.cwd);
    const entry = byCwd.get(cwd) ?? { count: 0, lastActiveAt: 0 };
    entry.count += 1;
    entry.lastActiveAt = Math.max(entry.lastActiveAt, codexTimestamp(row.updatedAt));
    byCwd.set(cwd, entry);
  }
  return [...byCwd.entries()]
    .map(([cwd, entry]) => ({
      cwd,
      name: projectName(cwd),
      tools: ["codex" as const],
      sessionCount: entry.count,
      lastActiveAt: entry.lastActiveAt,
    }))
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
}

async function fetchCodexModels(
  rpc: CodexRpc,
  cwd?: string,
  options?: { timeoutMs?: number; fatalOnTimeout?: boolean },
): Promise<ExternalModelOption[]> {
  const rows: Json[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < CODEX_MAX_MODEL_PAGES; page += 1) {
    const response = await rpc.request(
      "model/list",
      {
        limit: CODEX_MODEL_PAGE_LIMIT,
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      },
      options,
    );
    if (Array.isArray(response.data)) {
      rows.push(...(response.data as Json[]));
    }
    const nextCursor =
      typeof response.nextCursor === "string" && response.nextCursor.trim()
        ? response.nextCursor.trim()
        : undefined;
    if (!nextCursor) break;
    cursor = nextCursor;
  }

  const configuredModel = await readCodexConfiguredModel(rpc, cwd);
  return normalizeCodexModels(rows, configuredModel);
}

async function readCodexConfiguredModel(rpc: CodexRpc, cwd?: string): Promise<string | undefined> {
  try {
    const response = await rpc.request(
      "config/read",
      cwd ? { cwd } : {},
      { timeoutMs: CODEX_CONFIG_READ_TIMEOUT_MS, fatalOnTimeout: false },
    );
    const config = response.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
    const model = (config as Json).model;
    return typeof model === "string" && model.trim() ? model.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeCodexModels(
  data: unknown,
  configuredModel?: string,
): ExternalModelOption[] {
  const rows = Array.isArray(data) ? (data as Json[]) : [];
  const seen = new Set<string>();
  const normalized: ExternalModelOption[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || row.hidden === true) continue;
    const id = String(row.model ?? row.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof row.displayName === "string" && row.displayName.trim() ? row.displayName.trim() : undefined;
    const detail = typeof row.description === "string" && row.description.trim() ? row.description.trim() : undefined;
    normalized.push({
      id,
      ...(name ? { name } : {}),
      ...(detail ? { detail } : {}),
      ...(row.isDefault === true || row.is_default === true || row.default === true ? { isDefault: true } : {}),
      ...(row.legacy === true || row.isLegacy === true || row.deprecated === true ? { legacy: true } : {}),
    });
  }

  const target = configuredModel?.trim();
  if (!target) return normalized;

  const hasTarget = normalized.some((item) => item.id === target);
  return normalized.map((item) => {
    const { isDefault: _ignored, ...rest } = item;
    if (hasTarget && item.id === target) return { ...rest, isDefault: true };
    return rest;
  });
}

function codexTitle(row: Json): string {
  const raw =
    (typeof row.name === "string" && row.name.trim()) ||
    (typeof row.preview === "string" && row.preview.trim()) ||
    String(row.id ?? "");
  return boundedText(raw, 120) ?? "Codex";
}

function codexTimestamp(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  // app-server 的线程时间戳是秒；统一成毫秒。
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function codexUserText(content: unknown): string | undefined {
  if (typeof content === "string") return boundedText(content);
  if (!Array.isArray(content)) return undefined;
  const text = (content as Json[])
    .flatMap((item) => (item.type === "text" && typeof item.text === "string" ? [item.text] : []))
    .join("\n");
  return boundedText(text);
}

function codexHistoryEvents(
  session: ExternalAgentSessionRecord,
  thread: Json | undefined,
  limit: number,
): ExternalAgentEvent[] {
  const turns = Array.isArray(thread?.turns) ? (thread.turns as Json[]).slice(-limit) : [];
  const events: ExternalAgentEvent[] = [];
  const sessionId = session.id;
  for (const turn of turns) {
    const items = Array.isArray(turn.items) ? (turn.items as Json[]) : [];
    for (const item of items) {
      const toolCallId = typeof item.id === "string" ? item.id : `history:${events.length}`;
      const type = String(item.type ?? "");
      if (type === "userMessage") {
        const text = codexUserText(item.content);
        if (text) events.push({ type: "user_message", sessionId, text });
      } else if (type === "agentMessage") {
        const text = boundedText(item.text);
        if (text) events.push({ type: "assistant_delta", sessionId, text });
      } else if (type === "reasoning") {
        const parts = [
          ...(Array.isArray(item.summary) ? (item.summary as string[]) : []),
          ...(Array.isArray(item.content) ? (item.content as string[]) : []),
        ].join("\n");
        const text = boundedText(parts);
        if (text) events.push({ type: "thought_delta", sessionId, text });
      } else if (type === "commandExecution") {
        const input = boundedText(item.command, 400);
        events.push({ type: "tool_start", sessionId, toolCallId, name: "command", ...(input ? { input } : {}) });
        const output = boundedText(item.aggregatedOutput);
        events.push({
          type: "tool_end",
          sessionId,
          toolCallId,
          ...(output ? { output } : {}),
          isError: item.status === "failed",
        });
      } else if (type === "fileChange") {
        const changes = Array.isArray(item.changes) ? (item.changes as Json[]) : [];
        const paths = changes
          .map((change) => (typeof change.path === "string" ? change.path : undefined))
          .filter((path): path is string => Boolean(path))
          .join(", ");
        events.push({
          type: "tool_start",
          sessionId,
          toolCallId,
          name: "fileChange",
          ...(paths ? { input: paths } : {}),
        });
        events.push({
          type: "tool_end",
          sessionId,
          toolCallId,
          isError: item.status === "failed",
        });
      } else if (type === "mcpToolCall" || type === "dynamicToolCall") {
        const name = typeof item.tool === "string" ? item.tool : type;
        const input = boundedText(item.arguments, 400);
        events.push({ type: "tool_start", sessionId, toolCallId, name, ...(input ? { input } : {}) });
        const output = boundedText(item.result ?? item.contentItems ?? item.error);
        events.push({
          type: "tool_end",
          sessionId,
          toolCallId,
          ...(output ? { output } : {}),
          isError: item.status === "failed" || Boolean(item.error),
        });
      } else if (type === "webSearch") {
        const input = boundedText(item.query, 400);
        events.push({ type: "tool_start", sessionId, toolCallId, name: "webSearch", ...(input ? { input } : {}) });
        events.push({ type: "tool_end", sessionId, toolCallId });
      }
    }
    const error = turn.error as Json | undefined;
    const message = boundedText(error?.message);
    if (message) events.push({ type: "turn_end", sessionId, reason: "failed", message });
  }
  return events;
}
