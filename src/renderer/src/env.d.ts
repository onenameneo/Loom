import type { ExternalPromptInput } from "../../common/externalPrompt";
import type { AgentMetricTotals, LlmUsage } from "../../../common/telemetry";
import type { ComposerBudgetPreviewInput } from "../../../common/composerBudget";
import type { SelectionContextNote } from "../../../common/selectionContext";
import type { FileListResult, FilePreviewResult, FileSearchRequest, FileSearchResult, FileWorkspaceRequest } from "../../../common/filePreview";
import type {
  FileArtifactActionRequest,
  FileArtifactActionResult,
  FileArtifactImageDataResult,
  FileArtifactRef,
  FileArtifactTableDataResult,
} from "../../../common/fileArtifacts";
import type { McpConfigInput, McpSafeServerDto, McpSettingsSnapshot, McpSaveRequest, McpScopeContext } from "../../../common/mcp";
import type { LiveTurnContentPart, LiveTurnEvent, LiveTurnPatch, LiveTurnSnapshot } from "../../../common/liveTurns";
import type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionDto,
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
} from "../../../common/externalAgents";

export type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionDto,
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
};

export {};

export interface ToolCallDto {
  id: string;
  name: string;
  state: "start" | "update" | "end";
  isError: boolean;
  summary?: string;
  args?: unknown;
  details?: unknown;
  startedAt: number;
  updatedAt: number;
}

export interface NodeMsg {
  researchChoice?: import("../../common/researchChoices").ResearchChoiceCardData;
  role: "user" | "assistant" | "tool" | "skill" | "checkpoint";
  text: string;
  thinking?: string;
  images?: { data: string; mimeType: string }[];
  fileMentions?: FileMentionRef[];
  selectionNotes?: SelectionContextNote[];
  artifacts?: FileArtifactRef[];
  seq: number;
  usage?: Partial<LlmUsage>;
  meta?: unknown;
  checkpoint?: {
    id: string;
    kind: "context" | "frozen-branch";
    reason?: "manual" | "threshold" | "overflow";
    createdAt: number;
    coverage: { fromSeq: number; toSeq: number };
    retainedTail?: { fromSeq: number; toSeq: number };
    diagnostics: {
      before: { tokens: number; exact: boolean };
      after: { tokens: number; exact: boolean };
    };
    summaryUsage?: {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      exact: boolean;
    };
  };
  toolCall?: ToolCallDto;
  skillEvent?: {
    eventId: string;
    action: "skill-enabled" | "skill-disabled";
    skillId: string;
    name: string;
    sourcePath: string;
    hash: string;
  };
}
export interface NodeSeed {
  text: string;
  from: string;
  parent: string;
}
export type ModelSelection = string | { providerId: string; modelId: string };
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export interface CanvasNodeDto {
  id: string;
  sessionId: string;
  projectId: string;
  parentId?: string;
  delegation?: {
    source: { nodeId: string; turnId: string; toolCallId: string };
    task: { title: string; prompt: string; workingInstructions?: string };
    initial: { capabilities: string[]; projectRoots: string[]; executionPromptSnapshot: string };
  };
  delegationStatus?: "running" | "delivered" | "undelivered";
  title: string;
  titleState?: "default" | "manual";
  seed?: NodeSeed;
  hasFrozenContext?: boolean;
  frozenContextMessageCount?: number;
  frozenContextTokenEstimate?: number;
  systemPrompt?: string;
  model?: ModelSelection;
  thinkingLevel?: ThinkingLevel;
  color?: string;
  layout?: { x: number; y: number; width: number; height: number };
  branchPoint?: NodeBranchPoint;
  messages: NodeMsg[];
  skills?: SkillEffectiveDto[];
  skillContext?: {
    eventIds: string[];
    cacheKey: string;
    firstDivergence: "skill-context-tail" | "none";
    mode: "system" | "structured-user";
  };
}
export interface NodeBudget {
  withoutAncestors: number;
  withAncestors: number;
  estimated: boolean;
  model?: { providerId: string; modelId: string };
  contextWindowTokens?: number;
  reserveOutputTokens?: number;
  safeInputBudget?: number;
  projectedInputTokens?: number;
  fixedContextTokens?: number;
  nodeLocalTailBudgetTokens?: number;
  overflowTokens?: number;
  status?: "ok" | "needs-compaction" | "fixed-context-overflow" | "model-unavailable";
  source?: "exact" | "mixed" | "estimated";
  diagnostic?: string;
  preview?: { files: number; images: number; skills: number; selectionNotes?: number; selectionError?: string; errors?: Array<{ root: string; path: string; code: string; message: string }> };
}
export interface CanvasEvent {
  nodeId: string;
  type: string;
  payload?: unknown;
}

