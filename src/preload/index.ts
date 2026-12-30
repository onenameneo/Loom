import type { QueueApi, QueueView } from "../common/messageQueue";
import type { ExternalPromptInput } from "../common/externalPrompt";
import { contextBridge, ipcRenderer } from "electron";
import type { FileMentionRef } from "../common/fileMentions";
import type { ComposerBudgetPreviewInput } from "../common/composerBudget";
import type { SelectionContextNote } from "../common/selectionContext";
import type { AgentMetricTotals } from "../common/telemetry";
import type { McpConfigInput, McpSafeServerDto, McpSettingsSnapshot, McpSaveRequest, McpScopeContext } from "../common/mcp";
import type { LiveTurnEvent, LiveTurnSnapshot } from "../common/liveTurns";
import type {
  FileArtifactActionRequest,
  FileArtifactActionResult,
  FileArtifactImageDataResult,
  FileArtifactTableDataResult,
} from "../common/fileArtifacts";
import type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentProjectCandidate,
  ExternalAgentSessionDto,
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
} from "../common/externalAgents";
import {
  parseFileListResult,
  parseFilePreviewResult,
  parseFileSearchResult,
  type FileListResult,
  type FilePreviewResult,
  type FileSearchRequest,
  type FileSearchResult,
  type FileWorkspaceRequest,
} from "../common/filePreview";

type CanvasEvent = { nodeId: string; type: string; payload?: unknown };
type ApprovalScope = "once" | "node-session" | "persistent";
type ApprovalDecision = {
  requestId: string;
  nodeId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  capability?: "read" | "write" | "delete" | "network" | "external-mutation" | "mcp" | "permission-escalation" | "command";
  normalizedTarget?: string;
  action: "allow" | "deny";
  scope?: ApprovalScope;
};
type ApprovalRequest = {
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
  preview: { title: string; description?: string; args?: unknown };
  defaultScope: ApprovalScope;
  createdAt: number;
  expiresAt: number;
  revision: number;
};
type ApprovalCenterEvent =
  | { type: "upsert"; request: ApprovalRequest }
  | { type: "remove"; requestId: string; revision: number };
type MemoryRecordDto = {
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
};
type MemoryEvent = { type: "changed" | "extraction" | "autodream"; [key: string]: unknown };

const queue: QueueApi = {
  list: () => ipcRenderer.invoke("queue:list"),
  change: request => ipcRenderer.invoke("queue:change", request),
  subscribe: listener => {
    const receive = (_: Electron.IpcRendererEvent, view: QueueView) => listener(view);
    ipcRenderer.on("queue:changed", receive);
    return () => ipcRenderer.removeListener("queue:changed", receive);
  },
};

