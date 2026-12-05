import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderOpen, Play } from "lucide-react";
import {
  EXTERNAL_IMAGE_MIMES,
  EXTERNAL_MAX_IMAGES,
  EXTERNAL_MAX_IMAGE_BYTES,
} from "../../../common/externalPrompt";
import type {
  ExternalAgentEvent,
  ExternalAgentQuestion,
  ExternalAgentSessionDto,
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
} from "../../../common/externalAgents";
import { Composer, type ComposerImage } from "../composer/Composer";
import { ModelSwitcher } from "../composer/ModelSwitcher";
import { TodoProgressPanel } from "../composer/TodoProgressPanel";
import { useI18n } from "../i18n/I18nProvider";
import { Message, type MsgRole } from "../message/Message";
import { TurnProcess } from "../canvas/TurnProcess";
import { useComposerHeightVar } from "../canvas/useComposerHeightVar";
import {
  groupTurnTimelineMessages,
  upsertToolTimelineMessage,
  type ToolTimelineMessage,
} from "../canvas/toolTimeline";
import { buttonClassName, fieldClassName } from "../ui/styles";
import { cn } from "../ui/styles";

export interface ExternalAgentPanelProps {
  sessions: ExternalAgentSessionDto[];
  events: Record<string, ExternalAgentEvent[]>;
  activeId: string | null;
  onPickDir: () => Promise<string | undefined>;
  onStart: (tool: ExternalAgentTool, cwd: string, model?: string) => Promise<{ ok: boolean; message?: string }>;
  onStop: (id: string) => Promise<unknown>;
  onListModels?: (
    tool: ExternalAgentTool,
    cwd?: string,
    options?: { forceRefresh?: boolean },
  ) => Promise<{
    ok: boolean;
    models?: ExternalModelOption[];
    snapshot?: ExternalModelCatalogSnapshot;
    message?: string;
  }>;
  onSetModel?: (id: string, model: string) => Promise<{ ok: boolean; message?: string }>;
  onCancel: (id: string) => Promise<unknown>;
  onPrompt: (id: string, text: string, images?: ComposerImage[]) => Promise<{ ok: boolean; message?: string }>;
  onPermission: (id: string, requestId: string, optionId: string | null) => Promise<unknown>;
  onAnswer: (id: string, requestId: string, answers: Record<string, string[]>) => Promise<unknown>;
}

const TOOL_LABEL: Record<ExternalAgentTool, string> = { claude: "Claude", codex: "Codex" };

function decodedImageBytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