export type TodoItemStatus = "pending" | "in_progress" | "completed" | "blocked";
export interface TodoItem {
  id: string;
  content: string;
  status: TodoItemStatus;
  dependsOn?: string[];
  result?: string;
}
export interface TodoPlanSnapshot {
  planId: string;
  nodeId: string;
  sessionId: string;
  turnId: string;
  revision: number;
  status: "active" | "completed" | "blocked" | "cleared";
  todos: TodoItem[];
  updatedAt: number;
}
export interface TodoPlanEventPayload {
  nodeId: string;
  sessionId: string;
  turnId: string;
  revision: number;
  snapshot: TodoPlanSnapshot;
}

export type TurnOperationKind = "send" | "regenerate" | "edit-resend";
export type TurnState = "running" | "awaiting_approval" | "completed" | "aborted" | "failed";
export type { LiveTurnContentPart, LiveTurnEvent, LiveTurnPatch, LiveTurnSnapshot } from "../../../common/liveTurns";
export type ApprovalScope = "once" | "node-session" | "persistent";

export interface TurnCanvasEventPayload {
  nodeId: string;
  turnId: string;
  operation: TurnOperationKind;
  state: TurnState;
  error?: string;
  approval?: {
    requestId: string;
    toolName: string;
    toolCallId: string;
    reason?: string;
    sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
    approvalPolicy?: "untrusted" | "on-request" | "never";
  };
}

export interface ApprovalRequestPayload {
  requestId: string;
  nodeId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  capability?: "read" | "write" | "delete" | "network" | "external-mutation" | "mcp" | "permission-escalation" | "command";
  risk?: "low" | "elevated" | "high";
  target: string;
  normalizedTarget?: string;
  reason?: string;
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  approvalPolicy?: "untrusted" | "on-request" | "never";
  reviewer?: "user" | "auto-review";
  preview: {
    title: string;
    description?: string;
    args?: unknown;
  };
  defaultScope: ApprovalScope;
  createdAt: number;
  expiresAt: number;
  revision: number;
}

export type ApprovalCenterEvent =
  | { type: "upsert"; request: ApprovalRequestPayload }
  | { type: "remove"; requestId: string; revision: number };

export interface ApprovalDecisionPayload {
  requestId: string;
  nodeId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  capability?: ApprovalRequestPayload["capability"];
  normalizedTarget?: string;
  action: "allow" | "deny";
  scope?: ApprovalScope;
}

export interface ToolCanvasEventPayload {
  state: "start" | "update" | "end";
  toolCallId: string;
  toolName: string;
  isError?: boolean;
  summary?: string;
  args?: unknown;
  details?: unknown;
}

export interface CompactionCanvasEventPayload {
  state: "planned" | "succeeded" | "failed" | "aborted";
  trigger: "manual" | "threshold" | "overflow";
  at: number;
  kind?: "none" | "retain-tail" | "split-turn";
  compactThroughSeq?: number;
  retainedFromSeq?: number;
  retainedTokenCount?: number;
  checkpointId?: string;
  coverage?: { fromSeq: number; toSeq: number };
  retainedTail?: { fromSeq: number; toSeq: number };
  diagnostics?: {
    before: { tokens: number; exact: boolean };
    after: { tokens: number; exact: boolean };
  };
  summaryUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    exact: boolean;
  };
  reason?: string;
  error?: string;
}

