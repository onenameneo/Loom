import type { ExternalPromptImage } from "../../common/externalPrompt";
import type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionDto,
  ExternalAgentSessionRecord,
  ExternalAgentSessionStatus,
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
} from "../../common/externalAgents";
import { existsSync } from "fs";
import type { Store } from "../store/store";
import type { AgentProtocolDriver, ExternalAgentStartInput } from "./contract";
import { newSessionId } from "./contract";
import { ExternalModelCatalog } from "./modelCatalog";
import { normalizeCwd, projectName } from "./paths";
import { createExternalSessionStore, type ExternalSessionStore } from "./sessionStore";

export type ExternalAgentEventListener = (event: ExternalAgentEvent) => void;

export interface ExternalAgentRegistryOptions {
  modelCatalog?: ExternalModelCatalog;
  modelWriteTimeoutMs?: number;
}

const TERMINAL: ExternalAgentSessionStatus[] = ["stopped", "error"];
const DEFAULT_MODEL_WRITE_TIMEOUT_MS = 10_000;

export class ExternalAgentRegistry {
  private readonly sessions = new Map<string, ExternalAgentSessionRecord>();
  private readonly sending = new Set<string>();
  private readonly modelWriteSeq = new Map<string, number>();
  private readonly pendingModelWrites = new Map<string, Promise<void>>();
  private readonly drivers = new Map<ExternalAgentTool, AgentProtocolDriver>();
  private readonly listeners = new Set<ExternalAgentEventListener>();
  private readonly store: ExternalSessionStore;
  private readonly modelCatalog: ExternalModelCatalog;
  private readonly modelWriteTimeoutMs: number;

  constructor(store: Store, drivers: AgentProtocolDriver[], options: ExternalAgentRegistryOptions = {}) {
    this.store = createExternalSessionStore(store);
    for (const driver of drivers) this.drivers.set(driver.tool, driver);
    this.modelCatalog =
      options.modelCatalog ??
      new ExternalModelCatalog(async (tool, cwd) => (await this.driver(tool).listModels?.({ cwd })) ?? []);
    this.modelWriteTimeoutMs = options.modelWriteTimeoutMs ?? DEFAULT_MODEL_WRITE_TIMEOUT_MS;
    for (const record of this.store.list()) {
      // 进程不会跨应用重启存活；保留 nativeSessionId 供恢复，但状态不能谎称仍在线。
      const restored = record.status !== "stopped" ? { ...record, status: "stopped" as const } : record;
      this.sessions.set(restored.id, restored);
      if (restored !== record) this.store.update(restored.id, { status: "stopped" });
    }
  }

  list(): ExternalAgentSessionDto[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((record) => this.dto(record));
  }

  get(id: string): ExternalAgentSessionDto | undefined {
    const record = this.sessions.get(id);
    return record ? this.dto(record) : undefined;
  }

