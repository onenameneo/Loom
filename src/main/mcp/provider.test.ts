import { describe, expect, it } from "vitest";
import type { McpConnectionHandle, McpConnectionManager } from "./connection";
import { createMcpToolProvider } from "./provider";
import { estimateDeclarationTokens } from "./toolSearch";
import type { McpResolvedServer } from "./store";
import type { McpServerConfig } from "./config";

function config(id: string, allow: string[]): McpServerConfig {
  return { version: 1, id, name: id, enabled: true, transport: { type: "stdio", command: "node", args: [] }, exposure: { mode: "allowlist", allow, deny: [] }, approval: { mode: "on-request", defaultScope: "once" }, revision: 1 };
}

function toolList(names: string[], schemaSize = 0) {
  return names.map((name) => ({
    name,
    description: `${name} tool`,
    inputSchema: { type: "object", properties: schemaSize > 0 ? { payload: { type: "string", description: "x".repeat(schemaSize) } } : {} },
  }));
}

function handleFor(toolsByCursor: (params?: { cursor?: string }) => unknown[]): McpConnectionHandle {
  return {
    serverId: "notes",
    client: {} as never,
    transport: {} as never,
    transportKind: "stdio",
    state: "connected",
    async listTools(params) { return { tools: toolsByCursor(params) }; },
    async callTool() { return { content: [] }; },
    async close() {},
  };
}

function managerFor(handle: McpConnectionHandle): McpConnectionManager {
  return { async connect() { return handle; }, approveConsent() {}, status: () => ({ serverId: "notes", state: "connected", transport: "stdio", catalogRevision: 0, toolCount: 0, configuredSecretRefs: [], diagnostics: [], updatedAt: 0 }), async close() {}, async closeAll() {} };
}

