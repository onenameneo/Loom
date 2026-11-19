import type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionDto,
  ExternalAgentSessionRecord,
  ExternalAgentSessionStatus,
  ExternalAgentTool,
} from "../../common/externalAgents";
import { existsSync } from "fs";
import type { Store } from "../store/store";
import type { AgentProtocolDriver, ExternalAgentStartInput } from "./contract";
import { newSessionId } from "./contract";
import { normalizeCwd, projectName } from "./paths";
import { createExternalSessionStore, type ExternalSessionStore } from "./sessionStore";

export type ExternalAgentEventListener = (event: ExternalAgentEvent) => void;

const TERMINAL: ExternalAgentSessionStatus[] = ["stopped", "error"];
const LIVE: ExternalAgentSessionStatus[] = ["starting", "ready", "thinking", "waiting"];

export class ExternalAgentRegistry {
  private readonly sessions = new Map<string, ExternalAgentSessionRecord>();
  private readonly drivers = new Map<ExternalAgentTool, AgentProtocolDriver>();
  private readonly listeners = new Set<ExternalAgentEventListener>();
  private readonly store: ExternalSessionStore;

  constructor(store: Store, drivers: AgentProtocolDriver[]) {
    this.store = createExternalSessionStore(store);
    for (const driver of drivers) this.drivers.set(driver.tool, driver);
    for (const record of this.store.list()) {
      // 进程不会跨应用重启存活；保留 nativeSessionId 供恢复，但状态不能谎称仍在线。
      const restored = LIVE.includes(record.status) ? { ...record, status: "stopped" as const } : record;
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
      record = await driver.start({ cwd: target, resume: input.nativeSessionId, sessionId: newSessionId() });
      record.source = "history";
      record.projectCwd = target;
      if (input.title) record.title = input.title;
      this.persist(record);
      this.ensureProject(target);
      this.emit({ type: "session", session: this.dto(record) });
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
    const record = await driver.start(input);
    this.persist(record);
    this.ensureProject(record.projectCwd || normalizeCwd(input.cwd));
    this.emit({ type: "session", session: this.dto(record) });
    return this.dto(record);
  }

  async prompt(id: string, text: string): Promise<void> {
    let record = this.require(id);
    const driver = this.driver(record.tool);

    if (record.status === "stopped" && record.nativeSessionId) {
      const started = await driver.start({
        cwd: record.cwd,
        model: record.model,
        resume: record.nativeSessionId,
        sessionId: record.id,
      });
      started.source = record.source;
      started.title = record.title;
      started.projectCwd = record.projectCwd;
      this.persist(started);
      record = started;
      this.emit({ type: "session", session: this.dto(record) });
    }

    this.update(record, { status: "thinking" });
    if (!record.title) {
      const title = text.trim().slice(0, 80);
      if (title) {
        this.update(record, { title });
        this.emit({ type: "session", session: this.dto(record) });
      }
    }
    this.emit({ type: "user_message", sessionId: id, text });
    await driver.prompt(record, text);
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
      this.persist(event.session);
      this.emit(event);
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
        this.update(record, { status: "error" });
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
