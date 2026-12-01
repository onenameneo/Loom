import { describe, expect, it, vi } from "vitest";
import type { ExternalAgentTool, ExternalModelOption } from "../../common/externalAgents";
import { ExternalModelCatalog } from "./modelCatalog";

describe("ExternalModelCatalog", () => {
  it("caches Claude and Codex models per normalized cwd", async () => {
    let now = 1_000;
    const fetcher = vi.fn(async (tool: ExternalAgentTool, cwd?: string): Promise<ExternalModelOption[]> => {
      if (tool === "claude") return [{ id: `claude-${cwd ?? "none"}`, name: "Claude" }];
      return [{ id: `codex-${cwd ?? "none"}`, name: "Codex", isDefault: true }];
    });
    const catalog = new ExternalModelCatalog(fetcher, { ttlMs: 60_000, now: () => now });

    const c1 = await catalog.list({ tool: "claude", cwd: "/tmp/project-a" });
    const c2 = await catalog.list({ tool: "claude", cwd: "/tmp/project-a/" });
    const c3 = await catalog.list({ tool: "claude", cwd: "/tmp/project-b" });

    expect(c1.status).toBe("ready");
    expect(c2.status).toBe("ready");
    expect(c2.models).toEqual(c1.models);
    expect(c3.models).toEqual([{ id: "claude-/tmp/project-b", name: "Claude" }]);
    expect(fetcher.mock.calls.filter(([tool]) => tool === "claude")).toHaveLength(2);

    const x1 = await catalog.list({ tool: "codex", cwd: "/tmp/project-a" });
    const x2 = await catalog.list({ tool: "codex", cwd: "/tmp/project-a/" });
    const x3 = await catalog.list({ tool: "codex", cwd: "/tmp/project-b" });

    expect(x1.status).toBe("ready");
    expect(x2.models).toEqual(x1.models);
    expect(x3.models).toEqual([{ id: "codex-/tmp/project-b", name: "Codex", isDefault: true }]);
    expect(fetcher.mock.calls.filter(([tool]) => tool === "codex")).toHaveLength(2);
  });

  it("deduplicates concurrent requests with single-flight", async () => {
    let resolveFetch!: (models: ExternalModelOption[]) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<ExternalModelOption[]>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const catalog = new ExternalModelCatalog(fetcher);

    const first = catalog.list({ tool: "claude", cwd: "/tmp/project" });
    const second = catalog.list({ tool: "claude", cwd: "/tmp/project" });

    expect(fetcher).toHaveBeenCalledTimes(1);
    resolveFetch([{ id: "claude-sonnet-4-5", name: "Sonnet", detail: "Balanced" }]);

    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.status).toBe("ready");
    expect(a.models).toEqual([{ id: "claude-sonnet-4-5", name: "Sonnet", detail: "Balanced" }]);
  });

  it("bypasses cache on forceRefresh and expires after TTL", async () => {
    let now = 10_000;
    let version = 0;
    const fetcher = vi.fn(async () => {
      version += 1;
      return [{ id: `model-v${version}` }];
    });
    const catalog = new ExternalModelCatalog(fetcher, { ttlMs: 5_000, now: () => now });

    expect((await catalog.list({ tool: "codex" })).models).toEqual([{ id: "model-v1" }]);
    expect((await catalog.list({ tool: "codex" })).models).toEqual([{ id: "model-v1" }]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const refreshed = await catalog.list({ tool: "codex", forceRefresh: true });
    expect(refreshed.status).toBe("ready");
    expect(refreshed.models).toEqual([{ id: "model-v2" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);

    now += 6_000;
    const expired = await catalog.list({ tool: "codex" });
    expect(expired.models).toEqual([{ id: "model-v3" }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("returns error on cold failure and degrades to stale with cached models on refresh failure", async () => {
    let now = 1_000;
    let shouldFail = true;
    const fetcher = vi.fn(async () => {
      if (shouldFail) throw new Error("probe timed out");
      return [
        { id: "  ", name: "Ignored" },
        { id: "claude-opus-5", name: "Opus", isDefault: true },
        { id: "claude-opus-5", name: "Duplicate" },
      ];
    });
    const catalog = new ExternalModelCatalog(fetcher, { ttlMs: 1_000, now: () => now });

    const cold = await catalog.list({ tool: "claude", cwd: "/tmp/a" });
    expect(cold).toMatchObject({
      status: "error",
      models: [],
      error: "probe timed out",
    });

    shouldFail = false;
    now += 100;
    const ready = await catalog.list({ tool: "claude", cwd: "/tmp/a" });
    expect(ready).toMatchObject({
      status: "ready",
      models: [{ id: "claude-opus-5", name: "Opus", isDefault: true }],
      fetchedAt: 1_100,
    });

    shouldFail = true;
    const stale = await catalog.list({ tool: "claude", cwd: "/tmp/a", forceRefresh: true });
    expect(stale).toMatchObject({
      status: "stale",
      models: [{ id: "claude-opus-5", name: "Opus", isDefault: true }],
      fetchedAt: 1_100,
      error: "probe timed out",
    });
  });
});