  subscribe(listener: ExternalAgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  managedPids(): number[] {
    return [...this.drivers.values()].flatMap((driver) => driver.managedPids());
  }

  /** hook 事件是否属于 Loom 已托管的原生会话。 */
  hasNativeSession(tool: ExternalAgentTool, nativeSessionId: string): boolean {
    return [...this.sessions.values()].some(
      (record) => record.tool === tool && record.nativeSessionId === nativeSessionId,
    );
  }

  listProjects(): ExternalAgentProject[] {
    return this.store.listProjects().map((project) => ({
      ...project,
      ...(existsSync(project.cwd) ? {} : { missing: true }),
    }));
  }

  async discoverProjects(limit = 200): Promise<ExternalAgentProjectCandidate[]> {
    const existing = new Set(this.store.listProjects().map((project) => project.cwd));
    const results = await Promise.all(
      [...this.drivers.values()].map(async (driver) => {
        try {
          return (await driver.discoverProjects?.(limit)) ?? [];
        } catch {
          return [];
        }
      }),
    );
    const byCwd = new Map<string, ExternalAgentProjectCandidate>();
    for (const candidate of results.flat()) {
      if (!candidate.cwd) continue;
      const cwd = normalizeCwd(candidate.cwd);
      if (existing.has(cwd)) continue;
      const current = byCwd.get(cwd);
      if (!current) {
        byCwd.set(cwd, { ...candidate, cwd, tools: [...new Set(candidate.tools)] });
        continue;
      }
      current.tools = [...new Set([...current.tools, ...candidate.tools])];
      current.sessionCount += candidate.sessionCount;
      current.lastActiveAt = Math.max(current.lastActiveAt, candidate.lastActiveAt);
    }
    return [...byCwd.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }

  addProjects(cwds: string[]): ExternalAgentProject[] {
    const existing = new Set(this.store.listProjects().map((project) => project.cwd));
    const now = Date.now();
    for (const value of cwds) {
      const cwd = normalizeCwd(value);
      if (!cwd || existing.has(cwd)) continue;
      this.store.upsertProject({ cwd, name: projectName(cwd), createdAt: now, lastSeenAt: now });
      existing.add(cwd);
    }
    return this.store.listProjects();
  }

  removeProject(cwd: string): void {
    this.store.deleteProject(normalizeCwd(cwd));
  }

  async listHistory(cwd: string, limit = 20): Promise<ExternalAgentHistorySession[]> {
    const target = normalizeCwd(cwd);
    const results = await Promise.all(
      [...this.drivers.values()].map(async (driver) => {
        try {
          return (await driver.listHistory?.({ cwd: target, limit })) ?? [];
        } catch {
          return [];
        }
      }),
    );
    return results.flat().sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }

  async listModelsSnapshot(
    tool: ExternalAgentTool,
    cwd?: string,
    options?: { forceRefresh?: boolean },
  ): Promise<ExternalModelCatalogSnapshot> {
    this.driver(tool);
    return this.modelCatalog.list({ tool, cwd, forceRefresh: options?.forceRefresh });
  }

  async listModels(
    tool: ExternalAgentTool,
    cwd?: string,
    options?: { forceRefresh?: boolean },
  ): Promise<ExternalModelOption[]> {
    const snapshot = await this.listModelsSnapshot(tool, cwd, options);
    if (snapshot.status === "error") throw new Error(snapshot.error ?? "Failed to list external agent models.");
    return snapshot.models;
  }

  async openHistory(input: {
    tool: ExternalAgentTool;
    nativeSessionId: string;
    cwd: string;
    title?: string;
  }): Promise<{ session: ExternalAgentSessionDto; events: ExternalAgentEvent[] }> {
    const target = normalizeCwd(input.cwd);
    const existing = [...this.sessions.values()].find(
      (record) => record.tool === input.tool && record.nativeSessionId === input.nativeSessionId,
    );
    const driver = this.driver(input.tool);
    if (existing) {
      const events = (await driver.readHistory?.(existing)) ?? [];
      return { session: this.dto(existing), events };
    }

    let record: ExternalAgentSessionRecord;
    if (input.tool === "codex") {
      // Codex 读历史也要 app-server；直接 resume，后续可继续对话。
      record = await driver.start({
        cwd: target,
        resume: input.nativeSessionId,
        sessionId: newSessionId(),
        source: "history",
        ...(input.title ? { title: input.title } : {}),
        projectCwd: target,
      });
      record = this.require(record.id);
      this.ensureProject(target);
    } else {
      record = {
        id: newSessionId(),
        tool: "claude",
        nativeSessionId: input.nativeSessionId,
        cwd: target,
        ...(input.title ? { title: input.title } : {}),
        source: "history",
        projectCwd: target,
        status: "stopped",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.persist(record);
      this.ensureProject(target);
      this.emit({ type: "session", session: this.dto(record) });
    }

    const events = (await driver.readHistory?.(record)) ?? [];
    return { session: this.dto(record), events };
  }

  async start(tool: ExternalAgentTool, input: ExternalAgentStartInput): Promise<ExternalAgentSessionDto> {
    const driver = this.driver(tool);
    const started = await driver.start(input);
    const record = this.require(started.id);
    this.ensureProject(record.projectCwd || normalizeCwd(input.cwd));
    return this.dto(record);
  }

  async prompt(id: string, text: string, images: ExternalPromptImage[] = []): Promise<void> {
    if (this.sending.has(id)) throw new Error("A message is already being submitted to this session.");
    this.sending.add(id);
    try {
      await this.sendPrompt(id, text, images);
    } finally {
      this.sending.delete(id);
    }
  }

  private async sendPrompt(id: string, text: string, images: ExternalPromptImage[]): Promise<void> {
    while (this.pendingModelWrites.has(id)) {
      await this.pendingModelWrites.get(id)?.catch(() => {});
    }
    let record = this.require(id);
    const driver = this.driver(record.tool);

    if (record.status === "stopped") {
      if (!record.nativeSessionId) throw new Error("This connection closed before a session ID was received. Start a new session.");
      const started = await driver.start({
        cwd: record.cwd,
        model: record.model,
        resume: record.nativeSessionId,
        sessionId: record.id,
        source: record.source,
        ...(record.title ? { title: record.title } : {}),
        projectCwd: record.projectCwd,
      });
      record = this.require(started.id);
      if (record.status === "stopped") throw new Error("The agent disconnected while resuming the session.");
    }

    this.update(record, { status: "thinking" });
    if (!record.title) {
      const title = text.trim().slice(0, 80);
      if (title) {
        this.update(record, { title });
        this.emit({ type: "session", session: this.dto(record) });
      }
    }
    this.emit({ type: "user_message", sessionId: id, text, ...(images.length ? { imageCount: images.length } : {}) });
    try {
      await driver.prompt(record, text, images);
    } catch (error) {
      if (this.sessions.get(id)?.status === "thinking") {
        this.handleDriverEvent({ type: "error", sessionId: id, message: String((error as Error)?.message ?? error) });
      }
      throw error;
    }
  }

  async setModel(id: string, model: string): Promise<void> {
    const trimmed = model.trim();
    if (!trimmed) throw new Error("Model cannot be empty.");
    const initial = this.require(id);
    const driver = this.driver(initial.tool);
    if (driver.capabilities.modelSwitch === "none") {
      throw new Error(`${initial.tool} does not support switching models.`);
    }

    const seq = (this.modelWriteSeq.get(id) ?? 0) + 1;
    this.modelWriteSeq.set(id, seq);
    const previous = this.pendingModelWrites.get(id) ?? Promise.resolve();

    const run = previous
      .catch(() => {})
      .then(async () => {
        // Newer write already superseded this queued request.
        if (this.modelWriteSeq.get(id) !== seq) return;
        const record = this.require(id);
        if (record.status !== "stopped") {
          await raceWithTimeout(
            driver.setModel?.(record, trimmed) ?? Promise.resolve(),
            this.modelWriteTimeoutMs,
            "Switching model timed out.",
          );
        }
        if (this.modelWriteSeq.get(id) !== seq) return;
        const latest = this.sessions.get(id);
        if (!latest) return;
        this.update(latest, { model: trimmed, modelSource: "selected" });
        this.emit({ type: "session", session: this.dto(latest) });
      });

    const settled = run.then(
      () => {},
      () => {},
    );
    const tracked = settled.finally(() => {
      if (this.pendingModelWrites.get(id) === tracked) {
        this.pendingModelWrites.delete(id);
      }
    });
    this.pendingModelWrites.set(id, tracked);
    return run;
  }

  async cancel(id: string): Promise<void> {
    const record = this.require(id);
    await this.driver(record.tool).cancel(record);
  }

  async respondPermission(id: string, requestId: string, optionId: string | null): Promise<void> {
    const record = this.require(id);
    await this.driver(record.tool).respondPermission(record, requestId, optionId);
    if (record.status === "waiting") this.update(record, { status: "thinking" });
  }

  async answerQuestion(id: string, requestId: string, answers: Record<string, string[]>): Promise<void> {
    const record = this.require(id);
    const driver = this.driver(record.tool);
    if (!driver.answerQuestion) throw new Error(`${record.tool} does not support questions.`);
    await driver.answerQuestion(record, requestId, answers);
    if (record.status === "waiting") this.update(record, { status: "thinking" });
  }

  async stop(id: string): Promise<void> {
    const record = this.sessions.get(id);
    if (!record || record.status === "stopped") return;
    try {
      await this.driver(record.tool).dispose(record);
    } finally {
      this.update(record, { status: "stopped" });
      this.emit({ type: "session", session: this.dto(record) });
    }
  }

  async disposeAll(): Promise<void> {
    await Promise.all(
      [...this.sessions.values()]
        .filter((record) => record.status !== "stopped")
        .map((record) => this.stop(record.id)),
    );
  }

  /** 驱动通过这个入口上报归一化事件；registry 负责状态、持久化与广播。 */
  handleDriverEvent = (event: ExternalAgentEvent): void => {
    if (event.type === "session") {
      const prior = this.sessions.get(event.session.id);
      // Claude reports its native ID after the first prompt; this metadata must not reopen a turn or erase its title/selected model.
      const keepPriorModel =
        Boolean(prior?.model) &&
        (prior?.modelSource === "selected"
          ? event.session.modelSource !== "selected"
          : !event.session.model);
      const session = prior
        ? {
            ...event.session,
            title: prior.title ?? event.session.title,
            createdAt: prior.createdAt,
            status: prior.status === "stopped" ? event.session.status : prior.status,
            ...(keepPriorModel ? { model: prior.model, ...(prior.modelSource ? { modelSource: prior.modelSource } : {}) } : {}),
          }
        : event.session;
      this.persist(session);
      this.emit({ type: "session", session });
      return;
    }

    const sessionId = "sessionId" in event ? event.sessionId : undefined;
    const record = sessionId ? this.sessions.get(sessionId) : undefined;
    if (record) {
      if (event.type === "user_message" || event.type === "assistant_delta" || event.type === "thought_delta") {
        if (record.status !== "waiting") this.update(record, { status: "thinking" });
      } else if (event.type === "permission" || event.type === "question") {
        this.update(record, { status: "waiting" });
      } else if (event.type === "turn_end") {
        this.update(record, { status: event.reason === "failed" ? "error" : "ready" });
      } else if (event.type === "error") {
        this.update(record, { status: event.disconnected ? "stopped" : "error" });
      }
    }

    this.emit(event);
  };

  private ensureProject(cwd: string): void {
    const normalized = normalizeCwd(cwd);
    if (!normalized) return;
    const existing = this.store.listProjects().find((project) => project.cwd === normalized);
    this.store.upsertProject({
      cwd: normalized,
      name: existing?.name ?? projectName(normalized),
      createdAt: existing?.createdAt ?? Date.now(),
      lastSeenAt: Date.now(),
    });
  }

  private emit(event: ExternalAgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 单个订阅者失败不能影响事件流。
      }
    }
  }

  private driver(tool: ExternalAgentTool): AgentProtocolDriver {
    const driver = this.drivers.get(tool);
    if (!driver) throw new Error(`No external agent driver registered for ${tool}.`);
    return driver;
  }

  private require(id: string): ExternalAgentSessionRecord {
    const record = this.sessions.get(id);
    if (!record) throw new Error(`Unknown external agent session: ${id}`);
    return record;
  }

  private persist(record: ExternalAgentSessionRecord): void {
    this.sessions.set(record.id, record);
    this.store.save(record);
  }

  private update(record: ExternalAgentSessionRecord, patch: Partial<ExternalAgentSessionRecord>): void {
    const next = { ...record, ...patch, updatedAt: Date.now() };
    this.sessions.set(record.id, next);
    Object.assign(record, next);
    this.store.update(record.id, { ...patch, updatedAt: next.updatedAt });
  }

  private dto(record: ExternalAgentSessionRecord): ExternalAgentSessionDto {
    return { ...record, capabilities: this.driver(record.tool).capabilities };
  }
}

export function isTerminalStatus(status: ExternalAgentSessionStatus): boolean {
  return TERMINAL.includes(status);
}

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
