import { registerQueue } from "./queueIpc";
import { existsSync, writeFileSync } from "fs";
import { join } from "path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { dbPath, SqliteStore } from "./store/sqliteStore";
import type { Store } from "./store/store";
import { registerCanvas } from "./canvas";
import { registerExternalAgents } from "./externalAgents/ipc";
import { cleanupLegacyHooks } from "./legacyHooks";
import {
  accessSources,
  keyStorageKind,
  resolveModelConfig,
  saveApiKey,
} from "./settings";
import { addProviderModelConfig, deleteProviderConfig, deleteProviderModelConfig, ensureLoomAgentDefaults, writeGlobalDefaultModel } from "./modelConfig/files";
import { modelsJsonPath } from "./modelConfig/paths";
import { createJsonCredentialStore } from "./modelConfig/credentialStore";
import { ModelRegistry } from "./modelConfig/registry";
import { refreshModelsDevCatalog } from "./modelConfig/catalog/updateService";
import { loadScopedModelSettings, resolveSelectedModel } from "./modelConfig/scopes";
import { platformWindowOptions } from "./windowOptions";
import { addGlobalSkillSource, buildSkillCatalog, openSkillSource, removeGlobalSkillSource } from "./agent/skills";
import { markRendererNotReady, markRendererReady, sendToWindow } from "./ipcSafeSend";
import { DEFAULT_ROOT_TITLE, DEFAULT_SESSION_TITLE } from "../common/titleDefaults";
import { developmentIconPath, PRODUCT_NAME } from "./appBranding";
import { createMemoryRuntime, type MemoryRuntimeService } from "./memory/runtime";
import { createRuntimeMemoryExtractor } from "./memory/llmExtractor";
import type { MemoryWriteInput } from "./memory/types";
import { initializeProjectDirectories } from "./projectDirectory";
import { parseFileSearchRequest, parseFileWorkspaceRequest } from "../common/filePreview";
import { ProjectFileWorkspace } from "./projectFiles/fileWorkspace";
import { assertRendererSender } from "./fileIpcAuthorization";
import { registerMcpIpc } from "./mcp/ipc";
import { FileArtifactRegistry } from "./fileArtifacts";
import {
  parseArtifactActionRequest,
  parseArtifactImageReadRequest,
  parseArtifactTableReadRequest,
} from "../common/fileArtifacts";
import type { AuthEvent, AuthPrompt } from "@earendil-works/pi-ai";
import { createRuntimeModelsFromRegistry } from "./modelConfig/runtimeModels";

// ---------------------------------------------------------------------------
// 主进程：持久化(store) + 设置 + 会话 + 画布引擎(pi 多节点)。
// 模型配置走 models.json / scoped settings。对话/分支画布逻辑在
// canvas.ts（每节点一个 pi Agent + 自定义 convertToLlm 分支上下文装配）。
// ---------------------------------------------------------------------------

let win: BrowserWindow | null = null;
let store: Store;
let queue: ReturnType<typeof registerQueue> | undefined;
function stopExternalQueue(id: string) {
  const target = `external:${id}` as const;
  const active = !!queue?.read(target).active;
  queue?.stop(target);
  return active;
}
let canvas: ReturnType<typeof registerCanvas> | null = null;
let externalAgents: ReturnType<typeof registerExternalAgents> | null = null;
let memory: MemoryRuntimeService | null = null;
let menuLocale: "zh-CN" | "en" = app.getLocale().toLowerCase().startsWith("en") ? "en" : "zh-CN";
let mcpIpcDispose: (() => void) | undefined;
let fileArtifacts: FileArtifactRegistry;
const pendingAuthPrompts = new Map<string, { sender: WebContents; providerId: string; resolve: (value: string) => void; reject: (error: Error) => void; cleanup: () => void }>();
const activeAuthLogins = new Map<string, { controller: AbortController; sender: WebContents }>();

