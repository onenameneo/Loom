import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Folder, FolderPlus, X } from "lucide-react";
import { IconProject } from "../icons";
import { useI18n } from "../i18n/I18nProvider";
import { Modal, ModalClose, ModalDescription, ModalTitle } from "../ui/dialogs";
import { buttonClassName, cn, dialogActionsClassName, dialogDescriptionClassName, dialogTitleClassName } from "../ui/styles";

export function CreateProjectDialog({
  open,
  onOpenChange,
  onPickFolder,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onPickFolder: () => Promise<string | undefined>;
  onSubmit: (input: { name: string; sourceRoots: string[] }) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [sourceRoots, setSourceRoots] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const nameId = useId();
  const directoryTitleId = useId();
  const directoryHelpId = useId();
  const pickErrorId = useId();
  const submitErrorId = useId();
  const previousOpenRef = useRef(false);
  const restoreFocusRef = useRef(false);
  const pickRequestRef = useRef(0);

  if (open !== previousOpenRef.current) {
    pickRequestRef.current += 1;
    if (open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else {
      restoreFocusRef.current = true;
    }
    previousOpenRef.current = open;
  }

  useEffect(() => {
    if (!open) return;
    setName("");
    setSourceRoots([]);
    busyRef.current = false;
    setBusy(false);
    setPicking(false);
    setPickError(null);
    setSubmitError(null);
  }, [open]);

  useEffect(() => {
    if (open || !restoreFocusRef.current || !returnFocusRef.current?.isConnected) return;
    restoreFocusRef.current = false;
    returnFocusRef.current.focus();
    returnFocusRef.current = null;
  }, [open]);

  const addFolder = async () => {
    if (busy || picking) return;
    const requestId = ++pickRequestRef.current;
    setPickError(null);
    setPicking(true);
    try {
      const path = await onPickFolder();
      if (requestId !== pickRequestRef.current) return;
      if (!path) return;
      setSourceRoots((current) => (current.includes(path) ? current : [...current, path]));
      setName((current) => current || path.split(/[\\/]/).filter(Boolean).at(-1) || "");
    } catch (error) {
      if (requestId !== pickRequestRef.current) return;
      setPickError(error instanceof Error ? error.message : t("dialog.addDirectory"));
    } finally {
      if (requestId === pickRequestRef.current) setPicking(false);
    }
  };

  const submit = async () => {
    if (busyRef.current) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    busyRef.current = true;
    setBusy(true);
    setSubmitError(null);
    try {
      await onSubmit({ name: trimmed, sourceRoots });
      onOpenChange(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : t("dialog.createProject"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      variant="compact"
      className="project-create-dialog"
      dismissDisabled={busy}
    >
      <div className="project-dialog-head">
        <span className="project-dialog-icon" aria-hidden="true">
          <IconProject size={17} />
        </span>
        <div className="project-dialog-heading">
          <ModalTitle className={cn("dlg-title", dialogTitleClassName)}>{t("dialog.createProject")}</ModalTitle>
          <ModalDescription className={cn("dlg-desc", dialogDescriptionClassName, "project-dialog-description")}>
            {t("dialog.createDescription")}
          </ModalDescription>
        </div>
        <ModalClose asChild>
          <button className="project-dialog-close" type="button" aria-label={t("dialog.close")} disabled={busy}>
            <X size={16} />
          </button>
        </ModalClose>
      </div>
      <form className="project-dialog-form" onSubmit={handleSubmit}>
        <div className="project-dialog-body">
          <div className="project-name-field">
            <label htmlFor={nameId}>{t("dialog.projectName")}</label>
            <input
              id={nameId}
              autoFocus
              required
              disabled={busy}
              placeholder={t("dialog.projectNamePlaceholder")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <section className="project-source-section" aria-labelledby={directoryTitleId}>
            <h3 className="project-source-title" id={directoryTitleId}>{t("dialog.projectDirectory")}</h3>
            <button
              className="project-source-drop"
              type="button"
              aria-label={t("dialog.addDirectory")}
              aria-describedby={`${directoryHelpId}${pickError ? ` ${pickErrorId}` : ""}`}
              onClick={addFolder}
              disabled={picking || busy}
            >
              <FolderPlus size={16} />
              <span className="project-source-copy">
                <strong>{picking ? t("dialog.openingPicker") : t("dialog.addDirectory")}</strong>
                <small id={directoryHelpId}>{t("dialog.directoryHelp")}</small>
              </span>
            </button>
            {pickError && <div className="project-source-error" id={pickErrorId} role="alert">{pickError}</div>}
            {sourceRoots.length > 0 && (
              <div className="project-source-list">
                {sourceRoots.map((folder) => (
                  <div className="project-source-row" key={folder} title={folder}>
                    <Folder size={14} />
                    <span>{folder}</span>
                    <button
                      type="button"
                      aria-label={t("dialog.removeDirectory", { folder })}
                      disabled={busy}
                      onClick={() => setSourceRoots((current) => current.filter((item) => item !== folder))}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
          {submitError && <div className="project-submit-error" id={submitErrorId} role="alert">{submitError}</div>}
        </div>
        <div className={cn("dlg-actions", dialogActionsClassName, "project-dialog-actions")}>
          <ModalClose asChild>
            <button className={buttonClassName("default", "min-w-[84px] h-9 justify-center py-0")} type="button" disabled={busy}>{t("dialog.cancel")}</button>
          </ModalClose>
          <button
            className={buttonClassName("primary", "min-w-[84px] h-9 justify-center py-0")}
            type="submit"
            aria-describedby={submitError ? submitErrorId : undefined}
            disabled={!name.trim() || busy || picking}
          >
            {busy ? t("dialog.creating") : t("dialog.createProject")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
