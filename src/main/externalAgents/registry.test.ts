import { describe, expect, it } from "vitest";
import type {
  ExternalAgentCapabilities,
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionRecord,
  ExternalAgentTool,
} from "../../common/externalAgents";
import type { AgentProtocolDriver, ExternalAgentStartInput } from "./contract";
import { ExternalAgentRegistry } from "./registry";
import type { Store } from "../store/store";

const capabilities: ExternalAgentCapabilities = {
  resume: true,
  fork: false,
  steer: false,
  subagents: false,
  usage: false,
  plan: false,
};

class FakeDriver implements AgentProtocolDriver {
  readonly capabilities = capabilities;
  readonly records = new Map<string, ExternalAgentSessionRecord>();
  readonly calls: string[] = [];
  candidates: ExternalAgentProjectCandidate[] = [];
  history: ExternalAgentHistorySession[] = [];
  historyEvents: ExternalAgentEvent[] = [];

  constructor(
    private readonly emit: (event: ExternalAgentEvent) => void,
    readonly tool: ExternalAgentTool = "codex",
  ) {}

  async start(input: ExternalAgentStartInput): Promise<ExternalAgentSessionRecord> {
    const record: ExternalAgentSessionRecord = {
      id: input.sessionId ?? `session-${this.records.size + 1}`,
      tool: this.tool,
      nativeSessionId: input.resume ?? `native-${this.records.size + 1}`,
      cwd: input.cwd,
      source: "loom",
      projectCwd: input.cwd,
      status: "ready",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.records.set(record.id, record);
    this.emit({ type: "session", session: { ...record, capabilities: this.capabilities } });
    return record;
  }

  async prompt(session: ExternalAgentSessionRecord, text: string): Promise<void> {
    this.calls.push(`prompt:${text}`);
    this.emit({ type: "assistant_delta", sessionId: session.id, text: `echo:${text}` });
  }

  async cancel(session: ExternalAgentSessionRecord): Promise<void> {
    this.calls.push(`cancel:${session.id}`);
  }

  async respondPermission(
    session: ExternalAgentSessionRecord,
    requestId: string,
    optionId: string | null,
  ): Promise<void> {
    this.calls.push(`permission:${requestId}:${optionId}`);
  }

  async answerQuestion(): Promise<void> {
    this.calls.push("answer");
  }

  async dispose(session: ExternalAgentSessionRecord): Promise<void> {
    this.calls.push(`dispose:${session.id}`);
  }

  managedPids(): number[] {
    return [];
  }

  async discoverProjects(): Promise<ExternalAgentProjectCandidate[]> {
    return this.candidates;
  }

  async listHistory(): Promise<ExternalAgentHistorySession[]> {
    return this.history;
  }

  async readHistory(session: ExternalAgentSessionRecord): Promise<ExternalAgentEvent[]> {
    return this.historyEvents.map((event) =>
      "sessionId" in event ? { ...event, sessionId: session.id } : event,
    );
  }
}

function fakeStore(
  persisted = new Map<string, ExternalAgentSessionRecord>(),
  projects = new Map<string, import("../../common/externalAgents").ExternalAgentProject>(),
): Store {
  return {
    listExternalAgentProjects: () => [...projects.values()],
    upsertExternalAgentProject: (project: import("../../common/externalAgents").ExternalAgentProject) => {
      projects.set(project.cwd, { ...project });
    },
    deleteExternalAgentProject: (cwd: string) => {
      projects.delete(cwd);
    },
    listExternalAgentSessions: () => [...persisted.values()],
    getExternalAgentSession: (id: string) => persisted.get(id),
    saveExternalAgentSession: (record: ExternalAgentSessionRecord) => {
      persisted.set(record.id, { ...record });
    },
    updateExternalAgentSession: (id: string, patch: Partial<ExternalAgentSessionRecord>) => {
      const current = persisted.get(id);
      if (current) persisted.set(id, { ...current, ...patch });
    },
    deleteExternalAgentSession: (id: string) => {
      persisted.delete(id);
    },
  } as unknown as Store;
}

describe("ExternalAgentRegistry", () => {
  it("starts a session, persists it and broadcasts events", async () => {
    const persisted = new Map<string, ExternalAgentSessionRecord>();
    const events: ExternalAgentEvent[] = [];
    let registry!: ExternalAgentRegistry;
    const driver = new FakeDriver((event) => registry.handleDriverEvent(event));
    registry = new ExternalAgentRegistry(fakeStore(persisted), [driver]);
    registry.subscribe((event) => events.push(event));

    const session = await registry.start("codex", { cwd: "/tmp/project" });

    expect(session.nativeSessionId).toBe("native-1");
    expect(registry.list()).toHaveLength(1);
    expect(persisted.get(session.id)?.status).toBe("ready");
    expect(events.some((event) => event.type === "session")).toBe(true);
  });

  it("drives status transitions and persists them", async () => {
    const persisted = new Map<string, ExternalAgentSessionRecord>();
    const emit: ExternalAgentEvent[] = [];
    let registry!: ExternalAgentRegistry;
    const driver = new FakeDriver((event) => registry.handleDriverEvent(event));
    registry = new ExternalAgentRegistry(fakeStore(persisted), [driver]);
    registry.subscribe((event) => emit.push(event));
    const session = await registry.start("codex", { cwd: "/tmp/project" });

    registry.handleDriverEvent({
      type: "permission",
      sessionId: session.id,
      requestId: "req-1",
      title: "需要批准",
      options: [{ id: "accept", label: "允许" }],
    });
    expect(registry.get(session.id)?.status).toBe("waiting");
    expect(persisted.get(session.id)?.status).toBe("waiting");

    await registry.respondPermission(session.id, "req-1", "accept");
    expect(registry.get(session.id)?.status).toBe("thinking");
    expect(driver.calls).toContain("permission:req-1:accept");

    registry.handleDriverEvent({
      type: "turn_end",
      sessionId: session.id,
      reason: "completed",
    });
    expect(registry.get(session.id)?.status).toBe("ready");
  });

  it("restores persisted sessions as stopped and keeps the native id", () => {
    const persisted = new Map<string, ExternalAgentSessionRecord>([
      [
        "old",
        {
          id: "old",
          tool: "claude",
          nativeSessionId: "native-old",
          cwd: "/tmp/project",
          source: "loom",
          projectCwd: "/tmp/project",
          status: "thinking",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    ]);
    const driver = new FakeDriver(() => {}, "claude");
    const registry = new ExternalAgentRegistry(fakeStore(persisted), [driver]);

    expect(registry.list()[0]).toMatchObject({
      id: "old",
      nativeSessionId: "native-old",
      status: "stopped",
    });
    expect(persisted.get("old")?.status).toBe("stopped");
    expect(registry.hasNativeSession("claude", "native-old")).toBe(true);
  });

  it("merges discovered projects, excludes existing ones and auto-adds on start", async () => {
    const persistedProjects = new Map<string, import("../../common/externalAgents").ExternalAgentProject>();
    let registry!: ExternalAgentRegistry;
    const claude = new FakeDriver((event) => registry.handleDriverEvent(event), "claude");
    claude.candidates = [
      { cwd: "/tmp/project", name: "project", tools: ["claude"], sessionCount: 2, lastActiveAt: 10 },
    ];
    const codex = new FakeDriver((event) => registry.handleDriverEvent(event), "codex");
    codex.candidates = [
      { cwd: "/tmp/project", name: "project", tools: ["codex"], sessionCount: 1, lastActiveAt: 20 },
      { cwd: "/tmp/other", name: "other", tools: ["codex"], sessionCount: 1, lastActiveAt: 5 },
    ];
    registry = new ExternalAgentRegistry(fakeStore(new Map(), persistedProjects), [claude, codex]);

    const candidates = await registry.discoverProjects();
    expect(candidates).toHaveLength(2);
    expect(candidates.find((candidate) => candidate.cwd === "/tmp/project")).toMatchObject({
      tools: ["claude", "codex"],
      sessionCount: 3,
      lastActiveAt: 20,
    });

    registry.addProjects(["/tmp/project"]);
    expect(persistedProjects.has("/tmp/project")).toBe(true);
    expect(await registry.discoverProjects()).toHaveLength(1);

    const session = await registry.start("codex", { cwd: "/tmp/new-project" });
    expect(persistedProjects.has(session.projectCwd)).toBe(true);
  });

  it("opens history read-only for Claude and dedupes the native session", async () => {
    let registry!: ExternalAgentRegistry;
    const driver = new FakeDriver((event) => registry.handleDriverEvent(event), "claude");
    driver.historyEvents = [
      { type: "user_message", sessionId: "ignored", text: "hi" },
      { type: "assistant_delta", sessionId: "ignored", text: "hello" },
    ];
    registry = new ExternalAgentRegistry(fakeStore(), [driver]);

    const first = await registry.openHistory({
      tool: "claude",
      nativeSessionId: "native-h",
      cwd: "/tmp/project",
      title: "History",
    });
    expect(first.session).toMatchObject({ source: "history", status: "stopped", title: "History" });
    expect(first.events).toHaveLength(2);
    expect(first.events[0]).toMatchObject({ sessionId: first.session.id });

    const second = await registry.openHistory({
      tool: "claude",
      nativeSessionId: "native-h",
      cwd: "/tmp/project",
    });
    expect(second.session.id).toBe(first.session.id);
    expect(registry.list()).toHaveLength(1);
  });

  it("resumes a stopped history session with the same Loom id on first prompt", async () => {
    let registry!: ExternalAgentRegistry;
    const driver = new FakeDriver((event) => registry.handleDriverEvent(event), "claude");
    registry = new ExternalAgentRegistry(fakeStore(), [driver]);
    const opened = await registry.openHistory({
      tool: "claude",
      nativeSessionId: "native-h",
      cwd: "/tmp/project",
      title: "History",
    });

    await registry.prompt(opened.session.id, "continue");

    const session = registry.get(opened.session.id);
    expect(session).toMatchObject({ source: "history", title: "History", nativeSessionId: "native-h" });
    expect(driver.calls.some((call) => call === "prompt:continue")).toBe(true);
  });

  it("disposeAll is idempotent", async () => {
    let registry!: ExternalAgentRegistry;
    const driver = new FakeDriver((event) => registry.handleDriverEvent(event));
    registry = new ExternalAgentRegistry(fakeStore(), [driver]);
    const session = await registry.start("codex", { cwd: "/tmp/project" });

    await registry.disposeAll();
    await registry.disposeAll();

    expect(driver.calls.filter((call) => call === `dispose:${session.id}`)).toHaveLength(1);
    expect(registry.get(session.id)?.status).toBe("stopped");
  });
});