function cancelProviderAuth(providerId: string) {
  activeAuthLogins.get(providerId)?.controller.abort();
  activeAuthLogins.delete(providerId);
  for (const [requestId, pending] of pendingAuthPrompts) {
    if (pending.providerId !== providerId) continue;
    pendingAuthPrompts.delete(requestId);
    pending.cleanup();
    pending.reject(new Error("Authentication cancelled."));
  }
}

// productName 只在 electron-builder 打包时写入 Info.plist；开发态 Electron
// 二进制没有 Info.plist，app.getName() 默认返回 "Electron"，必须显式覆盖。
app.setName(PRODUCT_NAME);
const developmentIcon = developmentIconPath(process.cwd(), app.isPackaged);

function resolvedTheme(): "light" | "dark" {
  const t = store.getSettings().appearance.theme;
  if (t === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  return t;
}

// 让 macOS 原生 vibrancy 材质跟随 app 主题：否则暗色 UI 会叠在亮色毛玻璃上，
// 半透明侧栏透出中间调，文字对比度骤降（表现为「深色模式字体发灰读不清」）。
function applyThemeSource() {
  nativeTheme.themeSource = store.getSettings().appearance.theme;
}

function invalidateAgent() {
  canvas?.invalidate(); // 设置变了 → 丢弃所有节点 Agent，下次发送按新配置重建
}

function registerIpc() {
  const fileWorkspace = new ProjectFileWorkspace(store);
  ipcMain.on("renderer:ready", (event) => {
    const current = win;
    if (!current || current.isDestroyed() || event.sender !== current.webContents) return;
    if (markRendererReady(current)) sendToWindow(() => current, "window:fullscreen", current.isFullScreen());
  });

  // ---- settings ----
  ipcMain.on("settings:locale", (_event, locale: unknown) => {
    menuLocale = locale === "en" ? "en" : "zh-CN";
    invalidateAgent();
    buildMenu();
  });
  ipcMain.on("settings:auth-prompt-response", (event, response: unknown) => {
    if (!response || typeof response !== "object" || event.sender !== win?.webContents) return;
    const payload = response as { requestId?: unknown; value?: unknown; cancelled?: unknown };
    if (typeof payload.requestId !== "string") return;
    const pending = pendingAuthPrompts.get(payload.requestId);
    if (!pending || pending.sender !== event.sender) return;
    pendingAuthPrompts.delete(payload.requestId);
    pending.cleanup();
    if (payload.cancelled) pending.reject(new Error("Authentication cancelled."));
    else pending.resolve(typeof payload.value === "string" ? payload.value : "");
  });
  ipcMain.handle("settings:get", async () => {
    const s = store.getSettings();
    const registry = await ModelRegistry.load();
    const scoped = loadScopedModelSettings({ homeDir: app.getPath("home") });
    const selected = resolveSelectedModel({ registry, scoped });
    return {
      access: s.access,
      appearance: s.appearance,
      monitor: s.monitor,
      skills: s.skills,
      permissions: s.permissions,
      memory: s.memory,
      modelRegistry: registry.toRendererDTO(),
      globalDefaultModel: scoped.globalSettings.defaults?.model,
      // 左上角模型名必须与实际运行模型一致：buildModel 走 resolveSelectedModel
      //（解析 models.json 全局默认），故此处复用同一解析，不再取 resolveModelConfig/env。
      resolvedModel: selected.model ? `${selected.ref.providerId}/${selected.ref.modelId}` : resolveModelConfig(store).model,
      sources: accessSources(store),
      hasKey: selected.available,
      legacyKeyPresent: Boolean(store.getApiKeyEnc()),
      keyStorage: keyStorageKind(),
      resolvedTheme: resolvedTheme(),
    };
  });
  ipcMain.handle("settings:set", (_e, patch) => {
    store.patchSettings(patch ?? {});
    applyThemeSource();
    invalidateAgent();
    if (store.getSettings().memory.enabled) void memory?.initialize();
    return { ok: true, appearance: store.getSettings().appearance, permissions: store.getSettings().permissions };
  });
  ipcMain.handle("settings:getPermissions", () => store.getSettings().permissions);
  ipcMain.handle("settings:setPermissions", (_e, patch) => {
    const next = store.patchSettings({ permissions: patch ?? {} });
    invalidateAgent();
    return { ok: true, permissions: next.permissions };
  });
  ipcMain.handle("settings:setKey", (_e, plain: string) => {
    const r = saveApiKey(store, plain ?? "");
    invalidateAgent();
    return { ok: true, encrypted: r.encrypted };
  });
  ipcMain.handle("settings:openModelsJson", async () => {
    const result = ensureLoomAgentDefaults({ homeDir: app.getPath("home"), legacyApiKeyPresent: Boolean(store.getApiKeyEnc()) });
    const filePath = modelsJsonPath(app.getPath("home"));
    if (!existsSync(filePath)) writeFileSync(filePath, '{\n  "providers": {}\n}\n', "utf-8");
    const error = await shell.openPath(filePath);
    return { ok: !error, path: filePath, error: error || undefined, diagnostics: result.diagnostics };
  });
  ipcMain.handle("settings:setGlobalModel", (_e, model: { providerId: string; modelId: string }) => {
    writeGlobalDefaultModel(app.getPath("home"), model);
    invalidateAgent();
    return { ok: true };
  });
  ipcMain.handle("settings:addProviderModel", (_e, input) => {
    addProviderModelConfig(app.getPath("home"), input);
    invalidateAgent();
    return { ok: true };
  });
  ipcMain.handle("settings:loginProvider", async (event, providerId: unknown) => {
    if (typeof providerId !== "string" || !providerId.trim()) return { ok: false, error: "Invalid provider." };
    const registry = await ModelRegistry.load();
    const provider = registry.listProviders().find((item) => item.id === providerId);
    if (!provider?.authMethods?.some((method) => method.type === "oauth")) return { ok: false, error: "This provider does not support subscription login." };
    cancelProviderAuth(providerId);
    const controller = new AbortController();
    activeAuthLogins.set(providerId, { controller, sender: event.sender });
    try {
      const models = await createRuntimeModelsFromRegistry(registry);
      await models.login(providerId, "oauth", {
        signal: controller.signal,
        prompt: (prompt: AuthPrompt) => {
          const requestId = randomUUID();
          event.sender.send("settings:auth-prompt", { requestId, providerId, prompt });
          return new Promise<string>((resolve, reject) => {
            const onAbort = () => {
              if (pendingAuthPrompts.get(requestId)?.providerId !== providerId) return;
              pendingAuthPrompts.delete(requestId);
              cleanup();
              reject(new Error("Authentication cancelled."));
            };
            const cleanup = () => prompt.signal?.removeEventListener("abort", onAbort);
            pendingAuthPrompts.set(requestId, { sender: event.sender, providerId, resolve, reject, cleanup });
            prompt.signal?.addEventListener("abort", onAbort, { once: true });
            if (prompt.signal?.aborted) onAbort();
          });
        },
        notify: (authEvent: AuthEvent) => {
          if (authEvent.type === "auth_url") void shell.openExternal(authEvent.url);
          event.sender.send("settings:auth-event", { providerId, ...authEvent });
        },
      });
      invalidateAgent();
      return { ok: true, type: "oauth" as const };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Subscription login failed." };
    } finally {
      if (activeAuthLogins.get(providerId)?.controller === controller) activeAuthLogins.delete(providerId);
      for (const [requestId, pending] of pendingAuthPrompts) {
        if (pending.providerId !== providerId) continue;
        pendingAuthPrompts.delete(requestId);
        pending.cleanup();
        pending.reject(new Error("Authentication cancelled."));
      }
    }
  });
  ipcMain.handle("settings:cancelLoginProvider", (_event, providerId: unknown) => {
    if (typeof providerId !== "string" || !providerId.trim()) return { ok: false };
    cancelProviderAuth(providerId);
    return { ok: true };
  });
  ipcMain.handle("settings:logoutProvider", async (_event, providerId: unknown) => {
    if (typeof providerId !== "string" || !providerId.trim()) return { ok: false };
    cancelProviderAuth(providerId);
    const registry = await ModelRegistry.load();
    const models = await createRuntimeModelsFromRegistry(registry);
    await models.logout(providerId);
    invalidateAgent();
    return { ok: true };
  });
  ipcMain.handle("settings:deleteProviderModel", (_e, model: { providerId: string; modelId: string }) => {
    deleteProviderModelConfig(app.getPath("home"), model);
    invalidateAgent();
    return { ok: true };
  });
  ipcMain.handle("settings:deleteProvider", async (_e, providerId: unknown) => {
    if (typeof providerId !== "string" || !providerId.trim()) return { ok: false };
    cancelProviderAuth(providerId);
    deleteProviderConfig(app.getPath("home"), providerId);
    await createJsonCredentialStore(app.getPath("home")).delete(providerId);
    invalidateAgent();
    return { ok: true };
  });
  ipcMain.handle("settings:refreshModelCatalog", async () => {
    const result = await refreshModelsDevCatalog({ homeDir: app.getPath("home"), force: true });
    if (result.status === "updated") invalidateAgent();
    return result;
  });
  ipcMain.handle("settings:skills", () => {
    return buildSkillCatalog({
      settings: store.getSettings(),
      projects: store.listProjects(),
      allProjects: true,
      homeDir: app.getPath("home"),
    });
  });
  ipcMain.handle("settings:addSkillSource", (_e, path: string) => {
    const result = addGlobalSkillSource(store, path);
    invalidateAgent();
    return result;
  });
  ipcMain.handle("settings:removeSkillSource", (_e, path: string) => {
    const result = removeGlobalSkillSource(store, path);
    invalidateAgent();
    return result;
  });
  ipcMain.handle("settings:openSkillSource", async (_e, path: string) => openSkillSource(path));
  mcpIpcDispose = canvas
      ? registerMcpIpc({
        getWin: () => win,
        manager: canvas.mcp.manager,
        provider: canvas.mcp.provider,
        homeDir: app.getPath("home"),
        resolveProject: (projectId) => {
          const project = store.listProjects().find((item) => item.id === projectId);
          const sourceRoot = project?.sourceRoots[0];
          return project && sourceRoot ? { id: project.id, name: project.name, sourceRoot } : undefined;
        },
      })
    : undefined;

  // ---- projects / sessions ----
  const createProject = (input?: string | { name?: string; sourceRoots?: string[] }) => {
    initializeProjectDirectories(typeof input === "string" ? [] : input?.sourceRoots ?? []);
    const project = store.createProject(input);
    const session = store.ensureDefaultSession(project.id);
    store.createNode({ sessionId: session.id, title: DEFAULT_ROOT_TITLE, titleState: "default" });
    void memory?.recordSession();
    return project;
  };
  ipcMain.handle("project:list", () => store.listProjects());
  ipcMain.handle("project:create", (_e, input?: string | { name?: string; sourceRoots?: string[] }) => createProject(input));
  ipcMain.handle("project:rename", (_e, { id, name }) => {
    store.renameProject(id, name);
    return { ok: true };
  });
  ipcMain.handle("project:delete", (_e, id: string) => {
    canvas?.disposeProject(id);
    store.deleteProject(id);
    return { ok: true };
  });
  ipcMain.handle("project:pin", (_e, { id, pinned }) => {
    store.setPinned(id, pinned);
    return { ok: true };
  });
  ipcMain.handle("project:updateUi", (_e, { id, ui }) => {
    store.updateProjectUi?.(id, ui);
    return { ok: true };
  });
  ipcMain.handle("project:pickSourceRoot", async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      title: "选择项目文件夹",
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return { canceled: result.canceled, path: result.filePaths[0] };
  });
  ipcMain.handle("file:list", (event, request: unknown) => {
    assertRendererSender(event, win);
    return fileWorkspace.list(parseFileWorkspaceRequest(request));
  });
  ipcMain.handle("file:search", (event, request: unknown) => {
    assertRendererSender(event, win);
    return fileWorkspace.search(parseFileSearchRequest(request));
  });
  ipcMain.handle("file:preview", (event, request: unknown) => {
    assertRendererSender(event, win);
    return fileWorkspace.preview(parseFileWorkspaceRequest(request));
  });
  ipcMain.handle("file:open", async (event, request: unknown) => {
    assertRendererSender(event, win);
    const filePath = await fileWorkspace.absoluteFilePath(parseFileWorkspaceRequest(request));
    const error = await shell.openPath(filePath);
    return { ok: !error, error: error || undefined };
  });
  ipcMain.handle("artifact:action", async (event, request: unknown) => {
    assertRendererSender(event, win);
    const parsed = parseArtifactActionRequest(request);
    const resolved = fileArtifacts.resolve(parsed.id, parsed.action);
    if (!resolved.ok) return { ok: false, error: resolved.error, message: resolved.message };
    if (parsed.action === "preview") return { ok: true, preview: resolved.record.project };
    if (parsed.action === "reveal") {
      shell.showItemInFolder(resolved.record.absolutePath);
      return { ok: true };
    }
    const error = await shell.openPath(resolved.record.absolutePath);
    return { ok: !error, error: error ? "open-failed" : undefined, message: error || undefined };
  });
  ipcMain.handle("artifact:readTableData", async (event, request: unknown) => {
    assertRendererSender(event, win);
    const parsed = parseArtifactTableReadRequest(request);
    return fileArtifacts.readTableData(parsed.id);
  });
  ipcMain.handle("artifact:readImageData", async (event, request: unknown) => {
    assertRendererSender(event, win);
    const parsed = parseArtifactImageReadRequest(request);
    return fileArtifacts.readImageData(parsed.id);
  });
  ipcMain.handle("session:list", (_e, projectId: string) => {
    return store.listSessions(projectId);
  });
  ipcMain.handle("session:create", (_e, { projectId, title }: { projectId: string; title?: string }) => {
    const session = store.createSession(projectId, title ?? DEFAULT_SESSION_TITLE, { titleState: title ? "manual" : "default" });
    store.createNode({ sessionId: session.id, title: DEFAULT_ROOT_TITLE, titleState: "default" });
    void memory?.recordSession();
    return session;
  });
  ipcMain.handle("session:rename", (_e, { id, title }: { id: string; title: string }) => {
    store.renameSession(id, title, { titleState: "manual" });
    return { ok: true };
  });
  ipcMain.handle("session:delete", (_e, id: string) => {
    const session = store.getSession(id);
    if (!session) return { ok: false };
    canvas?.disposeSession(id);
    store.deleteSession(id);
    return { ok: true };
  });
  ipcMain.handle("session:updateUi", (_e, { id, ui }: { id: string; ui: { activeNodeId?: string; mode?: "chat" | "canvas" } }) => {
    store.updateSessionUi?.(id, ui);
    return { ok: true };
  });

  // ---- cross-session long-term memory ------------------------------------
  const assertMemoryProjectScope = (scope: MemoryWriteInput["scope"] | undefined) => {
    if (scope?.kind === "project" && !store.listProjects().some((project) => project.id === scope.projectId)) {
      throw new Error("记忆所属项目不存在。");
    }
  };
  ipcMain.handle("memory:list", async (_e, arg: { projectId?: string; includeArchived?: boolean } = {}) => {
    if (!memory) return { records: [], issues: [], stats: await Promise.resolve({ active: 0, candidates: 0, archived: 0, stale: 0, conflicted: 0, issues: 0 }) };
    const scan = await memory.list(arg.projectId, arg.includeArchived);
    return { ...scan, stats: await memory.stats() };
  });
  ipcMain.handle("memory:stats", () => memory?.stats() ?? { active: 0, candidates: 0, archived: 0, stale: 0, conflicted: 0, issues: 0 });
  ipcMain.handle("memory:preview", (_e, id: string) => memory?.preview(id));
  ipcMain.handle("memory:remember", (_e, input: MemoryWriteInput) => {
    assertMemoryProjectScope(input?.scope);
    return memory?.remember(input);
  });
  ipcMain.handle("memory:edit", (_e, arg: { id: string; patch: Partial<MemoryWriteInput> }) => {
    assertMemoryProjectScope(arg?.patch?.scope);
    return memory?.edit(arg.id, arg.patch);
  });
  ipcMain.handle("memory:restore", (_e, id: string) => memory?.restore(id));
  ipcMain.handle("memory:purge", (_e, id: string) => memory?.purge(id));
  ipcMain.handle("memory:archive", (_e, arg: { id: string; reason?: string }) => memory?.archive(arg.id, arg.reason));
  ipcMain.handle("memory:forget", (_e, arg: { id: string; reason?: string }) => memory?.forget(arg.id, arg.reason));
  ipcMain.handle("memory:approve", (_e, arg: { id: string; overrides?: Parameters<MemoryRuntimeService["approveCandidate"]>[1] }) => {
    assertMemoryProjectScope(arg?.overrides?.scope);
    return memory?.approveCandidate(arg.id, arg.overrides);
  });
  ipcMain.handle("memory:reject", (_e, arg: { id: string; reason?: string }) => memory?.rejectCandidate(arg.id, arg.reason));
  ipcMain.handle("memory:autodreamStatus", () => memory?.autoDreamStatus());
  ipcMain.handle("memory:autodreamRun", () => memory?.maybeRunAutoDream());
  ipcMain.handle("memory:autodreamCancel", () => {
    memory?.cancelAutoDream();
    return { ok: true };
  });
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const en = menuLocale === "en";
  const menuAction = (name: string) => () => sendToWindow(() => win, "menu:action", name);
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    {
      label: en ? "File" : "文件",
      submenu: [
        { label: en ? "New project" : "新建项目", accelerator: "CmdOrCtrl+Shift+N", click: menuAction("new-project") },
        { label: en ? "New session" : "新建会话", accelerator: "CmdOrCtrl+N", click: menuAction("new-session") },
        { type: "separator" as const },
        { label: en ? "Settings…" : "设置…", accelerator: "CmdOrCtrl+,", click: menuAction("settings") },
        isMac ? { role: "close" as const } : { role: "quit" as const },
      ],
    },
    { role: "editMenu" as const },
    {
      label: en ? "View" : "视图",
      submenu: [
        { label: en ? "Toggle sidebar" : "切换侧栏", accelerator: "CmdOrCtrl+\\", click: menuAction("toggle-sidebar") },
        { type: "separator" as const },
        { label: en ? "Project" : "项目", accelerator: "CmdOrCtrl+1", click: menuAction("surface:project") },
        { label: en ? "Observatory" : "工作站", accelerator: "CmdOrCtrl+2", click: menuAction("surface:observatory") },
        { type: "separator" as const },
        { role: "toggleDevTools" as const },
        { role: "resetZoom" as const },
      ],
    },
    { role: "windowMenu" as const },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    title: PRODUCT_NAME,
    icon: developmentIcon,
    width: 1160,
    height: 780,
    minWidth: 800,
    minHeight: 560,
    show: false,
    autoHideMenuBar: process.platform === "win32",
    ...platformWindowOptions(process.platform, resolvedTheme() === "dark"),
    webPreferences: { preload: join(__dirname, "../preload/index.js"), sandbox: false },
  });
  const windowRef = win;
  markRendererNotReady(windowRef);
  const editableContextMenu = Menu.buildFromTemplate([
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { role: "selectAll" },
  ]);
  windowRef.webContents.on("context-menu", (event, params) => {
    const inputFieldType = (params as typeof params & { inputFieldType?: string }).inputFieldType;
    const isTextEditor = params.isEditable || inputFieldType === "plainText" || inputFieldType === "password";
    if (!isTextEditor) return;
    event.preventDefault();
    editableContextMenu.popup({ window: windowRef, frame: params.frame ?? undefined });
  });
  if (store && !externalAgents) externalAgents = registerExternalAgents({ stopQueue: stopExternalQueue, getWin: () => win, store });
  win.on("ready-to-show", () => {
    win?.show();
    void refreshModelsDevCatalog({ homeDir: app.getPath("home") }).then((result) => {
      if (result.status === "updated") invalidateAgent();
    });
  });
  // 阻止 HTML <title> 覆盖 BrowserWindow title，保持标题栏始终为产品名。
  win.on("page-title-updated", (e) => e.preventDefault());
  // 全屏时 macOS 隐藏红绿灯，渲染层据此把侧栏开关移到左缘、收掉预留内边距。
  const emitFullScreen = () => sendToWindow(() => windowRef, "window:fullscreen", windowRef.isFullScreen());
  win.on("enter-full-screen", emitFullScreen);
  win.on("leave-full-screen", emitFullScreen);
  win.webContents.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) { queue?.releaseEditors(); markRendererNotReady(windowRef); }
  });
  win.webContents.on("render-process-gone", () => markRendererNotReady(windowRef));
  win.webContents.on("destroyed", () => markRendererNotReady(windowRef));
  win.on("closed", () => {
    markRendererNotReady(windowRef);
    queue?.releaseEditors();
    void externalAgents?.stop();
    externalAgents = null;
    win = null;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, "../renderer/index.html"));
}

