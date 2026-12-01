import type { ExternalPromptImage } from "../../common/externalPrompt";
import type {
  ExternalAgentCapabilities,
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionRecord,
  ExternalAgentSessionSource,
  ExternalAgentTool,
  ExternalModelOption,
} from "../../common/externalAgents";

export interface ExternalAgentStartInput {
  cwd: string;
  model?: string;
  /** 恢复已有的 provider 原生会话；提供时 cwd/model 仅作展示与覆盖。 */
  resume?: string;
  /** 从历史恢复时复用既有 Loom 会话 id，避免 UI 选中项跳走。 */
  sessionId?: string;
  /** 会话元数据由 registry 决定，driver 必须在首次 session 事件前写入。 */
  source?: ExternalAgentSessionSource;
  title?: string;
  projectCwd?: string;
}

export type EmitExternalAgentEvent = (event: ExternalAgentEvent) => void;

/**
 * 一个 provider 的原生协议驱动。一个驱动实例管理该 provider 的多个会话。
 * 驱动只负责协议与事件归一化；持久化与广播由 registry 负责。
 */
export interface AgentProtocolDriver {
  readonly tool: ExternalAgentTool;
  readonly capabilities: ExternalAgentCapabilities;
  start(input: ExternalAgentStartInput): Promise<ExternalAgentSessionRecord>;
  prompt(session: ExternalAgentSessionRecord, text: string, images?: ExternalPromptImage[]): Promise<void>;
  /** 切换后续回合使用的模型；省略表示 provider 只接受默认模型。 */
  setModel?(session: ExternalAgentSessionRecord, model: string): Promise<void>;
  cancel(session: ExternalAgentSessionRecord): Promise<void>;
  respondPermission(
    session: ExternalAgentSessionRecord,
    requestId: string,
    optionId: string | null,
  ): Promise<void>;
  /** 回答 provider 的提问；answers 以问题 id 为键。 */
  answerQuestion?(
    session: ExternalAgentSessionRecord,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<void>;
  dispose(session: ExternalAgentSessionRecord): Promise<void>;
  /** 已托管的子进程 pid，供进程探测排除。 */
  managedPids(): number[];

  /** 只读发现本机历史项目，不创建会话、不消耗模型额度。 */
  discoverProjects?(limit?: number): Promise<ExternalAgentProjectCandidate[]>;
  /** 按 cwd 列出历史会话摘要，不读取完整 transcript。 */
  listHistory?(input: { cwd: string; limit?: number }): Promise<ExternalAgentHistorySession[]>;
  /** 读取最小历史回放：文本 + 工具单行摘要。 */
  readHistory?(session: ExternalAgentSessionRecord, limit?: number): Promise<ExternalAgentEvent[]>;
  /** provider 原生可用模型，用于启动前选择。 */
  listModels?(input?: { cwd?: string }): Promise<ExternalModelOption[]>;
}

export function newSessionId(): string {
  return `ext_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
