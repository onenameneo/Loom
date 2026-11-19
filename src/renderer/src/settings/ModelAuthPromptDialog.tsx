import { useEffect, useState } from "react";
import { Modal, ModalClose, ModalPanel } from "../ui/dialogs";
import { buttonClassName } from "../ui/styles";
import type { ModelAuthPrompt } from "../env";
import { useI18n } from "../i18n/I18nProvider";

export function ModelAuthPromptDialog({ prompt, onRespond }: { prompt: ModelAuthPrompt | null; onRespond: (value?: string, cancelled?: boolean) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  useEffect(() => { setValue(""); }, [prompt?.requestId]);
  if (!prompt) return null;
  const submit = () => onRespond(value, false);
  const cancel = () => onRespond(undefined, true);
  return (
    <Modal open={Boolean(prompt)} onOpenChange={(open) => { if (!open) cancel(); }} ariaLabel={t("settings.authPromptAria")}>
      <ModalPanel
        title={t("settings.authPromptTitle")}
        description={prompt.prompt.message}
        className="model-auth-prompt"
        showClose
        footer={(
          <>
            <ModalClose asChild>
              <button className={buttonClassName()} type="button">{t("settings.authPromptCancel")}</button>
            </ModalClose>
            <button className={buttonClassName("primary")} type="button" onClick={submit} disabled={!value.trim()}>{t("settings.authPromptSubmit")}</button>
          </>
        )}
      >
        {prompt.prompt.type === "select" ? (
          <div className="model-auth-prompt__options">{prompt.prompt.options.map((option) => <button key={option.id} type="button" className={`model-auth-prompt__option ${value === option.id ? "selected" : ""}`} onClick={() => setValue(option.id)}><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</button>)}</div>
        ) : (
          <input autoFocus type={prompt.prompt.type === "secret" ? "password" : "text"} value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && value.trim()) submit(); }} placeholder={prompt.prompt.placeholder} />
        )}
      </ModalPanel>
    </Modal>
  );
}
