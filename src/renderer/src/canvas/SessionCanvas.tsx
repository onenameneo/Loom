import { useCallback, useEffect, useMemo, useState } from "react";
import type { BranchSource, CanvasNodeDto, ModelSelection } from "../env";
import type { MessageBranchMode } from "./MessageBranchDialog";
import { useTitlebarContext } from "../titlebar/Titlebar";
import Canvas from "./Canvas";
import ChatView from "./ChatView";
import { branchTitleFromCandidates, DEFAULT_BRANCH_TITLE, DEFAULT_ROOT_TITLE } from "../../../common/titleDefaults";
import { useI18n } from "../i18n/I18nProvider";
import { localizedNodeTitle } from "../i18n/titleLabels";

// 会话主视图：对话优先、按需成画布。
//   · 只有起点（无分支）→ 居中聊天视图（ChatView）。
//   · 划词展开第一个分支，或手动「展开画布」→ 切成 React Flow 画布（Canvas）。
// 两个视图共用 window.api.canvas；root 节点消息主进程有镜像，切换不丢历史。
export default function SessionCanvas({
  sessionId,
  sessionName,
  model,
  noKey,
  goSettings,
  activeNodeId,
  onNodeChange,
  onModeChange,
  onTreeChange,
  initialMode,
  branchSource,
  onCreateChatBranch,
  onReturnToBranch,
  focusMessageSeq,
}: {
  sessionId: string;
  sessionName: string;
  model?: ModelSelection;
  noKey: boolean;
  goSettings: () => void;
  activeNodeId?: string | null;
  onNodeChange?: (nodeId: string | null) => void;
  onModeChange?: (mode: "chat" | "canvas") => void;
  onTreeChange?: () => void;
  initialMode?: "chat" | "canvas" | null;
  branchSource?: BranchSource;
  onCreateChatBranch?: (sourceNodeId: string, sourceSeq: number) => void | Promise<void>;
  onReturnToBranch?: (source: BranchSource) => void | Promise<void>;
  focusMessageSeq?: number;
}) {
  const { t } = useI18n();
  const [nodeList, setNodeList] = useState<CanvasNodeDto[]>([]);
  const [nodeCount, setNodeCount] = useState(1);
  const [preserveChatOnDelegation, setPreserveChatOnDelegation] = useState(false);

  const reload = useCallback(async () => {
    let dtos: CanvasNodeDto[];
    if (window.api) dtos = await window.api.canvas.open(sessionId);
    else dtos = [{ id: "root", sessionId, projectId: "project_demo", title: DEFAULT_ROOT_TITLE, messages: [] }];
    setNodeList(dtos);
    setNodeCount(dtos.length);
  }, [sessionId]);

  useEffect(() => {
    reload();
  }, [sessionId, reload]);

  useEffect(() => {
    const canvas = window.api?.canvas;
    if (!canvas?.onEvent) return;
    return canvas.onEvent((event) => {
      if (event.type !== "delegation") return;
      const payload = event.payload as { sessionId?: unknown } | undefined;
      if (payload?.sessionId === sessionId) {
        // A background research branch is observable, but it must not take
        // over a chat-only surface until the user explicitly opens it.
        if (initialMode !== "canvas") setPreserveChatOnDelegation(true);
        void reload();
      }
    });
  }, [initialMode, reload, sessionId]);

  const refreshChat = useCallback(() => {
    void reload();
    onTreeChange?.();
  }, [reload, onTreeChange]);

  const isCanvas = initialMode === "canvas" || (initialMode == null && nodeCount > 1 && !preserveChatOnDelegation);
  const root = nodeList.find((d) => !d.parentId) ?? nodeList[0] ?? null;
  const chatNode = nodeList.find((d) => d.id === activeNodeId) ?? root;

  // 普通对话会在未选中节点时回退显示根节点；把实际渲染节点同步给共享状态，
  // 因而标题栏、侧栏、Trace 与 ChatView 始终使用同一个 node id。
  useEffect(() => {
    if (!isCanvas && chatNode && activeNodeId !== chatNode.id) onNodeChange?.(chatNode.id);
  }, [isCanvas, chatNode, activeNodeId, onNodeChange]);

  const titlebarContext = useMemo(
    () => ({
      title: sessionName,
      mode: isCanvas ? ("画布" as const) : ("对话" as const),
    }),
    [isCanvas, sessionName],
  );
  useTitlebarContext(titlebarContext);

  const expandCanvas = useCallback(() => {
    onModeChange?.("canvas");
  }, [onModeChange]);

  const openDelegatedChild = useCallback((nodeId: string) => {
    onNodeChange?.(nodeId);
    onModeChange?.("canvas");
  }, [onModeChange, onNodeChange]);

  const returnChat = useCallback(async (nodeId?: string) => {
    onNodeChange?.(nodeId ?? null);
    await reload();
    onModeChange?.("chat");
  }, [onModeChange, onNodeChange, reload]);

  const branchFromChat = useCallback(
    async (seedText: string, includeParentContext: boolean) => {
      if (!chatNode) return;
      if (window.api) {
        await window.api.canvas.create({
          sessionId: sessionId,
          parentId: chatNode.id,
          seed: { text: seedText, from: localizedNodeTitle(chatNode.title || DEFAULT_ROOT_TITLE, t, chatNode.titleState), parent: chatNode.id },
          title: branchTitleFromCandidates({
            selectedText: seedText,
            currentPrompt: [...chatNode.messages].reverse().find((msg) => msg.role === "user")?.text,
            fallback: DEFAULT_BRANCH_TITLE,
          }),
          includeParentContext,
        });
      }
      onModeChange?.("canvas"); // Canvas 会自行 open 载入 root+新会话
      onTreeChange?.();
    },
    [chatNode, sessionId, onModeChange, onTreeChange, t],
  );

  const branchMessageFromChat = useCallback(
    async (sourceSeq: number, mode: MessageBranchMode) => {
      if (!chatNode) return;
      if (mode === "new-session") {
        await onCreateChatBranch?.(chatNode.id, sourceSeq);
        return;
      }
      if (!window.api) return;
      const result = await window.api.canvas.branchFromMessage({ nodeId: chatNode.id, sourceSeq, mode });
      if (!result.ok || !result.nodeId) throw new Error(result.reason ?? "创建画布分支失败");
      onModeChange?.("canvas");
      onNodeChange?.(result.nodeId);
      onTreeChange?.();
    },
    [chatNode, onCreateChatBranch, onModeChange, onNodeChange, onTreeChange],
  );

  return (
    <div className="surface-fill">
      {isCanvas || !chatNode ? (
        <div className="canvas-wrap">
          <Canvas
            sessionId={sessionId}
            model={model}
            focusNodeId={activeNodeId}
            onSelectedNode={onNodeChange}
            onReturnChat={returnChat}
            onTreeChange={onTreeChange}
            onCreateChatBranch={onCreateChatBranch}
            onOpenChild={openDelegatedChild}
          />
        </div>
      ) : (
        <ChatView
          nodeId={chatNode.id}
          initialMessages={chatNode.messages}
          hasFrozenContext={Boolean(chatNode.hasFrozenContext)}
          systemPrompt={chatNode.systemPrompt}
          model={chatNode.model || model}
          thinkingLevel={chatNode.thinkingLevel}
          onBranch={branchFromChat}
          onMessageBranch={branchMessageFromChat}
          branchSource={branchSource}
          onReturnToBranch={branchSource ? () => onReturnToBranch?.(branchSource) : undefined}
          focusMessageSeq={focusMessageSeq}
          onExpandCanvas={expandCanvas}
          onOpenChild={openDelegatedChild}
          onTreeChange={refreshChat}
          noKey={noKey}
          goSettings={goSettings}
        />
      )}
    </div>
  );
}
