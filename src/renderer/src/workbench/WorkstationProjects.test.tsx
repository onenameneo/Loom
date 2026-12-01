// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAgentSessionDto } from "../../../common/externalAgents";
import type { SurfaceCtx } from "../surfaces";
import { WorkstationProjects } from "./WorkstationProjects";

const cwd = "/tmp/workstation-project";

function stoppedSession(): ExternalAgentSessionDto {
  return {
    id: "loom-session",
    tool: "claude",
    nativeSessionId: "native-session",
    cwd,
    projectCwd: cwd,
    title: "History session",
    source: "history",
    status: "stopped",
    createdAt: 1,
    updatedAt: 2,
    capabilities: { resume: true, fork: false, steer: false, subagents: false, usage: false, plan: false, modelSwitch: "live", images: true },
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("WorkstationProjects history", () => {
  it("adds a local folder even when there is no agent history", async () => {
    const addExternalProjects = vi.fn(async () => ({ ok: true }));
    const ctx = {
      discoverExternalProjects: vi.fn(async () => ({ ok: true, candidates: [] })),
      pickExternalAgentDir: vi.fn(async () => cwd),
      addExternalProjects,
    } as unknown as SurfaceCtx;
    render(<WorkstationProjects ctx={ctx} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "添加项目" }));
    fireEvent.click(await screen.findByRole("button", { name: "选择本地目录…" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(addExternalProjects).toHaveBeenCalledWith([cwd]);
  });

  it("animates the disclosure without exposing collapsed sessions to keyboard navigation", () => {
    const loadExternalHistory = vi.fn();
    const ctx = {
      externalAgentProjects: [{ cwd, name: "Project One", createdAt: 1, lastSeenAt: 2 }],
      externalAgentSessions: [stoppedSession()],
      activeExternalAgentId: "loom-session",
      loadExternalHistory,
    } as unknown as SurfaceCtx;
    render(<WorkstationProjects ctx={ctx} onOpen={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: /^Project One 1$/ });
    const content = screen.getByTitle("History session").closest(".sb-workstation-project__content")!;
    const animation = content.querySelector(":scope > .sb-collapse")!;
    expect(content.getAttribute("data-state")).toBe("closed");
    expect(content.hasAttribute("inert")).toBe(true);

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(content.id);
    expect(animation.classList.contains("open")).toBe(true);
    expect(content.hasAttribute("inert")).toBe(false);
    expect(screen.getByTitle("History session").getAttribute("aria-current")).toBe("true");
    expect(loadExternalHistory).toHaveBeenCalledWith(cwd);

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(animation.classList.contains("open")).toBe(false);
    expect(content.hasAttribute("inert")).toBe(true);
    expect(content.contains(screen.getByTitle("History session"))).toBe(true);
  });

  it("reloads a stopped session that has no loaded events", async () => {
    localStorage.setItem("loom:sidebar:expanded-workstation-projects", JSON.stringify([cwd]));
    const openExternalHistory = vi.fn(async () => ({ ok: true, sessionId: "loom-session" }));
    const setActiveExternalAgentId = vi.fn();
    const onOpen = vi.fn();
    const ctx = {
      externalAgentProjects: [{ cwd, name: "Project One", createdAt: 1, lastSeenAt: 2 }],
      externalAgentSessions: [stoppedSession()],
      externalAgentHistory: {},
      externalAgentEvents: {},
      openExternalHistory,
      setActiveExternalAgentId,
    } as unknown as SurfaceCtx;

    render(<WorkstationProjects ctx={ctx} onOpen={onOpen} />);
    fireEvent.click(screen.getByTitle("History session"));

    await waitFor(() => expect(openExternalHistory).toHaveBeenCalledWith({
      tool: "claude",
      nativeSessionId: "native-session",
      cwd,
      title: "History session",
    }));
    expect(setActiveExternalAgentId).toHaveBeenCalledWith("loom-session");
    expect(onOpen).toHaveBeenCalled();
  });
});
