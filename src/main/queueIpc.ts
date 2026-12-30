import { ipcMain, type BrowserWindow } from "electron";
import { assertRendererSender } from "./fileIpcAuthorization";
import { sendToWindow } from "./ipcSafeSend";
import { loadScopedModelSettings } from "./modelConfig/scopes";
import type { SqliteStore } from "./store/sqliteStore";
import type { registerCanvas } from "./canvas";
import type { ExternalAgentRuntime } from "./externalAgents/ipc";
import { runExternalTurn } from "./externalAgents/queuedTurn";
import type { QueueRequest, QueueResponse } from "../common/messageQueue";

export function registerQueue(
  store: SqliteStore,
  canvas: ReturnType<typeof registerCanvas>,
  external: () => ExternalAgentRuntime | null,
  getWin: () => BrowserWindow | null,
) {
  const queue = store.createQueue({
    capture(target, p) {
      const { text, images, mentions, selectionNotes, skillIds, model, thinkingLevel } = p;
      const base = { text, images, mentions, selectionNotes, skillIds };
      if (target.startsWith("external:")) {
        const session = external()?.registry.get(target.slice(9));
        if (!session || (images.length && !session.capabilities.images)) return;
        return { ...base, model: model || session.model };
      }
      const node = store.getNode(target.slice(5));
      if (!node) return;
      const project = store.listProjects().find((p) => p.id === node.projectId);
      if (!project) return;
      const selected =
        node.model || loadScopedModelSettings({ projectRoot: project.sourceRoots[0] }).settings.defaults?.model;
      const current = typeof selected === "object" ? selected.providerId + "/" + selected.modelId : selected;
      return {
        ...base,
        persona: node.systemPrompt ?? "",
        model: model || current,
        thinkingLevel: thinkingLevel ?? node.thinkingLevel,
      };
    },
    async run(target, p, signal) {
      if (target.startsWith("external:")) {
        const registry = external()?.registry;
        return registry ? runExternalTurn(registry, target.slice(9), p, signal) : { status: "failed", error: "unavailable" };
      }
      const result = await canvas.sendQueued(target.slice(5), p, signal);
      if (result.ok) return { status: "completed" };
      const error = "reason" in result ? result.reason : undefined;
      return { status: error === "aborted" ? "cancelled" : error === "stale" ? "unknown" : "failed", error };
    },
    steer: (target, input) => canvas.steer(target.slice(5), input),
    emit: (view) => {
      sendToWindow(getWin, "queue:changed", view);
    },
  });
  const check = (event: Electron.IpcMainInvokeEvent) => {
    assertRendererSender(event, getWin());
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Invalid queue sender");
  };
  ipcMain.handle("queue:list", (event) => {
    check(event);
    return queue.list();
  });
  ipcMain.handle("queue:change", async (event, r: QueueRequest): Promise<QueueResponse> => {
    check(event);
    if (typeof r?.target !== "string") return { ok: false, reason: "invalid" };
    if (r.target.startsWith("node:") ? !store.getNode(r.target.slice(5)) : !external()?.registry.get(r.target.slice(9)))
      return { ok: false, reason: "unavailable" };
    try {
      return await queue.change(r);
    } catch {
      return { ok: false, reason: "storage" };
    }
  });
  return queue;
}