app.whenReady().then(() => {
  // 开发态更新 Dock 图标（正式包由 electron-builder 写入 bundle，无需此调用）
  if (process.platform === "darwin" && developmentIcon) app.dock?.setIcon(developmentIcon);
  const sqlite = new SqliteStore(dbPath(app.getPath("userData")));
  store = sqlite;
  cleanupLegacyHooks(app.getPath("home"));
  memory = createMemoryRuntime({
    getWin: () => win,
    homeDir: app.getPath("home"),
    settings: () => store.getSettings().memory,
    extractor: createRuntimeMemoryExtractor({ loadRegistry: () => ModelRegistry.load() }),
  });
  void memory.initialize();
  ensureLoomAgentDefaults({ homeDir: app.getPath("home"), legacyApiKeyPresent: Boolean(store.getApiKeyEnc()) });
  applyThemeSource();
  fileArtifacts = new FileArtifactRegistry();
  canvas = registerCanvas({
    observeTurn: (id, result) => queue?.observe(`node:${id}`, result),
    stopQueue: id => queue?.stop(`node:${id}`),
    queueBusy: id => {
      const q = queue?.read(`node:${id}`);
      return !!(q?.active || q?.items.length || q?.paused);
    },
    getWin: () => win, store, userDataDir: app.getPath("userData"), homeDir: app.getPath("home"), memory, fileArtifacts, getLocale: () => menuLocale });
  externalAgents = registerExternalAgents({ stopQueue: stopExternalQueue, getWin: () => win, store });
  queue = registerQueue(sqlite, canvas, () => externalAgents, () => win);
  registerIpc();
  buildMenu();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  mcpIpcDispose?.();
  mcpIpcDispose = undefined;
  void canvas?.closeMcp();
  void externalAgents?.stop();
  externalAgents = null;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
