import type { ExternalAgentProject, ExternalAgentSessionRecord } from "../../common/externalAgents";
import type { Store } from "../store/store";

export interface ExternalSessionStore {
  list(): ExternalAgentSessionRecord[];
  get(id: string): ExternalAgentSessionRecord | undefined;
  save(record: ExternalAgentSessionRecord): void;
  update(id: string, patch: Partial<Omit<ExternalAgentSessionRecord, "id" | "createdAt">>): void;
  remove(id: string): void;
  listProjects(): ExternalAgentProject[];
  upsertProject(project: ExternalAgentProject): void;
  deleteProject(cwd: string): void;
}

/**
 * SQLite 是正式实现；JsonStore 等未实现外部会话表的存储退回进程内 Map，
 * 保证测试与旧存储不会因为缺少可选方法而崩溃。
 */
export function createExternalSessionStore(store: Store): ExternalSessionStore {
  const memory = new Map<string, ExternalAgentSessionRecord>();
  const projects = new Map<string, ExternalAgentProject>();
  const useDb =
    typeof store.listExternalAgentSessions === "function" &&
    typeof store.saveExternalAgentSession === "function" &&
    typeof store.updateExternalAgentSession === "function";

  if (useDb) {
    return {
      list: () => store.listExternalAgentSessions?.() ?? [],
      get: (id) => store.getExternalAgentSession?.(id) ?? memory.get(id),
      save: (record) => {
        memory.set(record.id, record);
        store.saveExternalAgentSession?.(record);
      },
      update: (id, patch) => {
        const current = memory.get(id);
        if (current) memory.set(id, { ...current, ...patch });
        store.updateExternalAgentSession?.(id, patch);
      },
      remove: (id) => {
        memory.delete(id);
        store.deleteExternalAgentSession?.(id);
      },
      listProjects: () => store.listExternalAgentProjects?.() ?? [],
      upsertProject: (project) => {
        projects.set(project.cwd, project);
        store.upsertExternalAgentProject?.(project);
      },
      deleteProject: (cwd) => {
        projects.delete(cwd);
        store.deleteExternalAgentProject?.(cwd);
      },
    };
  }

  return {
    list: () => [...memory.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    get: (id) => memory.get(id),
    save: (record) => {
      memory.set(record.id, record);
    },
    update: (id, patch) => {
      const current = memory.get(id);
      if (current) memory.set(id, { ...current, ...patch, updatedAt: Date.now() });
    },
    remove: (id) => {
      memory.delete(id);
    },
    listProjects: () => [...projects.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt),
    upsertProject: (project) => {
      projects.set(project.cwd, project);
    },
    deleteProject: (cwd) => {
      projects.delete(cwd);
    },
  };
}
