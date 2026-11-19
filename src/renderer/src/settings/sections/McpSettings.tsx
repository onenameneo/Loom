import { Pencil, Plus, Power, Radio, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import type { SurfaceCtx } from "../../surfaces";
import type { McpSafeServerDto } from "../../../../common/mcp";
import { useI18n } from "../../i18n/I18nProvider";
import { ConfirmDialog, Modal, ModalPanel } from "../../ui/dialogs";
import { LoomField, LoomSelect, LoomSelectItem } from "../../ui/controls";
import { EmptyState } from "../../ui/EmptyState";
import { Notice } from "../../ui/Notice";
import { buttonClassName, iconButtonClassName } from "../../ui/styles";
import { McpKeyValueRows, McpStringRows } from "../McpRepeatableRows";
import { McpTransportToggle } from "../McpTransportToggle";
import { SettingsToolbar } from "../components/SettingsSection";
import { useMcpSettings } from "../hooks/useMcpSettings";

export function McpSettings({ ctx }: { ctx: SurfaceCtx }) {
  const { t } = useI18n();
  const state = useMcpSettings(ctx.activeProjectId ?? undefined);
  const stdioCommandPlaceholder = window.api?.platform === "win32" ? "npx.cmd" : "npx";
  const servers: McpSafeServerDto[] = state.snapshot?.servers ?? [];
  const formBusy = state.busyId === `${state.form.scope}:${state.form.id || "new"}`;

  return (
    <>
      <SettingsToolbar
        title={t("settings.mcpServers")}
        description={t("settings.mcpServersHint")}
        actions={<button className={buttonClassName("primary")} type="button" onClick={() => state.openForm()}><Plus size={14} /> {t("settings.addMcp")}</button>}
      />
      {servers.length === 0 ? (
        <EmptyState
          title={t("settings.noMcp")}
          body={t("settings.noMcpBody")}
          action={<button className={buttonClassName("primary")} type="button" onClick={() => state.openForm()}><Plus size={15} /> {t("settings.addMcp")}</button>}
        />
      ) : (
        <div className="connection-list settings-resource-list">
          {servers.map((server) => {
            const busy = state.busyId === `${server.scope}:${server.config.id}`;
            const statusClass = server.runtime.state === "connected" ? "available" : server.runtime.state === "failed" ? "unavailable" : "pending";
            return (
              <div key={`${server.scope}:${server.config.id}`} className="connection-row settings-resource-row">
                <div className="connection-main">
                  <div className="connection-title-row">
                    <div>
                      <div className="source-name-line">
                        <div className="connection-name">{server.config.name}</div>
                        <span className={`source-tag ${server.scope}`}>{server.scope === "project" ? (server.projectName ?? t("settings.mcpProject")) : t("settings.mcpGlobal")}</span>
                        {server.overridesGlobal && <span className="source-tag project">{t("settings.mcpOverride")}</span>}
                      </div>
                      <div className="connection-meta">{server.config.transport.type === "stdio" ? t("settings.transportStdio") : t("settings.transportHttp")} · {server.config.transport.displayTarget}</div>
                    </div>
                    <span className={`status-pill ${statusClass}`}>{server.runtime.state}</span>
                  </div>
                  <div className="model-chip-row">
                    <span className="model-chip">{t("settings.mcpTools", { count: server.runtime.toolCount })}</span>
                    {server.secrets.map((secret) => <span key={`${secret.source}:${secret.key}`} className={`model-chip ${secret.status === "missing" ? "empty" : ""}`}>{secret.status === "missing" ? t("settings.mcpSecretMissing") : t("settings.mcpSecretConfigured")}</span>)}
                  </div>
                  {server.runtime.tools && server.runtime.tools.length > 0 && <div className="connection-meta mt-loom-2">{server.runtime.tools.map((tool) => `${tool.exposed ? "✓" : "—"} ${tool.title ?? tool.name}`).join(" · ")}</div>}
                  {server.runtime.diagnostics.length > 0 && <Notice>{server.runtime.diagnostics[server.runtime.diagnostics.length - 1].message}</Notice>}
                </div>
                <div className="settings-resource-actions">
                  <button className={iconButtonClassName()} type="button" disabled={busy} onClick={() => void state.toggle(server)} aria-label={server.config.enabled ? t("settings.mcpEnabled") : t("settings.mcpTest")} title={server.config.enabled ? t("settings.mcpEnabled") : t("settings.mcpTest")}><Power size={14} /></button>
                  <button className={iconButtonClassName()} type="button" disabled={busy || !server.config.enabled} onClick={() => void state.connect(server)} aria-label={t("settings.mcpTest")} title={t("settings.mcpTest")}><Radio size={14} /></button>
                  <button className={iconButtonClassName()} type="button" disabled={busy || !server.config.enabled} onClick={() => void state.connect(server, true)} aria-label={t("settings.mcpReconnect")} title={t("settings.mcpReconnect")}><RotateCcw size={14} /></button>
                  <button className={iconButtonClassName()} type="button" disabled={busy || !server.config.enabled} onClick={() => void state.refresh(server)} aria-label={t("settings.mcpRefresh")} title={t("settings.mcpRefresh")}><RefreshCw size={14} /></button>
                  <button className={iconButtonClassName()} type="button" onClick={() => state.openForm(server)} aria-label={t("settings.edit")} title={t("settings.edit")}><Pencil size={14} /></button>
                  <button className={iconButtonClassName("danger")} type="button" onClick={() => state.setPendingRemove(server)} aria-label={t("settings.mcpRemove")} title={t("settings.mcpRemove")}><Trash2 size={14} /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {state.error && <Notice role="alert">{state.error}</Notice>}
      {state.snapshot?.diagnostics.map((diagnostic) => <Notice key={`${diagnostic.code}:${diagnostic.path}`} tone="ok">{diagnostic.path}: {diagnostic.message}</Notice>)}

      <Modal open={state.formOpen} onOpenChange={state.setFormOpen} dismissDisabled={formBusy} ariaLabel={state.editing ? t("settings.editMcp") : t("settings.addMcp")}>
        <ModalPanel
          title={state.editing ? t("settings.editMcp") : t("settings.addMcp")}
          titleClassName="mcp-dialog-title"
          className="mcp-settings-modal__panel w-[min(960px,calc(100vw-48px))]"
          showClose
          closeDisabled={formBusy}
        >
          <form className="mcp-form" onSubmit={(event) => { event.preventDefault(); void state.save(); }}>
            <div className="mcp-form-body">
              <section className="mcp-form-card mcp-form-card--identity">
                <LoomField label={t("settings.mcpName")}>
                  <input value={state.form.name} onChange={(event) => state.setForm((current) => ({ ...current, name: event.target.value }))} placeholder="MCP server name" autoFocus />
                </LoomField>
                <LoomField label={t("settings.mcpScope")}>
                  <LoomSelect
                    value={state.form.scope}
                    onValueChange={(value) => state.setForm((current) => ({
                      ...current,
                      scope: value as typeof current.scope,
                      projectId: value === "project" ? (ctx.activeProjectId ?? undefined) : undefined,
                    }))}
                    ariaLabel={t("settings.mcpScope")}
                    placeholder={t("settings.mcpScope")}
                  >
                    <LoomSelectItem value="global">{t("settings.mcpGlobal")}</LoomSelectItem>
                    <LoomSelectItem value="project" disabled={!ctx.activeProjectId}>{t("settings.mcpProject")}</LoomSelectItem>
                  </LoomSelect>
                </LoomField>
                <div className="mcp-type-row"><span>{t("settings.mcpType")}</span><McpTransportToggle value={state.form.transport} onChange={(transport) => state.setForm((current) => ({ ...current, transport }))} /></div>
              </section>
              <section className="mcp-form-card mcp-form-card--details">
                <div className="mcp-form-layout">
                  {state.form.transport === "stdio" ? (
                    <>
                      <div className="mcp-field-grid">
                        <LoomField label={t("settings.command")}><input value={state.form.command} onChange={(event) => state.setForm((current) => ({ ...current, command: event.target.value }))} placeholder={stdioCommandPlaceholder} /></LoomField>
                        <LoomField label={t("settings.workingDirectory")}><input value={state.form.cwd} onChange={(event) => state.setForm((current) => ({ ...current, cwd: event.target.value }))} placeholder="/absolute/project/path" /></LoomField>
                      </div>
                      <McpStringRows label={t("settings.arguments")} values={state.form.args} placeholder="-y" onChange={(args) => state.setForm((current) => ({ ...current, args }))} />
                      <McpKeyValueRows label={t("settings.mcpEnvValues")} values={state.form.env} valuePlaceholder={t("settings.mcpEnvValue")} onChange={(env) => state.setForm((current) => ({ ...current, env }))} />
                      <McpKeyValueRows label={t("settings.mcpEnvRefs")} values={state.form.envRefs} valuePlaceholder={t("settings.mcpEnvRefPlaceholder")} onChange={(envRefs) => state.setForm((current) => ({ ...current, envRefs }))} />
                      <McpStringRows label={t("settings.mcpInheritEnv")} values={state.form.inheritEnv} placeholder="PATH" onChange={(inheritEnv) => state.setForm((current) => ({ ...current, inheritEnv }))} />
                    </>
                  ) : (
                    <>
                      <LoomField label={t("settings.endpoint")}><input value={state.form.url} onChange={(event) => state.setForm((current) => ({ ...current, url: event.target.value }))} placeholder="https://mcp.example.com/mcp" /></LoomField>
                      <div className="mcp-field-grid">
                        <LoomField label={t("settings.mcpAuthMethod")}>
                          <LoomSelect
                            value={state.form.apiKeyHeader}
                            onValueChange={(value) => state.setForm((current) => ({ ...current, apiKeyHeader: value as "Authorization" | "X-Api-Key", bearerTokenEnv: value === "X-Api-Key" ? "" : current.bearerTokenEnv }))}
                            ariaLabel={t("settings.mcpAuthMethod")}
                            placeholder={t("settings.mcpAuthMethod")}
                          >
                            <LoomSelectItem value="Authorization">Bearer Token</LoomSelectItem>
                            <LoomSelectItem value="X-Api-Key">X-Api-Key</LoomSelectItem>
                          </LoomSelect>
                        </LoomField>
                        <LoomField label={t("settings.mcpApiKey")}><input type="password" value={state.form.apiKey} onChange={(event) => state.setForm((current) => ({ ...current, apiKey: event.target.value, clearApiKey: false }))} placeholder={state.form.apiKeyConfigured ? t("settings.mcpApiKeyConfigured") : t("settings.mcpApiKeyPlaceholder")} autoComplete="new-password" /></LoomField>
                      </div>
                      {state.form.apiKeyConfigured && <button className={buttonClassName(state.form.clearApiKey ? "default" : "danger")} type="button" onClick={() => state.setForm((current) => ({ ...current, clearApiKey: !current.clearApiKey }))}>{state.form.clearApiKey ? t("settings.mcpCancelClearApiKey") : t("settings.mcpClearApiKey")}</button>}
                      <LoomField label={t("settings.mcpBearerEnv")}><input value={state.form.bearerTokenEnv} onChange={(event) => state.setForm((current) => ({ ...current, bearerTokenEnv: event.target.value }))} placeholder="MCP_BEARER_TOKEN" /></LoomField>
                      <McpKeyValueRows label={t("settings.mcpHeaders")} values={state.form.headers} valuePlaceholder={t("settings.mcpValue")} onChange={(headers) => state.setForm((current) => ({ ...current, headers }))} />
                      <McpKeyValueRows label={t("settings.mcpHeaderEnv")} values={state.form.headerEnv} valuePlaceholder={t("settings.mcpEnvRefPlaceholder")} onChange={(headerEnv) => state.setForm((current) => ({ ...current, headerEnv }))} />
                    </>
                  )}
                </div>
              </section>
            </div>
            <div className="mcp-form-error" role="alert" aria-live="polite">{state.error ?? ""}</div>
            <div className="mcp-form-actions"><button className={buttonClassName("primary")} type="submit" disabled={formBusy}>{formBusy ? t("settings.mcpSaving") : t("settings.mcpSave")}</button></div>
          </form>
        </ModalPanel>
      </Modal>
      <ConfirmDialog open={Boolean(state.pendingRemove)} onOpenChange={(open) => { if (!open) state.setPendingRemove(null); }} title={t("settings.mcpRemove")} description={state.pendingRemove ? <>{t("settings.mcpRemoveDescription", { name: state.pendingRemove.config.name })}<div className="connection-meta">{state.pendingRemove.scope === "project" ? `${t("settings.mcpProject")}: ${state.pendingRemove.projectName ?? state.pendingRemove.projectId ?? "—"}` : t("settings.mcpGlobal")}</div></> : undefined} onConfirm={() => void state.remove()} />
      <ConfirmDialog open={Boolean(state.pendingConsent)} onOpenChange={(open) => { if (!open) state.setPendingConsent(null); }} title={t("settings.mcpConsentTitle")} description={state.pendingConsent ? <div className="grid gap-loom-2 whitespace-pre-wrap font-loom-mono text-[10.5px] text-loom-muted"><p>{t("settings.mcpConsentBody")}</p><div><strong>{t("settings.mcpScope")}:</strong> {state.pendingConsent.scope === "project" ? `${t("settings.mcpProject")} · ${state.pendingConsent.projectName ?? state.pendingConsent.projectId ?? "—"}` : t("settings.mcpGlobal")}</div><div><strong>{t("settings.mcpCommand")}:</strong> {state.pendingConsent.config.transport.command ?? state.pendingConsent.config.transport.url}</div>{state.pendingConsent.config.transport.args && <div><strong>{t("settings.mcpArgs")}:</strong> {state.pendingConsent.config.transport.args.join(" ")}</div>}{state.pendingConsent.config.transport.cwd && <div><strong>{t("settings.mcpCwd")}:</strong> {state.pendingConsent.config.transport.cwd}</div>}{state.pendingConsent.config.transport.environmentNames && <div><strong>{t("settings.mcpEnv")}:</strong> {state.pendingConsent.config.transport.environmentNames.join(", ") || "—"}</div>}{state.pendingConsent.config.transport.privilegeWarning && <div className="text-loom-warn"><strong>{state.pendingConsent.config.transport.privilegeWarning}</strong></div>}</div> : undefined} confirmLabel={t("settings.mcpConsent")} onConfirm={() => void state.consent()} />
    </>
  );
}