describe("McpToolProvider", () => {
  it("filters global exposure and keeps a stable node snapshot until invalidated", async () => {
    const server: McpResolvedServer = { config: config("notes", ["read"]) };
    let names = ["read", "write"];
    const handle: McpConnectionHandle = { serverId: "notes", client: {} as never, transport: {} as never, transportKind: "stdio", state: "connected", async listTools() { return { tools: names.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) }; }, async callTool() { return { content: [] }; }, async close() {} };
    const manager: McpConnectionManager = { async connect() { return handle; }, approveConsent() {}, status: () => ({ serverId: "notes", state: "connected", transport: "stdio", catalogRevision: 0, toolCount: 0, configuredSecretRefs: [], diagnostics: [], updatedAt: 0 }), async close() {}, async closeAll() {} };
    const provider = createMcpToolProvider({ manager, resolveServers: async () => [server] });
    const first = await provider.toolsFor("node-1");
    names = ["write"];
    const stable = await provider.toolsFor("node-1");
    provider.markToolsChanged("notes");
    provider.invalidate("node-1");
    const refreshed = await provider.toolsFor("node-1");
    expect(first.map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp__notes__read"]);
    expect(stable.map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp__notes__read"]);
    expect(refreshed.map((tool) => tool.name)).toEqual(["mcp_save_config"]);
  });

  it("forwards the pagination cursor through the production provider path", async () => {
    const server: McpResolvedServer = { config: config("notes", ["*"]) };
    const cursors: Array<string | undefined> = [];
    const handle: McpConnectionHandle = {
      serverId: "notes",
      client: {} as never,
      transport: {} as never,
      transportKind: "stdio",
      state: "connected",
      async listTools(params) {
        cursors.push(params?.cursor);
        return params?.cursor
          ? { tools: [{ name: "write", description: "Write", inputSchema: { type: "object" } }] }
          : { tools: [{ name: "read", description: "Read", inputSchema: { type: "object" } }], nextCursor: "page-2" };
      },
      async callTool() { return { content: [] }; },
      async close() {},
    };
    const manager: McpConnectionManager = { async connect() { return handle; }, approveConsent() {}, status: () => ({ serverId: "notes", state: "connected", transport: "stdio", catalogRevision: 0, toolCount: 0, configuredSecretRefs: [], diagnostics: [], updatedAt: 0 }), async close() {}, async closeAll() {} };
    const provider = createMcpToolProvider({ manager, resolveServers: async () => [server] });

    const tools = await provider.toolsFor("node-1");

    expect(cursors).toEqual([undefined, "page-2"]);
    expect(tools.map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp__notes__read", "mcp__notes__write"]);
  });

  it("declares a small catalog directly and a large one through tool search", async () => {
    const server: McpResolvedServer = { config: config("notes", ["*"]) };
    const small = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write"]))),
      resolveServers: async () => [server],
      declarationAllowanceTokens: 4_096,
    });
    const smallTools = await small.toolsFor("node-1");
    expect(smallTools.map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp__notes__read", "mcp__notes__write"]);

    const big = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write", "search"], 8_000))),
      resolveServers: async () => [server],
      declarationAllowanceTokens: 4_096,
    });
    const bigTools = await big.toolsFor("node-1");
    // Dormant schemas stay out of the first request; only the local search tool is added.
    expect(bigTools.map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp_search_tools"]);
    expect(big.catalogCountsSync("node-1")).toEqual({ declared: 0, eligible: 3 });
  });

  it("activates bounded matches for the next request without accumulating", async () => {
    const server: McpResolvedServer = { config: config("notes", ["*"]) };
    const provider = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write", "delete"], 8_000))),
      resolveServers: async () => [server],
      declarationAllowanceTokens: 4_096,
    });
    const tools = await provider.toolsFor("node-1");
    const search = tools.find((tool) => tool.name === "mcp_search_tools")!;

    const first = await search.execute({ toolCallId: "t1", args: { query: "read" } });
    expect(first.details).toMatchObject({ added: ["mcp__notes__read"] });
    const afterFirst = provider.toolsForSync("node-1").map((tool) => tool.name);
    expect(afterFirst).toContain("mcp__notes__read");
    expect(afterFirst).not.toContain("mcp__notes__write");
    expect(provider.catalogCountsSync("node-1")).toEqual({ declared: 1, eligible: 3 });

    // A later search replaces the declared subset rather than accumulating.
    await search.execute({ toolCallId: "t2", args: { query: "write" } });
    const afterSecond = provider.toolsForSync("node-1").map((tool) => tool.name);
    expect(afterSecond).toContain("mcp__notes__write");
    expect(afterSecond).not.toContain("mcp__notes__read");
    expect(afterSecond).toContain("mcp_search_tools");
  });

  it("never reveals denied tools and reports bounded failures for oversized or unknown matches", async () => {
    const server: McpResolvedServer = { config: config("notes", ["read", "write"]) };
    const provider = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write", "secret"], 8_000))),
      resolveServers: async () => [server],
      declarationAllowanceTokens: 1_500,
    });
    const tools = await provider.toolsFor("node-1");
    const search = tools.find((tool) => tool.name === "mcp_search_tools")!;

    const denied = await search.execute({ toolCallId: "t1", args: { query: "secret" } });
    expect(denied.details).toMatchObject({ matches: [], added: [] });

    const oversized = await search.execute({ toolCallId: "t2", args: { query: "read" } });
    expect(oversized.isError).toBe(true);
    expect(oversized.details).toMatchObject({ added: [] });
    expect(provider.toolsForSync("node-1").map((tool) => tool.name)).toEqual(["mcp_save_config", "mcp_search_tools"]);
  });

  it("keeps the first request below the direct baseline and the small catalog at zero extra steps", async () => {
    const server: McpResolvedServer = { config: config("notes", ["*"]) };
    const declarationCost = (tools: Array<{ name: string; description: string; parameters: unknown }>) =>
      estimateDeclarationTokens({
        namespacedName: tools.map((tool) => tool.name).join(","),
        description: tools.map((tool) => tool.description).join(""),
        inputSchema: tools.map((tool) => tool.parameters) as unknown as Record<string, unknown>,
      });

    const smallProvider = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write"]))),
      resolveServers: async () => [server],
    });
    const smallTools = await smallProvider.toolsFor("node-1");
    expect(smallTools.some((tool) => tool.name === "mcp_search_tools")).toBe(false);
    expect(declarationCost(smallTools)).toBeLessThanOrEqual(4_096);

    const baselineProvider = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write", "search"], 8_000))),
      resolveServers: async () => [server],
      // Force direct declaration to measure the old behavior's first-request cost.
      declarationAllowanceTokens: Number.POSITIVE_INFINITY,
    });
    const baselineTools = await baselineProvider.toolsFor("node-1");
    const deferredProvider = createMcpToolProvider({
      manager: managerFor(handleFor(() => toolList(["read", "write", "search"], 8_000))),
      resolveServers: async () => [server],
      declarationAllowanceTokens: 4_096,
    });
    const deferredTools = await deferredProvider.toolsFor("node-1");

    expect(declarationCost(deferredTools)).toBeLessThan(declarationCost(baselineTools));
    const search = deferredTools.find((tool) => tool.name === "mcp_search_tools")!;
    const found = await search.execute({ toolCallId: "t1", args: { query: "mcp__notes__search" } });
    expect(found.details).toMatchObject({ added: ["mcp__notes__search"] });
    const nextRequestTools = deferredProvider.toolsForSync("node-1");
    expect(nextRequestTools.map((tool) => tool.name)).toContain("mcp__notes__search");
    expect(declarationCost(nextRequestTools)).toBeLessThanOrEqual(4_096);
  });

  it("does not reuse a node snapshot after switching project context", async () => {    const projects = ["project-a", "project-b"];
    let active = projects[0];
    const server: McpResolvedServer = { config: config("notes", ["*"]), scope: "project", projectId: active, projectRoot: `/workspace/${active}`, serverKey: `project:${active}:notes` };
    let connects = 0;
    const connectionKeys: string[] = [];
    const handle: McpConnectionHandle = { serverId: "notes", client: {} as never, transport: {} as never, transportKind: "stdio", state: "connected", async listTools() { return { tools: [{ name: active === "project-a" ? "read-a" : "read-b", inputSchema: { type: "object" } }] }; }, async callTool() { return { content: [] }; }, async close() {} };
    const manager: McpConnectionManager = { async connect(_server, options) { connects += 1; if (options?.serverKey) connectionKeys.push(options.serverKey); return handle; }, approveConsent() {}, status: () => ({ serverId: "notes", state: "connected", transport: "stdio", catalogRevision: 0, toolCount: 0, configuredSecretRefs: [], diagnostics: [], updatedAt: 0 }), async close() {}, async closeAll() {} };
    const provider = createMcpToolProvider({
      manager,
      resolveProjectContext: () => ({ projectId: active, projectRoot: `/workspace/${active}` }),
      resolveServers: async () => [{ ...server, projectId: active, projectRoot: `/workspace/${active}`, serverKey: `project:${active}:notes` }],
    });

    expect((await provider.toolsFor("node-1")).map((tool) => tool.name)).toContain("mcp__notes__read-a");
    active = projects[1];
    expect((await provider.toolsFor("node-1")).map((tool) => tool.name)).toContain("mcp__notes__read-b");
    expect(connects).toBe(4);
    expect(new Set(connectionKeys)).toEqual(new Set(["project:project-a:notes", "project:project-b:notes"]));
  });
});
