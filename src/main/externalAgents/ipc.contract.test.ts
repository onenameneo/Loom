import { readFileSync } from "fs";
import { join } from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExternalAgentEvent,
  ExternalAgentProject,
  ExternalAgentSessionRecord,
} from "../../common/externalAgents";
import type { Store } from "../store/store";
import { registerExternalAgents } from "./ipc";

const harness = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const sent: any[] = [];
  const drivers: Array<{ tool: string; emit: (event: any) => void }> = [];
  const capabilities = {
    resume: true,
    fork: false,
    steer: false,
    subagents: false,
    usage: false,
    plan: false,
    modelSwitch: "live" as const,
    images: true,
  };
  const createDriver = (tool: "claude" | "codex") =>
    class {
      readonly tool = tool;
      readonly capabilities = capabilities;
      constructor(readonly emit: (event: any) => void) {
        drivers.push({ tool, emit });
      }
      async start(input: any) {
        const record = {
          id: input.sessionId ?? `${tool}-session`,
          tool,
          nativeSessionId: input.resume ?? `${tool}-native`,
          cwd: input.cwd,
          ...(input.title ? { title: input.title } : {}),
          source: input.source ?? "loom",
          projectCwd: input.projectCwd ?? input.cwd,
          status: "ready",
          createdAt: 1,
          updatedAt: 2,
        };
        this.emit({ type: "session", session: { ...record, capabilities: this.capabilities } });
        return record;
      }
      async prompt() {}
      async cancel() {}
      async respondPermission() {}
      async answerQuestion() {}
      async dispose() {}
      async listModels() {
        return [{ id: `${tool}-default`, name: `${tool} default`, isDefault: true }];
      }
      managedPids() {
        return [];
      }
    };
  return { handlers, sent, drivers, createDriver };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => unknown) => harness.handlers.set(channel, handler),
    removeHandler: (channel: string) => harness.handlers.delete(channel),
  },
  dialog: {},
}));
vi.mock("../ipcSafeSend", () => ({
  sendToWindow: (_win: unknown, _channel: string, event: unknown) => {
    harness.sent.push(event);
    return true;
  },
}));
vi.mock("./claudeSdkDriver", () => ({ ClaudeSdkDriver: harness.createDriver("claude") }));
vi.mock("./codexAppServerDriver", () => ({ CodexAppServerDriver: harness.createDriver("codex") }));

function fakeStore(): Store {
  const persisted = new Map<string, ExternalAgentSessionRecord>();
  const projects = new Map<string, ExternalAgentProject>();
  return {
    listExternalAgentSessions: () => [...persisted.values()],
    listExternalAgentProjects: () => [...projects.values()],
    upsertExternalAgentProject: (project: ExternalAgentProject) => {
      projects.set(project.cwd, project);
    },
    saveExternalAgentSession: (record: ExternalAgentSessionRecord) => {
      persisted.set(record.id, { ...record });
    },
    updateExternalAgentSession: (id: string, patch: Partial<ExternalAgentSessionRecord>) => {
      const current = persisted.get(id);
      if (current) persisted.set(id, { ...current, ...patch });
    },
  } as unknown as Store;
}

async function invoke(channel: string, arg: unknown): Promise<any> {
  const handler = harness.handlers.get(channel);
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
  return await handler({}, arg);
}

const source = () =>
  readFileSync(join(process.cwd(), "src/main/externalAgents/ipc.ts"), "utf-8");

describe("external agent IPC contract", () => {
  it("registers project and history channels", () => {
    const text = source();
    for (const channel of [
      "externalAgent:models",
      "externalAgent:projects:list",
      "externalAgent:projects:discover",
      "externalAgent:projects:add",
      "externalAgent:projects:remove",
      "externalAgent:history:list",
      "externalAgent:history:open",
    ]) {
      expect(text).toContain(`"${channel}"`);
    }
  });

  it("rejects missing arguments instead of guessing", () => {
    const text = source();
    expect(text).toContain("if (!cwds.length)");
    expect(text).toContain("if (!arg?.cwd)");
    expect(text).toContain("if (!arg?.nativeSessionId || !arg?.cwd)");
  });
});

