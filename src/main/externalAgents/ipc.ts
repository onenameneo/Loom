import { BrowserWindow, dialog, ipcMain } from "electron";
import type { ExternalAgentEvent, ExternalAgentTool } from "../../common/externalAgents";
import type { Store } from "../store/store";
import { sendToWindow } from "../ipcSafeSend";
import { ClaudeSdkDriver } from "./claudeSdkDriver";
import { CodexAppServerDriver } from "./codexAppServerDriver";
import { ExternalAgentRegistry } from "./registry";

export interface ExternalAgentRuntime {
  registry: ExternalAgentRegistry;
  stop(): Promise<void>;
}

export function registerExternalAgents(opts: {
  getWin: () => BrowserWindow | null;
  store: Store;
}): ExternalAgentRuntime {
  const { getWin, store } = opts;
  const send = (event: ExternalAgentEvent) => sendToWindow(getWin, "externalAgent:event", event);
  const registry = new ExternalAgentRegistry(store, [
    new ClaudeSdkDriver(send),
    new CodexAppServerDriver(send),
  ]);
  const unsubscribe = registry.subscribe(send);

  const fail = (error: unknown) => ({ ok: false, message: String((error as Error)?.message ?? error) });

  ipcMain.handle("externalAgent:list", () => registry.list());

  ipcMain.handle("externalAgent:projects:list", () => registry.listProjects());

  ipcMain.handle("externalAgent:projects:discover", async () => {
    try {
      return { ok: true, candidates: await registry.discoverProjects() };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle("externalAgent:projects:add", (_event, arg: { cwds?: string[] }) => {
    const cwds = Array.isArray(arg?.cwds) ? arg.cwds.filter((cwd): cwd is string => typeof cwd === "string") : [];
    if (!cwds.length) return fail(new Error("请选择至少一个项目。"));
    return { ok: true, projects: registry.addProjects(cwds) };
  });

  ipcMain.handle("externalAgent:projects:remove", (_event, arg: { cwd?: string }) => {
    if (!arg?.cwd) return fail(new Error("未知项目。"));
    registry.removeProject(arg.cwd);
    return { ok: true, projects: registry.listProjects() };
  });

  ipcMain.handle("externalAgent:history:list", async (_event, arg: { cwd?: string; limit?: number }) => {
    if (!arg?.cwd) return fail(new Error("未知项目。"));
    try {
      return { ok: true, sessions: await registry.listHistory(arg.cwd, arg.limit) };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    "externalAgent:history:open",
    async (
      _event,
      arg: { tool?: ExternalAgentTool; nativeSessionId?: string; cwd?: string; title?: string },
    ) => {
      if (!arg?.nativeSessionId || !arg?.cwd) return fail(new Error("未知历史会话。"));
      try {
        const tool = arg.tool === "codex" ? "codex" : "claude";
        return {
          ok: true,
          ...(await registry.openHistory({
            tool,
            nativeSessionId: arg.nativeSessionId,
            cwd: arg.cwd,
            ...(arg.title ? { title: arg.title } : {}),
          })),
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  ipcMain.handle(
    "externalAgent:start",
    async (_event, arg: { tool?: ExternalAgentTool; cwd?: string; model?: string; resume?: string }) => {
      const tool = arg?.tool === "codex" ? "codex" : "claude";
      const cwd = String(arg?.cwd ?? "").trim();
      if (!cwd) return fail(new Error("请选择一个项目目录。"));
      try {
        const session = await registry.start(tool, {
          cwd,
          ...(arg?.model?.trim() ? { model: arg.model.trim() } : {}),
          ...(arg?.resume?.trim() ? { resume: arg.resume.trim() } : {}),
        });
        return { ok: true, session };
      } catch (error) {
        return fail(error);
      }
    },
  );

  ipcMain.handle("externalAgent:prompt", async (_event, arg: { sessionId?: string; text?: string }) => {
    const text = String(arg?.text ?? "").trim();
    if (!arg?.sessionId || !text) return fail(new Error("消息不能为空。"));
    try {
      await registry.prompt(arg.sessionId, text);
      return { ok: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle("externalAgent:cancel", async (_event, arg: { sessionId?: string }) => {
    if (!arg?.sessionId) return fail(new Error("未知会话。"));
    try {
      await registry.cancel(arg.sessionId);
      return { ok: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    "externalAgent:respondPermission",
    async (_event, arg: { sessionId?: string; requestId?: string; optionId?: string | null }) => {
      if (!arg?.sessionId || !arg?.requestId) return fail(new Error("未知权限请求。"));
      try {
        await registry.respondPermission(arg.sessionId, arg.requestId, arg.optionId ?? null);
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    },
  );

  ipcMain.handle(
    "externalAgent:answerQuestion",
    async (
      _event,
      arg: { sessionId?: string; requestId?: string; answers?: Record<string, string[]> },
    ) => {
      if (!arg?.sessionId || !arg?.requestId) return fail(new Error("未知提问。"));
      try {
        await registry.answerQuestion(arg.sessionId, arg.requestId, arg.answers ?? {});
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    },
  );

  ipcMain.handle("externalAgent:stop", async (_event, arg: { sessionId?: string }) => {
    if (!arg?.sessionId) return fail(new Error("未知会话。"));
    try {
      await registry.stop(arg.sessionId);
      return { ok: true };
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle("externalAgent:pickDir", async () => {
    const win = getWin();
    const options: Electron.OpenDialogOptions = { properties: ["openDirectory"] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return { canceled: result.canceled, path: result.filePaths[0] };
  });

  return {
    registry,
    async stop() {
      unsubscribe();
      await registry.disposeAll();
      for (const channel of [
        "externalAgent:list",
        "externalAgent:start",
        "externalAgent:prompt",
        "externalAgent:cancel",
        "externalAgent:respondPermission",
        "externalAgent:answerQuestion",
        "externalAgent:stop",
        "externalAgent:pickDir",
        "externalAgent:projects:list",
        "externalAgent:projects:discover",
        "externalAgent:projects:add",
        "externalAgent:projects:remove",
        "externalAgent:history:list",
        "externalAgent:history:open",
      ]) {
        ipcMain.removeHandler(channel);
      }
    },
  };
}