export function ExternalAgentPanel(props: ExternalAgentPanelProps) {
  const { t } = useI18n();
  const [tool, setTool] = useState<ExternalAgentTool>("claude");
  const [cwd, setCwd] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ExternalModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsStaleHint, setModelsStaleHint] = useState<string | null>(null);
  const [modelsError, setModelsError] = useState<{ tool: ExternalAgentTool; cwd?: string; message: string } | null>(null);
  const [pendingModelBySession, setPendingModelBySession] = useState<Record<string, string>>({});
  const [nextTurnHintBySession, setNextTurnHintBySession] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Record<string, boolean>>({});
  const [imageDrafts, setImageDrafts] = useState<Record<string, ComposerImage[]>>({});
  const imageDraftsRef = useRef(imageDrafts);
  const imageRevisions = useRef<Record<string, number>>({});
  const modelFetchSeqRef = useRef(0);

  function updateImages(id: string, next: ComposerImage[] | ((current: ComposerImage[]) => ComposerImage[])) {
    const resolved = typeof next === "function" ? next(imageDraftsRef.current[id] ?? []) : next;
    imageDraftsRef.current = { ...imageDraftsRef.current, [id]: resolved };
    imageRevisions.current[id] = (imageRevisions.current[id] ?? 0) + 1;
    setImageDrafts(imageDraftsRef.current);
  }

  async function selectImages(id: string, files: File[]) {
    const allowed = new Set<string>(EXTERNAL_IMAGE_MIMES);
    const existing = imageDraftsRef.current[id] ?? [];
    const existingBytes = existing.reduce((sum, image) => sum + decodedImageBytes(image.data), 0);
    if (!files.length || files.some((file) => !allowed.has(file.type))
      || existing.length + files.length > EXTERNAL_MAX_IMAGES
      || existingBytes + files.reduce((sum, file) => sum + file.size, 0) > EXTERNAL_MAX_IMAGE_BYTES) {
      setMessage(t("composer.invalidImages"));
      return;
    }
    const incoming: ComposerImage[] = [];
    for (const file of files) {
      const image = await new Promise<ComposerImage | null>((resolve) => {
        const reader = new FileReader();
        reader.onerror = () => resolve(null);
        reader.onload = () => resolve({
          mimeType: file.type,
          data: String(reader.result ?? "").replace(/^data:[^;]+;base64,/, ""),
        });
        reader.readAsDataURL(file);
      });
      if (!image) {
        setMessage(t("composer.invalidImages"));
        return;
      }
      incoming.push(image);
    }
    const currentImages = imageDraftsRef.current[id] ?? [];
    const totalBytes = [...currentImages, ...incoming].reduce((sum, image) => sum + decodedImageBytes(image.data), 0);
    if (currentImages.length + incoming.length > EXTERNAL_MAX_IMAGES || totalBytes > EXTERNAL_MAX_IMAGE_BYTES) {
      setMessage(t("composer.invalidImages"));
      return;
    }
    updateImages(id, (current) => [...current, ...incoming]);
  }

  const active = props.sessions.find((session) => session.id === props.activeId) ?? null;
  const activeEvents = active ? props.events[active.id] ?? [] : [];
  const newestFirst = [...activeEvents].reverse();
  const pendingPermission = newestFirst.find((event) => event.type === "permission" && !resolved[event.requestId]);
  const pendingQuestion = newestFirst.find((event) => event.type === "question" && !resolved[event.requestId]);
  const plan = newestFirst.find((event) => event.type === "plan");
  const contextUsage = newestFirst.find((event) => event.type === "context_usage")?.usage;

  const modelTool = active?.tool ?? tool;
  const modelCwd = active?.cwd ?? cwd;
  const currentModelsError = modelsError?.tool === modelTool && modelsError.cwd === (modelCwd || undefined)
    ? modelsError.message : null;
  const visibleMessage = message ?? currentModelsError;
  const loadModels = useCallback(
    (targetTool: ExternalAgentTool, targetCwd?: string, forceRefresh = false) => {
      if (!props.onListModels) return;
      const seq = ++modelFetchSeqRef.current;
      setModelsLoading(true);
      setModelsError(null);
      const call = forceRefresh
        ? props.onListModels(targetTool, targetCwd, { forceRefresh: true })
        : props.onListModels(targetTool, targetCwd);
      void call
        .then((result) => {
          if (modelFetchSeqRef.current !== seq) return;
          if (result.ok) {
            setModels(result.models ?? []);
            setModelsStaleHint(
              result.snapshot?.status === "stale" ? t("composer.modelListStaleHint") : null,
            );
          } else {
            setModelsStaleHint(null);
            setModelsError({ tool: targetTool, cwd: targetCwd, message: result.message ?? t("composer.noModels") });
          }
        })
        .catch((error) => {
          if (modelFetchSeqRef.current !== seq) return;
          setModelsStaleHint(null);
          setModelsError({ tool: targetTool, cwd: targetCwd, message: String((error as Error)?.message ?? error) || t("composer.noModels") });
        })
        .finally(() => {
          if (modelFetchSeqRef.current === seq) setModelsLoading(false);
        });
    },
    [props.onListModels, t],
  );

  useEffect(() => {
    loadModels(modelTool, modelCwd || undefined, false);
    return () => {
      modelFetchSeqRef.current += 1;
    };
  }, [loadModels, modelCwd, modelTool]);

  const refreshModels = useCallback(() => {
    loadModels(modelTool, modelCwd || undefined, true);
  }, [loadModels, modelCwd, modelTool]);

  async function switchActiveModel(session: ExternalAgentSessionDto, next: string) {
    if (!props.onSetModel) return;
    const id = session.id;
    setMessage(null);
    setPendingModelBySession((current) => ({ ...current, [id]: next }));
    try {
      const result = await props.onSetModel(id, next);
      if (result && !result.ok) {
        setMessage(result.message ?? t("composer.modelSwitchFailed"));
      } else if (session.capabilities.modelSwitch === "next_turn") {
        setNextTurnHintBySession((current) => ({ ...current, [id]: true }));
      }
    } catch (error) {
      setMessage(String((error as Error)?.message ?? error) || t("composer.modelSwitchFailed"));
    } finally {
      setPendingModelBySession((current) => {
        if (current[id] !== next) return current;
        const { [id]: _removed, ...rest } = current;
        return rest;
      });
    }
  }

  async function pick() {
    const path = await props.onPickDir();
    if (path) setCwd(path);
  }

  async function start() {
    if (!cwd) {
      setMessage("请先选择项目目录。");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await props.onStart(tool, cwd, model || undefined);
      if (!result.ok) setMessage(result.message ?? "启动失败。");
    } finally {
      setBusy(false);
    }
  }



  async function permission(optionId: string | null) {
    if (!active || !pendingPermission || pendingPermission.type !== "permission") return;
    setResolved((prev) => ({ ...prev, [pendingPermission.requestId]: true }));
    await props.onPermission(active.id, pendingPermission.requestId, optionId);
  }

  async function answer(requestId: string, answers: Record<string, string[]>) {
    if (!active) return;
    setResolved((prev) => ({ ...prev, [requestId]: true }));
    await props.onAnswer(active.id, requestId, answers);
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {!active && (
        <div className="mb-loom-4 flex flex-wrap items-center gap-loom-2">
          {(["claude", "codex"] as ExternalAgentTool[]).map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={buttonClassName(tool === candidate ? "primary" : "default")}
              disabled={busy}
              onClick={() => {
                if (candidate === tool) return;
                setTool(candidate);
                setModel("");
                setModels([]);
                setModelsStaleHint(null);
                setMessage(null);
              }}
            >
              {TOOL_LABEL[candidate]}
            </button>
          ))}
          <button type="button" className={buttonClassName("default")} onClick={() => void pick()}>
            <FolderOpen size={14} /> 目录
          </button>
          <ModelSwitcher
            model={model || undefined}
            options={models}
            onSelect={setModel}
            loading={modelsLoading}
            preferOptionName
            onRefresh={props.onListModels ? refreshModels : undefined}
            footerHint={modelsStaleHint ?? undefined}
            disabled={busy}
          />
          <button type="button" className={buttonClassName("primary")} disabled={busy} onClick={() => void start()}>
            <Play size={14} /> 启动
          </button>
        </div>
      )}

      {!active && cwd && <div className="mb-loom-2 truncate text-[11.5px] text-loom-muted">{cwd}</div>}
      {visibleMessage && <div role="alert" className="mb-loom-2 text-[11.5px] text-loom-err">{visibleMessage}</div>}

      {!active ? (
        <div className="activity-empty large">从左侧选择一个会话，或使用上方启动新会话。</div>
      ) : (
        <ExternalAgentChat
          events={activeEvents}
          streaming={active.status === "thinking"}
          overlays={
            <>
              {pendingPermission && pendingPermission.type === "permission" && (
                <div className="mx-loom-4 mb-loom-3 rounded-loom-md border border-loom-warn/40 bg-loom-warn/5 p-loom-3">
                  <strong className="text-[12.5px]">{pendingPermission.title}</strong>
                  {pendingPermission.detail && (
                    <div className="mt-1 text-[11.5px] text-loom-muted">{pendingPermission.detail}</div>
                  )}
                  <div className="mt-loom-2 flex flex-wrap gap-loom-2">
                    {pendingPermission.options.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={buttonClassName("default")}
                        onClick={() => void permission(option.id)}
                      >
                        {option.label}
                      </button>
                    ))}
                    <button type="button" className={buttonClassName("default")} onClick={() => void permission(null)}>
                      拒绝
                    </button>
                  </div>
                </div>
              )}

              {pendingQuestion && pendingQuestion.type === "question" && (
                <QuestionCard
                  key={pendingQuestion.requestId}
                  questions={pendingQuestion.questions}
                  onSubmit={(answers) => void answer(pendingQuestion.requestId, answers)}
                />
              )}
            </>
          }
          composer={
            <Composer
              mode="external"
              nodeId={`external:${active.id}`}
              value={drafts[active.id] ?? ""}
              onChange={(next) => setDrafts((current) => ({ ...current, [active.id]: next }))}
              images={active.capabilities.images ? (imageDrafts[active.id] ?? []) : []}
              onImagesChange={active.capabilities.images ? (next) => updateImages(active.id, next) : undefined}
              onImagesSelected={active.capabilities.images ? (files) => void selectImages(active.id, files) : undefined}
              allowImages={active.capabilities.images}
              busy={active.status === "thinking" || active.status === "starting"}
              showModelSwitcher={active.capabilities.modelSwitch !== "none"}
              model={active.model}
              pendingModel={pendingModelBySession[active.id]}
              modelPending={Boolean(pendingModelBySession[active.id])}
              modelsLoading={modelsLoading}
              modelSwitcherDisabled={active.status === "starting" || Boolean(pendingModelBySession[active.id])}
              externalModelOptions={models}
              onRefreshModels={props.onListModels ? refreshModels : undefined}
              modelFooterHint={
                [
                  active.capabilities.modelSwitch === "next_turn" ? t("composer.modelNextTurnHint") : null,
                  modelsStaleHint,
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              telemetryLine={
                active.capabilities.modelSwitch === "next_turn" && nextTurnHintBySession[active.id] ? (
                  <div className="px-loom-1 text-[11px] text-loom-muted">{t("composer.modelNextTurnHint")}</div>
                ) : undefined
              }
              onSetModel={(next) => void switchActiveModel(active, next)}
              placeholder={t("chat.inputPlaceholder")}
              topAccessory={active.capabilities.plan && plan?.steps.length ? (
                <TodoProgressPanel plan={{ planId: `${active.id}:${plan.planId}`, todos: plan.steps }} />
              ) : undefined}
              reportedContextUsage={active.capabilities.usage ? contextUsage ?? null : undefined}
              canRegenerate={false}
              onSubmit={async (text, images) => {
                const id = active.id;
                const submittedImages = images;
                const baselineRevision = imageRevisions.current[id] ?? 0;
                const result = images.length
                  ? await props.onPrompt(id, text, images)
                  : await props.onPrompt(id, text);
                if (!result.ok) {
                  setMessage(result.message ?? "发送失败。");
                  if ((imageRevisions.current[id] ?? 0) === baselineRevision + 1) {
                    updateImages(id, (current) => current.length ? current : submittedImages);
                  }
                } else {
                  setDrafts((current) => current[id]?.trim() === text ? { ...current, [id]: "" } : current);
                  setNextTurnHintBySession((current) => {
                    if (!current[id]) return current;
                    const { [id]: _removed, ...rest } = current;
                    return rest;
                  });
                }
                return { ok: result.ok };
              }}
              onStop={() => void props.onCancel(active.id)}
              onOpenPersona={() => {}}
              onClearNode={() => {}}
              onRegenerate={() => {}}
              onCompact={() => {}}
            />
          }
        />
      )}
    </section>
  );
}

