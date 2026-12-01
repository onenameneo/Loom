import { readFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExternalAgentEvent } from "../../common/externalAgents";
import { CodexAppServerDriver } from "./codexAppServerDriver";

const FAKE_SERVER = `
import readline from "node:readline";
import { writeFileSync } from "node:fs";
const rl = readline.createInterface({ input: process.stdin });
const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    out({ id: message.id, result: { userAgent: "codex-cli 0.50.0" } });
  } else if (message.method === "thread/start" || message.method === "thread/resume") {
    out({ id: message.id, result: { thread: { id: "th-1", cwd: process.cwd(), model: "gpt-test" } } });
  } else if (message.method === "turn/start") {
    writeFileSync("turn-input.json", JSON.stringify(message.params.input));
    out({ id: message.id, result: { turn: { id: "tu-1" } } });
    out({ method: "turn/started", params: { threadId: "th-1", turn: { id: "tu-1" } } });
    out({ method: "turn/plan/updated", params: { threadId: "th-1", turnId: "tu-1", plan: [{ step: "Inspect project", status: "inProgress" }] } });
    out({ method: "thread/tokenUsage/updated", params: { threadId: "th-1", turnId: "tu-1", tokenUsage: { last: { totalTokens: 6000 }, total: { totalTokens: 200000 }, modelContextWindow: 100000 } } });
    out({ method: "thread/tokenUsage/updated", params: { threadId: "th-other", tokenUsage: { last: { totalTokens: 9999 }, modelContextWindow: 100000 } } });
    out({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "tu-1", itemId: "i1", delta: "hi" } });
    out({ id: "srv-1", method: "item/commandExecution/requestApproval", params: { threadId: "th-1", turnId: "tu-1", itemId: "i2", command: "ls" } });
  } else if (message.id === "srv-1") {
    out({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } } });
  } else if (message.method === "model/list") {
    if (!message.params?.cursor) {
      out({
        id: message.id,
        result: {
          data: [
            { id: "gpt-server-default-id", model: "gpt-test", displayName: "GPT Test", description: "test model", isDefault: true },
            { id: "gpt-hidden", model: "gpt-hidden", displayName: "Hidden", hidden: true }
          ],
          nextCursor: "page-2"
        }
      });
    } else {
      out({
        id: message.id,
        result: {
          data: [{ id: "gpt-configured", model: "gpt-configured", displayName: "GPT Configured" }],
          nextCursor: null
        }
      });
    }
  } else if (message.method === "config/read") {
    const model = message.params?.cwd === "/tmp/unlisted-default"
      ? "gpt-not-listed"
      : message.params?.cwd === "/tmp/configured-project"
        ? "gpt-configured"
        : null;
    out({ id: message.id, result: { config: model ? { model } : {} } });
  } else if (message.method === "thread/list") {
    out({ id: message.id, result: { data: [
      { id: "th-1", cwd: process.cwd(), name: "Fake thread", updatedAt: 1700000000 },
      { id: "th-2", cwd: "/tmp/other", preview: "Other project", updatedAt: 1700000100 }
    ] } });
  } else if (message.method === "thread/read") {
    out({ id: message.id, result: { thread: { turns: [{ items: [
      { id: "u1", type: "userMessage", content: [{ type: "text", text: "hi" }] },
      { id: "a1", type: "agentMessage", text: "hello" },
      { id: "c1", type: "commandExecution", command: "ls", status: "completed", aggregatedOutput: "ok" }
    ] }] } } });
  } else if (message.method === "turn/interrupt") {
    out({ id: message.id, result: {} });
  }
});
`;

let dir: string | undefined;
const original = process.env.LOOM_CODEX_BINARY;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  if (original === undefined) delete process.env.LOOM_CODEX_BINARY;
  else process.env.LOOM_CODEX_BINARY = original;
});

