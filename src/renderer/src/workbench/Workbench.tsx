import { Activity, Files, Plus, X } from "lucide-react";
import { DropdownMenu, Tabs } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import type { FileWorkspaceRequest } from "../../../common/filePreview";
import { cn } from "../ui/styles";
import { TraceInspector } from "./TraceInspector";
import { FilesPage } from "./files/FilesPage";
import {
  applyTraceEvent,
  traceSnapshotToState,
  type TraceClientState,
} from "./traceState";
import { useI18n } from "../i18n/I18nProvider";

type WorkbenchPageId = "trace" | "files";
const WORKBENCH_PAGES: Record<WorkbenchPageId, { label: string; icon: typeof Activity }> = {
  trace: { label: "Trace", icon: Activity },
  files: { label: "Files", icon: Files },
};

function restoredTabs(): WorkbenchPageId[] {
  try {
    const raw = localStorage.getItem("loom:workbench:tabs");
    if (raw !== null) {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved) && saved.every((item): item is WorkbenchPageId => item === "trace" || item === "files")) return [...new Set(saved)];
    }
  } catch { /* fall back to legacy preference */ }
  return localStorage.getItem("loom:workbench:trace") === "1" ? ["trace"] : [];
}

function parsePreviewRequest(value: unknown): FileWorkspaceRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.projectId !== "string" || candidate.projectId.length === 0) return null;
  if (typeof candidate.root !== "string" || candidate.root.length === 0) return null;
  if (typeof candidate.path !== "string" || candidate.path.length === 0) return null;
  if ([candidate.projectId, candidate.root, candidate.path].some((item) => item.includes("\0"))) return null;
  return { projectId: candidate.projectId, root: candidate.root, path: candidate.path };
}