function toolDetail(input?: string): string | undefined {
  if (!input) return undefined;
  try {
    const value = JSON.parse(input) as Record<string, unknown>;
    for (const key of ["command", "file_path", "path", "pattern", "url", "query", "description"]) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
  } catch {
    // 非 JSON 输入直接展示原文。
  }
  return input;
}

interface ExtMessage extends ToolTimelineMessage {
  id: string;
  role: MsgRole;
  imageCount?: number;
}

function parseToolArgs(input?: string): unknown {
  if (!input) return undefined;
  try {
    return JSON.parse(input);
  } catch {
    return { input };
  }
}

function buildMessages(events: ExternalAgentEvent[]): ExtMessage[] {
  let messages: ExtMessage[] = [];
  let assistant: ExtMessage | null = null;
  const createToolMessage = (toolCall: NonNullable<ExtMessage["toolCall"]>): ExtMessage => ({
    id: `tool-${toolCall.id}`,
    role: "tool",
    text: toolCall.summary ?? "",
    toolCall,
  });
  const toolName = (id: string) =>
    messages.find((message) => message.toolCall?.id === id)?.toolCall?.name ?? "tool";

  for (const [index, event] of events.entries()) {
    if (event.type === "user_message") {
      assistant = null;
      messages.push({ id: `u-${index}`, role: "user", text: event.text, imageCount: event.imageCount || undefined });
    } else if (event.type === "assistant_delta") {
      if (assistant) assistant.text += event.text;
      else {
        assistant = { id: `a-${index}`, role: "assistant", text: event.text };
        messages.push(assistant);
      }
    } else if (event.type === "thought_delta") {
      if (assistant) assistant.thinking = (assistant.thinking ?? "") + event.text;
      else {
        assistant = { id: `a-${index}`, role: "assistant", text: "", thinking: event.text };
        messages.push(assistant);
      }
    } else if (event.type === "tool_start") {
      messages = upsertToolTimelineMessage(
        messages,
        {
          state: "start",
          toolCallId: event.toolCallId,
          toolName: event.name,
          summary: toolDetail(event.input),
          args: parseToolArgs(event.input),
        },
        createToolMessage,
      );
      assistant = null;
    } else if (event.type === "tool_update") {
      messages = upsertToolTimelineMessage(
        messages,
        {
          state: "update",
          toolCallId: event.toolCallId,
          toolName: toolName(event.toolCallId),
          summary: event.summary,
        },
        createToolMessage,
      );
    } else if (event.type === "tool_end") {
      messages = upsertToolTimelineMessage(
        messages,
        {
          state: "end",
          toolCallId: event.toolCallId,
          toolName: toolName(event.toolCallId),
          details: event.output,
          isError: event.isError,
        },
        createToolMessage,
      );
    } else if (event.type === "error") {
      assistant = null;
      messages.push({
        id: `e-${index}`,
        role: "error",
        text: event.hint ? `${event.message}\n${event.hint}` : event.message,
      });
    }
  }
  return messages;
}

