import { useEffect, useRef, useState } from "react";
import { GitBranch, MessageSquarePlus } from "lucide-react";
import { useI18n } from "../i18n/I18nProvider";
import { Modal, ModalDescription, ModalTitle } from "../ui/dialogs";
import { cn, dialogDescriptionClassName, dialogTitleClassName } from "../ui/styles";

export type MessageBranchMode = "new-session" | "canvas-node";

export function MessageBranchDialog({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (mode: MessageBranchMode) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (open) {
      busyRef.current = false;
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const choose = async (mode: MessageBranchMode) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSelect(mode);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("dialog.branchFailed"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      variant="compact"
      className="branch-dialog"
      dismissDisabled={busy}
      ariaLabel={t("dialog.createBranch")}
    >
      <ModalTitle className={cn("dlg-title", dialogTitleClassName)}>{t("dialog.createBranch")}</ModalTitle>
      <ModalDescription className={cn("dlg-desc", dialogDescriptionClassName)}>
        {t("dialog.branchDescription")}
      </ModalDescription>
      <div className="branch-dialog-options">
        <button
          className="branch-dialog-option"
          type="button"
          aria-label={t("dialog.currentWindowBranch")}
          disabled={busy}
          onClick={() => void choose("new-session")}
        >
          <MessageSquarePlus size={17} aria-hidden="true" />
          <span>
            <strong>{t("dialog.currentWindowBranch")}</strong>
            <small>{t("dialog.currentWindowBranchHelp")}</small>
          </span>
        </button>
        <button
          className="branch-dialog-option"
          type="button"
          aria-label={t("dialog.canvasBranch")}
          disabled={busy}
          onClick={() => void choose("canvas-node")}
        >
          <GitBranch size={17} aria-hidden="true" />
          <span>
            <strong>{t("dialog.canvasBranch")}</strong>
            <small>{t("dialog.canvasBranchHelp")}</small>
          </span>
        </button>
      </div>
      {error && <p className="branch-dialog-error" role="alert">{error}</p>}
    </Modal>
  );
}
