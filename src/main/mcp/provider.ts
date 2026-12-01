import type { AgentTool } from "../agent/core/tool";
import type { McpClientLike, McpConnectionHandle, McpConnectionManager } from "./connection";
import { discoverMcpCatalog, catalogDiagnosticsAsMcpDiagnostics } from "./catalog";
import { mcpToolFromCatalog } from "./tools";
import { createMcpToolSearch, estimateDeclarationTokens } from "./toolSearch";
import { isMcpToolExposed, type McpResolvedServer } from "./store";
import { globalMcpPath, loadMcpConfiguration, saveMcpServerConfig } from "./store";
import { normalizeMcpServerConfig, type McpServerConfig } from "./config";
import { createMcpConfigTool } from "./configTool";
import type { McpCatalog, McpCatalogTool } from "./types";
import { resolvedMcpServerKey } from "./identity";

export interface McpProjectContext { projectId: string; projectName?: string; projectRoot: string; }

interface NodeMcpSnapshot {
  key: string;
  configTool: AgentTool;
  /** Every eligible tool in the node's current turn snapshot. */
  eligible: Array<{ tool: McpCatalogTool; handle: McpConnectionHandle }>;
  /** Declared subset while the catalog exceeds the allowance. */
  searchTool?: AgentTool;
  /** True when the whole eligible set fits the declaration allowance. */
  direct: boolean;
}

/** MCP declaration allowance: 10% of the model input budget, capped at 4096 estimated tokens. */
export const DEFAULT_MCP_DECLARATION_ALLOWANCE_TOKENS = 4_096;

export interface McpToolProviderOptions {
  manager: McpConnectionManager;
  resolveServers: (nodeId?: string) => McpResolvedServer[] | Promise<McpResolvedServer[]>;
  resolveProjectContext?: (nodeId: string) => McpProjectContext | undefined;
  homeDir?: string;
  declarationAllowanceTokens?: number;
}
export interface McpToolProvider {
  toolsFor(nodeId: string): Promise<AgentTool[]>;
  prepare(nodeId: string): Promise<AgentTool[]>;
  refresh(server: McpResolvedServer): Promise<McpCatalog | undefined>;
  toolsForSync(nodeId: string): AgentTool[];
  /** MCP counts for the node's turn snapshot, excluding non-MCP tools. */
  catalogCountsSync(nodeId: string): { declared: number; eligible: number };
  invalidate(nodeId: string): void;
  markToolsChanged(serverKey: string): void;
  catalogFor(serverId: string, serverKey?: string): McpCatalog | undefined;
  configTool: AgentTool;
}