const api = {
  queue,
  platform: process.platform,
  lifecycle: {
    ready: () => ipcRenderer.send("renderer:ready"),
  },
  canvas: {
    list: (sessionId: string): Promise<any[]> => ipcRenderer.invoke("node:list", sessionId),
    plan: (nodeId: string): Promise<any> => ipcRenderer.invoke("node:plan", nodeId),
    open: (sessionId: string): Promise<any[]> => ipcRenderer.invoke("node:open", sessionId),
    create: (arg: { sessionId: string; parentId?: string; seed?: any; title?: string; includeParentContext?: boolean }): Promise<any> =>
      ipcRenderer.invoke("node:create", arg),
    branchFromMessage: (arg: { nodeId: string; sourceSeq: number; mode: "new-session" | "canvas-node" }): Promise<any> =>
      ipcRenderer.invoke("node:branchFromMessage", arg),
    send: (nodeId: string, text: string, images?: { data: string; mimeType: string }[], skillIds?: string[], mentions?: FileMentionRef[], selectionNotes?: SelectionContextNote[]): Promise<{ ok: boolean; recovered?: "overflow"; reason?: string; errors?: Array<{ root: string; path: string; code: string; message: string }> }> =>
      ipcRenderer.invoke("node:send", { nodeId, text, images, skillIds, mentions, selectionNotes }),
    fileCandidates: (nodeId: string, query?: string): Promise<{ ok: boolean; candidates?: Array<{ root: string; rootName: string; path: string; kind: "file" }>; reason?: string }> =>
      ipcRenderer.invoke("node:fileCandidates", { nodeId, query }),
    abort: (nodeId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("node:abort", nodeId),
    compact: (nodeId: string): Promise<{ ok: boolean; node?: any; reason?: string; error?: string }> => ipcRenderer.invoke("node:compact", nodeId),
    regenerate: (nodeId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("node:regenerate", nodeId),
    editResend: (arg: { nodeId: string; seq: number; text: string }): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("node:editResend", arg),
    delete: (nodeId: string): Promise<{ ok: boolean; deletedIds: string[] }> =>
      ipcRenderer.invoke("node:delete", nodeId),
    setSystemPrompt: (nodeId: string, text: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("node:setSystemPrompt", { nodeId, text }),
    update: (nodeId: string, patch: { title?: string; color?: string }): Promise<{ ok: boolean; node?: any }> =>
      ipcRenderer.invoke("node:update", { nodeId, ...patch }),
    updateLayout: (nodeId: string, layout: { x: number; y: number; width: number; height: number }): Promise<any> =>
      ipcRenderer.invoke("node:updateLayout", { nodeId, layout }),
    updateLayouts: (items: Array<{ id: string; layout: { x: number; y: number; width: number; height: number } }>): Promise<any> =>
      ipcRenderer.invoke("node:updateLayouts", items),
    setModel: (nodeId: string, model: string | { providerId: string; modelId: string }): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("node:setModel", { nodeId, model }),
    setThinkingLevel: (nodeId: string, thinkingLevel: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("node:setThinkingLevel", { nodeId, thinkingLevel }),
    models: (): Promise<{ id: string; name: string }[]> => ipcRenderer.invoke("node:models"),
    budget: (nodeId: string, preview?: ComposerBudgetPreviewInput): Promise<{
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
    }> =>
      ipcRenderer.invoke("node:budget", preview ? { nodeId, preview } : nodeId),
    trace: (nodeId: string): Promise<any> => ipcRenderer.invoke("node:trace", nodeId),
    metrics: (nodeId: string): Promise<AgentMetricTotals | undefined> => ipcRenderer.invoke("node:metrics", nodeId),
    onTrace: (listener: (snapshot: any) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: any) => listener(snapshot);
      ipcRenderer.on("node:trace:update", handler);
      return () => ipcRenderer.removeListener("node:trace:update", handler);
    },
    selectResearchChoice: (nodeId: string, sourceId: string, optionId: string): Promise<{ ok: boolean; reason?: string }> =>
      ipcRenderer.invoke("node:select-research-choice", { nodeId, sourceId, optionId }),
    createResearchBranch: (nodeId: string, sourceId: string, optionId: string): Promise<any> =>
      ipcRenderer.invoke("node:create-research-branch", { nodeId, sourceId, optionId }),
    reset: (nodeId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("node:reset", nodeId),
    skills: (nodeId: string): Promise<any> => ipcRenderer.invoke("node:skills", nodeId),
    enableSkill: (nodeId: string, skillId: string): Promise<any> =>
      ipcRenderer.invoke("node:enableSkill", { nodeId, skillId }),
    disableSkill: (nodeId: string, skillId: string): Promise<any> =>
      ipcRenderer.invoke("node:disableSkill", { nodeId, skillId }),
    decideApproval: (decision: ApprovalDecision): Promise<{ ok: boolean; reason?: string }> =>
      ipcRenderer.invoke("approval:decide", decision),
    onEvent: (cb: (e: CanvasEvent) => void) => {
      const l = (_: unknown, d: CanvasEvent) => cb(d);
      ipcRenderer.on("canvas:event", l);
      return () => ipcRenderer.removeListener("canvas:event", l);
    },
    liveTurns: (): Promise<LiveTurnSnapshot[]> => ipcRenderer.invoke("turns:list"),
    liveTurn: (nodeId: string): Promise<LiveTurnSnapshot | undefined> => ipcRenderer.invoke("turn:current", nodeId),
    listApprovals: (): Promise<ApprovalRequest[]> => ipcRenderer.invoke("approval:list"),
    onApproval: (cb: (event: ApprovalCenterEvent) => void) => {
      const listener = (_event: unknown, data: ApprovalCenterEvent) => cb(data);
      ipcRenderer.on("canvas:approval", listener);
      return () => ipcRenderer.removeListener("canvas:approval", listener);
    },
    onLiveTurn: (cb: (event: LiveTurnEvent) => void) => {
      const l = (_: unknown, event: LiveTurnEvent) => cb(event);
      ipcRenderer.on("canvas:live-turn", l);
      return () => ipcRenderer.removeListener("canvas:live-turn", l);
    },
  },
  settings: {
    get: (): Promise<any> => ipcRenderer.invoke("settings:get"),
    set: (patch: any): Promise<any> => ipcRenderer.invoke("settings:set", patch),
    setLocale: (locale: "zh-CN" | "en"): void => ipcRenderer.send("settings:locale", locale),
    getPermissions: (): Promise<any> => ipcRenderer.invoke("settings:getPermissions"),
    setPermissions: (patch: any): Promise<any> => ipcRenderer.invoke("settings:setPermissions", patch),
    setGlobalModel: (model: { providerId: string; modelId: string }): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("settings:setGlobalModel", model),
    addProviderModel: (input: any): Promise<{ ok: boolean }> => ipcRenderer.invoke("settings:addProviderModel", input),
    loginProvider: (providerId: string): Promise<any> => ipcRenderer.invoke("settings:loginProvider", providerId),
    cancelLoginProvider: (providerId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("settings:cancelLoginProvider", providerId),
    logoutProvider: (providerId: string): Promise<any> => ipcRenderer.invoke("settings:logoutProvider", providerId),
    respondToAuthPrompt: (response: any): void => { ipcRenderer.send("settings:auth-prompt-response", response); },
    onAuthPrompt: (listener: (prompt: any) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, prompt: any) => listener(prompt);
      ipcRenderer.on("settings:auth-prompt", wrapped);
      return () => ipcRenderer.removeListener("settings:auth-prompt", wrapped);
    },
    onAuthEvent: (listener: (event: any) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, authEvent: any) => listener(authEvent);
      ipcRenderer.on("settings:auth-event", wrapped);
      return () => ipcRenderer.removeListener("settings:auth-event", wrapped);
    },
    deleteProviderModel: (model: { providerId: string; modelId: string }): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("settings:deleteProviderModel", model),
    deleteProvider: (providerId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("settings:deleteProvider", providerId),
    refreshModelCatalog: (): Promise<{ status: string; fetchedAt?: string; providerCount: number; modelCount: number; diagnostics: Array<{ code: string; message: string; field?: string }> }> =>
      ipcRenderer.invoke("settings:refreshModelCatalog"),
    openModelsJson: (): Promise<{ ok: boolean; path: string; error?: string }> =>
      ipcRenderer.invoke("settings:openModelsJson"),
    skills: (projectId?: string): Promise<any> => ipcRenderer.invoke("settings:skills", projectId),
    addSkillSource: (path: string): Promise<any> => ipcRenderer.invoke("settings:addSkillSource", path),
    removeSkillSource: (path: string): Promise<any> => ipcRenderer.invoke("settings:removeSkillSource", path),
    openSkillSource: (path: string): Promise<any> => ipcRenderer.invoke("settings:openSkillSource", path),
  },
  mcp: {
    list: (projectId?: string): Promise<McpSettingsSnapshot> => ipcRenderer.invoke("mcp:list", { projectId }),
    get: (id: string, context?: McpScopeContext): Promise<McpSafeServerDto | undefined> => ipcRenderer.invoke("mcp:get", { id, ...context }),
    save: (config: McpConfigInput, options?: Omit<McpSaveRequest, "config">): Promise<{ ok: boolean; config?: McpConfigInput; issues?: Array<{ code: string; path: string; message: string }> }> => ipcRenderer.invoke("mcp:save", { config, ...options }),
    remove: (id: string, context?: McpScopeContext): Promise<{ ok: boolean }> => ipcRenderer.invoke("mcp:remove", { id, ...context }),
    setEnabled: (id: string, enabled: boolean, context?: McpScopeContext): Promise<{ ok: boolean; config?: McpConfigInput }> => ipcRenderer.invoke("mcp:setEnabled", { id, enabled, ...context }),
    consent: (id: string, revision: number, context?: McpScopeContext): Promise<{ ok: boolean; status: unknown }> => ipcRenderer.invoke("mcp:consent", { id, revision, ...context }),
    test: (id: string, consented?: boolean, context?: McpScopeContext): Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }> => ipcRenderer.invoke("mcp:test", { id, consented, ...context }),
    reconnect: (id: string, consented?: boolean, context?: McpScopeContext): Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }> => ipcRenderer.invoke("mcp:reconnect", { id, consented, ...context }),
    refresh: (id: string, consented?: boolean, context?: McpScopeContext): Promise<{ ok: boolean; status: unknown; catalog?: { revision: number; toolCount: number } }> => ipcRenderer.invoke("mcp:refresh", { id, consented, ...context }),
    onStatus: (listener: (status: unknown) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: unknown) => listener(status);
      ipcRenderer.on("mcp:status", handler);
      return () => ipcRenderer.removeListener("mcp:status", handler);
    },
  },
  memory: {
    list: (arg?: { projectId?: string; includeArchived?: boolean }): Promise<{ records: MemoryRecordDto[]; issues: Array<{ path: string; message: string }>; stats: any }> =>
      ipcRenderer.invoke("memory:list", arg),
    stats: (): Promise<any> => ipcRenderer.invoke("memory:stats"),
    preview: (id: string): Promise<any> => ipcRenderer.invoke("memory:preview", id),
    remember: (input: any): Promise<MemoryRecordDto> => ipcRenderer.invoke("memory:remember", input),
    edit: (arg: { id: string; patch: any }): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:edit", arg),
    restore: (id: string): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:restore", id),
    purge: (id: string): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:purge", id),
    archive: (id: string, reason?: string): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:archive", { id, reason }),
    forget: (id: string, reason?: string): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:forget", { id, reason }),
    approve: (id: string, overrides?: any): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:approve", { id, overrides }),
    reject: (id: string, reason?: string): Promise<MemoryRecordDto | undefined> => ipcRenderer.invoke("memory:reject", { id, reason }),
    autodreamStatus: (): Promise<any> => ipcRenderer.invoke("memory:autodreamStatus"),
    autodreamRun: (): Promise<any> => ipcRenderer.invoke("memory:autodreamRun"),
    autodreamCancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("memory:autodreamCancel"),
    onEvent: (cb: (event: MemoryEvent) => void) => {
      const l = (_: unknown, event: MemoryEvent) => cb(event);
      ipcRenderer.on("memory:event", l);
      return () => ipcRenderer.removeListener("memory:event", l);
    },
  },
  externalAgent: {
    list: (): Promise<ExternalAgentSessionDto[]> => ipcRenderer.invoke("externalAgent:list"),
    models: (arg: { tool: ExternalAgentTool; cwd?: string; forceRefresh?: boolean }): Promise<{
      ok: boolean;
      models?: ExternalModelOption[];
      snapshot?: ExternalModelCatalogSnapshot;
      message?: string;
    }> => ipcRenderer.invoke("externalAgent:models", arg),
    start: (arg: { tool: ExternalAgentTool; cwd: string; model?: string; resume?: string }): Promise<{
      ok: boolean;
      session?: ExternalAgentSessionDto;
      message?: string;
    }> => ipcRenderer.invoke("externalAgent:start", arg),
    prompt: (arg: ExternalPromptInput): Promise<{ ok: boolean; message?: string; reason?: "invalid-images" }> =>
      ipcRenderer.invoke("externalAgent:prompt", arg),
    setModel: (arg: { sessionId: string; model: string }): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke("externalAgent:setModel", arg),
    cancel: (sessionId: string): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke("externalAgent:cancel", { sessionId }),
    respondPermission: (arg: { sessionId: string; requestId: string; optionId?: string | null }): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke("externalAgent:respondPermission", arg),
    answerQuestion: (arg: { sessionId: string; requestId: string; answers: Record<string, string[]> }): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke("externalAgent:answerQuestion", arg),
    stop: (sessionId: string): Promise<{ ok: boolean; message?: string }> =>
      ipcRenderer.invoke("externalAgent:stop", { sessionId }),
    pickDir: (): Promise<{ canceled: boolean; path?: string }> => ipcRenderer.invoke("externalAgent:pickDir"),
    projects: {
      list: (): Promise<ExternalAgentProject[]> => ipcRenderer.invoke("externalAgent:projects:list"),
      discover: (): Promise<{ ok: boolean; candidates?: ExternalAgentProjectCandidate[]; message?: string }> =>
        ipcRenderer.invoke("externalAgent:projects:discover"),
      add: (cwds: string[]): Promise<{ ok: boolean; projects?: ExternalAgentProject[]; message?: string }> =>
        ipcRenderer.invoke("externalAgent:projects:add", { cwds }),
      remove: (cwd: string): Promise<{ ok: boolean; projects?: ExternalAgentProject[]; message?: string }> =>
        ipcRenderer.invoke("externalAgent:projects:remove", { cwd }),
    },
    history: {
      list: (arg: { cwd: string; limit?: number }): Promise<{
        ok: boolean;
        sessions?: ExternalAgentHistorySession[];
        message?: string;
      }> => ipcRenderer.invoke("externalAgent:history:list", arg),
      open: (arg: {
        tool: ExternalAgentTool;
        nativeSessionId: string;
        cwd: string;
        title?: string;
      }): Promise<{
        ok: boolean;
        session?: ExternalAgentSessionDto;
        events?: ExternalAgentEvent[];
        message?: string;
      }> => ipcRenderer.invoke("externalAgent:history:open", arg),
    },
    onEvent: (cb: (e: ExternalAgentEvent) => void) => {
      const l = (_: unknown, d: ExternalAgentEvent) => cb(d);
      ipcRenderer.on("externalAgent:event", l);
      return () => ipcRenderer.removeListener("externalAgent:event", l);
    },
  },
  projects: {
    list: (): Promise<any[]> => ipcRenderer.invoke("project:list"),
    create: (input?: string | { name?: string; sourceRoots?: string[] }): Promise<any> => ipcRenderer.invoke("project:create", input),
    rename: (id: string, name: string): Promise<any> =>
      ipcRenderer.invoke("project:rename", { id, name }),
    delete: (id: string): Promise<any> => ipcRenderer.invoke("project:delete", id),
    pin: (id: string, pinned: boolean): Promise<any> =>
      ipcRenderer.invoke("project:pin", { id, pinned }),
    updateUi: (id: string, ui: { activeSessionId?: string }): Promise<any> =>
      ipcRenderer.invoke("project:updateUi", { id, ui }),
    pickSourceRoot: (): Promise<{ canceled: boolean; path?: string }> =>
      ipcRenderer.invoke("project:pickSourceRoot"),
  },
  files: {
    list: async (request: FileWorkspaceRequest): Promise<FileListResult> =>
      parseFileListResult(await ipcRenderer.invoke("file:list", request)),
    search: async (request: FileSearchRequest): Promise<FileSearchResult> =>
      parseFileSearchResult(await ipcRenderer.invoke("file:search", request)),
    preview: async (request: FileWorkspaceRequest): Promise<FilePreviewResult> =>
      parseFilePreviewResult(await ipcRenderer.invoke("file:preview", request)),
    open: (request: FileWorkspaceRequest): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke("file:open", request),
  },
  artifacts: {
    action: (request: FileArtifactActionRequest): Promise<FileArtifactActionResult> =>
      ipcRenderer.invoke("artifact:action", request),
    readTableData: (id: string): Promise<FileArtifactTableDataResult> =>
      ipcRenderer.invoke("artifact:readTableData", { id }),
    readImageData: (id: string): Promise<FileArtifactImageDataResult> =>
      ipcRenderer.invoke("artifact:readImageData", { id }),
  },
  sessions: {
    list: (projectId: string): Promise<any[]> => ipcRenderer.invoke("session:list", projectId),
    create: (projectId: string, title?: string): Promise<any> =>
      ipcRenderer.invoke("session:create", { projectId, title }),
    rename: (id: string, title: string): Promise<any> =>
      ipcRenderer.invoke("session:rename", { id, title }),
    delete: (id: string): Promise<any> => ipcRenderer.invoke("session:delete", id),
    updateUi: (id: string, ui: { activeNodeId?: string; mode?: "chat" | "canvas" }): Promise<any> =>
      ipcRenderer.invoke("session:updateUi", { id, ui }),
  },
  onMenu: (cb: (action: string) => void) => {
    const l = (_: unknown, action: string) => cb(action);
    ipcRenderer.on("menu:action", l);
    return () => ipcRenderer.removeListener("menu:action", l);
  },
  onFullScreen: (cb: (fullscreen: boolean) => void) => {
    const l = (_: unknown, fullscreen: boolean) => cb(fullscreen);
    ipcRenderer.on("window:fullscreen", l);
    return () => ipcRenderer.removeListener("window:fullscreen", l);
  },
};

contextBridge.exposeInMainWorld("api", api);

export type CanvasApi = typeof api;