function ExternalAgentChat({
  events,
  streaming,
  overlays,
  composer,
}: {
  events: ExternalAgentEvent[];
  streaming: boolean;
  overlays: ReactNode;
  composer: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const { t } = useI18n();
  useComposerHeightVar(composerRef, rootRef);

  const messages = useMemo(() => buildMessages(events), [events]);
  const items = useMemo(() => groupTurnTimelineMessages(messages), [messages]);
  const lastEnd = [...events].reverse().find((event) => event.type === "turn_end");

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }
  const outcome = streaming
    ? "running"
    : lastEnd?.type === "turn_end"
      ? lastEnd.reason === "completed"
        ? "completed"
        : lastEnd.reason === "cancelled"
          ? "aborted"
          : "failed"
      : undefined;
  const messageText = (message: ExtMessage) => message.imageCount
    ? [message.text, t("monitor.imageCount", { count: message.imageCount })].filter(Boolean).join("\n\n")
    : message.text;
  const renderMessage = (message: ExtMessage) => (
    <Message
      role={message.role}
      text={messageText(message)}
      thinking={message.thinking}
      density="comfortable"
      showActions={false}
    />
  );

  return (
    <div className="chatview flex-1" ref={rootRef}>
      <div className="scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="thread">
          {items.length === 0 ? (
            <div className="cv-empty">还没有消息。</div>
          ) : (
            items.map((item, index) =>
              item.kind === "process" ? (
                <TurnProcess
                  key={item.key}
                  messages={item.messages}
                  running={streaming && item.current}
                  outcome={item.current ? outcome : undefined}
                  density="comfortable"
                  renderMessage={renderMessage}
                />
              ) : (
                <Message
                  key={item.message.id}
                  role={item.message.role}
                  text={messageText(item.message)}
                  thinking={item.message.thinking}
                  density="comfortable"
                  showActions={false}
                  streaming={
                    streaming && index === items.length - 1 && item.message.role === "assistant"
                  }
                />
              ),
            )
          )}
        </div>
      </div>
      {overlays}
      <div className="composer" ref={composerRef}>{composer}</div>
    </div>
  );
}