export function Workbench({ nodeId, projectId = null }: { nodeId: string | null; projectId?: string | null }) {
  const { t } = useI18n();
  const [tabs, setTabs] = useState<WorkbenchPageId[]>(restoredTabs);
  const [selectedTab, setSelectedTab] = useState<WorkbenchPageId | null>(() => restoredTabs()[0] ?? null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [trace, setTrace] = useState<TraceClientState | null>(null);
  const [filePreviewRequest, setFilePreviewRequest] = useState<FileWorkspaceRequest | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const menuWasOpenRef = useRef(false);
  const open = (page: WorkbenchPageId = "trace") => {
    setTabs((current) => current.includes(page) ? current : [...current, page]);
    setSelectedTab(page);
    setMenuOpen(false);
  };
  const close = (page: WorkbenchPageId) => {
    setTabs((current) => {
      const next = current.filter((item) => item !== page);
      setSelectedTab((selected) => selected === page ? next[0] ?? null : selected);
      return next;
    });
    if (page === "trace") setTrace(null);
  };
  useEffect(() => {
    localStorage.setItem("loom:workbench:tabs", JSON.stringify(tabs));
    localStorage.setItem("loom:workbench:trace", tabs.length ? "1" : "0");
  }, [tabs]);
  useEffect(() => {
    if (menuWasOpenRef.current && !menuOpen) addRef.current?.focus();
    menuWasOpenRef.current = menuOpen;
  }, [menuOpen]);
  useEffect(() => {
    const onPreviewFile = (event: Event) => {
      const request = parsePreviewRequest((event as CustomEvent<unknown>).detail);
      if (!request) return;
      setFilePreviewRequest(request);
      setTabs((current) => current.includes("files") ? current : [...current, "files"]);
      setSelectedTab("files");
      setMenuOpen(false);
    };
    window.addEventListener("loom:preview-file", onPreviewFile);
    return () => window.removeEventListener("loom:preview-file", onPreviewFile);
  }, []);
  const traceOpen = tabs.includes("trace");
  useEffect(() => {
    if (!nodeId || !traceOpen || !window.api) {
      setTrace(null);
      return;
    }
    let dead = false;
    setTrace(null);
    // 先订阅再取快照：订阅累积优先，初始快照只在更新于订阅时应用。
    const off = window.api.canvas.onTrace((event) => {
      if (event?.nodeId !== nodeId || dead) return;
      setTrace((current) => applyTraceEvent(current, event, nodeId));
    });
    window.api.canvas.trace(nodeId).then((snapshot) => {
      if (dead) return;
      setTrace((current) => {
        const state = traceSnapshotToState(snapshot);
        return current && current.revision >= state.revision ? current : state;
      });
    });
    return () => { dead = true; off(); };
  }, [nodeId, traceOpen]);
  if (!tabs.length) return <div className="grid h-full place-items-center p-loom-4"><div className="grid w-[min(100%,360px)] gap-loom-1" role="menu" aria-label={t("workbench.openPage")}>{(Object.keys(WORKBENCH_PAGES) as WorkbenchPageId[]).map((page) => { const PageIcon = WORKBENCH_PAGES[page].icon; return <button type="button" key={page} className="flex w-full cursor-pointer items-center gap-loom-3 rounded-loom-md border-0 bg-transparent p-loom-3 text-left text-[13px] font-medium text-loom-text hover:bg-loom-surface-2" role="menuitem" onClick={() => open(page)}><PageIcon size={18} /><span className="flex-1">{WORKBENCH_PAGES[page].label}</span>{page === "trace" && <kbd className="rounded-loom-pill bg-loom-surface-2 px-[7px] py-[2px] font-loom-mono text-[10px] text-loom-muted">⌘R</kbd>}</button>; })}</div></div>;
  return <Tabs.Root className="flex h-full min-w-0 flex-col" value={selectedTab ?? tabs[0]} onValueChange={(value) => setSelectedTab(value as WorkbenchPageId)}>
    <Tabs.List className="flex min-h-11 flex-none items-center gap-loom-2 overflow-x-auto border-b border-loom-border p-loom-2" aria-label={t("workbench.pages")}>
      {tabs.map((page) => {
        const PageIcon = WORKBENCH_PAGES[page].icon;
        const isSelected = selectedTab === page;
        return <div className={cn(
          "inline-flex min-w-0 max-w-[180px] items-center gap-loom-1 rounded-loom-md border px-2 py-1.5 text-[12px] transition-[background-color,border-color,color] duration-150 ease-loom",
          isSelected
            ? "border-loom-border bg-loom-surface-2 text-loom-text"
            : "border-transparent bg-transparent text-loom-muted hover:bg-loom-surface-2",
        )} key={page}>
          <Tabs.Trigger value={page} className="inline-flex min-w-0 cursor-pointer items-center gap-loom-2 border-0 bg-transparent p-0 text-left text-inherit outline-none focus-visible:outline-2 focus-visible:outline-loom-accent focus-visible:outline-offset-1">
            <PageIcon size={14} /><span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{WORKBENCH_PAGES[page].label}</span>
          </Tabs.Trigger>
          <button type="button" className="cursor-pointer rounded-loom-sm border-0 bg-transparent p-[2px] text-loom-muted hover:bg-loom-surface-2 hover:text-loom-text focus-visible:outline focus-visible:outline-loom-accent" aria-label={`${t("dialog.close")} ${WORKBENCH_PAGES[page].label}`} onClick={(event) => { event.stopPropagation(); close(page); }}><X size={13} /></button>
        </div>;
      })}
      <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenu.Trigger asChild>
          <button ref={addRef} type="button" className="grid h-7 w-7 cursor-pointer place-items-center rounded-loom-sm border-0 bg-transparent p-[2px] text-loom-muted hover:bg-loom-surface-2 hover:text-loom-text focus-visible:outline focus-visible:outline-loom-accent" aria-label={t("workbench.open")}><Plus size={16} /></button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={document.getElementById("app-overlay-root") ?? undefined}>
          <DropdownMenu.Content className="z-[220] min-w-40 rounded-loom-md border border-loom-border bg-loom-surface p-loom-1 shadow-loom-float" sideOffset={4} align="end" collisionPadding={8} onCloseAutoFocus={(event) => { event.preventDefault(); addRef.current?.focus(); }}>
            {(Object.keys(WORKBENCH_PAGES) as WorkbenchPageId[]).map((page) => {
              const PageIcon = WORKBENCH_PAGES[page].icon;
              return <DropdownMenu.Item className="flex cursor-pointer items-center gap-loom-2 rounded-loom-sm p-loom-2 text-loom-muted outline-none data-[highlighted]:bg-loom-surface-2 data-[highlighted]:text-loom-text" key={page} onSelect={() => open(page)}><PageIcon size={14} />{WORKBENCH_PAGES[page].label}</DropdownMenu.Item>;
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </Tabs.List>
    <Tabs.Content value="files" className="min-h-0 min-w-0 flex-1" aria-label="Files"><FilesPage projectId={projectId} previewRequest={filePreviewRequest} /></Tabs.Content>
    <Tabs.Content value="trace" className="min-h-0 min-w-0 flex-1 overflow-auto" aria-label="Trace">
      {nodeId && trace?.nodeId === nodeId
        ? <TraceInspector key={nodeId} trace={trace} />
        : <p className="p-loom-3 text-loom-muted">{t(nodeId ? "workbench.noTrace" : "workbench.selectNode")}</p>}
    </Tabs.Content>
  </Tabs.Root>;
}
