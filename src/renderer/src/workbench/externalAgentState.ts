import type {
  ExternalAgentEvent,
  ExternalAgentHistorySession,
  ExternalAgentSessionDto,
  ExternalAgentSessionSource,
  ExternalAgentSessionStatus,
  ExternalAgentTool,
} from "../../../common/externalAgents";

const MAX_EVENTS = 300;
const MAX_DELTA_CHARS = 8_000;

export interface ExternalAgentUiState {
  sessions: ExternalAgentSessionDto[];
  events: Record<string, ExternalAgentEvent[]>;
  activeId: string | null;
}

export function initialExternalAgentState(sessions: ExternalAgentSessionDto[]): ExternalAgentUiState {
  const ordered = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    sessions: ordered,
    events: Object.fromEntries(ordered.map((session) => [session.id, []])),
    activeId: ordered.find((session) => session.status !== "stopped")?.id ?? ordered[0]?.id ?? null,
  };
}

function isComposerSnapshot(event: ExternalAgentEvent): boolean {
  return event.type === "plan" || event.type === "context_usage";
}

export function applyExternalEvent(
  state: ExternalAgentUiState,
  event: ExternalAgentEvent,
): ExternalAgentUiState {
  if (event.type === "session") {
    const sessions = upsertSession(state.sessions, event.session);
    return {
      ...state,
      sessions,
      events: state.events[event.session.id] ? state.events : { ...state.events, [event.session.id]: [] },
      activeId: state.activeId ?? event.session.id,
    };
  }

  const sessionId = "sessionId" in event ? event.sessionId : undefined;
  if (!sessionId) return state;

  const existing = state.events[sessionId] ?? [];
  const last = existing[existing.length - 1];
  let nextEvents: ExternalAgentEvent[];

  if (isComposerSnapshot(event)) {
    const index = existing.findIndex((snapshot) => snapshot.type === event.type);
    nextEvents = index < 0 ? [...existing, event] : existing.map((snapshot, i) => i === index ? event : snapshot);
  } else if (
    last &&
    (event.type === "assistant_delta" || event.type === "thought_delta") &&
    last.type === event.type
  ) {
    const text = (last.text + event.text).slice(-MAX_DELTA_CHARS);
    nextEvents = [...existing.slice(0, -1), { ...last, text }];
  } else {
    nextEvents = [...existing, event];
  }
  if (nextEvents.length > MAX_EVENTS) nextEvents.splice(nextEvents.findIndex((entry) => !isComposerSnapshot(entry)), 1);
  if (isComposerSnapshot(event)) return { ...state, events: { ...state.events, [sessionId]: nextEvents } };

  const status = nextStatus(event, state.sessions.find((session) => session.id === sessionId)?.status);
  const sessions = state.sessions.map((session) =>
    session.id === sessionId ? { ...session, status, updatedAt: Date.now() } : session,
  );
  return {
    ...state,
    sessions,
    events: { ...state.events, [sessionId]: nextEvents },
  };
}

export interface ProjectSessionEntry {
  key: string;
  tool: ExternalAgentTool;
  nativeSessionId: string;
  title: string;
  status: ExternalAgentSessionStatus;
  source: ExternalAgentSessionSource;
  live: boolean;
  sessionId?: string;
  cwd: string;
  updatedAt: number;
}

const LIVE_STATUSES: ExternalAgentSessionStatus[] = ["starting", "ready", "thinking", "waiting"];

export function isLiveStatus(status: ExternalAgentSessionStatus): boolean {
  return LIVE_STATUSES.includes(status);
}

/** 同一原生会话只保留一条；Loom 记录优先，运行中优先。 */
export function mergeProjectSessions(
  sessions: ExternalAgentSessionDto[],
  history: ExternalAgentHistorySession[],
  cwd: string,
): ProjectSessionEntry[] {
  const byKey = new Map<string, ProjectSessionEntry>();
  for (const session of sessions) {
    if ((session.projectCwd || session.cwd) !== cwd) continue;
    const key = `${session.tool}:${session.nativeSessionId || session.id}`;
    byKey.set(key, {
      key,
      tool: session.tool,
      nativeSessionId: session.nativeSessionId,
      title: session.title || session.cwd,
      status: session.status,
      source: session.source,
      live: isLiveStatus(session.status),
      sessionId: session.id,
      cwd: session.cwd,
      updatedAt: session.updatedAt,
    });
  }
  for (const entry of history) {
    const key = `${entry.tool}:${entry.nativeSessionId}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      tool: entry.tool,
      nativeSessionId: entry.nativeSessionId,
      title: entry.title || entry.cwd,
      status: "stopped",
      source: "history",
      live: false,
      cwd: entry.cwd,
      updatedAt: entry.lastActiveAt,
    });
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

/** 用历史回放填充时间线，不改写会话状态（Claude 历史是只读预览）。 */
export function seedExternalHistory(
  state: ExternalAgentUiState,
  session: ExternalAgentSessionDto,
  events: ExternalAgentEvent[],
): ExternalAgentUiState {
  return {
    sessions: upsertSession(state.sessions, session),
    events: { ...state.events, [session.id]: events.slice(-MAX_EVENTS) },
    activeId: session.id,
  };
}

export function addExternalSession(
  state: ExternalAgentUiState,
  session: ExternalAgentSessionDto,
): ExternalAgentUiState {
  return {
    ...state,
    sessions: upsertSession(state.sessions, session),
    events: state.events[session.id] ? state.events : { ...state.events, [session.id]: [] },
    activeId: session.id,
  };
}

function upsertSession(
  sessions: ExternalAgentSessionDto[],
  session: ExternalAgentSessionDto,
): ExternalAgentSessionDto[] {
  const next = sessions.some((candidate) => candidate.id === session.id)
    ? sessions.map((candidate) => (candidate.id === session.id ? session : candidate))
    : [session, ...sessions];
  return next.sort((a, b) => b.updatedAt - a.updatedAt);
}

function nextStatus(
  event: Exclude<ExternalAgentEvent, { type: "session" }>,
  current: ExternalAgentSessionStatus | undefined,
): ExternalAgentSessionStatus {
  if (event.type === "permission" || event.type === "question") return "waiting";
  if (event.type === "turn_end") return event.reason === "failed" ? "error" : "ready";
  if (event.type === "error") return event.disconnected ? "stopped" : "error";
  if (event.type === "user_message" || event.type === "assistant_delta" || event.type === "thought_delta") {
    return current === "waiting" ? "waiting" : "thinking";
  }
  return current ?? "thinking";
}