function QuestionCard({
  questions,
  onSubmit,
}: {
  questions: ExternalAgentQuestion[];
  onSubmit: (answers: Record<string, string[]>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  return (
    <div className="mx-loom-4 mb-loom-3 rounded-loom-md border border-loom-accent/40 bg-loom-accent/5 p-loom-3">
      {questions.map((question) => (
        <div key={question.id} className="mb-loom-2">
          <strong className="text-[12.5px]">{question.header || question.question}</strong>
          {question.header && question.question !== question.header && (
            <div className="text-[11.5px] text-loom-muted">{question.question}</div>
          )}
          <div className="mt-loom-1 flex flex-wrap gap-loom-2">
            {question.options?.length ? (
              question.options.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className={buttonClassName(
                    answers[question.id]?.[0] === option.label ? "primary" : "default",
                    "h-8",
                  )}
                  onClick={() => setAnswers((prev) => ({ ...prev, [question.id]: [option.label] }))}
                >
                  {option.label}
                </button>
              ))
            ) : (
              <input
                className={cn(fieldClassName, "h-8 max-w-[320px] py-0")}
                aria-label={question.question}
                onChange={(event) => setAnswers((prev) => ({ ...prev, [question.id]: [event.target.value] }))}
              />
            )}
          </div>
        </div>
      ))}
      <button type="button" className={buttonClassName("primary", "h-8")} onClick={() => onSubmit(answers)}>
        提交回答
      </button>
    </div>
  );
}
