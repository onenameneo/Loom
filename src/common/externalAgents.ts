// 外部 agent（Loom 启动的 Claude Code / Codex）的共享契约。
// renderer 只消费这些归一化形状，不认 provider 原生协议。

export type ExternalAgentTool = "claude" | "codex";

export type ExternalAgentSessionStatus =
  | "starting"
  | "ready"
  | "thinking"
  | "waiting"
  | "stopped"
  | "error";

export type ExternalAgentSessionSource = "loom" | "history";

export type ExternalAgentModelSource = "default" | "selected" | "reported";

export type ExternalAgentModelSwitchMode = "live" | "next_turn" | "none";

export type ExternalModelCatalogStatus = "loading" | "ready" | "stale" | "error";

export interface ExternalAgentSessionRecord {
  id: string;
  tool: ExternalAgentTool;
  /** provider 原生会话 id；start 握手完成前为空字符串。 */
  nativeSessionId: string;
  cwd: string;
  model?: string;
  modelSource?: ExternalAgentModelSource;
  title?: string;
  source: ExternalAgentSessionSource;
  /** 归属的工作站项目 cwd（规范化后）。 */
  projectCwd: string;
  status: ExternalAgentSessionStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalAgentProject {
  /** 规范化后的 cwd，也是主键。 */
  cwd: string;
  name: string;
  /** 目录已不存在时由主进程标记。 */
  missing?: boolean;
  createdAt: number;
  lastSeenAt: number;
}

export interface ExternalAgentProjectCandidate {
  cwd: string;
  name: string;
  tools: ExternalAgentTool[];
  sessionCount: number;
  lastActiveAt: number;
}

export interface ExternalAgentHistorySession {
  tool: ExternalAgentTool;
  nativeSessionId: string;
  title: string;
  cwd: string;
  lastActiveAt: number;
}

export interface ExternalModelOption {
  id: string;
  name?: string;
  detail?: string;
  isDefault?: boolean;
  legacy?: boolean;
}

export interface ExternalModelCatalogSnapshot {
  tool: ExternalAgentTool;
  scopeKey: string;
  status: ExternalModelCatalogStatus;
  models: ExternalModelOption[];
  fetchedAt?: number;
  error?: string;
}

export interface ExternalAgentCapabilities {
  resume: boolean;
  fork: boolean;
  steer: boolean;
  subagents: boolean;
  usage: boolean;
  plan: boolean;
  modelSwitch: ExternalAgentModelSwitchMode;
  images: boolean;
}

export interface ExternalAgentSessionDto extends ExternalAgentSessionRecord {
  capabilities: ExternalAgentCapabilities;
}

export interface ExternalAgentPermissionOption {
  id: string;
  label: string;
  kind?: string;
}

export interface ExternalAgentQuestion {
  id: string;
  header?: string;
  question: string;
  options?: { label: string; description?: string }[];
}

export interface ExternalPlanStep {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface ExternalContextUsage {
  usedTokens: number;
  windowTokens: number;
}

export function externalContextUsage(usedTokens: unknown, windowTokens: unknown): ExternalContextUsage | undefined {
  if (typeof usedTokens === "number" && Number.isSafeInteger(usedTokens) && usedTokens >= 0
    && typeof windowTokens === "number" && Number.isSafeInteger(windowTokens) && windowTokens > 0) {
    return { usedTokens, windowTokens };
  }
}

export type ExternalAgentTurnEndReason = "completed" | "cancelled" | "failed";

export type ExternalAgentEvent =
  | { type: "session"; session: ExternalAgentSessionDto }
  | { type: "user_message"; sessionId: string; text: string; imageCount?: number }
  | { type: "assistant_delta"; sessionId: string; text: string }
  | { type: "thought_delta"; sessionId: string; text: string }
  | { type: "tool_start"; sessionId: string; toolCallId: string; name: string; input?: string }
  | { type: "tool_update"; sessionId: string; toolCallId: string; status: string; summary?: string }
  | { type: "tool_end"; sessionId: string; toolCallId: string; output?: string; isError?: boolean }
  | {
      type: "permission";
      sessionId: string;
      requestId: string;
      title: string;
      detail?: string;
      options: ExternalAgentPermissionOption[];
    }
  | {
      type: "question";
      sessionId: string;
      requestId: string;
      questions: ExternalAgentQuestion[];
    }
  | { type: "plan"; sessionId: string; planId: string; steps: ExternalPlanStep[] }
  | { type: "context_usage"; sessionId: string; usage: ExternalContextUsage | null }
  | { type: "turn_end"; sessionId: string; reason: ExternalAgentTurnEndReason; message?: string }
  | { type: "error"; sessionId?: string; message: string; hint?: string; disconnected?: true };

/** 事件里允许携带的最大文本长度，避免把 provider 的大块输出直接推给 renderer。 */
export const EXTERNAL_AGENT_TEXT_LIMIT = 8_000;

export function boundedText(value: unknown, limit = EXTERNAL_AGENT_TEXT_LIMIT): string | undefined {
  if (value == null) return undefined;
  const text = typeof value === "string" ? value : safeJson(value);
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return undefined;
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
