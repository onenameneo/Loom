import { useEffect, useId, useState, type MouseEventHandler, type ReactNode } from "react";
import { AlertDialog, Dialog, Popover, Tooltip } from "radix-ui";
import { X } from "lucide-react";
import { buttonClassName, cn, dialogActionsClassName, dialogDescriptionClassName, dialogTitleClassName, fieldClassName, iconButtonClassName } from "./styles";
import { useI18n } from "../i18n/I18nProvider";

export const ModalTitle = Dialog.Title;
export const ModalDescription = Dialog.Description;
export const ModalClose = Dialog.Close;

// Radix Primitives（无样式、可访问）+ DESIGN.md token 样式。见 shell.css .dlg-*/.tip。

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  error,
  confirmDisabled = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  error?: ReactNode;
  confirmDisabled?: boolean;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const [displayDescription, setDisplayDescription] = useState<ReactNode>(description);
  useEffect(() => {
    if (open) setDisplayDescription(description);
  }, [open, description]);

  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay forceMount className="dlg-overlay" aria-hidden={!open} />
        <AlertDialog.Content forceMount className="dlg-content" aria-hidden={!open}>
          <AlertDialog.Title className={cn("dlg-title", dialogTitleClassName)}>{title}</AlertDialog.Title>
          {displayDescription && (
            <AlertDialog.Description asChild>
              <div className={cn("dlg-desc", dialogDescriptionClassName)}>{displayDescription}</div>
            </AlertDialog.Description>
          )}
          {error && <div className="dlg-error" role="alert">{error}</div>}
          <div className={cn("dlg-actions", dialogActionsClassName)}>
            <AlertDialog.Cancel asChild>
            <button className={buttonClassName()} type="button">{t("common.cancel")}</button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <button className={buttonClassName("danger")} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel ?? t("nav.delete")}</button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function Modal({
  open,
  onOpenChange,
  ariaLabel,
  variant = "panel",
  dismissDisabled = false,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  className,
  overlayClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ariaLabel?: string;
  variant?: "panel" | "compact";
  dismissDisabled?: boolean;
  children: ReactNode;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  className?: string;
  overlayClassName?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => {
      if (nextOpen || !dismissDisabled) onOpenChange(nextOpen);
    }}>
      <Dialog.Portal>
        <Dialog.Overlay forceMount className={cn("dlg-overlay", overlayClassName)} aria-hidden={!open} />
        <Dialog.Content
          forceMount
          className={cn(variant === "compact" ? "dlg-content" : "settings-dialog-content", className)}
          aria-label={ariaLabel}
          aria-hidden={!open}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={(event) => {
            if (dismissDisabled) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (dismissDisabled) event.preventDefault();
          }}
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ModalPanel({
  title,
  description,
  showClose = false,
  closeLabel,
  closeDisabled = false,
  children,
  footer,
  headerActions,
  className,
  titleClassName = dialogTitleClassName,
  descriptionClassName = dialogDescriptionClassName,
  footerClassName = "settings-foot",
  onClick,
}: {
  title: ReactNode;
  description?: ReactNode;
  showClose?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  headerActions?: ReactNode;
  className?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  footerClassName?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
}) {
  const { t } = useI18n();
  return (
    <div className={cn("settings-modal__panel", className)} onClick={onClick}>
      <div className="settings-modal__head">
        <Dialog.Title asChild>
          <h3 className={titleClassName}>{title}</h3>
        </Dialog.Title>
        {headerActions}
        {showClose && (
          <Dialog.Close asChild>
            <button className={iconButtonClassName()} type="button" aria-label={closeLabel ?? t("common.close")} title={closeLabel ?? t("common.close")} disabled={closeDisabled}>
              <X size={16} aria-hidden="true" />
            </button>
          </Dialog.Close>
        )}
      </div>
      {description && (
        <Dialog.Description asChild>
          <div className={cn("dlg-desc", descriptionClassName)}>{description}</div>
        </Dialog.Description>
      )}
      {children}
      {footer && <div className={footerClassName}>{footer}</div>}
    </div>
  );
}

export function RenameDialog({
  open,
  onOpenChange,
  title,
  initial,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title?: string;
  initial: string;
  onSubmit: (name: string) => void;
}) {
  const { t } = useI18n();
  const [v, setV] = useState(initial);
  useEffect(() => {
    if (open) setV(initial);
  }, [open, initial]);

  const submit = () => {
    const name = v.trim();
    if (name) onSubmit(name);
    onOpenChange(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay forceMount className="dlg-overlay" aria-hidden={!open} />
        <Dialog.Content forceMount className="dlg-content" aria-hidden={!open}>
          <Dialog.Title className={cn("dlg-title", dialogTitleClassName)}>{title ?? t("dialog.renameSession")}</Dialog.Title>
          <input
            className={cn("dlg-input", fieldClassName)}
            autoFocus
            value={v}
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <div className={cn("dlg-actions", dialogActionsClassName)}>
            <Dialog.Close asChild>
            <button className={buttonClassName()}>{t("dialog.cancel")}</button>
            </Dialog.Close>
            <button className={buttonClassName("primary")} onClick={submit}>{t("dialog.save")}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Provider delayDuration={300}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="tip" sideOffset={6}>
            {label}
            <Tooltip.Arrow className="tip-arrow" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

export function ClickTip({
  label,
  children,
  content,
  className = "click-tip",
  side = "bottom",
  align = "end",
  sideOffset = 8,
}: {
  label: string;
  children: ReactNode;
  content: ReactNode;
  className?: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
}) {
  const descriptionId = useId();
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={className}
          aria-label={label}
          aria-describedby={descriptionId}
          side={side}
          align={align}
          sideOffset={sideOffset}
        >
          <span id={descriptionId}>{content}</span>
          <Popover.Arrow className="click-tip-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
