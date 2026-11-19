import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderOpen, Play } from "lucide-react";
import type {
  ExternalAgentEvent,
  ExternalAgentQuestion,
  ExternalAgentSessionDto,
  ExternalAgentTool,
} from "../../../common/externalAgents";
import { Composer } from "../composer/Composer";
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
  onCancel: (id: string) => Promise<unknown>;
  onPrompt: (id: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  onPermission: (id: string, requestId: string, optionId: string | null) => Promise<unknown>;
  onAnswer: (id: string, requestId: string, answers: Record<string, string[]>) => Promise<unknown>;
}

const TOOL_LABEL: Record<ExternalAgentTool, string> = { claude: "Claude", codex: "Codex" };

export function ExternalAgentPanel(props: ExternalAgentPanelProps) {
  const [tool, setTool] = useState<ExternalAgentTool>("claude");
  const [cwd, setCwd] = useState("");
  const [model, setModel] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Record<string, boolean>>({});

  const active = props.sessions.find((session) => session.id === props.activeId) ?? null;
  const activeEvents = active ? props.events[active.id] ?? [] : [];
  const pendingPermission = [...activeEvents]
    .reverse()
    .find((event) => event.type === "permission" && !resolved[event.requestId]);
  const pendingQuestion = [...activeEvents]
    .reverse()
    .find((event) => event.type === "question" && !resolved[event.requestId]);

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
      const result = await props.onStart(tool, cwd, model.trim() || undefined);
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
              onClick={() => setTool(candidate)}
            >
              {TOOL_LABEL[candidate]}
            </button>
          ))}
          <button type="button" className={buttonClassName("default")} onClick={() => void pick()}>
            <FolderOpen size={14} /> 目录
          </button>
          <input
            className={cn(fieldClassName, "max-w-[200px]")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="模型（可选）"
            aria-label="模型"
          />
          <button type="button" className={buttonClassName("primary")} disabled={busy} onClick={() => void start()}>
            <Play size={14} /> 启动
          </button>
        </div>
      )}

      {!active && cwd && <div className="mb-loom-2 truncate text-[11.5px] text-loom-muted">{cwd}</div>}
      {message && <div className="mb-loom-2 text-[11.5px] text-loom-err">{message}</div>}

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
              value={draft}
              onChange={setDraft}
              busy={active.status === "thinking" || active.status === "starting"}
              placeholder="发送消息（Enter 发送，Shift+Enter 换行）"
              canRegenerate={false}
              onSubmit={async (text) => {
                const result = await props.onPrompt(active.id, text);
                if (!result.ok) setMessage(result.message ?? "发送失败。");
                return { ok: result.ok };
              }}
              onStop={() => void props.onCancel(active.id)}
              onOpenPersona={() => {}}
              onClearNode={() => {}}
              onRegenerate={() => {}}
              onSetModel={() => {}}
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
      messages.push({ id: `u-${index}`, role: "user", text: event.text });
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
  const renderMessage = (message: ExtMessage) => (
    <Message
      role={message.role}
      text={message.text}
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
                  text={item.message.text}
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