function installFakeServer(): string {
  dir = mkdtempSync(join(tmpdir(), "loom-codex-"));
  writeFileSync(join(dir, "app-server.mjs"), FAKE_SERVER);
  const wrapper = join(dir, "codex");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.50.0"; exit 0; fi\nexec node "${join(dir, "app-server.mjs")}"\n`,
  );
  chmodSync(wrapper, 0o755);
  process.env.LOOM_CODEX_BINARY = wrapper;
  return dir;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("CodexAppServerDriver", () => {
  it("starts, streams, requests approval and completes a turn", async () => {
    const root = installFakeServer();
    const events: ExternalAgentEvent[] = [];
    const driver = new CodexAppServerDriver((event) => events.push(event));

    const session = await driver.start({ cwd: root });
    expect(session.nativeSessionId).toBe("th-1");
    expect(session.model).toBe("gpt-test");

    await driver.prompt(session, "hello");
    await waitFor(() => events.some((event) => event.type === "assistant_delta"));
    await waitFor(() => events.some((event) => event.type === "permission"));

    const permission = events.find((event) => event.type === "permission")!;
    await driver.respondPermission(session, permission.requestId, "accept");
    await waitFor(() => events.some((event) => event.type === "turn_end"));

    expect(events.filter((event) => event.type === "plan")).toEqual([
      { type: "plan", sessionId: session.id, planId: "tu-1", steps: [] },
      { type: "plan", sessionId: session.id, planId: "tu-1", steps: [{ id: "0", content: "Inspect project", status: "in_progress" }] },
    ]);
    expect(events.filter((event) => event.type === "context_usage")).toEqual([
      { type: "context_usage", sessionId: session.id, usage: { usedTokens: 6000, windowTokens: 100000 } },
    ]);
    expect(events).toContainEqual({ type: "assistant_delta", sessionId: session.id, text: "hi" });
    expect(events).toContainEqual({ type: "turn_end", sessionId: session.id, reason: "completed" });
    await driver.dispose(session);
  });

  it("writes text and image data URLs to the app-server input array", async () => {
    const root = installFakeServer();
    const driver = new CodexAppServerDriver(() => {});
    const session = await driver.start({ cwd: root });
    try {
      await driver.prompt(session, "describe", [{ mimeType: "image/png", data: "iVBORw0KGgo=" }]);
      expect(JSON.parse(readFileSync(join(root, "turn-input.json"), "utf8"))).toEqual([
        { type: "text", text: "describe" }, { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" },
      ]);
    } finally { await driver.dispose(session); }
  });

  it("resumes an existing native thread", async () => {
    const root = installFakeServer();
    const driver = new CodexAppServerDriver(() => {});
    const session = await driver.start({ cwd: root, resume: "th-1" });

    expect(session.nativeSessionId).toBe("th-1");
    await driver.dispose(session);
  });

  it("lists native models from app-server across pages, filters hidden rows, and applies config/read defaults", async () => {
    const root = installFakeServer();
    const driver = new CodexAppServerDriver(() => {});
    expect(await driver.listModels({ cwd: root })).toEqual([
      { id: "gpt-test", name: "GPT Test", detail: "test model", isDefault: true },
      { id: "gpt-configured", name: "GPT Configured" },
    ]);
    expect(await driver.listModels({ cwd: "/tmp/configured-project" })).toEqual([
      { id: "gpt-test", name: "GPT Test", detail: "test model" },
      { id: "gpt-configured", name: "GPT Configured", isDefault: true },
    ]);
    expect(await driver.listModels({ cwd: "/tmp/unlisted-default" })).toEqual([
      { id: "gpt-test", name: "GPT Test", detail: "test model" },
      { id: "gpt-configured", name: "GPT Configured" },
    ]);
  });

  it("reuses a live app-server connection for listModels without spawning a probe", async () => {
    const root = installFakeServer();
    const driver = new CodexAppServerDriver(() => {});
    const session = await driver.start({ cwd: root });
    try {
      const pidBefore = driver.managedPids();
      const models = await driver.listModels({ cwd: "/tmp/configured-project" });
      expect(models).toEqual([
        { id: "gpt-test", name: "GPT Test", detail: "test model" },
        { id: "gpt-configured", name: "GPT Configured", isDefault: true },
      ]);
      expect(driver.managedPids()).toEqual(pidBefore);
    } finally {
      await driver.dispose(session);
    }
  });

  it("discovers projects and reads minimal history", async () => {
    installFakeServer();
    const driver = new CodexAppServerDriver(() => {});

    const candidates = await driver.discoverProjects();
    expect(candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ cwd: process.cwd(), sessionCount: 1 }),
        expect.objectContaining({ cwd: "/tmp/other", sessionCount: 1 }),
      ]),
    );

    const history = await driver.listHistory({ cwd: process.cwd() });
    expect(history[0]).toMatchObject({ nativeSessionId: "th-1", title: "Fake thread" });

    const events = await driver.readHistory({
      id: "s1",
      tool: "codex",
      nativeSessionId: "th-1",
      cwd: process.cwd(),
      source: "history",
      projectCwd: process.cwd(),
      status: "stopped",
      createdAt: 1,
      updatedAt: 2,
    });
    expect(events).toEqual(
      expect.arrayContaining([
        { type: "user_message", sessionId: "s1", text: "hi" },
        { type: "assistant_delta", sessionId: "s1", text: "hello" },
        expect.objectContaining({ type: "tool_start", name: "command", input: "ls" }),
        expect.objectContaining({ type: "tool_end", output: "ok" }),
      ]),
    );
  });

  it("closes the session when app-server exits mid-turn", async () => {
    const root = installFakeServer();
    const events: ExternalAgentEvent[] = [];
    const driver = new CodexAppServerDriver((event) => events.push(event));
    const session = await driver.start({ cwd: root });

    await driver.prompt(session, "hello");
    await waitFor(() => events.some((event) => event.type === "permission"));
    process.kill(driver.managedPids()[0], "SIGKILL");
    await waitFor(() => events.some((event) => event.type === "error" && event.disconnected));

    expect(events.filter((event) => event.type === "error" && event.disconnected)).toHaveLength(1);
    expect(driver.managedPids()).toEqual([]);
    expect(events.some((event) => event.type === "turn_end")).toBe(false);
    await driver.dispose(session);
  });

  it("fails with a readable hint when the binary is missing", async () => {
    process.env.LOOM_CODEX_BINARY = join(tmpdir(), "definitely-not-a-codex-binary");
    const driver = new CodexAppServerDriver(() => {});

    await expect(driver.start({ cwd: tmpdir() })).rejects.toThrow(/找不到可用的 Codex CLI/);
  });
});