export type TypedCanvasEvent =
  | { nodeId: string; type: "tool"; payload: ToolCanvasEventPayload }
  | { nodeId: string; type: "turn"; payload: TurnCanvasEventPayload }
  | { nodeId: string; type: "approval"; payload: ApprovalRequestPayload }
  | { nodeId: string; type: "todo"; payload: TodoPlanEventPayload }
  | { nodeId: string; type: "compaction"; payload: CompactionCanvasEventPayload }
  | CanvasEvent;

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  order: number;
  sourceRoots?: string[];
  ui?: { activeSessionId?: string };
}

export interface SessionMeta {
  id: string;
  projectId: string;
  title: string;
  titleState?: "default" | "manual";
  createdAt: number;
  updatedAt: number;
  order: number;
  ui?: { activeNodeId?: string; mode?: "chat" | "canvas" };
  branchSource?: BranchSource;
}

export interface BranchSource {
  projectId: string;
  sessionId: string;
  nodeId: string;
  messageSeq: number;
}

export interface NodeBranchPoint {
  sourceNodeId: string;
  sourceMessageSeq: number;
  choice?: { sourceId: string; optionId: string };
}

export interface SettingsPayload {
  access: { provider: string; baseUrl: string; model: string };
  appearance: { theme: "light" | "dark" | "system"; density: "comfortable" | "compact" };
  monitor: { notify: boolean };
  skills?: { globalSources: string[] };
  permissions?: {
    profile: "suggest" | "auto-edit" | "full-auto" | "full-access";
    sandboxMode: "read-only" | "workspace-write" | "danger-full-access";
    approvalPolicy: "untrusted" | "on-request" | "never";
    approvalsReviewer: "user" | "auto-review";
    networkAccess: boolean;
    writableRoots: string[];
    commandOutputLimit: number;
  };
  memory?: {
    enabled: boolean;
    backgroundExtraction: boolean;
    autoDream: boolean;
    rootDir?: string;
  };
  modelRegistry?: ModelRegistryPayload;
  globalDefaultModel?: { providerId: string; modelId: string };
  sources: { baseUrl: string; model: string; key: string };
  hasKey: boolean;
  legacyKeyPresent?: boolean;
  keyStorage: "local";
  resolvedModel: string;
  resolvedTheme: "light" | "dark";
}

export interface SkillDiagnosticDto {
  level: "info" | "warn" | "error";
  code: string;
  message: string;
  path?: string;
}

export interface SkillCatalogItemDto {
  id: string;
  name: string;
  description: string;
  disableModelInvocation: boolean;
  scope: "global" | "project";
  sourceId: string;
  rootPath: string;
  skillFilePath: string;
  hash: string;
  trusted: boolean;
  active: boolean;
  diagnostics: SkillDiagnosticDto[];
}

export interface SkillEffectiveDto {
  id: string;
  name: string;
  description: string;
  sourceScope: "global" | "project";
  sourcePath: string;
  hash: string;
  diagnostics: SkillDiagnosticDto[];
}

export interface SkillCatalogDto {
  sources: Array<{ id: string; scope: "global" | "project"; rootPath: string; projectName?: string; trusted: boolean; registered: boolean; projectId?: string }>;
  skills: SkillCatalogItemDto[];
  activeSkills: SkillCatalogItemDto[];
  diagnostics: SkillDiagnosticDto[];
}

export interface ModelListItem {
  id: string;
  name: string;
  providerId?: string;
  modelId?: string;
  available?: boolean;
  availability?: string;
  capabilities?: {
    reasoning?: boolean;
    thinkingLevels?: ThinkingLevel[];
    images?: boolean;
    contextWindow?: number;
    maxOutputTokens?: number;
    compatibility?: unknown;
  };
}

