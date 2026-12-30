import { useQueues } from "../composer/useMessageQueue";
import { useEffect, useState } from "react";
import { Bot, ChevronRight, Folder, MoreHorizontal, Plus, Terminal } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ExternalAgentProjectCandidate, ExternalAgentTool } from "../../../common/externalAgents";
import type { SurfaceCtx } from "../surfaces";
import { ConfirmDialog, Modal } from "../ui/dialogs";
import { Disclosure } from "../ui/Disclosure";
import { buttonClassName } from "../ui/styles";
import { cn } from "../ui/styles";
import { useI18n } from "../i18n/I18nProvider";
import { mergeProjectSessions, type ProjectSessionEntry } from "./externalAgentState";

const EXPANSION_KEY = "loom:sidebar:expanded-workstation-projects";
const TOOL_LABEL: Record<ExternalAgentTool, string> = { claude: "Claude", codex: "Codex" };

function readExpanded(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANSION_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function relative(ts: number): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
}

function dotClass(entry: ProjectSessionEntry): string {
  if (entry.status === "waiting") return "waiting";
  if (entry.live) return "active";
  return "ended";
}

export function WorkstationProjects({ ctx, onOpen }: { ctx: SurfaceCtx; onOpen: () => void }) {
  const { t } = useI18n();
  const queues = useQueues();
  const pendingFor = (id:string) => queues[`external:${id}`]?.items.length ?? 0;
  const projects = ctx.externalAgentProjects ?? [];
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [candidates, setCandidates] = useState<ExternalAgentProjectCandidate[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ cwd: string; name: string } | null>(null);

  useEffect(() => {
    localStorage.setItem(EXPANSION_KEY, JSON.stringify([...expanded]));
  }, [expanded]);

  function toggle(cwd: string, opening: boolean) {
    setError(null);
    setExpanded((current) => {
      const next = new Set(current);
      if (opening) next.add(cwd);
      else next.delete(cwd);
      return next;
    });
    if (opening) void ctx.loadExternalHistory?.(cwd);
  }

  async function openAdd() {
    setDialogOpen(true);
    setError(null);
    if (candidates) return;
    setLoading(true);
    try {
      const result = await ctx.discoverExternalProjects?.();
      if (result?.ok) setCandidates(result.candidates ?? []);
      else setError(result?.message ?? "项目发现失败。");
    } finally {
      setLoading(false);
    }
  }

  async function addProjects(cwds: string[]) {
    const result = await ctx.addExternalProjects?.(cwds);
    if (result?.ok) {
      setError(null);
      setDialogOpen(false);
      setSelected(new Set());
      setCandidates(null);
    } else {
      setError(result?.message ?? t("monitor.addFailed"));
    }
  }

  async function openSession(entry: ProjectSessionEntry, cwd: string) {
    setBusyKey(entry.key);
    setError(null);
    try {
      const hasEvents = entry.sessionId
        ? (ctx.externalAgentEvents?.[entry.sessionId]?.length ?? 0) > 0
        : false;
      if (entry.sessionId && (entry.live || hasEvents || pendingFor(entry.sessionId) || !entry.nativeSessionId)) {
        ctx.setActiveExternalAgentId?.(entry.sessionId);
        onOpen();
        return;
      }
      const result = await ctx.openExternalHistory?.({
        tool: entry.tool,
        nativeSessionId: entry.nativeSessionId,
        cwd,
        title: entry.title,
      });
      if (result?.ok && result.sessionId) {
        ctx.setActiveExternalAgentId?.(result.sessionId);
        onOpen();
      } else {
        setError(result?.message ?? "打开历史会话失败。");
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function newSession(cwd: string, tool: ExternalAgentTool) {
    setError(null);
    const result = await ctx.startExternalAgent?.(tool, cwd);
    if (result?.ok) {
      setExpanded((current) => new Set(current).add(cwd));
      onOpen();
    } else {
      setError(result?.message ?? "启动失败。");
    }
  }

  return (
    <>
      <div className="sb-label flex items-center px-[9px] pb-2 pt-loom-4 text-[12.5px] font-semibold text-loom-faint">
        项目
        <button
          className="sb-add ml-auto grid size-5 cursor-pointer place-items-center rounded-loom-sm border-0 bg-transparent p-0 text-loom-muted hover:bg-loom-text/8 hover:text-loom-text"
          aria-label="添加项目"
          onClick={() => void openAdd()}
        >
          <Plus size={15} />
        </button>
      </div>

      {error && !dialogOpen && <div className="sb-hint px-[9px] pb-[6px] text-[11px] text-loom-err">{error}</div>}

      {projects.length === 0 ? (
        <div className="sb-hint px-[9px] pb-[6px] pt-[2px] text-[11px] text-loom-faint">
          {t("monitor.addHint")}
        </div>
      ) : (
        projects.map((project) => {
          const history = ctx.externalAgentHistory?.[project.cwd] ?? [];
          const entries = mergeProjectSessions(ctx.externalAgentSessions ?? [], history, project.cwd);
          const isOpen = expanded.has(project.cwd);
          const live = entries.filter((entry) => entry.live);
          const waiting = entries.some((entry) => entry.status === "waiting");
          const loadingHistory = ctx.externalAgentHistoryLoading?.[project.cwd];
          return (
            <Disclosure
              key={project.cwd}
              className="sb-workstation-project"
              open={isOpen}
              onOpenChange={(open) => toggle(project.cwd, open)}
              contentClassName="sb-workstation-project__content"
              trigger={
                <button type="button" className="sb-project sb-project--workstation" title={project.cwd}>
                  <ChevronRight size={13} className="sb-workstation-project__chevron" aria-hidden="true" />
                  <span className="sb-project-icon">
                    <Folder size={14} />
                    {(live.length > 0 || waiting) && (
                      <span
                        className={cn("state-dot sb-project-icon__dot", waiting ? "waiting" : "active")}
                        aria-label={waiting ? t("monitor.livenessWaiting") : t("monitor.active")}
                        title={waiting ? t("monitor.livenessWaiting") : t("monitor.active")}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {entries.length > 0 && (
                    <span className="min-w-[18px] shrink-0 text-right text-[11px] tabular-nums text-loom-faint">{entries.length}</span>
                  )}
                </button>
              }
              afterTrigger={<>
                <div className="sb-workstation-project__actions">
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button
                        type="button"
                        className="grid size-6 cursor-pointer place-items-center rounded-loom-sm border-0 bg-transparent p-0 text-loom-muted hover:bg-loom-text/8 hover:text-loom-text"
                        aria-label={`${project.name} 操作`}
                      >
                        <MoreHorizontal size={14} />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content className="approval-select-content" sideOffset={6} align="end">
                        <DropdownMenu.Item className="approval-select-item" onSelect={() => void newSession(project.cwd, "claude")}>
                          <Bot size={13} /> 新建 Claude 会话
                        </DropdownMenu.Item>
                        <DropdownMenu.Item className="approval-select-item" onSelect={() => void newSession(project.cwd, "codex")}>
                          <Terminal size={13} /> 新建 Codex 会话
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator className="approval-select-separator" />
                        <DropdownMenu.Item
                          className="approval-select-item"
                          onSelect={() => setRemoving({ cwd: project.cwd, name: project.name })}
                        >
                          移除项目
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
                {project.missing && (
                  <div className="sb-hint px-[30px] pb-[4px] text-[11px] text-loom-warn">目录缺失</div>
                )}
              </>}
            >
              {/* Radix measures its outer content with transitions disabled. */}
              <div className={cn("sb-collapse", isOpen && "open")}>
                <div className="sb-collapse-inner">
                  <div className="sb-agent-group sb-workstation-project__sessions">
                  {entries.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className={cn("sb-agent-session", entry.live && "live", busyKey === entry.key && "opacity-60")}
                      onClick={() => void openSession(entry, project.cwd)}
                      disabled={busyKey === entry.key}
                      aria-current={entry.sessionId && entry.sessionId === ctx.activeExternalAgentId ? "true" : undefined}
                      title={entry.title}
                    >
                      <span className="sb-agent-body">
                        <span className="sb-agent-row">
                          <span className="sb-agent-name">{entry.title}</span>
                          {entry.sessionId && pendingFor(entry.sessionId)>0 && <span className="composer-queue__count" title={t("queue.count",{count:pendingFor(entry.sessionId)})}>{pendingFor(entry.sessionId)}</span>}
                          <span className="sb-agent-time">{relative(entry.updatedAt)}</span>
                          {entry.live && (
                            <span
                              className={cn("state-dot shrink-0 self-center", dotClass(entry))}
                              aria-label={entry.status === "waiting" ? t("monitor.livenessWaiting") : t("monitor.active")}
                              title={entry.status === "waiting" ? t("monitor.livenessWaiting") : t("monitor.active")}
                            />
                          )}
                        </span>
                        <span className="sb-agent-sub">
                          <span className={cn("sb-agent-state", dotClass(entry))}>
                            {entry.status === "waiting" ? "待输入" : entry.live ? "运行中" : "已结束"}
                          </span>
                          <span className="sb-agent-last">
                            {TOOL_LABEL[entry.tool]}
                            {entry.source === "history" ? " · 历史" : ""}
                          </span>
                        </span>
                      </span>
                    </button>
                  ))}
                  {loadingHistory && <div className="sb-hint px-[30px] py-[4px] text-[11px] text-loom-faint">加载历史…</div>}
                  {!loadingHistory && entries.length === 0 && (
                    <div className="sb-hint px-[30px] py-[4px] text-[11px] text-loom-faint">暂无会话</div>
                  )}
                  </div>
                </div>
              </div>
            </Disclosure>
          );
        })
      )}

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="移除工作站项目"
        description={removing ? `从工作站移除「${removing.name}」？运行中的会话不会停止，历史记录不会删除。` : ""}
        confirmLabel="移除"
        onConfirm={() => {
          if (removing) void ctx.removeExternalProject?.(removing.cwd);
          setRemoving(null);
        }}
      />

      <Modal open={dialogOpen} onOpenChange={setDialogOpen} ariaLabel="添加工作站项目">
        <div className="settings-modal__panel workstation-add-dialog flex flex-col gap-loom-3">
          <div>
            <h3 className="text-[14px] font-semibold">添加工作站项目</h3>
            <p className="mt-1 text-[11.5px] text-loom-muted">
              {t("monitor.addHint")}
            </p>
          </div>

          {error && <div role="alert" className="text-[12px] text-loom-err">{error}</div>}
          <div className="min-h-[120px] flex-1 overflow-y-auto rounded-loom-md border border-loom-border">
            {loading && <div className="p-loom-4 text-[12px] text-loom-muted">正在扫描本机历史…</div>}
            {!loading && candidates?.length === 0 && (
              <div className="p-loom-4 text-[12px] text-loom-muted">没有可添加的项目。</div>
            )}
            {!loading &&
              candidates?.map((candidate) => (
                <label
                  key={candidate.cwd}
                  className="flex cursor-pointer items-start gap-loom-2 border-b border-loom-border px-loom-3 py-loom-2 last:border-b-0 hover:bg-loom-text/4"
                >
                  <input
                    type="checkbox"
                    className="mt-[3px]"
                    checked={selected.has(candidate.cwd)}
                    onChange={(event) =>
                      setSelected((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(candidate.cwd);
                        else next.delete(candidate.cwd);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-loom-2 text-[12.5px] text-loom-text">
                      <strong className="truncate">{candidate.name}</strong>
                      <span className="text-[11px] text-loom-faint">
                        {candidate.tools.map((tool) => TOOL_LABEL[tool]).join(" · ")}
                      </span>
                      <span className="ml-auto shrink-0 text-[11px] text-loom-faint">
                        {candidate.sessionCount} 个会话 · {relative(candidate.lastActiveAt)}
                      </span>
                    </span>
                    <span className="block truncate text-[11px] text-loom-muted">{candidate.cwd}</span>
                  </span>
                </label>
              ))}
          </div>

          <div className="flex items-center justify-end gap-loom-2">
            <button type="button" className={buttonClassName("default")} onClick={async () => {
              try {
                const cwd = await ctx.pickExternalAgentDir?.();
                if (cwd) await addProjects([cwd]);
              } catch (error) {
                setError(error instanceof Error ? error.message : t("dialog.pickFolderFailed"));
              }
            }}>
              {t("monitor.chooseFolder")}
            </button>
            <button type="button" className={buttonClassName("default")} onClick={() => setDialogOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className={buttonClassName("primary")}
              disabled={!selected.size}
              onClick={() => void addProjects([...selected])}
            >
              添加 {selected.size || ""}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
