import type { ComposerBudgetImage } from "../../common/composerBudget";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import type {
  BranchSource,
  ExternalAgentHistorySession,
  ExternalAgentProject,
  ExternalAgentTool,
  ProjectMeta,
  SessionMeta,
  SettingsPayload,
} from "./env";
import {
  addExternalSession,
  applyExternalEvent,
  initialExternalAgentState,
  seedExternalHistory,
  type ExternalAgentUiState,
} from "./workbench/externalAgentState";
import Sidebar from "./Sidebar";
import { CanvasLayoutProvider } from "./canvas/CanvasLayoutContext";
import { AppChrome, TitlebarProvider } from "./titlebar/Titlebar";
import { Workbench } from "./workbench/Workbench";
import { Modal, ModalPanel } from "./ui/dialogs";
import { CreateProjectDialog } from "./project/CreateProjectDialog";
import { buttonClassName } from "./ui/styles";
import { isBrowserSidebarShortcut } from "./titlebar/sidebarState";
import { useAppShellController } from "./titlebar/useAppShellController";
import { SURFACES, type SurfaceCtx } from "./surfaces";
import {
  selectProjects,
  selectSessionsForProject,
  useWorkspaceStore,
} from "./workspace/store";
import { connectLiveTurnBridge } from "./workspace/liveTurnBridge";
import { connectTodoPlanBridge } from "./workspace/todoPlanBridge";
import { connectApprovalBridge } from "./workspace/approvalBridge";
import { ApprovalCenter } from "./workspace/ApprovalCenter";
import { useI18n } from "./i18n/I18nProvider";
import { readStoredSettingsSection, SETTINGS_SECTION_STORAGE_KEY, type SettingsSectionId } from "./settings/settingsNavigation";