export interface ModelRegistryPayload {
  providers: Array<{
    id: string;
    name: string;
    baseUrl?: string;
    source: string;
    availability: string;
    diagnostics: Array<{ code: string; message: string; field?: string }>;
    hasAuthentication: boolean;
    hasPlaintextSecret: boolean;
    authMethods?: Array<{ type: "api_key" | "oauth"; label: string; isSubscription?: boolean; loginLabel?: string }>;
    configuredAuthTypes?: Array<"api_key" | "oauth">;
    models: Array<{
      id: string;
      providerId: string;
      name: string;
      api: string;
      source: string;
      availability: string;
      available: boolean;
      diagnostics: Array<{ code: string; message: string; field?: string }>;
      capabilities: {
        reasoning: boolean;
        thinkingLevels?: ThinkingLevel[];
        images: boolean;
        contextWindow: number;
        maxOutputTokens: number;
        compatibility?: unknown;
      };
    }>;
  }>;
}

export interface AddProviderModelPayload {
  providerId: string;
  providerName?: string;
  baseUrl: string;
  apiKey?: string;
  modelId: string;
  modelName?: string;
  api: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  images: boolean;
  modelFromProvider?: boolean;
}

export type ModelAuthPrompt =
  | { requestId: string; providerId: string; prompt: { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string } }
  | { requestId: string; providerId: string; prompt: { type: "select"; message: string; options: Array<{ id: string; label: string; description?: string }> } };
export type ModelAuthEvent =
  | { providerId: string; type: "info" | "progress"; message: string; links?: Array<{ url: string; label?: string }> }
  | { providerId: string; type: "auth_url"; url: string; instructions?: string }
  | { providerId: string; type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number };

