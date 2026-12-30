import { useQueues, subtreeCount } from "../composer/useMessageQueue";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  type ReactFlowInstance,
  type ResizeParams,
  type NodeChange,
  useEdgesState,
  useNodesState,
  useStoreApi,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { CanvasNodeDto, ModelSelection } from "../env";
import { ConfirmDialog } from "../ui/dialogs";
import type { MessageBranchMode } from "./MessageBranchDialog";
import { useTitlebarActions } from "../titlebar/Titlebar";
import { CanvasTitlebarActions, CanvasZoomControls } from "./CanvasControls";
import { useCanvasLayoutPersistence, useCanvasLayoutStore } from "./CanvasLayoutContext";
import { ChatThreadNode } from "./ChatThreadNode";
import { BranchContext } from "./branch";
import { applyTidyPositions, findBranchPlacement, readNodeLayout, resolveNodeLayout, tidyNodePositions } from "./layout";
import { finishResizeInteraction, guardResizeNodeChanges } from "./resizeLifecycle";
import { ResizeSession } from "./resizeSession";
import { branchTitleFromCandidates, DEFAULT_BRANCH_TITLE, DEFAULT_ROOT_TITLE } from "../../../common/titleDefaults";
import { publishNodeUpdate, subscribeNodeUpdates, type NodeUpdate } from "./nodeUpdates";
import { useI18n } from "../i18n/I18nProvider";
import { localizedNodeTitle } from "../i18n/titleLabels";

const nodeTypes = { chatThread: ChatThreadNode };
const defaultEdgeOptions = { type: "default" as const };
const proOptions = { hideAttribution: true };

const ROOT_X = 240;
const ROOT_Y = 48;
const CARD_W = 360;
const NODE_H = 440; // 卡片默认高度（更高；可经 NodeResizer 拖拽改）
const GAP_X = 150; // 父子之间的水平间距（子节点在父的右侧，拉开距离）
const ROW_H = 520; // 兄弟/叶子之间的纵向间距（默认卡片高 440，留出阅读和工具条空间）
const READABLE_FIT_ZOOM = 0.82;
const FOCUS_MARGIN = 64;

function viewportDuration() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 220;
}

function latestUserPrompt(node: Node | undefined): string {
  const messages = ((node?.data as any)?.messages ?? []) as CanvasNodeDto["messages"];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user" && messages[i].text.trim()) return messages[i].text;
  }
  return "";
}

type CanvasInteraction =
  | { kind: "idle" }
  | { kind: "dragging"; nodeId: string }
  | { kind: "resizing"; nodeId: string };

// 从左到右生长的树布局：子节点在父的右侧、拉开水平距离；兄弟节点纵向错开，
// 父节点纵向对齐到其子节点的中点。位置是纯 renderer 关注点（图存储不落盘位置）。
function layout(dtos: CanvasNodeDto[]): Record<string, { x: number; y: number }> {
  const byId = new Set(dtos.map((d) => d.id));
  const childrenOf = new Map<string, CanvasNodeDto[]>();
  const roots: CanvasNodeDto[] = [];
  for (const d of dtos) {
    if (d.parentId && byId.has(d.parentId)) {
      (childrenOf.get(d.parentId) ?? childrenOf.set(d.parentId, []).get(d.parentId)!).push(d);
    } else {
      roots.push(d);
    }
  }
  const pos: Record<string, { x: number; y: number }> = {};
  let cursorY = ROOT_Y;
  const place = (node: CanvasNodeDto, depth: number) => {
    const x = ROOT_X + depth * (CARD_W + GAP_X);
    const kids = childrenOf.get(node.id) ?? [];
    if (kids.length === 0) {
      pos[node.id] = { x, y: cursorY };
      cursorY += ROW_H;
      return;
    }
    for (const k of kids) place(k, depth + 1);
    const ys = kids.map((k) => pos[k.id].y);
    pos[node.id] = { x, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  };
  for (const r of roots) place(r, 0);
  return pos;
}

function toNode(
  dto: CanvasNodeDto,
  pos: { x: number; y: number },
  fallbackModel?: ModelSelection,
  fresh = false,
  actions?: Record<string, unknown>,
  dirtyLayout?: { x: number; y: number; width: number; height: number },
  translate?: ReturnType<typeof useI18n>["t"],
): Node {
  const resolved = resolveNodeLayout(
    dto,
    { x: pos.x, y: pos.y, width: CARD_W, height: NODE_H },
    dirtyLayout,
  );
  return {
    id: dto.id,
    type: "chatThread",
    position: { x: resolved.x, y: resolved.y },
    dragHandle: ".card__head", // 只有标题栏可拖，正文/输入框正常交互
    style: { width: resolved.width, height: resolved.height },
    data: {
      sessionId: dto.sessionId,
      projectId: dto.projectId,
      parentId: dto.parentId,
      delegation: dto.delegation,
      delegationStatus: dto.delegationStatus,
      title: translate ? localizedNodeTitle(dto.title, translate, dto.titleState) : dto.title,
      titleState: dto.titleState,
      seed: dto.seed,
      messages: dto.messages,
      hasFrozenContext: dto.hasFrozenContext,
      frozenContextMessageCount: dto.frozenContextMessageCount,
      frozenContextTokenEstimate: dto.frozenContextTokenEstimate,
      systemPrompt: dto.systemPrompt,
      model: dto.model || fallbackModel,
      color: dto.color,
      branchPoint: dto.branchPoint,
      fresh,
      isRoot: !dto.parentId,
      ...actions,
    },
  };
}

function edgesFrom(dtos: CanvasNodeDto[]): Edge[] {
  return dtos
    .filter((d) => d.parentId)
    .map((d) => ({
      id: `e-${d.parentId}-${d.id}`,
      source: d.parentId!,
      target: d.id,
      label: d.seed ? (d.seed.text.length > 14 ? `${d.seed.text.slice(0, 14)}…` : d.seed.text) : undefined,
    }));
}

function classNames(...items: Array<string | false | null | undefined>) {
  const value = items.filter(Boolean).join(" ");
  return value || undefined;
}

type CanvasProps = {
  sessionId: string;
  model?: ModelSelection;
  focusNodeId?: string | null;
  onSelectedNode?: (nodeId: string | null) => void;
  onReturnChat?: (nodeId: string) => void;
  onTreeChange?: () => void;
  onCreateChatBranch?: (sourceNodeId: string, sourceSeq: number) => void | Promise<void>;
  onOpenChild?: (nodeId: string, node?: CanvasNodeDto) => void;
};

export default function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasContent {...props} />
    </ReactFlowProvider>
  );
}

