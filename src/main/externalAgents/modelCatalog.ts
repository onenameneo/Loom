import type {
  ExternalAgentTool,
  ExternalModelCatalogSnapshot,
  ExternalModelOption,
} from "../../common/externalAgents";
import { normalizeCwd } from "./paths";

export const DEFAULT_MODEL_CATALOG_TTL_MS = 10 * 60 * 1000;

export interface ExternalModelCatalogOptions {
  ttlMs?: number;
  now?: () => number;
}

export type ExternalModelFetcher = (
  tool: ExternalAgentTool,
  cwd?: string,
) => Promise<ExternalModelOption[]>;

interface CacheEntry {
  models: ExternalModelOption[];
  fetchedAt: number;
}

export function externalModelScopeKey(tool: ExternalAgentTool, cwd?: string): string {
  const trimmed = cwd?.trim();
  const normalized = trimmed ? normalizeCwd(trimmed) : "";
  return `${tool}::${normalized}`;
}

export function normalizeExternalModelOptions(models: ExternalModelOption[]): ExternalModelOption[] {
  const seen = new Set<string>();
  const normalized: ExternalModelOption[] = [];
  for (const item of models) {
    const id = String(item?.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : undefined;
    const detail = typeof item.detail === "string" && item.detail.trim() ? item.detail.trim() : undefined;
    normalized.push({
      id,
      ...(name ? { name } : {}),
      ...(detail ? { detail } : {}),
      ...(item.isDefault ? { isDefault: true } : {}),
      ...(item.legacy ? { legacy: true } : {}),
    });
  }
  return normalized;
}

export class ExternalModelCatalog {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ExternalModelCatalogSnapshot>>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly fetchModels: ExternalModelFetcher,
    options: ExternalModelCatalogOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? DEFAULT_MODEL_CATALOG_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  async list(input: {
    tool: ExternalAgentTool;
    cwd?: string;
    forceRefresh?: boolean;
  }): Promise<ExternalModelCatalogSnapshot> {
    const { tool, cwd, forceRefresh = false } = input;
    const scopeKey = externalModelScopeKey(tool, cwd);
    const cached = this.cache.get(scopeKey);

    if (!forceRefresh && cached && this.now() - cached.fetchedAt < this.ttlMs) {
      return {
        tool,
        scopeKey,
        status: "ready",
        models: cached.models,
        fetchedAt: cached.fetchedAt,
      };
    }

    const existing = this.inflight.get(scopeKey);
    if (existing) return existing;

    const pending = this.probe(tool, scopeKey, cwd).finally(() => {
      if (this.inflight.get(scopeKey) === pending) {
        this.inflight.delete(scopeKey);
      }
    });
    this.inflight.set(scopeKey, pending);
    return pending;
  }

  invalidate(tool?: ExternalAgentTool, cwd?: string): void {
    if (!tool) {
      this.cache.clear();
      return;
    }
    if (cwd !== undefined) {
      this.cache.delete(externalModelScopeKey(tool, cwd));
      return;
    }
    const prefix = `${tool}::`;
    for (const key of this.cache.keys()) {
      if (key === tool || key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  private async probe(
    tool: ExternalAgentTool,
    scopeKey: string,
    cwd?: string,
  ): Promise<ExternalModelCatalogSnapshot> {
    try {
      const raw = await this.fetchModels(tool, cwd);
      const models = normalizeExternalModelOptions(raw);
      const fetchedAt = this.now();
      this.cache.set(scopeKey, { models, fetchedAt });
      return {
        tool,
        scopeKey,
        status: "ready",
        models,
        fetchedAt,
      };
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      const prior = this.cache.get(scopeKey);
      if (prior) {
        return {
          tool,
          scopeKey,
          status: "stale",
          models: prior.models,
          fetchedAt: prior.fetchedAt,
          error: message,
        };
      }
      return {
        tool,
        scopeKey,
        status: "error",
        models: [],
        error: message,
      };
    }
  }
}
