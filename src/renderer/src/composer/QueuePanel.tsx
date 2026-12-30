import { ActionMenu } from "../ui/ActionMenu";
import { useState, type ReactNode } from "react";
import {
  ArrowUp,
  ArrowDown,
  ChevronsUp,
  ChevronRight,
  GripVertical,
  Pause,
  Play,
  Trash2,
  X,
  Pencil,
  CornerUpRight,
  AlertCircle,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { QueueInput, QueueAction, QueueView, QueueResponse } from "../../../common/messageQueue";
import { useI18n } from "../i18n/I18nProvider";
import { Disclosure } from "../ui/Disclosure";
import { ConfirmDialog, Modal, ModalTitle, ModalDescription, ModalClose } from "../ui/dialogs";
import "./queue.css";

const expanded = new Map<string, boolean>();
export function QueueMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ActionMenu label={label} triggerClass="composer-queue__more" contentClass="composer-queue__menu nodrag nopan">
      {children}
    </ActionMenu>
  );
}
export function QueuePanel({
  q,
  compact,
  waiting,
  send,
  edit,
  cancel,
  editing,
  canSteer,
}: {
  q: QueueView;
  compact: boolean;
  waiting: boolean;
  canSteer: boolean;
  send: (action: QueueAction) => Promise<QueueResponse>;
  edit: (id: string) => void;
  cancel: () => void;
  editing?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(() => expanded.get(q.target) ?? !compact);
  const [confirm, setConfirm] = useState<"clear" | "retry">();
  const [detail, setDetail] = useState<QueueInput>();
  const failed = q.paused === "failed" || q.paused === "unknown";
  const count = q.items.length;
  const status = q.paused ?? (waiting ? "approval" : "waiting");
  const error =
    q.error === "budget"
      ? t("queue.budget")
      : q.error === "file-mention-error"
        ? t("queue.files")
        : q.error === "skill"
          ? t("queue.skill")
          : q.error === "model"
            ? t("queue.model")
            : q.error === "unavailable"
              ? t("queue.unavailable")
              : q.error === "failed"
                ? null
                : q.error;
  if (!count && !q.paused && !q.undo) return null;
  const move = (id: string, index: number) => void send({ op: "move", id, index });
  const name = (i: number) => q.items[i]?.preview || t("queue.attachments", { count: q.items[i]?.attachments ?? 0 });
  return (
    <section className="composer-queue nodrag nowheel nopan" aria-label={t("queue.waiting")}>
      <Disclosure
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          expanded.set(q.target, v);
        }}
        className="composer-queue__layout"
        contentClassName="composer-queue__list"
        trigger={
          <button type="button" className="composer-queue__toggle" disabled={!count}>
            {failed ? <AlertCircle size={13} /> : <ChevronRight size={13} />}
            <span role="status">
              {t(`queue.${status}`)} · {count}
            </span>
            {!open && !!count && <span className="composer-queue__preview">{name(0)}</span>}
          </button>
        }
        afterTrigger={
          <div className="composer-queue__actions">
            {q.undo && (
              <button type="button" onClick={() => send({ op: "undo" })}>
                {t("queue.undo")}
              </button>
            )}
            {failed ? (
              <>
                <button type="button" onClick={() => setConfirm("retry")}>
                  {t("queue.retry")}
                </button>
                <button type="button" onClick={() => send({ op: "skip" })}>
                  {t("queue.skip")}
                </button>
              </>
            ) : (
              !!count && (
                <button
                  type="button"
                  aria-label={t(q.paused ? "queue.resume" : "queue.pause")}
                  title={t(q.paused ? "queue.resume" : "queue.pause")}
                  onClick={() => send({ op: q.paused ? "resume" : "pause" })}
                >
                  {q.paused ? <Play size={14} /> : <Pause size={14} />}
                </button>
              )
            )}
            {!!count && (
              <button
                type="button"
                aria-label={t("queue.clear")}
                title={t("queue.clear")}
                disabled={!!q.editing}
                onClick={() => setConfirm("clear")}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        }
      >
        {q.items.map((item, i) => {
          const locked = !!q.steering || !!q.editing;
          const min = failed ? 1 : 0;
          return (
            <div
              key={item.id}
              className="composer-queue__row"
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("application/x-loom-queue")) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const id = e.dataTransfer.getData("application/x-loom-queue");
                if (q.items.some((x) => x.id === id)) move(id, i);
              }}
              onKeyDown={(e) => {
                if (!locked && e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
                  e.preventDefault();
                  e.stopPropagation();
                  const dest = i + (e.key === "ArrowUp" ? -1 : 1);
                  if (i >= min && dest >= min && dest < count) move(item.id, dest);
                }
              }}
            >
              <button
                type="button"
                aria-label={t("queue.drag")}
                title={t("queue.drag")}
                disabled={locked || i < min}
                draggable={!locked && i >= min}
                onDragStart={(e) => {
                  e.stopPropagation();
                  e.dataTransfer.setData("application/x-loom-queue", item.id);
                }}
              >
                <GripVertical size={13} />
              </button>
              <button
                type="button"
                className="composer-queue__preview"
                disabled={locked}
                title={name(i)}
                onClick={() => edit(item.id)}
              >
                {name(i)}
              </button>
              <span className="composer-queue__tools">
                {canSteer && !failed && (
                  <button
                    type="button"
                    title={t("queue.steer")}
                    aria-label={t("queue.steer")}
                    disabled={locked}
                    onClick={() => send({ op: "promote", id: item.id })}
                  >
                    <CornerUpRight size={13} />
                  </button>
                )}
                <button
                  type="button"
                  disabled={locked}
                  title={t("queue.edit")}
                  aria-label={t("queue.edit")}
                  onClick={() => edit(item.id)}
                >
                  <Pencil size={13} />
                </button>
                {i >= min && (
                  <button
                    type="button"
                    disabled={locked}
                    title={t("queue.remove")}
                    aria-label={t("queue.remove")}
                    onClick={() => send({ op: "remove", id: item.id })}
                  >
                    <X size={14} />
                  </button>
                )}
              </span>
              <QueueMenu label={t("queue.more")}>
                <DropdownMenu.Item
                  onSelect={async () => {
                    const result = await send({ op: "detail", id: item.id });
                    if (result.ok) setDetail(result.input);
                  }}
                >
                  {t("queue.detail")}
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={locked || i <= min} onSelect={() => move(item.id, min)}>
                  <ChevronsUp size={14} />
                  {t("queue.first")}
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={locked || i <= min} onSelect={() => move(item.id, i - 1)}>
                  <ArrowUp size={14} />
                  {t("queue.up")}
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={locked || i < min || i === count - 1} onSelect={() => move(item.id, i + 1)}>
                  <ArrowDown size={14} />
                  {t("queue.down")}
                </DropdownMenu.Item>
              </QueueMenu>
            </div>
          );
        })}
      </Disclosure>
      {error && (
        <div className="composer-queue__error" role="alert">
          {error}
        </div>
      )}
      {editing && (
        <div className="composer-queue__actions">
          {t("queue.editing", { index: q.items.findIndex((x) => x.id === editing) + 1 })}
          <button type="button" onClick={cancel}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          open
          title={t(`queue.${confirm}`)}
          confirmLabel={t(`queue.${confirm}`)}
          description={confirm === "retry" ? t("queue.retryHint") : t("queue.clearHint", { count })}
          onOpenChange={() => setConfirm(undefined)}
          onConfirm={() => {
            void send({ op: confirm });
            setConfirm(undefined);
          }}
        />
      )}
      {detail && (
        <Modal open variant="compact" onOpenChange={() => setDetail(undefined)}>
          <ModalTitle>{t("queue.detail")}</ModalTitle>
          <ModalDescription>
            {[detail.model, detail.thinkingLevel, ...detail.skillIds].filter(Boolean).join(" · ")}
          </ModalDescription>
          <div className="composer-queue__detail">
            {[
              detail.text,
              ...detail.mentions.map((m) => m.path),
              ...detail.selectionNotes.map((n) => n.text + " " + n.annotation),
            ].join("\n")}
            {detail.images.map((img, i) => (
              <img key={i} alt={t("queue.attachments", { count: i + 1 })} src={`data:${img.mimeType};base64,${img.data}`} />
            ))}
          </div>
          <ModalClose>{t("common.close")}</ModalClose>
        </Modal>
      )}
    </section>
  );
}
