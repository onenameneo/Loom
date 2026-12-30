import { DropdownMenu } from "radix-ui";
import { QueueMenu, QueuePanel } from "./QueuePanel";
import { useMessageQueue } from "./useMessageQueue";
import type { QueueAction, QueueInput, QueueResponse, QueueTarget } from "../../../common/messageQueue";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type ClipboardEvent } from "react";
import { BookOpen, FileText, Folder, FolderOpen, Maximize2, Square, X } from "lucide-react";
import { Popover } from "radix-ui";
import type { ExternalContextUsage } from "../../../common/externalAgents";
import type { FileCandidate, FileMentionRef } from "../../../common/fileMentions";
import { EXTERNAL_IMAGE_MIMES } from "../../../common/externalPrompt";
import type { SelectionContextNote } from "../../../common/selectionContext";
import type { ModelListItem, SkillEffectiveDto, ThinkingLevel } from "../env";
import { IconSend } from "../icons";
import type { CmdCtx } from "./commands";
import { CommandMenu } from "./CommandMenu";
import { ModelSwitcher, type ModelSwitcherOption } from "./ModelSwitcher";
import { SlashPalette, type SlashPaletteHandle } from "./SlashPalette";
import { findFileMentionTrigger } from "./fileMentionParser";
import { ContextBudgetIndicator } from "./ContextBudgetIndicator";
import { useComposerBudget } from "./useComposerBudget";
import { useI18n } from "../i18n/I18nProvider";
import { SelectionNotesPopover } from "./SelectionContextNotes";
import { PastedTextCards } from "./PastedTextCards";
import { isLargePaste } from "./pastedDraft";
import { usePastedDraft } from "./usePastedDraft";
import { TextEditorDialog } from "./TextEditorDialog";
import "./pastedText.css";
import { dismissSlashHint, isSlashHintDismissed, subscribeSlashHint } from "./slashHint";

export type ComposerImage = { data: string; mimeType: string };
type ComposerSubmitResult = { ok: boolean; reason?: string; errors?: Array<{ path: string; message: string }> };

function defaultThinkingLevel(model: ModelListItem): ThinkingLevel {
  const configured = model.capabilities?.thinkingLevels?.filter((level): level is ThinkingLevel =>
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level),
  );
  if (configured?.length) return configured.find((level) => level !== "off") ?? "off";
  return model.capabilities?.reasoning ? "minimal" : "off";
}

