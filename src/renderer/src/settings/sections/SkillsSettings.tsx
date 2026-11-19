import { useState } from "react";
import { Eye, FolderOpen, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { SkillCatalogDto } from "../../env";
import type { SurfaceCtx } from "../../surfaces";
import { useI18n } from "../../i18n/I18nProvider";
import { ConfirmDialog, Modal, ModalPanel } from "../../ui/dialogs";
import { EmptyState } from "../../ui/EmptyState";
import { Notice } from "../../ui/Notice";
import { buttonClassName, iconButtonClassName } from "../../ui/styles";
import { SettingsToolbar } from "../components/SettingsSection";
import { useSkillsCatalog } from "../hooks/useSkillsCatalog";

export function SkillsSettings({ ctx }: { ctx: SurfaceCtx }) {
  const { t } = useI18n();
  const { catalog, error, reload, addSource, removeSource } = useSkillsCatalog(ctx);
  const [sourceDraft, setSourceDraft] = useState("");
  const [selectedSource, setSelectedSource] = useState<SkillCatalogDto["sources"][number] | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);

  async function submitSource() {
    const path = sourceDraft.trim();
    if (!path) return;
    await addSource(path);
    setSourceDraft("");
  }

  const sourceSkills = (catalog?.skills ?? []).filter((skill) => selectedSource && (skill.sourceId === selectedSource.id || skill.rootPath === selectedSource.rootPath));

  return (
    <>
      <SettingsToolbar
        title={t("settings.skillSources")}
        description={t("settings.skillSourcesHint")}
        actions={(
          <div className="settings-toolbar__source-actions">
            <input value={sourceDraft} onChange={(event) => setSourceDraft(event.target.value)} placeholder="/path/to/skills" />
            <button className={buttonClassName("primary")} type="button" onClick={() => void submitSource()}><Plus size={14} /> {t("settings.addSkillSource")}</button>
            <button className={buttonClassName()} type="button" onClick={() => void reload()}><RefreshCw size={14} /> {t("settings.scanSkills")}</button>
          </div>
        )}
      />
      {error && <Notice role="alert">{error}</Notice>}
      <div className="connection-list settings-resource-list">
        {(catalog?.sources ?? []).map((source) => (
          <div key={source.id} className="connection-row settings-resource-row">
            <div className="connection-main">
              <div className="connection-title-row">
                <div>
                  <div className="source-name-line">
                    <div className="connection-name">{source.scope === "project" ? (source.projectName ?? t("settings.projectSource")) : source.registered ? t("settings.globalSource") : t("settings.defaultGlobalSource")}</div>
                    <span className={`source-tag ${source.scope}`}>{source.scope}</span>
                  </div>
                  <div className="connection-meta">{source.rootPath} · {source.trusted ? "trusted" : "untrusted"}</div>
                </div>
              </div>
            </div>
            <div className="settings-resource-actions">
              <button className={iconButtonClassName()} type="button" aria-label={t("settings.viewSkills")} title={t("settings.viewSkills")} onClick={() => { setSelectedSource(source); setDetailOpen(true); }}><Eye size={15} /></button>
              <button className={iconButtonClassName()} type="button" aria-label={t("settings.openDirectory")} title={t("settings.openDirectory")} onClick={() => void window.api?.settings?.openSkillSource?.(source.rootPath)}><FolderOpen size={15} /></button>
              {source.registered && <button className={iconButtonClassName("danger")} type="button" onClick={() => setPendingRemove(source.rootPath)} aria-label={`${t("settings.removeSource")} ${source.rootPath}`} title={t("settings.removeSource")}><Trash2 size={15} /></button>}
            </div>
          </div>
        ))}
        {(catalog?.sources.length ?? 0) === 0 && <EmptyState compact title={t("settings.noSkillSources")} />}
      </div>
      <ConfirmDialog open={Boolean(pendingRemove)} onOpenChange={(open) => { if (!open) setPendingRemove(null); }} title={t("settings.removeSource")} description={pendingRemove ?? undefined} onConfirm={() => { if (pendingRemove) void removeSource(pendingRemove); setPendingRemove(null); }} />
      <Modal open={detailOpen} onOpenChange={setDetailOpen} ariaLabel={`${selectedSource?.scope === "project" ? t("settings.projectSource") : t("settings.globalSource")} Skills`}>
        <ModalPanel
          title={(
            <>
              <span className="block">{selectedSource?.scope === "project" ? (selectedSource.projectName ?? t("settings.projectSource")) : t("settings.globalSource")} · Skills</span>
              <span className="connection-meta block">{selectedSource?.rootPath ?? ""} · {selectedSource?.trusted ? "trusted" : "untrusted"}</span>
            </>
          )}
          titleClassName=""
          showClose
          closeLabel={t("settings.closeSkills")}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="skills-list skill-detail__list">
            {sourceSkills.map((skill) => (
              <div key={`${skill.sourceId}:${skill.id}:${skill.rootPath}`} className={`skill-detail__row ${skill.active ? "" : "muted"}`}>
                <div className="connection-title-row">
                  <div>
                    <div className="connection-name">{skill.name}</div>
                    <div className="connection-meta">{skill.id} · {skill.hash}</div>
                  </div>
                  <span className={`status-pill ${skill.active ? "available" : "unavailable"}`}>{skill.active ? t("settings.active") : t("settings.overridden")}</span>
                </div>
                <Notice tone="ok" className="skill-summary">{skill.description || t("settings.noDescription")}</Notice>
                {skill.diagnostics.map((diagnostic) => <Notice key={`${diagnostic.code}:${diagnostic.path ?? ""}`} tone={diagnostic.level === "error" ? "warn" : "ok"}>{diagnostic.code}: {diagnostic.message}</Notice>)}
              </div>
            ))}
            {sourceSkills.length === 0 && <EmptyState compact title={t("settings.noSkillsFound")} />}
          </div>
        </ModalPanel>
      </Modal>
    </>
  );
}