function CanvasContent({
  sessionId,
  model,
  focusNodeId,
  onSelectedNode,
  onReturnChat,
  onTreeChange,
  onCreateChatBranch,
  onOpenChild,
}: CanvasProps) {
  const { t } = useI18n();
  const [nodes, setNodes, applyNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [deletingNodeId, setDeletingNodeId] = useState<string | null>(null);
  const queues = useQueues();
  const pendingDeletion = deletingNodeId ? subtreeCount(queues, deletingNodeId, nodes.map(n => ({ id:n.id, parentId:n.data.parentId as string | undefined }))) : 0;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [interaction, setInteraction] = useState<CanvasInteraction>({ kind: "idle" });
  const interactionRef = useRef<CanvasInteraction>({ kind: "idle" });
  const [zoom, setZoom] = useState(1);
  const titleRef = useRef(new Map<string, string>());
  const flashTimerRef = useRef<number | null>(null);
  const zoomFrameRef = useRef<number | null>(null);
  const pendingZoomRef = useRef(1);
  const resizeFrameRef = useRef<number | null>(null);
  const pendingResizeRef = useRef<{ id: string; next: ResizeParams } | null>(null);
  const displayNodeCacheRef = useRef(
    new Map<
      string,
      {
        source: Node;
        dataSource: Node["data"];
        hasChildren: boolean;
        isTreeCollapsed: boolean;
        collapsedCount: number;
        className?: string;
        display: Node;
      }
    >(),
  );
  const treeChangeRef = useRef(onTreeChange);
  const modelRef = useRef(model);
  const messageBranchRef = useRef<(
    sourceNodeId: string,
    sourceSeq: number,
    mode: MessageBranchMode,
  ) => void | Promise<void>>(async () => {});
  const insertCreatedNodeRef = useRef<(created: CanvasNodeDto, sourceNodeId: string) => void>(() => {});
  const layoutStore = useCanvasLayoutStore();
  const layoutPersistence = useCanvasLayoutPersistence(sessionId);
  const resizeSessionRef = useRef(new ResizeSession());
  const flowStore = useStoreApi<Node, Edge>();
  treeChangeRef.current = onTreeChange;
  modelRef.current = model;

  const setCanvasInteraction = useCallback((next: CanvasInteraction) => {
    interactionRef.current = next;
    setInteraction(next);
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChange<Node>[]) => {
      const guarded = guardResizeNodeChanges(changes, resizeSessionRef.current);
      if (interactionRef.current.kind === "dragging") {
        const current = flowStore.getState().nodes;
        flowStore.getState().setNodes(applyNodeChanges(guarded, current));
        return;
      }
      applyNodesChange(guarded);
    },
    [applyNodesChange, flowStore],
  );

  const pathIds = useCallback((targetId: string) => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const nodeIds = new Set<string>();
    const edgeIds = new Set<string>();
    let current = byId.get(targetId);
    while (current) {
      nodeIds.add(current.id);
      const parentId = (current.data as any)?.parentId;
      if (!parentId || !byId.has(parentId)) break;
      edgeIds.add(`e-${parentId}-${current.id}`);
      current = byId.get(parentId);
    }
    return { nodeIds, edgeIds };
  }, [nodes]);

  const childrenOf = useMemo(() => {
    const map = new Map<string, string[]>();
    const ids = new Set(nodes.map((n) => n.id));
    for (const node of nodes) {
      const parentId = (node.data as any)?.parentId;
      if (typeof parentId === "string" && ids.has(parentId)) {
        (map.get(parentId) ?? map.set(parentId, []).get(parentId)!).push(node.id);
      }
    }
    return map;
  }, [nodes]);

  const descendantCounts = useMemo(() => {
    const count = new Map<string, number>();
    const visit = (id: string): number => {
      const kids = childrenOf.get(id) ?? [];
      const total = kids.reduce((sum, childId) => sum + 1 + visit(childId), 0);
      count.set(id, total);
      return total;
    };
    for (const node of nodes) visit(node.id);
    return count;
  }, [childrenOf, nodes]);

  const hiddenNodeIds = useMemo(() => {
    const hidden = new Set<string>();
    const mark = (id: string) => {
      for (const childId of childrenOf.get(id) ?? []) {
        hidden.add(childId);
        mark(childId);
      }
    };
    for (const id of collapsed) mark(id);
    return hidden;
  }, [childrenOf, collapsed]);

  const ancestorIds = useCallback(
    (id: string) => {
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const ids: string[] = [];
      let current = byId.get(id);
      while (current) {
        const parentId = (current.data as any)?.parentId;
        if (!parentId || !byId.has(parentId)) break;
        ids.push(parentId);
        current = byId.get(parentId);
      }
      return ids;
    },
    [nodes],
  );

  const onToggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // 路径高亮只跟随 hover（探索性）；选中只显示光晕，不淡化其他节点——
  // 否则选一个节点会把整条祖先链点亮，看起来像“多选”。
  const highlightTargetId = interaction.kind === "idle" ? hoverId : null;
  const highlightPath = useMemo(
    () => (highlightTargetId ? pathIds(highlightTargetId) : null),
    [highlightTargetId, pathIds],
  );

  const displayNodes = useMemo<Node[]>(
    () =>
      nodes.filter((node) => !hiddenNodeIds.has(node.id)).map((node) => {
        const onPath = highlightPath?.nodeIds.has(node.id) ?? false;
        const dimmed = Boolean(highlightPath) && !onPath && !node.selected;
        const collapsedCount = descendantCounts.get(node.id) ?? 0;
        const isResizing = interaction.kind === "resizing" && interaction.nodeId === node.id;
        const className = classNames(
          node.className,
          node.selected && "is-selected",
          onPath && "is-onpath",
          dimmed && "is-dimmed",
          flashId === node.id && "is-flash",
          interaction.kind === "dragging" && interaction.nodeId === node.id && "is-dragging",
          interaction.kind === "resizing" && interaction.nodeId === node.id && "is-resizing",
        );
        const isTreeCollapsed = collapsed.has(node.id);
        const cached = displayNodeCacheRef.current.get(node.id);
        if (
          cached &&
          cached.source === node &&
          cached.hasChildren === collapsedCount > 0 &&
          cached.isTreeCollapsed === isTreeCollapsed &&
          cached.collapsedCount === collapsedCount &&
          cached.className === className
        ) {
          return cached.display;
        }
        const displayData =
          cached &&
          cached.dataSource === node.data &&
          cached.hasChildren === collapsedCount > 0 &&
          cached.isTreeCollapsed === isTreeCollapsed &&
          cached.collapsedCount === collapsedCount &&
          cached.className === className
            ? cached.display.data
            : {
                ...node.data,
                hasChildren: collapsedCount > 0,
                isTreeCollapsed,
                collapsedCount,
                isResizing,
                onToggleCollapse,
              };
        const display = {
          ...node,
          data: displayData,
          className,
        };
        displayNodeCacheRef.current.set(node.id, {
          source: node,
          dataSource: node.data,
          hasChildren: collapsedCount > 0,
          isTreeCollapsed,
          collapsedCount,
          className,
          display,
        });
        return display;
      }),
    [collapsed, descendantCounts, flashId, hiddenNodeIds, highlightPath, interaction, nodes, onToggleCollapse],
  );

  const displayEdges = useMemo<Edge[]>(
    () =>
      edges.filter((edge) => !hiddenNodeIds.has(edge.source) && !hiddenNodeIds.has(edge.target)).map((edge) => {
        const onPath = highlightPath?.edgeIds.has(edge.id) ?? false;
        const dimmed = Boolean(highlightPath) && !onPath;
        return {
          ...edge,
          className: classNames(edge.className, onPath && "is-onpath", dimmed && "is-dimmed"),
        };
      }),
    [edges, hiddenNodeIds, highlightPath],
  );

  // Structural changes are projected into React Flow explicitly, while the
  // engine keeps transient pointer positions in its own internal store.
  const flowRef = useRef<ReactFlowInstance | null>(null);

  const removeIds = useCallback(
    (ids: string[]) => {
      const dead = new Set(ids);
      setNodes((nds) => nds.filter((n) => !dead.has(n.id)));
      setEdges((eds) => eds.filter((e) => !dead.has(e.source) && !dead.has(e.target)));
      setCollapsed((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      for (const id of ids) titleRef.current.delete(id);
      layoutStore.remove(sessionId, ids);
    },
    [layoutStore, setNodes, setEdges, sessionId],
  );

  const confirmDeleteNode = useCallback(async () => {
    const id = deletingNodeId;
    setDeletingNodeId(null);
    if (!id) return;
    if (window.api) {
      const result = await window.api.canvas.delete(id);
      if (result.ok) removeIds(result.deletedIds);
    } else {
      removeIds([id]);
    }
    treeChangeRef.current?.();
  }, [deletingNodeId, removeIds]);

  const focusNode = useCallback(
    (id: string, opts?: { flash?: boolean; duration?: number }) => {
      lastFramedRef.current = id;
      const collapsedAncestors = ancestorIds(id).filter((ancestorId) => collapsed.has(ancestorId));
      if (collapsedAncestors.length) {
        setCollapsed((prev) => {
          const next = new Set(prev);
          for (const ancestorId of collapsedAncestors) next.delete(ancestorId);
          return next;
        });
      }
      const target = nodes.find((node) => node.id === id);
      if (target && flowRef.current) {
        flowRef.current.setViewport({
          x: FOCUS_MARGIN - target.position.x,
          y: FOCUS_MARGIN - target.position.y,
          zoom: 1,
        }, {
          duration: opts?.duration ?? 260,
        });
      }
      setNodes((nds) => nds.map((node) => ({ ...node, selected: node.id === id })));
      if (opts?.flash) {
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        setFlashId(id);
        flashTimerRef.current = window.setTimeout(() => {
          setFlashId((current) => (current === id ? null : current));
          flashTimerRef.current = null;
        }, 1200);
      }
    },
    [ancestorIds, collapsed, nodes, setNodes],
  );

  useEffect(
    () => () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      if (zoomFrameRef.current) window.cancelAnimationFrame(zoomFrameRef.current);
      if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current);
    },
    [],
  );

  const onViewportMove = useCallback((_: unknown, viewport: { zoom: number }) => {
    pendingZoomRef.current = viewport.zoom;
    if (zoomFrameRef.current) return;
    zoomFrameRef.current = window.requestAnimationFrame(() => {
      zoomFrameRef.current = null;
      setZoom(pendingZoomRef.current);
    });
  }, []);

  const applyResizeLayout = useCallback(
    (id: string, next: ResizeParams) => {
      const update = (current: Node[]) => current.map((node) =>
        node.id === id
          ? {
              ...node,
              position: { x: next.x, y: next.y },
              style: { ...node.style, width: next.width, height: next.height },
            }
          : node,
      );
      if (interactionRef.current.kind === "resizing") {
        pendingResizeRef.current = { id, next };
        if (resizeFrameRef.current) return;
        resizeFrameRef.current = window.requestAnimationFrame(() => {
          resizeFrameRef.current = null;
          const pending = pendingResizeRef.current;
          pendingResizeRef.current = null;
          if (!pending) return;
          const store = flowStore.getState();
          store.setNodes(store.nodes.map((node) =>
            node.id === pending.id
              ? {
                  ...node,
                  position: { x: pending.next.x, y: pending.next.y },
                  style: {
                    ...node.style,
                    width: pending.next.width,
                    height: pending.next.height,
                  },
                }
              : node,
          ));
        });
        return;
      }
      setNodes(update);
    },
    [flowStore, setNodes],
  );

  useEffect(() => {
    const cancelResize = () => {
      if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
      pendingResizeRef.current = null;
      const cancelled = resizeSessionRef.current.cancel();
      if (cancelled) {
        setNodes((nds) =>
          nds.map((node) =>
            node.id === cancelled.nodeId
              ? {
                  ...node,
                  position: { x: cancelled.layout.x, y: cancelled.layout.y },
                  style: {
                    ...node.style,
                    width: cancelled.layout.width,
                    height: cancelled.layout.height,
                  },
                  data: { ...node.data, resizeControlEpoch: cancelled.token },
                }
              : node,
          ),
        );
        layoutStore.enqueue(sessionId, cancelled.nodeId, cancelled.layout);
      }
      setCanvasInteraction({ kind: "idle" });
    };
    window.addEventListener("blur", cancelResize);
    return () => {
      window.removeEventListener("blur", cancelResize);
      cancelResize();
    };
  }, [layoutStore, setCanvasInteraction, setNodes, sessionId]);

  const actions = useCallback(
    () => ({
      onTreeChange: () => treeChangeRef.current?.(),
      onMessageBranch: (sourceNodeId: string, sourceSeq: number, mode: MessageBranchMode) =>
        messageBranchRef.current(sourceNodeId, sourceSeq, mode),
      onOpenChild: (nodeId: string, created?: CanvasNodeDto) => {
        if (created) {
          insertCreatedNodeRef.current(created, created.parentId ?? nodeId);
          treeChangeRef.current?.();
        }
        setNodes((nodes) => nodes.map((node) => ({ ...node, selected: node.id === nodeId })));
        onOpenChild?.(nodeId);
      },
      onSelect: (id: string) => {
        setNodes((nds) => nds.map((node) => ({ ...node, selected: node.id === id })));
      },
      onResizeStart: (id: string, params: ResizeParams) =>
        resizeSessionRef.current.start(id, params),
      shouldResize: (id: string, token: number) =>
        resizeSessionRef.current.accepts(token, id),
      onResize: (id: string, token: number, params: ResizeParams) => {
        const next = resizeSessionRef.current.update(token, id, params);
        if (next) {
          applyResizeLayout(id, next);
          setCanvasInteraction({ kind: "resizing", nodeId: id });
          return;
        }
        const recovered = resizeSessionRef.current.recover(token, id);
        if (recovered) applyResizeLayout(id, recovered);
      },
      onResizeEnd: (id: string, token: number, params: ResizeParams) => {
        const next = finishResizeInteraction({
          session: resizeSessionRef.current,
          token,
          nodeId: id,
          layout: params,
          apply: applyResizeLayout,
          enqueue: (nodeId, layout) => layoutStore.enqueue(sessionId, nodeId, layout),
        });
        if (!next) {
          const recovered = resizeSessionRef.current.recover(token, id);
          if (recovered) applyResizeLayout(id, recovered);
          return;
        }
        if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
        pendingResizeRef.current = null;
        setNodes((nds) => nds.map((node) =>
          node.id === id
            ? {
                ...node,
                position: { x: next.x, y: next.y },
                style: { ...node.style, width: next.width, height: next.height },
              }
            : node,
        ));
        setCanvasInteraction({ kind: "idle" });
      },
      onRename: async (id: string, title: string) => {
        const updated = window.api ? await window.api.canvas.update(id, { title }) : undefined;
        titleRef.current.set(id, title);
        setNodes((nds) =>
          nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, title } } : n)),
        );
        publishNodeUpdate({ id, sessionId, title: updated?.node?.title ?? title, color: updated?.node?.color });
        treeChangeRef.current?.();
      },
      onSetColor: async (id: string, color: string) => {
        const updated = window.api ? await window.api.canvas.update(id, { color }) : undefined;
        setNodes((nds) =>
          nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, color: color || undefined } } : n)),
        );
        publishNodeUpdate({ id, sessionId, title: updated?.node?.title, color: updated?.node?.color ?? (color || undefined) });
        treeChangeRef.current?.();
      },
      onNodeUpdated: (update: NodeUpdate) => {
        titleRef.current.set(update.id, update.title ?? titleRef.current.get(update.id) ?? "");
        setNodes((nds) => nds.map((node) =>
          node.id === update.id
            ? { ...node, data: { ...node.data, ...(update.title !== undefined ? { title: update.title } : {}), ...(update.color !== undefined ? { color: update.color } : {}) } }
            : node,
        ));
        publishNodeUpdate(update);
        treeChangeRef.current?.();
      },
      onDelete: (id: string) => {
        setDeletingNodeId(id);
      },
      onReturnChat: (id: string) => onReturnChat?.(id),
    }),
    [applyResizeLayout, layoutStore, onOpenChild, onReturnChat, setNodes, sessionId],
  );

  const insertCreatedNode = useCallback((created: CanvasNodeDto, sourceNodeId: string) => {
    if (nodes.some((node) => node.id === created.id)) return;
    const sourceNode = nodes.find((node) => node.id === sourceNodeId);
    const baseX = sourceNode?.position.x ?? ROOT_X;
    const baseY = sourceNode?.position.y ?? ROOT_Y;
    const siblings = nodes.filter((node) => (node.data as any)?.parentId === sourceNodeId).length;
    const preferredLayout = {
      x: baseX + CARD_W + GAP_X,
      y: baseY + siblings * ROW_H,
      width: CARD_W,
      height: NODE_H,
    };
    const initialLayout = findBranchPlacement({
      existing: nodes.map(readNodeLayout),
      preferred: preferredLayout,
      gapX: GAP_X,
      rowH: ROW_H,
    });
    const nodeActions = actions();
    titleRef.current.set(created.id, created.title);
    setNodes((current) => {
      if (current.some((node) => node.id === created.id)) return current;
      return current.concat(toNode(created, { x: initialLayout.x, y: initialLayout.y }, model, true, nodeActions, initialLayout, t));
    });
    layoutStore.enqueue(sessionId, created.id, initialLayout);
    const label = created.seed ? (created.seed.text.length > 14 ? `${created.seed.text.slice(0, 14)}…` : created.seed.text) : undefined;
    setEdges((current) => current.some((edge) => edge.id === `e-${sourceNodeId}-${created.id}`)
      ? current
      : current.concat({ id: `e-${sourceNodeId}-${created.id}`, source: sourceNodeId, target: created.id, ...(label ? { label } : {}) }));
  }, [actions, layoutStore, model, nodes, sessionId, setEdges, setNodes, t]);
  insertCreatedNodeRef.current = insertCreatedNode;

  useEffect(() => subscribeNodeUpdates((update) => {
    if (update.sessionId !== sessionId) return;
    titleRef.current.set(update.id, update.title ?? titleRef.current.get(update.id) ?? "");
    setNodes((nds) => nds.map((node) =>
      node.id === update.id
        ? { ...node, data: { ...node.data, ...(update.title !== undefined ? { title: update.title } : {}), ...(update.color !== undefined ? { color: update.color } : {}) } }
        : node,
    ));
  }), [sessionId, setNodes]);

  // 载入（或初始化）本会话的节点树
  useEffect(() => {
    let alive = true;
    (async () => {
      let dtos: CanvasNodeDto[] = [];
      if (window.api) {
        // 原子「打开」：主进程串行处理，避免 StrictMode 双挂载建出两个根。
        dtos = await window.api.canvas.open(sessionId);
      } else {
        // 浏览器预览：本地起一个根节点，画布仍可渲染
        dtos = [{ id: "root", sessionId, projectId: "project_demo", title: DEFAULT_ROOT_TITLE, messages: [] }];
      }
      if (!alive) return;
      const pos = layout(dtos);
      titleRef.current = new Map(dtos.map((d) => [d.id, localizedNodeTitle(d.title, t, d.titleState)]));
      const nodeActions = actions();
      setNodes(
        dtos.map((d) =>
          toNode(
            d,
            pos[d.id] ?? { x: ROOT_X, y: ROOT_Y },
            modelRef.current,
            false,
            nodeActions,
            layoutStore.getDirty(sessionId, d.id),
            t,
          ),
        ),
      );
      setEdges(edgesFrom(dtos));
    })();
    return () => {
      alive = false;
    };
  }, [sessionId, setNodes, setEdges, actions, layoutStore, t]);

  // 进入画布时的取景：把主节点（root）或指定聚焦节点以 1:1(100%) 居中，
  // 而不是缩放到能装下整棵树——多节点时那样每张卡片都太小。首帧瞬时定位（不动画），
  // 之后来自侧栏等的显式聚焦请求再带平移动画。
  const didInitialFrameRef = useRef(false);
  const lastFramedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!flowRef.current || nodes.length === 0) return;

    if (!didInitialFrameRef.current) {
      if (focusNodeId) {
        if (!nodes.some((n) => n.id === focusNodeId)) return; // 等指定节点载入再取景
        didInitialFrameRef.current = true;
        lastFramedRef.current = focusNodeId;
        focusNode(focusNodeId, { duration: 0 });
      } else {
        const root = nodes.find((n) => (n.data as { isRoot?: boolean })?.isRoot) ?? nodes[0];
        didInitialFrameRef.current = true;
        flowRef.current.setCenter(root.position.x + CARD_W / 2, root.position.y + 120, {
          zoom: 1,
          duration: 0,
        });
      }
      return;
    }

    // 首帧之后的显式聚焦：只在 focusNodeId 真正变化时平移过去，避免流式更新触发抖动。
    if (focusNodeId && focusNodeId !== lastFramedRef.current && nodes.some((n) => n.id === focusNodeId)) {
      lastFramedRef.current = focusNodeId;
      focusNode(focusNodeId);
    }
  }, [nodes, focusNodeId, focusNode]);

  const onBranch = useCallback(
    async (sourceId: string, seedText: string, includeParentContext: boolean, titleCandidate?: string) => {
      const from = titleRef.current.get(sourceId) ?? "";
      const src = nodes.find((n) => n.id === sourceId);
      const branchTitle = branchTitleFromCandidates({
        selectedText: titleCandidate ?? seedText,
        currentPrompt: latestUserPrompt(src),
        fallback: DEFAULT_BRANCH_TITLE,
      });
      const seed = { text: seedText, from, parent: sourceId };
      let id: string;
      let createdDto: CanvasNodeDto | undefined;
      if (window.api) {
        const dto = await window.api.canvas.create({ sessionId, parentId: sourceId, seed, title: branchTitle, includeParentContext });
        id = dto.id;
        createdDto = dto;
      } else {
        id = `local_${Math.round(performance.now())}`;
      }
      const title = createdDto?.title ?? branchTitle;
      titleRef.current.set(id, title);
      const nodeActions = actions();
      const baseX = src ? src.position.x : ROOT_X;
      const baseY = src ? src.position.y : ROOT_Y;
      const siblings = nodes.filter((n) => (n.data as any)?.seed?.parent === sourceId).length;
      const preferredLayout = {
        x: baseX + CARD_W + GAP_X,
        y: baseY + siblings * ROW_H,
        width: CARD_W,
        height: NODE_H,
      };
      const initialLayout = findBranchPlacement({
        existing: nodes.map(readNodeLayout),
        preferred: preferredLayout,
        gapX: GAP_X,
        rowH: ROW_H,
      });
      setNodes((nds) => {
        const newNode = toNode(
          createdDto ?? {
            id,
            sessionId,
            projectId: String((src?.data as any)?.projectId ?? "project_demo"),
            parentId: sourceId,
            title,
            seed,
            messages: [],
            model,
          },
          { x: initialLayout.x, y: initialLayout.y },
          model,
          true,
          nodeActions,
          initialLayout,
          t,
        );
        return nds.concat(newNode);
      });
      layoutStore.enqueue(sessionId, id, initialLayout);
      const label = seedText.length > 14 ? `${seedText.slice(0, 14)}…` : seedText;
      setEdges((eds) => eds.concat({ id: `e-${sourceId}-${id}`, source: sourceId, target: id, label }));
      onSelectedNode?.(id);
      treeChangeRef.current?.();
    },
    [sessionId, model, nodes, setNodes, setEdges, actions, layoutStore, onSelectedNode, t],
  );

  const branchFromMessage = useCallback(
    async (sourceNodeId: string, sourceSeq: number, mode: MessageBranchMode) => {
      if (mode === "new-session") {
        await onCreateChatBranch?.(sourceNodeId, sourceSeq);
        return;
      }
      if (!window.api) return;
      const result = await window.api.canvas.branchFromMessage({ nodeId: sourceNodeId, sourceSeq, mode });
      if (!result.ok || !result.node) throw new Error(result.reason ?? "创建画布分支失败");

      insertCreatedNode(result.node, sourceNodeId);
      onSelectedNode?.(result.node.id);
      treeChangeRef.current?.();
    },
    [insertCreatedNode, onCreateChatBranch, onSelectedNode],
  );
  messageBranchRef.current = branchFromMessage;

  const tidyLayout = useCallback(() => {
    const pos = tidyNodePositions(
      nodes.map((node) => {
        const current = readNodeLayout(node);
        return {
          id: node.id,
          parentId: (node.data as any)?.parentId,
          width: current.width,
          height: current.height,
        };
      }),
      { rootX: ROOT_X, rootY: ROOT_Y, gapX: GAP_X, gapY: ROW_H - NODE_H },
    );
    setNodes((nds) => {
      const tidied = applyTidyPositions(nds, pos);
      layoutStore.enqueueMany(
        sessionId,
        tidied.map((node) => ({ id: node.id, layout: readNodeLayout(node) })),
      );
      return tidied;
    });
  }, [nodes, setNodes, sessionId, layoutStore]);

  const titlebarCallbacksRef = useRef({ onFit: () => {}, onTidy: () => {} });
  titlebarCallbacksRef.current.onFit = () => {
    void flowRef.current?.fitView({
      padding: 0.28,
      minZoom: READABLE_FIT_ZOOM,
      maxZoom: 1,
      duration: viewportDuration(),
    });
  };
  titlebarCallbacksRef.current.onTidy = tidyLayout;
  const titlebarActions = useMemo(
    () => (
      <CanvasTitlebarActions
        onFit={() => titlebarCallbacksRef.current.onFit()}
        onTidy={() => titlebarCallbacksRef.current.onTidy()}
      />
    ),
    [],
  );
  useTitlebarActions(titlebarActions);

  const branchContext = useMemo(() => ({ onBranch, onFocusNode: focusNode }), [focusNode, onBranch]);

  // React Flow calls these handlers during high-frequency pointer updates.
  // Keep their identities stable so a controlled drag does not also look like
  // a complete prop configuration change to React Flow.
  const onPaneClick = useCallback(() => {
    setNodes((nds) => nds.map((node) => (node.selected ? { ...node, selected: false } : node)));
    onSelectedNode?.(null);
  }, [onSelectedNode, setNodes]);
  const onNodeClick = useCallback((_: unknown, node: Node) => {
    focusNode(node.id);
    onSelectedNode?.(node.id);
  }, [focusNode, onSelectedNode]);
  const onNodeMouseEnter = useCallback((_: unknown, node: Node) => {
    if (interactionRef.current.kind === "dragging") return;
    setHoverId(node.id);
  }, []);
  const onNodeMouseLeave = useCallback(() => {
    if (interactionRef.current.kind === "dragging") return;
    setHoverId(null);
  }, []);
  const onNodeDragStart = useCallback((_: unknown, node: Node) => {
    setCanvasInteraction({ kind: "dragging", nodeId: node.id });
  }, [setCanvasInteraction]);
  const onNodeDragStop = useCallback((_: unknown, node: Node) => {
    layoutStore.enqueue(sessionId, node.id, readNodeLayout(node));
    setNodes((current) => current.map((candidate) => (
      candidate.id === node.id
        ? { ...candidate, position: node.position }
        : candidate
    )));
    setCanvasInteraction({ kind: "idle" });
  }, [layoutStore, sessionId, setCanvasInteraction, setNodes]);
  return (
    <BranchContext.Provider value={branchContext}>
      {layoutPersistence.error && (
        <div
          className="canvas-layout-notice nodrag absolute left-1/2 top-loom-3 z-30 flex -translate-x-1/2 items-center gap-loom-2 rounded-loom-md border border-loom-border-strong bg-loom-surface px-loom-2 py-loom-2 text-[11.5px] text-loom-muted shadow-loom-float"
          role="status"
          aria-label={t("canvas.layoutStatus")}
        >
          <span>{t("canvas.layoutUnsaved")}</span>
          <button
            type="button"
            className="canvas-layout-retry cursor-pointer border-0 bg-transparent p-0 font-inherit font-medium text-loom-accent outline-none focus-visible:outline-1 focus-visible:outline-loom-accent focus-visible:outline-offset-2"
            onClick={() => void layoutPersistence.retry()}
            aria-label={t("canvas.retryLayout")}
          >
            {t("message.retry")}
          </button>
        </div>
      )}
      <ReactFlow
        className={classNames(
          "loom-canvas",
          interaction.kind === "dragging" && "is-dragging",
          interaction.kind === "resizing" && "is-resizing",
        )}
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodesDraggable={interaction.kind !== "resizing"}
        panOnDrag={interaction.kind !== "resizing"}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        selectionOnDrag={false}
        onPaneClick={onPaneClick}
        onNodeClick={onNodeClick}
        onNodeMouseEnter={onNodeMouseEnter}
        onNodeMouseLeave={onNodeMouseLeave}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onInit={(instance) => {
          flowRef.current = instance;
        }}
        onMove={onViewportMove}
        defaultEdgeOptions={defaultEdgeOptions}
        minZoom={0.55}
        maxZoom={1.6}
        onlyRenderVisibleElements
        proOptions={proOptions}
      >
        <CanvasZoomControls
          zoom={zoom}
          onZoomOut={() => void flowRef.current?.zoomOut({ duration: viewportDuration() })}
          onZoomIn={() => void flowRef.current?.zoomIn({ duration: viewportDuration() })}
          onResetZoom={() => void flowRef.current?.zoomTo(1, { duration: viewportDuration() })}
        />
        <Background
          variant={BackgroundVariant.Dots}
          gap={26}
          size={1}
          color="var(--canvas-dot)"
        />
        <MiniMap
          pannable
          zoomable
          nodeColor={(node) => (node.selected ? "var(--accent)" : "var(--minimap-node)")}
          nodeStrokeWidth={0}
          maskColor="var(--minimap-mask)"
        />
      </ReactFlow>
      <ConfirmDialog
        open={Boolean(deletingNodeId)}
        onOpenChange={(open) => {
          if (!open) setDeletingNodeId(null);
        }}
        title={t("chat.deleteBranchTitle")}
        description={t("nav.deleteIrreversible") + (pendingDeletion ? " " + t("queue.deleteCount",{count:pendingDeletion}) : "")}
        onConfirm={() => void confirmDeleteNode()}
      />
    </BranchContext.Provider>
  );
}
