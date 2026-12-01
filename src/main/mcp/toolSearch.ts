import type { TSchema } from "typebox";
import type { AgentTool } from "../agent/core/tool";
import { textResult } from "../agent/core/tool";
import type { McpCatalogTool } from "./types";

/** Rough declaration cost: serialized schema bytes / 4, close to real token counts. */
export function estimateDeclarationTokens(tool: Pick<McpCatalogTool, "namespacedName" | "description" | "inputSchema">): number {
  return Math.ceil(JSON.stringify({ name: tool.namespacedName, description: tool.description, parameters: tool.inputSchema }).length / 4);
}

/**
 * Tool discovery for a deferred MCP catalog.
 *
 * Only tools in the node's current eligible snapshot are findable; matching never
 * grants exposure or approval, it just selects which real tool definitions the next
 * model request declares.
 */
export function createMcpToolSearch(input: {
  eligible: () => McpCatalogTool[];
  activate: (namespacedNames: string[]) => void;
  /** Remaining declaration budget after always-on tools. */
  budgetTokens: () => number;
  maxMatches?: number;
}): AgentTool<{ query: string; limit?: number }> {
  const maxMatches = input.maxMatches ?? 3;
  return {
    name: "mcp_search_tools",
    label: "Search MCP Tools",
    description: "Search this node's available MCP tools by name, server or description, then call a matching tool on the next step.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Tool name, server id, or capability to look for." },
        limit: { type: "integer", minimum: 1, maximum: maxMatches, description: "Maximum number of tools to activate." },
      },
      required: ["query"],
      additionalProperties: false,
    } as unknown as TSchema,
    readOnly: true,
    executionMode: "sequential",
    async execute({ args }) {
      const query = String(args.query ?? "").trim();
      if (!query) return textResult("Provide a tool name or capability to search for.", { matches: [], added: [] }, true);
      const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const eligible = input.eligible();
      const exactMatches = eligible.filter(
        (tool) => tool.namespacedName.toLowerCase() === query.toLowerCase() || tool.name.toLowerCase() === query.toLowerCase(),
      );
      const candidates = exactMatches.length > 0 ? exactMatches : eligible;
      const scored = candidates
        .map((tool) => {
          const haystack = `${tool.namespacedName} ${tool.serverId} ${tool.name} ${tool.description}`.toLowerCase();
          return { tool, score: terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0) };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.tool.namespacedName.localeCompare(b.tool.namespacedName));

      const limit = Math.min(maxMatches, Math.max(1, Number(args.limit ?? maxMatches)));
      const selected: McpCatalogTool[] = [];
      const budget = input.budgetTokens();
      let spent = 0;
      for (const { tool } of scored) {
        if (selected.length >= limit) break;
        const cost = estimateDeclarationTokens(tool);
        if (cost > budget - spent) continue;
        spent += cost;
        selected.push(tool);
      }

      if (selected.length === 0) {
        // A match that is too large is still reported so the model can broaden or narrow the query.
        if (scored.length > 0) {
          return textResult("No matching MCP tool fits the remaining tool-declaration budget.", { matches: scored.slice(0, limit).map((entry) => entry.tool.namespacedName), added: [] }, true);
        }
        return textResult(`No eligible MCP tool matches: ${query}`, { matches: [], added: [] });
      }

      input.activate(selected.map((tool) => tool.namespacedName));
      return textResult(
        `Loaded tools: ${selected.map((tool) => tool.namespacedName).join(", ")}`,
        { matches: selected.map((tool) => tool.namespacedName), added: selected.map((tool) => tool.namespacedName) },
      );
    },
  };
}