export function Composer({
  nodeId,
  value: draftValue,
  onChange: draftOnChange,
  images: controlledImages,
  onImagesChange,
  onImagesSelected: draftOnImagesSelected,
  busy: draftBusy,
  stopPending = false,
  placeholder,
  canRegenerate,
  model: draftModel,
  thinkingLevel: draftThinkingLevel,
  telemetryLine,
  activeSkills: draftActiveSkills,
  externalModelOptions,
  showModelSwitcher = true,
  allowImages = true,
  pendingModel,
  modelPending = false,
  modelsLoading = false,
  modelSwitcherDisabled,
  onOpenModels,
  onRefreshModels,
  modelFooterHint,
  topAccessory,
  reportedContextUsage,
  onSubmit,
  onStop,
  onOpenPersona,
  onClearNode,
  onRegenerate,
  onSetModel: draftOnSetModel,
  onSetThinkingLevel: changeThinking = () => {},
  onCompact,
  onEnableSkill: draftOnEnableSkill,
  onDisableSkill: draftOnDisableSkill,
  budgetRefreshKey,
  selectionNotes: draftNotes = [],
  onSelectionNotesChange: changeNotes = () => {},
  mode = "canvas",
  compactQueue = false,
  waiting = false,
}: {
  nodeId: string;
  mode?: "canvas" | "external";
  compactQueue?: boolean;
  waiting?: boolean;
  value: string;
  onChange: (value: string) => void;
  images?: ComposerImage[];
  onImagesChange?: (next: ComposerImage[] | ((current: ComposerImage[]) => ComposerImage[])) => void;
  onImagesSelected?: (files: File[]) => void;
  busy: boolean;
  stopPending?: boolean;
  placeholder: string;
  canRegenerate: boolean;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  telemetryLine?: ReactNode;
  activeSkills?: SkillEffectiveDto[];
  externalModelOptions?: ModelSwitcherOption[];
  showModelSwitcher?: boolean;
  allowImages?: boolean;
  pendingModel?: string;
  modelPending?: boolean;
  modelsLoading?: boolean;
  modelSwitcherDisabled?: boolean;
  onOpenModels?: () => void;
  onRefreshModels?: () => void;
  modelFooterHint?: string;
  topAccessory?: ReactNode;
  reportedContextUsage?: ExternalContextUsage | null;
  onSubmit: (text: string, images: ComposerImage[], skillIds: string[], mentions: FileMentionRef[], selectionNotes?: SelectionContextNote[]) => void | Promise<ComposerSubmitResult>;
  onStop: () => void;
  onOpenPersona: () => void;
  onClearNode: () => void;
  onRegenerate: () => void;
  onSetModel: (model: string) => void;
  onSetThinkingLevel?: (level: ThinkingLevel) => void;
  onCompact: () => void;
  onEnableSkill?: (skillId: string) => void;
  onDisableSkill?: (skillId: string) => void;
  budgetRefreshKey?: string | number;
  selectionNotes?: SelectionContextNote[];
  onSelectionNotesChange?: (notes: SelectionContextNote[]) => void;
}) {
  const { t } = useI18n();
  const external = mode === "external";
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const api = window.api?.queue;
  const target: QueueTarget = external ? (nodeId as QueueTarget) : `node:${nodeId}`;
  const queue = useMessageQueue(target);
  const busy = draftBusy || !!queue?.active;
  const queued = busy || !!queue?.paused || !!queue?.items.length;
  const canSteer = !external && !!queue?.active && !queue.steering;
  const [edit, setEdit] = useState<{ target: QueueTarget; id: string; input: QueueInput }>();
  const editing = edit?.target === target ? edit : undefined;
  const updateEdit = useCallback(
    (patch: Partial<QueueInput>) => setEdit((e) => (e ? { ...e, input: { ...e.input, ...patch } } : e)),
    [],
  );
  const value = editing?.input.text ?? draftValue;
  const onChange = editing ? (text: string) => updateEdit({ text }) : draftOnChange;
  const selectionNotes = editing?.input.selectionNotes ?? draftNotes;
  const onSelectionNotesChange = editing
    ? (notes: SelectionContextNote[]) => updateEdit({ selectionNotes: notes })
    : changeNotes;
  const model = editing?.input.model ?? draftModel;
  const thinkingLevel = (editing?.input.thinkingLevel as ThinkingLevel | undefined) ?? draftThinkingLevel;
  const onSetModel = editing ? (next: string) => updateEdit({ model: next }) : draftOnSetModel;
  const onSetThinkingLevel = editing ? (level: ThinkingLevel) => updateEdit({ thinkingLevel: level }) : changeThinking;
  const onImagesSelected = editing ? undefined : draftOnImagesSelected;
  const activeSkills = editing
    ? editing.input.skillIds.map((id) => ({ id, name: id, sourcePath: id, hash: "" }))
    : draftActiveSkills;
  const onEnableSkill = editing
    ? (id: string) => updateEdit({ skillIds: [...new Set([...editing.input.skillIds, id])] })
    : draftOnEnableSkill;
  const onDisableSkill = editing
    ? (id: string) => updateEdit({ skillIds: editing.input.skillIds.filter((s) => s !== id) })
    : draftOnDisableSkill;

  const pastedDraft = usePastedDraft(editing ? nodeId + ":queued:" + editing.id : nodeId, value, onChange);
  const visibleValue = pastedDraft.draft.text;
  const [inputOverflows, setInputOverflows] = useState(false);
  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    const measure = () => setInputOverflows(input.scrollHeight > input.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [nodeId, visibleValue]);
  const [editor, setEditor] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const editorSelection = useRef({ start: 0, end: 0 });
  const editingFragment = pastedDraft.draft.fragments.find((fragment) => fragment.id === editor);
  function openEditor(id: string) {
    editorSelection.current = { start: textareaRef.current?.selectionStart ?? 0, end: textareaRef.current?.selectionEnd ?? 0 };
    setEditor(id);
    setEditorOpen(true);
  }
  useEffect(() => { setEditorOpen(false); }, [nodeId]);
  const fileRef = useRef<HTMLInputElement>(null);
  const slashRef = useRef<SlashPaletteHandle>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashHintDismissed, setSlashHintDismissed] = useState(isSlashHintDismissed);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [draftMentions, setDraftMentions] = useState<FileMentionRef[]>([]);
  const mentions = editing?.input.mentions ?? draftMentions;
  const setMentions: typeof setDraftMentions = editing
    ? (next) => updateEdit({ mentions: typeof next === "function" ? next(mentions) : next })
    : setDraftMentions;

  const [cursorPosition, setCursorPosition] = useState(value.length);
  const [fileCandidates, setFileCandidates] = useState<FileCandidate[]>([]);
  const [fileCandidatesLoading, setFileCandidatesLoading] = useState(false);
  const [fileCandidatesError, setFileCandidatesError] = useState<string | null>(null);
  const [fileCandidatesUnavailable, setFileCandidatesUnavailable] = useState(false);
  const [fileCandidateActive, setFileCandidateActive] = useState(0);
  const [fileMentionDismissed, setFileMentionDismissed] = useState(false);
  const [internalImages, setInternalImages] = useState<ComposerImage[]>([]);
  const images = editing?.input.images ?? controlledImages ?? internalImages;
  function setImages(next: ComposerImage[] | ((current: ComposerImage[]) => ComposerImage[])) {
    if (editing) updateEdit({images:typeof next==="function"?next(images):next});
    else if (onImagesChange) onImagesChange(next);
    else setInternalImages(next);
  }
  const [canvasModelOptions, setCanvasModelOptions] = useState<ModelListItem[]>([]);
  const modelOptions: ModelSwitcherOption[] = external ? (externalModelOptions ?? []) : canvasModelOptions;
  const composingRef = useRef(false);
  const fileMentionListId = useId();
  const [isComposing, setIsComposing] = useState(false);
  const fileMentionTrigger = useMemo(() => findFileMentionTrigger(visibleValue, cursorPosition), [cursorPosition, visibleValue]);
  const fileMentionOpen = Boolean(fileMentionTrigger && !fileMentionDismissed && (!busy || api) && !slashOpen && !isComposing && !external);
  const fileCandidateGroups = useMemo(() => {
    const roots = new Map<string, { root: string; rootName: string; directories: Map<string, FileCandidate[]> }>();
    for (const candidate of fileCandidates) {
      const root = roots.get(candidate.root) ?? { root: candidate.root, rootName: candidate.rootName, directories: new Map() };
      const parts = candidate.path.split("/");
      const directory = parts.length > 1 ? parts.slice(0, -1).join("/") : t("composer.projectRoot");
      const files = root.directories.get(directory) ?? [];
      files.push(candidate);
      root.directories.set(directory, files);
      roots.set(candidate.root, root);
    }
    return [...roots.values()].map((root) => ({
      ...root,
      directories: [...root.directories.entries()].map(([directory, candidates]) => ({ directory, candidates })),
    }));
      }, [fileCandidates, t]);

  useEffect(() => {
    if (external || !fileMentionOpen || !fileMentionTrigger || !window.api) {
      setFileCandidates([]);
      setFileCandidatesError(null);
      setFileCandidatesUnavailable(false);
      setFileCandidatesLoading(false);
      return;
    }
    setFileCandidateActive(0);
    setFileCandidatesLoading(true);
    setFileCandidatesError(null);
    setFileCandidatesUnavailable(false);
    const timer = window.setTimeout(() => {
      window.api.canvas.fileCandidates(nodeId, fileMentionTrigger.query).then((result) => {
        if (!result.ok) throw new Error(result.reason || t("composer.searchFilesFailed"));
        setFileCandidates(result.candidates ?? []);
        setFileCandidatesUnavailable(result.reason === "no-source-roots");
      }).catch((error) => {
        setFileCandidates([]);
        setFileCandidatesError(error instanceof Error ? error.message : t("composer.searchFilesFailed"));
      }).finally(() => setFileCandidatesLoading(false));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fileMentionOpen, fileMentionTrigger, nodeId]);

  const attachImage = useCallback(() => {
    fileRef.current?.click();
  }, []);

  const restricted = useCallback(()=>setCommandError(t("queue.restricted")), [t]);
  const ctx = useMemo<CmdCtx>(
    () => ({
      nodeId,
      attachImage,
      openPersona: onOpenPersona,
      clearNode: queued ? restricted : onClearNode,
      regenerate: queued ? restricted : onRegenerate,
      setModel: onSetModel,
      compact: queued ? restricted : onCompact,
      enableSkill: onEnableSkill,
      getState: () => ({ canRegenerate }),
    }),
    [queued, restricted, attachImage, canRegenerate, nodeId, onClearNode, onCompact, onEnableSkill, onOpenPersona, onRegenerate, onSetModel],
  );

  useEffect(() => {
    if (external || !slashOpen || !visibleValue.startsWith("/model")) return;
    let alive = true;
    window.api?.canvas.models().then((items) => {
      if (alive) setCanvasModelOptions(items);
    });
    return () => {
      alive = false;
    };
  }, [slashOpen, visibleValue]);

  // slash 提示只在空输入时展示；用户触发过一次命令面板即视为已学会，永久隐藏。
  useEffect(() => subscribeSlashHint(() => setSlashHintDismissed(true)), []);
  useEffect(() => {
    if (slashOpen) dismissSlashHint();
  }, [slashOpen]);
  const showSlashHint = !slashHintDismissed && !value && !queued;

  useEffect(() => {
    if (external) return;
    let alive = true;
    window.api?.canvas.models().then((items) => {
      if (alive) setCanvasModelOptions(items);
    });
    return () => {
      alive = false;
    };
  }, [external]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const selected = Array.from(files);
    if (external && onImagesSelected) {
      onImagesSelected(selected);
      return;
    }
    const next = await Promise.all(
      selected.map(
        (file) =>
          new Promise<ComposerImage>((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(reader.error);
            reader.onload = () => {
              const result = String(reader.result ?? "");
              resolve({ mimeType: file.type || "image/png", data: result.replace(/^data:[^;]+;base64,/, "") });
            };
            reader.readAsDataURL(file);
          }),
      ),
    );
    setImages((current) => current.concat(next));
  }

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = event.clipboardData?.items ?? [];
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        event.preventDefault();
        if (!allowImages) return;
        if (external && onImagesSelected) {
          onImagesSelected(files);
          return;
        }
        if (external && !editing) return;
      }
      if (files.length === 0) {
        const text = event.clipboardData.getData("text/plain");
        if (!isLargePaste(text)) return;
        event.preventDefault();
        const start = event.currentTarget.selectionStart;
        pastedDraft.paste(start, event.currentTarget.selectionEnd, text);
        setCursorPosition(start);
        setSlashOpen(false);
        requestAnimationFrame(() => textareaRef.current?.setSelectionRange(start, start));
        return;
      }
      event.preventDefault();
      try {
        const dt = new DataTransfer();
        files.forEach((f) => dt.items.add(f));
        void onFiles(dt.files);
      } catch {
        onFiles(files as unknown as FileList);
      }
    },
    [allowImages, external, onFiles, onImagesSelected, pastedDraft],
  );

  function selectModel(model: ModelListItem) {
    onSetModel(model.id);
    onSetThinkingLevel(defaultThinkingLevel(model));
  }

  const currentModel = useMemo(() => {
    if (!model || external) return undefined;
    return canvasModelOptions.find((item) => item.id === model || `${item.providerId ?? ""}/${item.modelId ?? ""}` === model);
  }, [canvasModelOptions, external, model]);

  const thinkingOptions = useMemo<ThinkingLevel[]>(() => {
    const configured = currentModel?.capabilities?.thinkingLevels?.filter((level): level is ThinkingLevel =>
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level),
    );
    if (configured?.length) return configured;
    if (currentModel?.capabilities?.reasoning) return ["off", "minimal", "low", "medium", "high"];
    return ["off"];
  }, [currentModel]);

  const defaultLevel = thinkingOptions.find((level) => level !== "off") ?? "off";

  function selectThinkingLevel(level: ThinkingLevel) {
    onSetThinkingLevel(level);
  }

  const budgetPreview = useMemo(() => ({
    text: value,
    images,
    skillIds: (activeSkills ?? []).map((skill) => skill.id),
    mentions,
    selectionNotes,
  }), [activeSkills, images, mentions, selectionNotes, value]);
  const { budget } = useComposerBudget(
    nodeId,
    budgetPreview,
    `${model ?? ""}:${busy ? "busy" : "idle"}:${budgetRefreshKey ?? ""}`,
    !external,
  );

  useEffect(() => {
    if (!editing && currentModel && thinkingLevel === undefined && defaultLevel !== "off") onSetThinkingLevel(defaultLevel);
  }, [currentModel, defaultLevel, editing, onSetThinkingLevel, thinkingLevel]);

  const inFlight = useRef(false);
  const currentTarget = useRef(target);
  currentTarget.current = target;
  const currentInput: QueueInput = {
    text: value.trim(),
    images,
    mentions,
    selectionNotes,
    skillIds: activeSkills?.map((s) => s.id) ?? [],
    model,
    thinkingLevel,
  };
  const latest = useRef(currentInput);
  latest.current = currentInput;
  const retry = useRef<{ id: string; input: QueueInput; target: QueueTarget }>();
  const editOwner = useRef<string>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (editOwner.current) void api?.change({ target, version: 0, op: "cancelEdit", id: editOwner.current });
      editOwner.current = undefined;
    },
    [api, target],
  );
  async function send(action: QueueAction): Promise<QueueResponse> {
    if (!api) return { ok: false, reason: "unavailable" };
    setCommandError(null);
    const result = await api
      .change({ ...action, target, version: queue?.version ?? 0 })
      .catch(() => ({ ok: false, reason: "storage" }) as const);
    if (!result.ok && mounted.current && target === currentTarget.current) setCommandError(t(`queue.${result.reason}`));
    return result;
  }
  async function startEdit(id: string) {
    const result = await send({ op: "edit", id });
    if (!result.ok || !result.input) return;
    if (!mounted.current || currentTarget.current !== target) {
      void api?.change({ op: "cancelEdit", id, target, version: 0 });
      return;
    }
    editOwner.current = id;
    setEdit({ target, id, input: result.input });
    textareaRef.current?.focus({ preventScroll: true });
  }
  async function cancelEdit() {
    if (editing && (await send({ op: "cancelEdit", id: editing.id })).ok) {
      editOwner.current = undefined;
      setEdit(undefined);
    }
  }
  async function queueSubmit(steer: boolean) {
    if (inFlight.current) return;
    if (steer && !canSteer) {
      setCommandError(t("queue.unavailable"));
      return;
    }
    inFlight.current = true;
    try {
      const input = currentInput;
      const previous = retry.current;
      const id =
        previous?.target === target && JSON.stringify(previous.input) === JSON.stringify(input)
          ? previous.id
          : crypto.randomUUID();
      const result = await send(
        editing ? { op: "save", id: editing.id, input } : { op: steer ? "steer" : "enqueue", id, input },
      );
      if (target !== currentTarget.current) return;
      if (!result.ok) {
        if (result.reason === "storage") retry.current = { id, input, target };
        return;
      }
      retry.current = undefined;
      if (editing) {
        editOwner.current = undefined;
        setEdit(undefined);
        return;
      }
      const now = latest.current;
      if (now.text === input.text) onChange("");
      if (now.images === input.images) setImages([]);
      if (now.mentions === input.mentions) setMentions([]);
      if (now.selectionNotes === input.selectionNotes) onSelectionNotesChange([]);
      for (const skill of input.skillIds) onDisableSkill?.(skill);
      setSlashOpen(false);
    } finally {
      inFlight.current = false;
    }
  }

  function submit(steer=false) {
    const text = value.trim();
    if (external && !text && images.length === 0) return;
    if (!text && images.length === 0 && mentions.length === 0 && selectionNotes.length === 0) return;
    if (api) { void queueSubmit(steer); return; }
    if (busy) return;
    const submittedImages = images;
    const submittedMentions = mentions;
    const submittedSelectionNotes = selectionNotes;
    const restoreDraft = pastedDraft.beginSubmit();
    const result = submittedSelectionNotes.length > 0
      ? onSubmit(text, submittedImages, (activeSkills ?? []).map((skill) => skill.id), submittedMentions, submittedSelectionNotes)
      : onSubmit(text, submittedImages, (activeSkills ?? []).map((skill) => skill.id), submittedMentions);
    setImages([]);
    setMentions([]);
    onSelectionNotesChange([]);
    setSlashOpen(false);
    if (result && typeof (result as Promise<ComposerSubmitResult>).then === "function") {
      const restoreSubmission = () => {
        const restored = restoreDraft(true);
        if (!external) setImages(submittedImages);
        if (restored || !external) {
          setMentions(submittedMentions);
          onSelectionNotesChange(submittedSelectionNotes);
        }
      };
      void (result as Promise<ComposerSubmitResult>).then((response) => {
        if (response && !response.ok) {
          restoreSubmission();
        }
      }, restoreSubmission);
    }
  }

  const empty = !value.trim() && images.length === 0 && mentions.length === 0 && selectionNotes.length === 0;

  function selectFileCandidate(candidate: FileCandidate) {
    if (!fileMentionTrigger) return;
    const next = `${visibleValue.slice(0, fileMentionTrigger.start)}${visibleValue.slice(fileMentionTrigger.end)}`;
    const mention: FileMentionRef = { root: candidate.root, path: candidate.path };
    setFileMentionDismissed(false);
    setMentions((current) => current.some((item) => item.root === mention.root && item.path === mention.path) ? current : [...current, mention]);
    pastedDraft.changeText(next);
    setCursorPosition(fileMentionTrigger.start);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      target?.focus();
      target?.setSelectionRange(fileMentionTrigger.start, fileMentionTrigger.start);
    });
  }

  function removeFileMention(mention: FileMentionRef) {
    setMentions((current) => current.filter((item) => item.root !== mention.root || item.path !== mention.path));
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      target?.focus({ preventScroll: true });
    });
  }

  function closeFileMention() {
    setFileMentionDismissed(true);
  }

  function handleFileMentionKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!fileMentionOpen) return false;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setFileCandidateActive((index) => (fileCandidates.length ? (index + 1) % fileCandidates.length : 0));
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setFileCandidateActive((index) => (fileCandidates.length ? (index - 1 + fileCandidates.length) % fileCandidates.length : 0));
      return true;
    }
    if (event.key === "Enter" && fileCandidates[fileCandidateActive]) {
      event.preventDefault();
      selectFileCandidate(fileCandidates[fileCandidateActive]);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeFileMention();
      return true;
    }
    return false;
  }

  return (
    <div className={`composer-wrap nodrag flex w-full flex-col gap-loom-1 box-border${external ? " composer-wrap--external" : ""}`}>
      {topAccessory}
      <div className="composer-box relative flex w-full flex-col gap-loom-1 box-border rounded-loom-lg border border-loom-border bg-loom-surface px-3 py-loom-1 shadow-loom-composer focus-within:border-loom-accent focus-within:shadow-[0_0_0_1px_var(--accent-soft),var(--shadow-composer)]">
        {queue && <QueuePanel key={target} q={queue} compact={compactQueue} waiting={waiting} send={send} edit={startEdit} editing={editing?.id} cancel={cancelEdit} canSteer={canSteer}/>}
        {!external && <SlashPalette
          ref={slashRef}
          value={slashOpen ? visibleValue : ""}
          setValue={(next) => {
            pastedDraft.changeText(next);
            setCommandError(null);
          }}
          ctx={ctx}
          modelOptions={canvasModelOptions}
          onClose={() => setSlashOpen(false)}
          onNoMatch={() => {
            setSlashOpen(false);
            submit();
          }}
          onUnknownCommand={(message) => {
            setCommandError(message);
            setSlashOpen(false);
          }}
        />}
        {!external && activeSkills && activeSkills.length > 0 && (
          <div className="composer-skills" aria-label={t("composer.enabledSkills")}>
            {activeSkills.map((skill) => (
              <span className="composer-skill" key={`${skill.sourcePath}:${skill.id}`} title={`${skill.name} · ${skill.hash}`}>
                <BookOpen size={13} />
                {skill.name}
                {onDisableSkill && (
                  <button
                    type="button"
                    className="composer-skill__remove"
                    aria-label={`${t("composer.disableSkill")} ${skill.name}`}
                    title={t("composer.disableSkill")}
                    onClick={() => onDisableSkill(skill.id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        <PastedTextCards fragments={pastedDraft.draft.fragments} disabled={busy && !api} onEdit={openEditor} onRemove={pastedDraft.removeFragment} />
        {images.length > 0 && (
          <div className="composer-images">
            {images.map((image, index) => (
              <span className="composer-image" key={`${image.mimeType}-${index}`}>
                <img src={`data:${image.mimeType};base64,${image.data}`} alt="" />
                <button type="button" aria-label={t("composer.removeImage")} title={t("composer.removeImage")} onClick={() => setImages((items) => items.filter((_, i) => i !== index))}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {!external && mentions.length > 0 && (
          <div className="composer-file-mentions" aria-label={t("composer.referencedFiles")}>
            {mentions.map((mention) => {
              const fileName = mention.path.split("/").pop() || mention.path;
              return (
                <span className="composer-file-mention" key={`${mention.root}:${mention.path}`}>
                  <FileText size={12} aria-hidden="true" />
                  <span className="composer-file-mention__path" title={`@${mention.path}`}>@{fileName}</span>
                  <button
                    type="button"
                    aria-label={`${t("composer.removeFile")} ${mention.path}`}
                    title={t("composer.removeFile")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => removeFileMention(mention)}
                  >
                    <X size={11} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        {!external && <SelectionNotesPopover notes={selectionNotes} onChange={onSelectionNotesChange} />}
        <Popover.Root
          modal={false}
          open={fileMentionOpen}
          onOpenChange={(open) => {
            if (!open) closeFileMention();
          }}
        >
          <Popover.Anchor asChild>
            <div className="composer-textarea-anchor">
              <textarea
                ref={textareaRef}
                className="ask"
                rows={1}
                placeholder={api && queued ? t("queue.hint") : placeholder}
                value={visibleValue}
                disabled={busy && !api}
                role="combobox"
                aria-autocomplete="list"
                aria-controls={fileMentionListId}
                aria-expanded={fileMentionOpen}
                aria-haspopup="listbox"
                onChange={(event) => {
                  const next = event.target.value;
                  pastedDraft.changeText(next);
                  setCursorPosition(event.target.selectionStart);
                  setFileMentionDismissed(false);
                  setCommandError(null);
                  setSlashOpen(!external && next.startsWith("/"));
                }}
                onSelect={(event) => setCursorPosition(event.currentTarget.selectionStart)}
                onFocus={() => {
                  setCursorPosition(textareaRef.current?.selectionStart ?? visibleValue.length);
                  setFileMentionDismissed(false);
                  setSlashOpen(!external && visibleValue.startsWith("/"));
                }}
                onPaste={handlePaste}
                onBlur={() => window.setTimeout(() => setSlashOpen(false), 120)}
                onCompositionStart={() => {
                  composingRef.current = true;
                  setIsComposing(true);
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                  setIsComposing(false);
                }}
                onKeyDown={(event) => {
                  const nativeEvent = event.nativeEvent as KeyboardEvent & { keyCode?: number };
                  const isComposing = composingRef.current || event.nativeEvent.isComposing || nativeEvent.keyCode === 229;
                  if (isComposing) return;
                  if (pastedDraft.handleHistory(event)) return;
                  if (handleFileMentionKeyDown(event)) return;
                  if (slashOpen && ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) {
                    slashRef.current?.handleKeyDown(event);
                    return;
                  }
                  if (editing && event.key === "Escape") {
                    event.preventDefault(); event.stopPropagation(); void cancelEdit(); return;
                  }
                  if (!editing && empty && event.key === "ArrowUp" && queue?.items.length) {
                    event.preventDefault(); void startEdit(queue.items.at(-1)!.id); return;
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    if (!event.repeat) submit(busy && (event.metaKey || event.ctrlKey));
                  }
                }}
              />
            </div>
          </Popover.Anchor>
          <Popover.Portal>
            <Popover.Content
              id={fileMentionListId}
              role="listbox"
              aria-label={t("composer.projectFiles")}
              className="composer-popover file-mention-popover nodrag"
              side="top"
              align="start"
              sideOffset={8}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onInteractOutside={(event) => {
                const target = event.target;
                if (target instanceof Node && textareaRef.current?.contains(target)) event.preventDefault();
              }}
            >
              <div className="file-mention-title">{t("composer.projectFiles")}</div>
              {fileCandidatesLoading && <div className="cmd-empty">{t("composer.searching")}</div>}
              {!fileCandidatesLoading && fileCandidatesError && <div className="cmd-empty file-mention-error">{fileCandidatesError}</div>}
              {!fileCandidatesLoading && !fileCandidatesError && fileCandidatesUnavailable && (
                <div className="file-mention-unavailable">
                  <FolderOpen size={16} aria-hidden="true" />
                  <strong>{t("composer.noProjectDirectory")}</strong>
                  <span>{t("composer.projectFilesOnly")}</span>
                  <small>{t("composer.linkDirectoryFirst")}</small>
                </div>
              )}
              {!fileCandidatesLoading && !fileCandidatesError && !fileCandidatesUnavailable && fileCandidates.length === 0 && <div className="cmd-empty">{t("composer.noMatchingFiles")}</div>}
              {!fileCandidatesLoading && !fileCandidatesError && !fileCandidatesUnavailable && fileCandidateGroups.map((root) => (
                <div className="file-mention-root" key={root.root}>
                  <div className="file-mention-root__header">
                    <FolderOpen size={13} aria-hidden="true" />
                    <span>{root.rootName}</span>
                    <small>{root.root}</small>
                  </div>
                  {root.directories.map((directory) => (
                    <div className="file-mention-directory-group" key={`${root.root}:${directory.directory}`}>
                      <div className="file-mention-directory-heading">
                        <Folder size={12} aria-hidden="true" />
                        <span>{directory.directory}</span>
                      </div>
                      {directory.candidates.map((candidate) => {
                        const index = fileCandidates.findIndex((item) => item.root === candidate.root && item.path === candidate.path);
                        const parts = candidate.path.split("/");
                        const fileName = parts[parts.length - 1] ?? candidate.path;
                        return (
                          <button
                            key={`${candidate.root}:${candidate.path}`}
                            type="button"
                            role="option"
                            aria-selected={index === fileCandidateActive}
                            className={`cmd-row file-mention-row ${index === fileCandidateActive ? "is-active" : ""}`}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setFileCandidateActive(index)}
                            onClick={() => selectFileCandidate(candidate)}
                          >
                            <span className="file-mention-path">
                              <FileText size={12} aria-hidden="true" />
                              <strong>{fileName}</strong>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {!external && showSlashHint && <div className="composer-hint mt-[-2px] select-none font-loom-mono text-[10px] text-loom-faint">{t("composer.openCommand")}</div>}
        {commandError && <div className="composer-command-error text-[11px] leading-[1.35] text-loom-err" role="alert">{commandError}</div>}
        {(inputOverflows || visibleValue.includes("\n") || pastedDraft.draft.fragments.length > 0) && (
          <div className="composer-draft-tools">
            <span>{t("composer.characterCount", { count: value.length.toLocaleString() })}</span>
            <button type="button" disabled={busy && !api} onClick={() => openEditor("draft")}><Maximize2 size={13} aria-hidden="true" />{t("composer.expandEditor")}</button>
          </div>
        )}
        <TextEditorDialog
          open={editorOpen && (!busy || !!api)}
          onOpenChange={setEditorOpen}
          title={editingFragment ? t("composer.editFragment", { number: pastedDraft.draft.fragments.indexOf(editingFragment) + 1 }) : t("composer.expandEditor")}
          value={editingFragment ? editingFragment.text : visibleValue}
          onChange={(next) => editingFragment ? pastedDraft.changeFragment(editingFragment.id, next) : pastedDraft.changeText(next)}
          onKeyDown={pastedDraft.handleHistory}
          selection={editor === "draft" ? editorSelection.current : undefined}
          onSelectionChange={editor === "draft" ? (selection) => { editorSelection.current = selection; } : undefined}
          onReturnFocus={editor === "draft" ? () => {
            textareaRef.current?.focus({ preventScroll: true });
            textareaRef.current?.setSelectionRange(editorSelection.current.start, editorSelection.current.end);
          } : undefined}
          accessory={!editingFragment ? <PastedTextCards fragments={pastedDraft.draft.fragments} disabled={busy && !api} onEdit={openEditor} onRemove={pastedDraft.removeFragment} /> : undefined}
        />
        <div className="composer-bar flex min-w-0 items-center gap-loom-2">
          {allowImages && (
            <>
              <input
                ref={fileRef}
                className="composer-file"
                type="file"
                accept={external ? EXTERNAL_IMAGE_MIMES.join(",") : "image/*"}
                multiple
                onChange={(event) => {
                  void onFiles(event.target.files);
                  event.target.value = "";
                }}
              />
              <CommandMenu ctx={ctx} />
            </>
          )}
          {showModelSwitcher && (
            <ModelSwitcher
              model={model}
              pendingModel={pendingModel}
              options={modelOptions}
              onSelect={(id) => {
                if (external) {
                  onSetModel(id);
                  return;
                }
                const item = canvasModelOptions.find((candidate) => candidate.id === id);
                if (item) selectModel(item);
              }}
              thinkingLevel={thinkingLevel}
              thinkingOptions={thinkingOptions}
              onSelectThinking={selectThinkingLevel}
              showThinking={!external}
              preferOptionName={external}
              loading={modelsLoading}
              pending={modelPending}
              onOpen={onOpenModels}
              onRefresh={onRefreshModels}
              footerHint={modelFooterHint}
              disabled={modelSwitcherDisabled ?? (busy && !api)}
            />
          )}
          {external
            ? reportedContextUsage !== undefined && <ContextBudgetIndicator key={nodeId} reportedUsage={reportedContextUsage} />
            : <ContextBudgetIndicator budget={budget} onCompact={onCompact} compactBusy={busy} />}
          {canSteer && !editing && !empty && <QueueMenu label={t("queue.more")}>
            <DropdownMenu.Item onSelect={()=>submit(true)}>{t("queue.steer")} ⌘↵</DropdownMenu.Item>
          </QueueMenu>}
          {(!busy || (api && !empty)) && <button
            type="button" className="round-send" onClick={()=>submit()} disabled={empty}
            title={t(editing?"queue.save":queued?"queue.send":"common.send")}
            aria-label={t(editing?"queue.save":queued?"queue.send":"common.send")}>
            <IconSend />
          </button>}
          {busy && <button type="button" className="round-send is-stop" onClick={onStop}
            disabled={stopPending} aria-label={t("common.stop")} title={t("common.stop")}>
            <Square size={12} fill="currentColor" strokeWidth={0} />
          </button>}
        </div>
      </div>
      {telemetryLine}
    </div>
  );
}