describe("external agent production assembly", () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.sent.length = 0;
    harness.drivers.length = 0;
  });

  it("does not silently start Claude for an unregistered agent", async () => {
    const runtime = registerExternalAgents({ getWin: () => null, store: fakeStore() });
    try {
      for (const channel of ["externalAgent:start", "externalAgent:history:open"]) {
        const result = await invoke(channel, { tool: "codebuddy", cwd: "/tmp", nativeSessionId: "test" });
        expect(result.ok).toBe(false);
      }
      expect(runtime.registry.list()).toEqual([]);
      expect(harness.sent).toEqual([]);
    } finally { await runtime.stop(); }
  });

  it("accepts an image-only submission and keeps image bytes out of the event stream", async () => {
    const runtime = registerExternalAgents({ getWin: () => null, store: fakeStore() });
    try {
      const { session } = await invoke("externalAgent:start", { tool: "claude", cwd: "/tmp/project" });
      const image = { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=" };
      const send = (images: unknown) => invoke("externalAgent:prompt", { sessionId: session.id, text: "", images });
      for (const invalid of [Array(5).fill(image), [{ ...image, mimeType: "image/jpeg" }], [{ ...image, data: "@@@=" }], [{ ...image, data: image.data.repeat(80_000) }]]) {
        expect(await send(invalid)).toMatchObject({ ok: false, reason: "invalid-images" });
      }
      expect(runtime.registry.get(session.id)?.status).toBe("ready");
      expect(await send([image])).toMatchObject({ ok: true });
      expect(harness.sent.filter((event) => event.type === "user_message")).toEqual([
        { type: "user_message", sessionId: session.id, text: "", imageCount: 1 },
      ]);
      expect(JSON.stringify(harness.sent)).not.toContain(image.data);
    } finally { await runtime.stop(); }
  });

  it("routes driver events through the registry before the renderer sees them", async () => {
    const runtime = registerExternalAgents({ getWin: () => null, store: fakeStore() });
    const started = await invoke("externalAgent:start", { tool: "claude", cwd: "/tmp/project" });
    expect(started.ok).toBe(true);

    const sessionEvents = harness.sent.filter((event: ExternalAgentEvent) => event.type === "session");
    expect(sessionEvents).toHaveLength(1);
    expect(runtime.registry.get(started.session.id)).toMatchObject({
      status: "ready",
      nativeSessionId: "claude-native",
    });

    harness.drivers.find((driver) => driver.tool === "claude")!.emit({
      type: "permission",
      sessionId: started.session.id,
      requestId: "perm-1",
      title: "Allow",
      options: [],
    });
    expect(runtime.registry.get(started.session.id)?.status).toBe("waiting");
    expect(harness.sent.filter((event: ExternalAgentEvent) => event.type === "permission")).toHaveLength(1);

    await runtime.stop();
  });

  it("broadcasts metadata-consistent session events when opening and resuming titled history", async () => {
    const runtime = registerExternalAgents({ getWin: () => null, store: fakeStore() });
    const opened = await invoke("externalAgent:history:open", {
      tool: "codex",
      nativeSessionId: "history-native",
      cwd: "/tmp/history",
      title: "History title",
    });
    expect(opened.ok).toBe(true);

    const openEvents = harness.sent.filter((event: ExternalAgentEvent) => event.type === "session");
    expect(openEvents).toHaveLength(1);
    expect(openEvents[0].session).toMatchObject({
      source: "history",
      title: "History title",
      projectCwd: "/tmp/history",
      nativeSessionId: "history-native",
    });
    expect(runtime.registry.get(opened.session.id)).toMatchObject({
      source: "history",
      title: "History title",
      projectCwd: "/tmp/history",
    });

    await runtime.registry.stop(opened.session.id);
    harness.sent.length = 0;
    await invoke("externalAgent:prompt", { sessionId: opened.session.id, text: "continue" });

    const resumeEvents = harness.sent.filter((event: ExternalAgentEvent) => event.type === "session");
    expect(resumeEvents).toHaveLength(1);
    expect(resumeEvents[0].session).toMatchObject({
      source: "history",
      title: "History title",
      projectCwd: "/tmp/history",
    });
    expect(runtime.registry.get(opened.session.id)).toMatchObject({
      source: "history",
      title: "History title",
      projectCwd: "/tmp/history",
      status: "thinking",
    });
    await runtime.stop();
  });

  it("returns cached model snapshots and supports forceRefresh via externalAgent:models", async () => {
    const runtime = registerExternalAgents({ getWin: () => null, store: fakeStore() });
    try {
      const first = await invoke("externalAgent:models", { tool: "claude", cwd: "/tmp/project" });
      expect(first).toMatchObject({
        ok: true,
        models: [{ id: "claude-default", name: "claude default", isDefault: true }],
        snapshot: {
          tool: "claude",
          status: "ready",
          models: [{ id: "claude-default", name: "claude default", isDefault: true }],
        },
      });
      const refreshed = await invoke("externalAgent:models", {
        tool: "claude",
        cwd: "/tmp/project",
        forceRefresh: true,
      });
      expect(refreshed.ok).toBe(true);
      expect(refreshed.snapshot.status).toBe("ready");
    } finally {
      await runtime.stop();
    }
  });
});
