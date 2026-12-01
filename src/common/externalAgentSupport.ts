import type { ExternalAgentTool } from "./externalAgents";

/** Loom 能驱动的本地 agent；未注册的实现必须明确拒绝，不能回退到其他 provider。 */
export const EXTERNAL_AGENT_TOOLS = ["claude", "codex"] as const satisfies readonly ExternalAgentTool[];

export function isExternalAgentTool(value: unknown): value is ExternalAgentTool {
  return typeof value === "string" && (EXTERNAL_AGENT_TOOLS as readonly string[]).includes(value);
}