declare global {
  interface Window {
    api: {
      queue?: import("../../common/messageQueue").QueueApi;
      platform: NodeJS.Platform;
      lifecycle: {
        ready: () => void;
      };
      canvas: {
        list: (sessionId: string) => Promise<CanvasNodeDto[]>;
        plan: (nodeId: string) => Promise<TodoPlanSnapshot | undefined>;
        open: (sessionId: string) => Promise<CanvasNodeDto[]>;
        create: (arg: { sessionId: string; parentId?: string; seed?: NodeSeed; title?: string; includeParentContext?: boolean }) => Promise<CanvasNodeDto>;
        branchFromMessage: (arg: { nodeId: string; sourceSeq: number; mode: "new-session" | "canvas-node" }) => Promise<{
          ok: boolean;
          reason?: string;
          mode?: "new-session" | "canvas-node";
          sessionId?: string;
          nodeId?: string;
          source?: BranchSource;
          node?: CanvasNodeDto;
        }>;
        selectResearchChoice: (nodeId: string, sourceId: string, optionId: string) => Promise<{ ok: boolean; reason?: string }>;
        createResearchBranch: (nodeId: string, sourceId: string, optionId: string) => Promise<{ ok: boolean; reason?: string; nodeId?: string; node?: CanvasNodeDto }>;
        send: (nodeId: string, text: string, images?: { data: string; mimeType: string }[], skillIds?: string[], mentions?: FileMentionRef[], selectionNotes?: SelectionContextNote[]) => Promise<{ ok: boolean; recovered?: "overflow"; reason?: string; errors?: Array<{ root: string; path: string; code: string; message: string }> }>;
        fileCandidates: (nodeId: string, query?: string) => Promise<{ ok: boolean; candidates?: FileCandidate[]; reason?: string }>;
        abort: (nodeId: string) => Promise<{ ok: boolean }>;
        compact: (nodeId: string) => Promise<{ ok: boolean; node?: CanvasNodeDto; reason?: string; error?: string }>;
        regenerate: (nodeId: string) => Promise<{ ok: boolean }>;
        editResend: (arg: { nodeId: string; seq: number; text: string }) => Promise<{ ok: boolean }>;
        delete: (nodeId: string) => Promise<{ ok: boolean; deletedIds: string[] }>;
        setSystemPrompt: (nodeId: string, text: string) => Promise<{ ok: boolean }>;
        update: (nodeId: string, patch: { title?: string; color?: string }) => Promise<{ ok: boolean; node?: CanvasNodeDto }>;
        updateLayout: (
          nodeId: string,
          layout: { x: number; y: number; width: number; height: number },
        ) => Promise<{ ok: boolean; reason?: "not-found" | "invalid" | "storage" }>;
        updateLayouts: (
          items: Array<{ id: string; layout: { x: number; y: number; width: number; height: number } }>,
        ) => Promise<{ ok: boolean; updatedIds: string[]; reason?: "invalid" | "storage" }>;
        setModel: (nodeId: string, model: string | { providerId: string; modelId: string }) => Promise<{ ok: boolean }>;
        setThinkingLevel: (nodeId: string, thinkingLevel: ThinkingLevel) => Promise<{ ok: boolean }>;
        models: () => Promise<ModelListItem[]>;
        budget: (nodeId: string, preview?: ComposerBudgetPreviewInput) => Promise<NodeBudget>;
        trace: (nodeId: string) => Promise<import("./workbench/traceState").TraceSnapshotDto>;
        metrics: (nodeId: string) => Promise<AgentMetricTotals | undefined>;
        onTrace: (listener: (event: import("./workbench/traceState").TraceEventDto) => void) => () => void;
        liveTurns: () => Promise<LiveTurnSnapshot[]>;
        liveTurn: (nodeId: string) => Promise<LiveTurnSnapshot | undefined>;
        onLiveTurn: (listener: (event: LiveTurnEvent) => void) => () => void;
        listApprovals: () => Promise<ApprovalRequestPayload[]>;
        onApproval: (listener: (event: ApprovalCenterEvent) => void) => () => void;
        reset: (nodeId: string) => Promise<{ ok: boolean }>;
        skills: (nodeId: string) => Promise<{
          catalog: SkillCatalogDto;
          effective: { skills: SkillEffectiveDto[]; eventIds: string[]; diagnostics: SkillDiagnosticDto[] };
          context: { eventIds: string[]; cacheKey: string; firstDivergence: "skill-context-tail" | "none"; mode: "system" | "structured-user" };
        }>;
        enableSkill: (nodeId: string, skillId: string) => Promise<{ ok: boolean; node?: CanvasNodeDto; reason?: string }>;
        disableSkill: (nodeId: string, skillId: string) => Promise<{ ok: boolean; node?: CanvasNodeDto; reason?: string }>;
        decideApproval: (decision: ApprovalDecisionPayload) => Promise<{ ok: boolean; reason?: string }>;
        onEvent: (cb: (e: CanvasEvent) => void) => () => void;
      };
      settings: {
        get: () => Promise<SettingsPayload>;
        set: (patch: any) => Promise<{ ok: boolean; appearance: any; permissions: SettingsPayload["permissions"] }>;
        setLocale: (locale: "zh-CN" | "en") => void;
        getPermissions: () => Promise<NonNullable<SettingsPayload["permissions"]>>;
        setPermissions: (patch: Partial<NonNullable<SettingsPayload["permissions"]>>) => Promise<{ ok: boolean; permissions: NonNullable<SettingsPayload["permissions"]> }>;
        setGlobalModel: (model: { providerId: string; modelId: string }) => Promise<{ ok: boolean }>;
        addProviderModel: (input: AddProviderModelPayload) => Promise<{ ok: boolean }>;
        loginProvider: (providerId: string) => Promise<{ ok: boolean; type?: "oauth"; error?: string }>;
        cancelLoginProvider: (providerId: string) => Promise<{ ok: boolean }>;
        logoutProvider: (providerId: string) => Promise<{ ok: boolean }>;
        respondToAuthPrompt: (response: { requestId: string; value?: string; cancelled?: boolean }) => void;
        onAuthPrompt: (listener: (prompt: ModelAuthPrompt) => void) => () => void;
        onAuthEvent: (listener: (event: ModelAuthEvent) => void) => () => void;
        deleteProviderModel: (model: { providerId: string; modelId: string }) => Promise<{ ok: boolean }>;
        deleteProvider: (providerId: string) => Promise<{ ok: boolean }>;
        refreshModelCatalog: () => Promise<{ status: "updated" | "not-modified" | "offline-fallback" | "invalid-response" | "failed"; fetchedAt?: string; providerCount: number; modelCount: number; diagnostics: Array<{ code: string; message: string; field?: string }> }>;
        openModelsJson: () => Promise<{ ok: boolean; path: string; error?: string }>;
        skills: (projectId?: string) => Promise<SkillCatalogDto>;
        addSkillSource: (path: string) => Promise<{ ok: boolean; path: string }>;
        removeSkillSource: (path: string) => Promise<{ ok: boolean; path: string }>;
        openSkillSource: (path: string) => Promise<{ ok: boolean; path: string; error?: string }>;
      };
      mcp: {
        list: (projectId?: string) => Promise<McpSettingsSnapshot>;
        get: (id: string, context?: McpScopeContext) => Promise<McpSafeServerDto | undefined>;
        save: (config: McpConfigInput, options?: Omit<McpSaveRequest, "config">) => Promise<{ ok: boolean; config?: McpConfigInput; issues?: Array<{ code: string; path: string; message: string }> }>;
        remove: (id: string, context?: McpScopeContext) => Promise<{ ok: boolean }>;
        setEnabled: (id: string, enabled: boolean, context?: McpScopeContext) => Promise<{ ok: boolean; config?: McpConfigInput }>;
        consent: (id: string, revision: number, context?: McpScopeContext) => Promise<{ ok: boolean; status: unknown }>;
        test: (id: string, consented?: boolean, context?: McpScopeContext) => Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }>;
        reconnect: (id: string, consented?: boolean, context?: McpScopeContext) => Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }>;
        refresh: (id: string, consented?: boolean, context?: McpScopeContext) => Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }>;
        onStatus: (listener: (status: unknown) => void) => () => void;
      };
      memory: {
        list: (arg?: { projectId?: string; includeArchived?: boolean }) => Promise<{
          records: Array<{
            id: string;
            type: "user" | "feedback" | "project" | "reference";
            scope: { kind: "user" } | { kind: "project"; projectId: string };
            status: "active" | "candidate" | "rejected" | "archived" | "stale" | "conflicted";
            confidence: number;
            description: string;
            content: string;
            source: { trigger: string; sessionId?: string; nodeId?: string; excerpt?: string };
            createdAt: number;
            updatedAt: number;
            supersedes?: string[];
            archivedReason?: string;
          }>;
          issues: Array<{ path: string; message: string }>;
          stats: { active: number; candidates: number; archived: number; stale: number; conflicted: number; issues: number };
        }>;
        stats: () => Promise<{ active: number; candidates: number; archived: number; stale: number; conflicted: number; issues: number }>;
        preview: (id: string) => Promise<{ record: unknown; markdown: string } | undefined>;
        remember: (input: any) => Promise<any>;
        edit: (arg: { id: string; patch: any }) => Promise<any>;
        restore: (id: string) => Promise<any>;
        purge: (id: string) => Promise<any>;
        archive: (id: string, reason?: string) => Promise<any>;
        forget: (id: string, reason?: string) => Promise<any>;
        approve: (id: string, overrides?: any) => Promise<any>;
        reject: (id: string, reason?: string) => Promise<any>;
        autodreamStatus: () => Promise<any>;
        autodreamRun: () => Promise<any>;
        autodreamCancel: () => Promise<{ ok: boolean }>;
        onEvent: (cb: (event: { type: string; [key: string]: unknown }) => void) => () => void;
      };
      externalAgent: {
        list: () => Promise<ExternalAgentSessionDto[]>;
        models: (arg: { tool: ExternalAgentTool; cwd?: string; forceRefresh?: boolean }) => Promise<{
          ok: boolean;
          models?: ExternalModelOption[];
          snapshot?: ExternalModelCatalogSnapshot;
          message?: string;
        }>;
        start: (arg: { tool: ExternalAgentTool; cwd: string; model?: string; resume?: string }) => Promise<{
          ok: boolean;
          session?: ExternalAgentSessionDto;
          message?: string;
        }>;
        prompt: (arg: ExternalPromptInput) => Promise<{ ok: boolean; message?: string; reason?: "invalid-images" }>;
        setModel: (arg: { sessionId: string; model: string }) => Promise<{ ok: boolean; message?: string }>;
        cancel: (sessionId: string) => Promise<{ ok: boolean; message?: string }>;
        respondPermission: (arg: { sessionId: string; requestId: string; optionId?: string | null }) => Promise<{ ok: boolean; message?: string }>;
        answerQuestion: (arg: { sessionId: string; requestId: string; answers: Record<string, string[]> }) => Promise<{ ok: boolean; message?: string }>;
        stop: (sessionId: string) => Promise<{ ok: boolean; message?: string }>;
        pickDir: () => Promise<{ canceled: boolean; path?: string }>;
        projects: {
          list: () => Promise<ExternalAgentProject[]>;
          discover: () => Promise<{ ok: boolean; candidates?: ExternalAgentProjectCandidate[]; message?: string }>;
          add: (cwds: string[]) => Promise<{ ok: boolean; projects?: ExternalAgentProject[]; message?: string }>;
          remove: (cwd: string) => Promise<{ ok: boolean; projects?: ExternalAgentProject[]; message?: string }>;
        };
        history: {
          list: (arg: { cwd: string; limit?: number }) => Promise<{
            ok: boolean;
            sessions?: ExternalAgentHistorySession[];
            message?: string;
          }>;
          open: (arg: { tool: ExternalAgentTool; nativeSessionId: string; cwd: string; title?: string }) => Promise<{
            ok: boolean;
            session?: ExternalAgentSessionDto;
            events?: ExternalAgentEvent[];
            message?: string;
          }>;
        };
        onEvent: (cb: (e: ExternalAgentEvent) => void) => () => void;
      };
      projects: {
        list: () => Promise<ProjectMeta[]>;
        create: (input?: string | { name?: string; sourceRoots?: string[] }) => Promise<ProjectMeta>;
        rename: (id: string, name: string) => Promise<{ ok: boolean }>;
        delete: (id: string) => Promise<{ ok: boolean }>;
        pin: (id: string, pinned: boolean) => Promise<{ ok: boolean }>;
        updateUi: (id: string, ui: { activeSessionId?: string }) => Promise<{ ok: boolean }>;
        pickSourceRoot: () => Promise<{ canceled: boolean; path?: string }>;
      };
      files: {
        list: (request: FileWorkspaceRequest) => Promise<FileListResult>;
        search: (request: FileSearchRequest) => Promise<FileSearchResult>;
        preview: (request: FileWorkspaceRequest) => Promise<FilePreviewResult>;
        open: (request: FileWorkspaceRequest) => Promise<{ ok: boolean; error?: string }>;
      };
      artifacts: {
        action: (request: FileArtifactActionRequest) => Promise<FileArtifactActionResult>;
        readTableData: (id: string) => Promise<FileArtifactTableDataResult>;
        readImageData: (id: string) => Promise<FileArtifactImageDataResult>;
      };
      sessions: {
        list: (projectId: string) => Promise<SessionMeta[]>;
        create: (projectId: string, title?: string) => Promise<SessionMeta>;
        rename: (id: string, title: string) => Promise<{ ok: boolean }>;
        delete: (id: string) => Promise<{ ok: boolean }>;
        updateUi: (id: string, ui: { activeNodeId?: string; mode?: "chat" | "canvas" }) => Promise<{ ok: boolean }>;
      };
      onMenu: (cb: (action: string) => void) => () => void;
      onFullScreen: (cb: (fullscreen: boolean) => void) => () => void;
    };
  }
}
import type { FileCandidate, FileMentionRef } from "../../../common/fileMentions";