export default function App() {
  const { t } = useI18n();
  const [activeSurface, setActiveSurface] = useState("project");
  const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSectionId>(readStoredSettingsSection);
  const [settingsSectionState, setSettingsSectionState] = useState<import("./surfaces").SettingsSectionState | null>(null);
  const [pendingSettingsSection, setPendingSettingsSection] = useState<SettingsSectionId | null>(null);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const projects = useWorkspaceStore(useShallow(selectProjects));
  const activeProjectId = useWorkspaceStore((state) => state.activeProjectId);
  const sessions = useWorkspaceStore(useShallow((state) => selectSessionsForProject(state, state.activeProjectId)));
  const activeSessionId = useWorkspaceStore((state) => state.activeSessionId);
  const activeNodeId = useWorkspaceStore((state) => state.activeNodeId);
  const hydrateProjects = useWorkspaceStore((state) => state.hydrateProjects);
  const hydrateSessions = useWorkspaceStore((state) => state.hydrateSessions);
  const selectProject = useWorkspaceStore((state) => state.selectProject);
  const selectSession = useWorkspaceStore((state) => state.selectSession);
  const selectNode = useWorkspaceStore((state) => state.selectNode);
  const [sessionMode, setSessionMode] = useState<"chat" | "canvas" | null>(null);
  const [focusMessageSeq, setFocusMessageSeq] = useState<number | null>(null);
  const sessionUiStateRef = useRef(new Map<string, { nodeId: string | null; mode: "chat" | "canvas" | null }>());
  const previousSessionIdRef = useRef<string | null>(null);
  const sessionLoadRequestRef = useRef(0);
  const pendingProjectIdRef = useRef<string | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [externalAgents, setExternalAgents] = useState<ExternalAgentUiState>({
    sessions: [],
    events: {},
    activeId: null,
  });
  const [externalProjects, setExternalProjects] = useState<ExternalAgentProject[]>([]);
  const [externalHistory, setExternalHistory] = useState<Record<string, ExternalAgentHistorySession[]>>({});
  const [externalHistoryLoading, setExternalHistoryLoading] = useState<Record<string, boolean>>({});
  const externalHistoryInflight = useRef(new Set<string>());
  const [fullscreen, setFullscreen] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(() => localStorage.getItem("loom:workbench:open") === "1");
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const shellController = useAppShellController({
    toggleRef: sidebarToggleRef,
    sidebarContentRef,
  });

  const reloadSettings = useCallback(async () => {
    if (!window.api) {
      // 浏览器预览（无 Electron 桥）：用假数据渲染外壳
      setSettings({
        access: { provider: "anthropic", baseUrl: "", model: "" },
        appearance: { theme: "light", density: "comfortable" },
        monitor: { notify: true },
        skills: { globalSources: [] },
        permissions: {
          profile: "auto-edit",
          sandboxMode: "workspace-write",
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          networkAccess: false,
          writableRoots: [],
          commandOutputLimit: 64_000,
        },
        memory: { enabled: false, backgroundExtraction: false, autoDream: false },
        sources: { baseUrl: "default", model: "default", key: "none" },
        hasKey: false,
        keyStorage: "local",
        resolvedModel: "claude-sonnet-4-5",
        resolvedTheme: "light",
      });
      setTheme("light");
      return;
    }
    const s = await window.api.settings.get();
    setSettings(s);
    setTheme(s.resolvedTheme);
  }, []);

  const reloadProjects = useCallback(async () => {
    if (!window.api) {
      const demo: ProjectMeta[] = [
        { id: "project_demo", name: "理解 Transformer", createdAt: 0, updatedAt: 0, pinned: true, order: 0 },
        { id: "project_demo2", name: "freqtrade 策略研究", createdAt: 0, updatedAt: 0, pinned: false, order: 1 },
      ];
      hydrateProjects(demo);
      return demo;
    }
    const list = await window.api.projects.list();
    hydrateProjects(list);
    return list;
  }, [hydrateProjects]);

  const reloadSessions = useCallback(async (projectId: string | null = activeProjectId) => {
    const requestId = ++sessionLoadRequestRef.current;
    if (!projectId) {
      return [];
    }
    if (!window.api) {
      const demo: SessionMeta[] = [
        { id: `${projectId}:session-main`, projectId, title: "新会话", createdAt: 0, updatedAt: 0, order: 0 },
        { id: `${projectId}:session-notes`, projectId, title: "实验记录", createdAt: 0, updatedAt: 0, order: 1 },
      ];
      hydrateSessions(projectId, demo);
      return demo;
    }
    const list = await window.api.sessions.list(projectId);
    if (requestId !== sessionLoadRequestRef.current) return list;
    hydrateSessions(projectId, list);
    return list;
  }, [activeProjectId, hydrateSessions]);

  useEffect(() => {
    reloadSettings();
    reloadProjects();
  }, [reloadSettings, reloadProjects]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    reloadSessions(activeProjectId);
  }, [activeProjectId, reloadSessions]);

  useEffect(() => {
    const previous = previousSessionIdRef.current;
    if (activeSessionId && previous !== activeSessionId) {
      const saved = sessionUiStateRef.current.get(activeSessionId);
      const persisted = useWorkspaceStore.getState().sessionsById[activeSessionId]?.ui;
      selectNode(saved?.nodeId ?? persisted?.activeNodeId ?? null);
      setSessionMode(saved?.mode ?? persisted?.mode ?? null);
    }
    previousSessionIdRef.current = activeSessionId;
  }, [activeSessionId, selectNode]);

  const updateSessionUi = useCallback((patch: { activeNodeId?: string; mode?: "chat" | "canvas" }) => {
    const updateUi = window.api?.sessions?.updateUi;
    if (!activeSessionId || !updateUi) return;
    void updateUi(activeSessionId, patch);
  }, [activeSessionId]);

  const setPersistedSessionMode = useCallback((mode: "chat" | "canvas") => {
    setSessionMode(mode);
    if (activeSessionId) {
      sessionUiStateRef.current.set(activeSessionId, {
        nodeId: useWorkspaceStore.getState().activeNodeId,
        mode,
      });
    }
    updateSessionUi({ mode });
  }, [activeSessionId, updateSessionUi]);

  const setPersistedActiveNode = useCallback((nodeId: string | null) => {
    selectNode(nodeId);
    if (activeSessionId && nodeId) {
      const remembered = sessionUiStateRef.current.get(activeSessionId);
      const persisted = useWorkspaceStore.getState().sessionsById[activeSessionId]?.ui;
      sessionUiStateRef.current.set(activeSessionId, {
        nodeId,
        mode: sessionMode ?? remembered?.mode ?? persisted?.mode ?? null,
      });
      updateSessionUi({ activeNodeId: nodeId });
    }
  }, [activeSessionId, selectNode, sessionMode, updateSessionUi]);

  useEffect(() => {
    const updateUi = window.api?.projects?.updateUi;
    if (activeProjectId && activeSessionId && updateUi) {
      void updateUi(activeProjectId, { activeSessionId });
    }
  }, [activeProjectId, activeSessionId]);

  useEffect(() => {
    if (!window.api?.externalAgent) return;
    let cancelled = false;
    window.api.externalAgent.list().then((sessions) => {
      if (!cancelled) setExternalAgents(initialExternalAgentState(sessions));
    });
    const off = window.api.externalAgent.onEvent((event) => {
      setExternalAgents((state) => applyExternalEvent(state, event));
    });
    window.api.externalAgent.projects.list().then((projects) => {
      if (!cancelled) setExternalProjects(projects);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  // 全屏进出：macOS 全屏后无红绿灯，通知 chrome 调整开关位置。
  useEffect(() => {
    if (!window.api?.onFullScreen) return;
    return window.api.onFullScreen(setFullscreen);
  }, []);

  useEffect(() => {
    if (!window.api?.canvas) return;
    const stopLive = connectLiveTurnBridge(window.api.canvas);
    const stopTodo = connectTodoPlanBridge(window.api.canvas);
    const approvalApi = window.api.canvas as unknown as { onApproval?: typeof window.api.canvas.onApproval; listApprovals?: typeof window.api.canvas.listApprovals };
    const stopApproval = typeof approvalApi.onApproval === "function" && typeof approvalApi.listApprovals === "function"
      ? connectApprovalBridge(approvalApi as Required<typeof approvalApi>)
      : () => undefined;
    return () => { stopLive(); stopTodo(); stopApproval(); };
  }, []);

  const discoverExternalProjects = useCallback(async () => {
    const api = window.api?.externalAgent?.projects;
    if (!api) return { ok: false, message: "项目发现不可用。" };
    return api.discover();
  }, []);

  const addExternalProjects = useCallback(async (cwds: string[]) => {
    const api = window.api?.externalAgent?.projects;
    if (!api) return { ok: false, message: "项目发现不可用。" };
    const result = await api.add(cwds);
    if (result.ok && result.projects) setExternalProjects(result.projects);
    return { ok: result.ok, ...(result.message ? { message: result.message } : {}) };
  }, []);

  const removeExternalProject = useCallback(async (cwd: string) => {
    const api = window.api?.externalAgent?.projects;
    if (!api) return { ok: false, message: "项目不可用。" };
    const result = await api.remove(cwd);
    if (result.ok && result.projects) setExternalProjects(result.projects);
    return { ok: result.ok, ...(result.message ? { message: result.message } : {}) };
  }, []);

  const loadExternalHistory = useCallback(async (cwd: string) => {
    const api = window.api?.externalAgent?.history;
    if (!api) return [];
    if (externalHistory[cwd] || externalHistoryInflight.current.has(cwd)) return externalHistory[cwd] ?? [];
    externalHistoryInflight.current.add(cwd);
    setExternalHistoryLoading((state) => ({ ...state, [cwd]: true }));
    try {
      const result = await api.list({ cwd });
      if (result.ok && result.sessions) {
        setExternalHistory((state) => ({ ...state, [cwd]: result.sessions! }));
        return result.sessions;
      }
      return [];
    } finally {
      externalHistoryInflight.current.delete(cwd);
      setExternalHistoryLoading((state) => ({ ...state, [cwd]: false }));
    }
  }, [externalHistory]);

  const openExternalHistory = useCallback(async (input: {
    tool: ExternalAgentTool;
    nativeSessionId: string;
    cwd: string;
    title?: string;
  }) => {
    const api = window.api?.externalAgent?.history;
    if (!api) return { ok: false, message: "历史会话不可用。" };
    const result = await api.open(input);
    if (result.ok && result.session) {
      setExternalAgents((state) =>
        seedExternalHistory(state, result.session!, result.events ?? []),
      );
    }
    return {
      ok: result.ok,
      ...(result.session ? { sessionId: result.session.id } : {}),
      ...(result.message ? { message: result.message } : {}),
    };
  }, []);

  const startExternalAgent = useCallback(async (tool: ExternalAgentTool, cwd: string, model?: string) => {
    if (!window.api?.externalAgent) return { ok: false, message: "外部 agent 不可用。" };
    const result = await window.api.externalAgent.start({ tool, cwd, model });
    if (result.ok && result.session) {
      setExternalAgents((state) => addExternalSession(state, result.session!));
      // 启动会隐式加入项目。
      void window.api.externalAgent.projects.list().then(setExternalProjects);
    }
    return { ok: result.ok, ...(result.message ? { message: result.message } : {}) };
  }, []);

  const pickExternalAgentDir = useCallback(async () => {
    const picker = window.api?.externalAgent?.pickDir ?? window.api?.projects?.pickSourceRoot;
    if (!picker) return undefined;
    const result = await picker();
    return result.canceled || !result.path ? undefined : result.path;
  }, []);

  const listExternalAgentModels = useCallback(
    async (tool: ExternalAgentTool, cwd?: string, options?: { forceRefresh?: boolean }) => {
      if (!window.api?.externalAgent?.models) return { ok: false, message: "模型列表不可用。" };
      return window.api.externalAgent.models({
        tool,
        ...(cwd ? { cwd } : {}),
        ...(options?.forceRefresh ? { forceRefresh: true } : {}),
      });
    },
    [],
  );

  const setExternalAgentModel = useCallback(async (id: string, model: string) => {
    if (!window.api?.externalAgent?.setModel) return { ok: false, message: "模型切换不可用。" };
    return window.api.externalAgent.setModel({ sessionId: id, model });
  }, []);

  const stopExternalAgent = useCallback(async (id: string) => {
    return window.api?.externalAgent?.stop(id);
  }, []);

  const cancelExternalAgent = useCallback(async (id: string) => {
    return window.api?.externalAgent?.cancel(id);
  }, []);

  const promptExternalAgent = useCallback(async (id: string, text: string, images?: ComposerBudgetImage[]) => {
    if (!window.api?.externalAgent) return { ok: false, message: "外部 agent 不可用。" };
    const result = await window.api.externalAgent.prompt({ sessionId: id, text, ...(images?.length ? { images } : {}) });
    return result.reason === "invalid-images" ? { ok: false, message: t("composer.invalidImages") } : result;
  }, [t]);

  const respondExternalAgentPermission = useCallback(
    async (id: string, requestId: string, optionId: string | null) => {
      return window.api?.externalAgent?.respondPermission({ sessionId: id, requestId, optionId });
    },
    [],
  );

  const answerExternalAgentQuestion = useCallback(
    async (id: string, requestId: string, answers: Record<string, string[]>) => {
      return window.api?.externalAgent?.answerQuestion({ sessionId: id, requestId, answers });
    },
    [],
  );

  const createProject = useCallback(async (input?: { name?: string; sourceRoots?: string[] }) => {
    if (!window.api) return;
    const project = await window.api.projects.create(input);
    await reloadProjects();
    selectProject(project.id);
    setActiveSurface("project");
  }, [reloadProjects, selectProject]);

  const openCreateProject = useCallback(() => {
    setCreateProjectOpen(true);
  }, []);

  const pickProjectFolder = useCallback(async () => {
    const picker = window.api?.projects?.pickSourceRoot ?? window.api?.externalAgent?.pickDir;
    if (!picker) throw new Error("当前窗口未暴露目录选择器，请重启应用后再试。");
    const result = await picker();
    return result.canceled || !result.path ? undefined : result.path;
  }, []);

  const createSession = useCallback(async (projectId?: string) => {
    const targetProjectId = projectId ?? activeProjectId;
    if (!window.api || !targetProjectId) return;
    const session = await window.api.sessions.create(targetProjectId);
    await reloadSessions(targetProjectId);
    selectProject(targetProjectId);
    selectSession(session.id);
    setActiveSurface("project");
  }, [activeProjectId, reloadSessions, selectProject, selectSession]);

  const createChatBranch = useCallback(async (sourceNodeId: string, sourceSeq: number) => {
    if (!window.api) return;
    const result = await window.api.canvas.branchFromMessage({ nodeId: sourceNodeId, sourceSeq, mode: "new-session" });
    if (!result.ok || !result.sessionId) throw new Error(result.reason ?? "创建新聊天分支失败");
    const projectId = result.source?.projectId ?? activeProjectId;
    if (projectId) {
      await reloadSessions(projectId);
      selectProject(projectId);
    }
    sessionUiStateRef.current.set(result.sessionId, { nodeId: result.nodeId ?? null, mode: "chat" });
    setFocusMessageSeq(null);
    selectSession(result.sessionId);
    setSessionMode("chat");
    selectNode(result.nodeId ?? null);
    setActiveSurface("project");
  }, [activeProjectId, reloadSessions, selectNode, selectProject, selectSession]);

  const returnToBranchSource = useCallback(async (source: BranchSource) => {
    const sourceSessions = await reloadSessions(source.projectId);
    // A source session may have been deleted after this branch was created.
    // Keep the derived chat usable instead of navigating to an empty surface.
    if (!sourceSessions.some((session) => session.id === source.sessionId)) return;
    selectProject(source.projectId);
    sessionUiStateRef.current.set(source.sessionId, { nodeId: source.nodeId, mode: "chat" });
    selectSession(source.sessionId);
    setSessionMode("chat");
    selectNode(source.nodeId);
    setFocusMessageSeq(source.messageSeq);
    setActiveSurface("project");
  }, [reloadSessions, selectNode, selectProject, selectSession]);

  // 原生菜单动作
  useEffect(() => {
    if (!window.api) return;
    return window.api.onMenu((action) => {
      if (action === "new-project") openCreateProject();
      else if (action === "new-session") createSession();
      else if (action === "settings") setActiveSurface("settings");
      else if (action === "surface:project") setActiveSurface("project");
      else if (action === "surface:observatory") setActiveSurface("observatory");
      else if (action === "surface:memory") {
        setActiveSettingsSection("memory");
        localStorage.setItem(SETTINGS_SECTION_STORAGE_KEY, "memory");
        setActiveSurface("settings");
      }
      else if (action === "toggle-sidebar") shellController.requestToggle("menu");
    });
  }, [createSession, openCreateProject, shellController.requestToggle]);

  useEffect(() => {
    if (window.api) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isBrowserSidebarShortcut(event)) return;
      event.preventDefault();
      shellController.requestToggle("browser");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shellController.requestToggle]);

  const toggleTheme = useCallback(async () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    if (!window.api) return;
    await window.api.settings.set({ appearance: { theme: next } });
    reloadSettings();
  }, [theme, reloadSettings]);

  const bumpProjectTree = useCallback(() => {
    setTreeVersion((v) => v + 1);
    if (activeProjectId) void reloadSessions(activeProjectId);
  }, [activeProjectId, reloadSessions]);

  const commitSettingsSection = useCallback((section: SettingsSectionId) => {
    setActiveSettingsSection(section);
    localStorage.setItem(SETTINGS_SECTION_STORAGE_KEY, section);
    setSettingsSectionState(null);
    setPendingSettingsSection(null);
  }, []);

  const selectSettingsSection = useCallback((section: SettingsSectionId) => {
    if (section === activeSettingsSection) return;
    if (settingsSectionState?.dirty) {
      setPendingSettingsSection(section);
      return;
    }
    commitSettingsSection(section);
  }, [activeSettingsSection, commitSettingsSection, settingsSectionState]);

  const ctx: SurfaceCtx = {
    projects,
    sessions,
    activeProjectId,
    activeSessionId,
    openCreateProject,
    createSession,
    goSettings: () => setActiveSurface("settings"),
    settings,
    reloadSettings,
    theme,
    activeNodeId,
    setActiveNodeId: setPersistedActiveNode,
    sessionMode,
    setSessionMode: setPersistedSessionMode,
    focusMessageSeq,
    treeVersion,
    bumpTreeVersion: bumpProjectTree,
    externalAgentSessions: externalAgents.sessions,
    externalAgentEvents: externalAgents.events,
    activeExternalAgentId: externalAgents.activeId,
    setActiveExternalAgentId: (id) => setExternalAgents((state) => ({ ...state, activeId: id })),
    pickExternalAgentDir,
    startExternalAgent,
    stopExternalAgent,
    listExternalAgentModels: typeof window.api?.externalAgent?.models === "function" ? listExternalAgentModels : undefined,
    setExternalAgentModel,
    cancelExternalAgent,
    promptExternalAgent,
    respondExternalAgentPermission,
    answerExternalAgentQuestion,
    externalAgentProjects: externalProjects,
    externalAgentHistory: externalHistory,
    externalAgentHistoryLoading: externalHistoryLoading,
    discoverExternalProjects,
    addExternalProjects,
    removeExternalProject,
    loadExternalHistory,
    openExternalHistory,
    createChatBranch,
    returnToBranchSource,
    settingsSection: activeSettingsSection,
    setSettingsSection: selectSettingsSection,
    setSettingsSectionState,
  };

  const Active = SURFACES.find((s) => s.id === activeSurface) ?? SURFACES[0];
  const defaultTitlebar = useMemo(() => ({ title: Active.translationKey ? t(Active.translationKey) : Active.label }), [Active.label, Active.translationKey, t]);
  const platform = window.api?.platform ?? "browser";
  useEffect(() => localStorage.setItem("loom:workbench:open", workbenchOpen ? "1" : "0"), [workbenchOpen]);

  return (
    <TitlebarProvider defaultDescriptor={defaultTitlebar}>
      <CanvasLayoutProvider>
        <div className="app" data-platform={platform}>
          <div id="app-overlay-root" className="app-overlay-root chrome-no-drag" />
          <ApprovalCenter />
          <AppChrome
            shell={shellController.shell}
            platform={platform}
            fullscreen={fullscreen}
            toggleRef={sidebarToggleRef}
            sidebarContentRef={sidebarContentRef}
            onToggleSidebar={() => shellController.requestToggle("button")}
            onTransitionComplete={shellController.completeTransition}
            sidebar={
              <Sidebar
                activeSurface={activeSurface}
                setSurface={setActiveSurface}
                ctx={ctx}
                onSelectSession={async (id) => {
                  setFocusMessageSeq(null);
                  selectSession(id);
                  if (sessionMode !== "canvas") {
                    return;
                  }
                  const nodes = window.api ? await window.api.canvas.list(id) : [];
                  const root = nodes.find((node) => !node.parentId) ?? nodes[0];
                  selectNode(root?.id ?? null);
                }}
                onFocusNode={(sessionId, nodeId) => {
                  setFocusMessageSeq(null);
                  const session = useWorkspaceStore.getState().sessionsById[sessionId];
                  const remembered = sessionUiStateRef.current.get(sessionId);
                  const nextMode = sessionId === activeSessionId
                    ? sessionMode ?? remembered?.mode ?? session?.ui?.mode ?? "chat"
                    : remembered?.mode ?? session?.ui?.mode ?? "chat";
                  sessionUiStateRef.current.set(sessionId, { nodeId, mode: nextMode });
                  const nextProjectId = session?.projectId ?? pendingProjectIdRef.current;
                  pendingProjectIdRef.current = null;
                  if (nextProjectId) selectProject(nextProjectId);
                  selectSession(sessionId);
                  setSessionMode(nextMode);
                  void window.api?.sessions?.updateUi?.(sessionId, { activeNodeId: nodeId, mode: nextMode });
                  setActiveSurface("project");
                  selectNode(nodeId);
                }}
                onOpenCreateProject={openCreateProject}
                onRenameProject={async (id, name) => {
                  await window.api.projects.rename(id, name);
                  reloadProjects();
                }}
                onDeleteProject={async (id) => {
                  await window.api.projects.delete(id);
                  reloadProjects();
                }}
                onPinProject={async (id, pinned) => {
                  await window.api.projects.pin(id, pinned);
                  reloadProjects();
                }}
                onSelectProject={(id) => {
                  pendingProjectIdRef.current = id;
                  selectProject(id);
                }}
                onCreateSession={createSession}
                onRenameSession={async (id, title) => {
                  await window.api.sessions.rename(id, title);
                  reloadSessions(activeProjectId);
                }}
                onDeleteSession={async (id) => {
                  const session = useWorkspaceStore.getState().sessionsById[id];
                  await window.api.sessions.delete(id);
                  if (session?.projectId) await reloadSessions(session.projectId);
                  setTreeVersion((version) => version + 1);
                }}
                onRenameNode={async (id, title) => {
                  if (window.api) await window.api.canvas.update(id, { title });
                  setTreeVersion((version) => version + 1);
                }}
                onDeleteNode={async (id) => {
                  if (window.api) await window.api.canvas.delete(id);
                  if (activeNodeId === id) selectNode(null);
                  setTreeVersion((version) => version + 1);
                }}
                onSetSessionColor={async (_sessionId, nodeId, color) => {
                  if (window.api) await window.api.canvas.update(nodeId, { color });
                  bumpProjectTree();
                }}
                theme={theme}
                toggleTheme={toggleTheme}
                settings={settings}
              />
            }
            main={
              <Active.Panel ctx={ctx} />
            }
            right={<Workbench nodeId={activeNodeId} projectId={activeProjectId} />}
            workbenchOpen={workbenchOpen}
            onToggleWorkbench={() => setWorkbenchOpen((open) => !open)}
          />
          <CreateProjectDialog
            open={createProjectOpen}
            onOpenChange={setCreateProjectOpen}
            onPickFolder={pickProjectFolder}
            onSubmit={createProject}
          />
          <Modal open={Boolean(pendingSettingsSection)} onOpenChange={(open) => { if (!open) setPendingSettingsSection(null); }} ariaLabel={t("settings.unsavedTitle")}>
            <ModalPanel
              title={t("settings.unsavedTitle")}
              titleClassName=""
              className="settings-unsaved-dialog"
              footer={(
                <>
                  <button className={buttonClassName()} type="button" onClick={() => setPendingSettingsSection(null)}>{t("common.cancel")}</button>
                  <button className={buttonClassName("danger")} type="button" onClick={() => { settingsSectionState?.discard(); if (pendingSettingsSection) commitSettingsSection(pendingSettingsSection); }}>{t("settings.discardChanges")}</button>
                  <button className={buttonClassName("primary")} type="button" onClick={async () => { if (!settingsSectionState || !pendingSettingsSection) return; const ok = await settingsSectionState.save(); if (ok) commitSettingsSection(pendingSettingsSection); }}>{t("settings.saveAndSwitch")}</button>
                </>
              )}
              footerClassName="settings-unsaved-dialog__actions"
            >
              <p className="settings-help">{t("settings.unsavedBody")}</p>
            </ModalPanel>
          </Modal>
        </div>
      </CanvasLayoutProvider>
    </TitlebarProvider>
  );
}