export function createMcpToolProvider(options: McpToolProviderOptions): McpToolProvider {
  const catalogs = new Map<string, McpCatalog>();
  const staleCatalogs = new Set<string>();
  const nodeSnapshots = new Map<string, NodeMcpSnapshot>();
  const activatedTools = new Map<string, string[]>();
  const homeDir = options.homeDir;
  const allowance = options.declarationAllowanceTokens ?? DEFAULT_MCP_DECLARATION_ALLOWANCE_TOKENS;

  async function saveConfig(input: unknown, context?: McpProjectContext): Promise<McpServerConfig> {
    const normalized = normalizeMcpServerConfig(input);
    if (!normalized.config || normalized.issues.some((issue) => issue.code !== "unknown_field")) {
      throw new Error(normalized.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ") || "Invalid MCP configuration.");
    }
    const existing = loadMcpConfiguration({ homeDir, projectRoot: context?.projectRoot, projectId: context?.projectId, projectName: context?.projectName }).servers.find((server) => server.config.id === normalized.config!.id);
    const config = existing && normalized.config.revision <= existing.config.revision
      ? { ...normalized.config, revision: existing.config.revision + 1 }
      : normalized.config;
    const saved = saveMcpServerConfig({ homeDir, scope: context ? "project" : "global", projectRoot: context?.projectRoot, config });
    const key = context ? resolvedMcpServerKey({ config: saved, scope: "project", projectRoot: context.projectRoot }) : resolvedMcpServerKey({ config: saved, scope: "global" });
    await options.manager.close(saved.id, key);
    staleCatalogs.add(key);
    return saved;
  }

  const nodeSnapshotKey = (nodeId: string, projectId?: string) => `${projectId ?? "global"}:${nodeId}`;

  const configTool = createMcpConfigTool({
    targetPath: globalMcpPath(homeDir ?? process.env.HOME ?? "~"),
    scope: "global",
    saveConfig,
  });

  async function discover(server: McpResolvedServer) {
    const serverKey = resolvedMcpServerKey(server);
    const handle = await options.manager.connect(server.config, { serverKey, scope: server.scope, projectId: server.projectId, sourcePath: server.sourcePath });
    if (!handle) return undefined;
    const result = await discoverMcpCatalog(server.config, {
      listTools: (params, callOptions) => handle.listTools(params, callOptions),
      getServerCapabilities: handle.client.getServerCapabilities,
      getServerVersion: handle.client.getServerVersion,
    } satisfies Pick<McpClientLike, "listTools" | "getServerCapabilities" | "getServerVersion"> as McpClientLike, { previousRevision: catalogs.get(serverKey)?.revision });
    if (result.catalog) catalogs.set(serverKey, result.catalog);
    staleCatalogs.delete(serverKey);
    return result.catalog;
  }

  /** Declared tools for a snapshot: direct when it fits, else activated tools plus search. */
  function declaredTools(snapshot: NodeMcpSnapshot): AgentTool[] {
    if (snapshot.direct) {
      return [snapshot.configTool, ...snapshot.eligible.map(({ tool, handle }) => mcpToolFromCatalog({ ...tool, exposed: true }, handle))];
    }
    const activated = new Set(activatedTools.get(snapshot.key) ?? []);
    const selected = snapshot.eligible.filter(({ tool }) => activated.has(tool.namespacedName));
    return [
      snapshot.configTool,
      ...selected.map(({ tool, handle }) => mcpToolFromCatalog({ ...tool, exposed: true }, handle)),
      snapshot.searchTool!,
    ];
  }

  function searchToolFor(snapshot: NodeMcpSnapshot): AgentTool {
    return createMcpToolSearch({
      eligible: () => snapshot.eligible.map(({ tool }) => tool),
      activate: (names) => {
        // Replacement, not accumulation: the next request declares only this set.
        activatedTools.set(snapshot.key, names);
      },
      budgetTokens: () => allowance,
    });
  }

  return {
    refresh: discover,
    async toolsFor(nodeId) {
      const projectContext = options.resolveProjectContext?.(nodeId);
      const snapshotKey = nodeSnapshotKey(nodeId, projectContext?.projectId);
      const snapshot = nodeSnapshots.get(snapshotKey);
      if (snapshot) return declaredTools(snapshot);
      const servers = await options.resolveServers(nodeId);
      const scopedConfigTool = projectContext ? createMcpConfigTool({
        targetPath: `${projectContext.projectRoot}/.loom/mcp.json`,
        scope: "project",
        saveConfig: (input) => saveConfig(input, projectContext),
      }) : configTool;
      const eligible: NodeMcpSnapshot["eligible"] = [];
      for (const server of servers) {
        if (!server.config.enabled) continue;
        const serverKey = resolvedMcpServerKey(server);
        let catalog = catalogs.get(serverKey);
        if (!catalog || staleCatalogs.has(serverKey)) {
          try { catalog = await discover(server); } catch { continue; }
        }
        if (!catalog) continue;
        const handle = await options.manager.connect(server.config, { serverKey, scope: server.scope, projectId: server.projectId, sourcePath: server.sourcePath });
        if (!handle) continue;
        for (const catalogTool of catalog.tools) {
          if (!isMcpToolExposed(server, catalogTool.name)) continue;
          eligible.push({ tool: { ...catalogTool, exposed: true }, handle });
        }
      }
      const declarationTokens = eligible.reduce((sum, { tool }) => sum + estimateDeclarationTokens(tool), 0);
      const direct = declarationTokens <= allowance;
      const created: NodeMcpSnapshot = { key: snapshotKey, configTool: scopedConfigTool, eligible, direct };
      if (!direct) created.searchTool = searchToolFor(created);
      nodeSnapshots.set(snapshotKey, created);
      return declaredTools(created);
    },
    prepare(nodeId) { return this.toolsFor(nodeId); },
    toolsForSync(nodeId) {
      const projectId = options.resolveProjectContext?.(nodeId)?.projectId;
      const snapshot = nodeSnapshots.get(nodeSnapshotKey(nodeId, projectId));
      return snapshot ? declaredTools(snapshot) : [];
    },
    catalogCountsSync(nodeId) {
      const projectId = options.resolveProjectContext?.(nodeId)?.projectId;
      const snapshot = nodeSnapshots.get(nodeSnapshotKey(nodeId, projectId));
      if (!snapshot) return { declared: 0, eligible: 0 };
      if (snapshot.direct) return { declared: snapshot.eligible.length, eligible: snapshot.eligible.length };
      const activated = new Set(activatedTools.get(snapshot.key) ?? []);
      return {
        declared: snapshot.eligible.filter(({ tool }) => activated.has(tool.namespacedName)).length,
        eligible: snapshot.eligible.length,
      };
    },
    invalidate(nodeId) {
      for (const key of nodeSnapshots.keys()) {
        if (key.endsWith(`:${nodeId}`)) {
          nodeSnapshots.delete(key);
          activatedTools.delete(key);
        }
      }
      nodeSnapshots.delete(nodeId);
      activatedTools.delete(nodeId);
    },
    markToolsChanged(serverKey) {
      staleCatalogs.add(serverKey);
      if (!serverKey.includes(":")) staleCatalogs.add(`global:${serverKey}`);
    },
    catalogFor(serverId, serverKey) { return catalogs.get(serverKey ?? serverId); },
    configTool,
  };
}

export { catalogDiagnosticsAsMcpDiagnostics };
