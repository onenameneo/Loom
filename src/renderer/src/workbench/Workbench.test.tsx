// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "./Workbench";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  localStorage.clear();
  delete (window as any).api;
  delete (window as any).matchMedia;
});

describe("Workbench", () => {
  it("opens the Files page when a message requests an artifact preview", async () => {
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    render(<Workbench nodeId={null} />);

    await act(async () => {
      window.dispatchEvent(new CustomEvent("loom:preview-file", {
        detail: { projectId: "project-1", root: "project:0", path: "docs/hello-world.docx" },
      }));
    });

    expect(screen.getByRole("tab", { name: /Files/ }).getAttribute("data-state")).toBe("active");
  });

  it("returns focus to the add control when its menu closes with Escape", () => {
    (window as any).api = { canvas: { trace: vi.fn(async () => ({ records: [] })), onTrace: vi.fn(() => () => {}) } };
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    render(<Workbench nodeId="node-1" />);

    const add = screen.getByRole("button", { name: "打开页面" });
    fireEvent(add, new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }));
    const menu = screen.getByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Trace" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Trace" }), { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it("closes the add menu when the pointer interacts outside its content", async () => {
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    render(<Workbench nodeId={null} />);

    const outside = document.createElement("button");
    document.body.append(outside);
    fireEvent(screen.getByRole("button", { name: "打开页面" }), new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }));
    expect(screen.getByRole("menu")).toBeTruthy();
    await act(async () => {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    });

    fireEvent(outside, new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }));
    fireEvent.click(outside);
    await act(async () => {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    });

    expect(screen.queryByRole("menu")).toBeNull();
    outside.remove();
  });

  it("uses Radix tab state and keeps the tab close action pointer-friendly", () => {
    localStorage.setItem("loom:workbench:tabs", '["trace","files"]');
    render(<Workbench nodeId={null} />);

    const filesTab = screen.getByRole("tab", { name: /Files/ });
    const traceTab = screen.getByRole("tab", { name: /Trace/ });
    const filesTabShell = filesTab.parentElement!;
    const traceTabShell = traceTab.parentElement!;
    expect(traceTab.getAttribute("data-state")).toBe("active");
    expect(filesTab.getAttribute("data-state")).toBe("inactive");
    expect(traceTabShell.className).toContain("bg-loom-surface-2");
    expect(filesTabShell.className).toContain("bg-transparent");
    expect(filesTabShell.className).toContain("hover:bg-loom-surface-2");

    fireEvent.mouseDown(filesTab, { button: 0, ctrlKey: false });

    expect(filesTab.getAttribute("data-state")).toBe("active");
    expect(traceTab.getAttribute("data-state")).toBe("inactive");
    expect(screen.getByRole("button", { name: "关闭 Files" }).className).toContain("cursor-pointer");
  });

  function spanRecord(spans: any[], overrides: Record<string, unknown> = {}) {
    return { nodeId: "node-1", turnId: "turn-1", operation: "send", status: "ok", startedAt: 1_000, endedAt: 2_500, spans, ...overrides };
  }

  function turnSpan(startedAt = 1_000, endedAt = 2_500) {
    return { spanId: "turn", kind: "turn", name: "send", startedAt, endedAt, status: "ok", attributes: { operation: "send" } };
  }

  function llmSpan(overrides: Record<string, unknown> = {}, spanId = "llm") {
    return {
      spanId, parentSpanId: "turn", kind: "llm_call", name: "p/m", startedAt: 1_000, endedAt: 2_500, status: "ok",
      attributes: { model: { provider: "p", id: "m" }, messages: [], tools: [], ...overrides },
    };
  }

  it("opens Trace from the empty horizontal chooser and returns to it after close", () => {
    render(<Workbench nodeId={null} />);

    fireEvent.click(screen.getByRole("menuitem", { name: /Trace/ }));
    expect(screen.getByRole("tab", { name: /Trace/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "关闭 Trace" }));
    expect(screen.getByRole("menu", { name: "打开工作台页面" })).toBeTruthy();
  });

  it("registers Files as a persisted Workbench page and loads the active project directory", async () => {
    (window as any).api = {
      files: {
        list: vi.fn(async () => ({ projectId: "project-1", root: "project:0", path: ".", entries: [{ name: "src", path: "src", kind: "directory" }], truncated: false })),
        preview: vi.fn(),
      },
    };
    localStorage.setItem("loom:workbench:tabs", '["files"]');
    render(<Workbench nodeId={null} projectId="project-1" />);

    expect(screen.getByRole("tab", { name: /Files/ })).toBeTruthy();
    expect(await screen.findByRole("treeitem", { name: /src/ })).toBeTruthy();
    expect((window as any).api.files.list).toHaveBeenCalledWith({ projectId: "project-1", root: "project:0", path: undefined });
    expect(screen.getByRole("searchbox", { name: "搜索文件名" })).toBeTruthy();
    expect(screen.queryByLabelText("文件路径")).toBeNull();
    const collapse = screen.getByRole("button", { name: "折叠文件列表" });
    fireEvent.click(collapse);
    expect(screen.getByRole("button", { name: "展开文件列表" })).toBeTruthy();
    expect(document.querySelector(".files-workspace")?.getAttribute("data-explorer-collapsed")).toBe("true");
  });

  it("keeps the file explorer splitter directly under pointer control during a drag", async () => {
    (window as any).api = {
      files: {
        list: vi.fn(async () => ({ projectId: "project-1", root: "project:0", path: ".", entries: [{ name: "src", path: "src", kind: "directory" }], truncated: false })),
        preview: vi.fn(),
      },
    };
    localStorage.setItem("loom:workbench:tabs", '["files"]');
    render(<Workbench nodeId={null} projectId="project-1" />);

    const splitter = await screen.findByRole("separator", { name: "调整文件列表宽度" });
    const workspace = document.querySelector<HTMLElement>(".files-workspace")!;
    Object.defineProperty(workspace, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1_000, height: 600, top: 0, left: 0, right: 1_000, bottom: 600 }),
    });

    fireEvent(splitter, new MouseEvent("pointerdown", { bubbles: true, clientX: 420 }));
    fireEvent(splitter, new MouseEvent("pointermove", { bubbles: true, clientX: 520 }));

    expect(workspace.classList.contains("is-resizing")).toBe(true);
    expect(workspace.style.getPropertyValue("--files-explorer-width")).toBe("52%");

    fireEvent(splitter, new MouseEvent("pointerup", { bubbles: true, clientX: 520 }));
    expect(workspace.classList.contains("is-resizing")).toBe(false);
    expect(splitter.getAttribute("aria-valuenow")).toBe("52");
  });

  it("renders the add menu in the overlay root", () => {
    const overlay = document.createElement("div");
    overlay.id = "app-overlay-root";
    document.body.append(overlay);
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    render(<Workbench nodeId={null} />);

    fireEvent(screen.getByRole("button", { name: "打开页面" }), new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }));
    expect(overlay.contains(screen.getByRole("menu"))).toBe(true);
    overlay.remove();
  });

  it("formats the usage summary with compact token units", async () => {
    (window as any).api = {
      canvas: {
        trace: vi.fn(async () => ({ nodeId: "node-1", revision: 1, records: [] })),
        metrics: vi.fn(async () => ({
          turns: 3,
          llmRequests: 14,
          toolCalls: 29,
          compactions: 0,
          durationMs: 118_100,
          ttftMs: 14_900,
          ttftSamples: 14,
          outputTokensPerSecond: 90,
          usage: {
            input: 36_178,
            output: 5_041,
            totalTokens: 353_155,
            cost: { total: 0.0073 },
          },
        })),
        onTrace: vi.fn(() => () => {}),
      },
    };
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    render(<Workbench nodeId="node-1" />);

    const metrics = await screen.findByRole("button", { name: "节点累计统计" });
    expect(window.api.canvas.metrics).not.toHaveBeenCalled();
    fireEvent.click(metrics);
    expect(await screen.findByText("353.16K")).toBeTruthy();
    expect(screen.getByText("36.18K")).toBeTruthy();
    expect(screen.getByText("5.04K")).toBeTruthy();
    expect(screen.getByText("118.1s")).toBeTruthy();
    expect(screen.getByText("1.1s")).toBeTruthy();
  });


  const brokenTool = {
    spanId: "read-1", parentSpanId: "llm", kind: "tool", name: "read_file", startedAt: 1140, endedAt: 1200, status: "error",
    attributes: { arguments: { path: "draft.md", authorization: "[REDACTED]" }, result: [{ type: "text", text: "File missing" }] },
  };
  const oldRun = spanRecord([turnSpan(), brokenTool, llmSpan({ messages: [{ role: "user", text: "Review my draft" }], response: "I will look." })]);
  const latestRun = spanRecord([turnSpan(), llmSpan({
    messages: [{ role: "user", text: "Summarize the notes" }], response: { text: "Summary preview", truncated: true },
    systemPrompt: "Summarize clearly", usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedTokens: 80, reasoningTokens: 5 },
  })], { turnId: "turn-2", startedAt: 3000, endedAt: 4500 });

  function setupTrace() {
    let listener: (event: unknown) => void = () => {};
    (window as any).api = { canvas: {
      trace: vi.fn(async (nodeId: string) => ({ nodeId, revision: 1, records: nodeId === "node-1" ? [latestRun, oldRun] : [spanRecord([turnSpan(), llmSpan({ response: "Other node" })])] })),
      onTrace: vi.fn((next) => { listener = next; return () => {}; }),
    } };
    localStorage.setItem("loom:workbench:tabs", '["trace"]');
    return { ...render(<Workbench nodeId="node-1" />), emit: (event: unknown) => act(() => listener(event)) };
  }

  it("opens the newest run with readable model input, response, usage and full request context", async () => {
    setupTrace();
    const detail = await screen.findByRole("article", { name: "第 1 步" });
    expect(within(detail).getByRole("region", { name: "输入" }).textContent).toContain("Summarize the notes");
    expect(within(detail).getByRole("region", { name: "输出" }).textContent).toContain("Summary preview\n[TRUNCATED]");
    fireEvent.click(within(detail).getByRole("button", { name: "Token 用量" }));
    for (const value of [100, 20, 120, 80, 5]) expect(within(detail).getByText(String(value))).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "完整请求上下文" }));
    expect(screen.getByText("Summarize clearly")).toBeTruthy();
  });

  it("searches recent runs by tool name, orders children by time and jumps to a child failure in a successful run", async () => {
    setupTrace();
    fireEvent.click(await screen.findByRole("button", { name: "运行历史" }));
    const search = screen.getByRole("combobox", { name: "搜索运行记录" });
    expect(screen.getAllByRole("option").map(option => option.textContent?.split("1/1")[0])).toHaveLength(2);
    fireEvent.change(search, { target: { value: "no-match" } });
    expect(screen.getByRole("status").textContent).toBe("没有匹配的运行记录");
    fireEvent.change(search, { target: { value: "read_file" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(search, { key: "Enter" });
    const steps = within(screen.getByRole("navigation", { name: "执行步骤" }));
    expect(steps.getAllByRole("listitem").map(item => item.textContent)).toEqual([expect.stringContaining("01模型调用"), expect.stringContaining("02read_file")]);
    fireEvent.click(steps.getByRole("button", { name: "定位异常步骤" }));
    const detail = within(screen.getByRole("article", { name: "第 2 步" }));
    expect(detail.getByRole("region", { name: "输入" }).textContent).toContain("[REDACTED]");
    expect(detail.getByRole("region", { name: "输出" }).textContent).toContain("File missing");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await act(async () => fireEvent.click(detail.getByRole("button", { name: "复制输出" })));
    expect(writeText).toHaveBeenCalledWith("File missing");
    fireEvent.click(detail.getByRole("button", { name: "步骤原始数据" }));
    expect(detail.getByRole("region", { name: "步骤原始数据" }).textContent).toContain('"parentSpanId": "llm"');
  });

  it("surfaces a child failure in a completed run and returns to the latest run", async () => {
    const { emit } = setupTrace();
    await screen.findByRole("heading", { name: "Summarize the notes" });
    expect(screen.queryByText("1 个步骤失败")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    fireEvent.click(screen.getAllByRole("option").find(option => option.textContent?.includes("Review my draft"))!);
    expect(screen.getByRole("heading", { name: "Review my draft" })).toBeTruthy();
    expect(screen.getByText("1 个步骤失败")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "最新运行" }));
    expect(screen.getByRole("heading", { name: "Summarize the notes" })).toBeTruthy();
    emit({ type: "turn_start", operation: "send", turnId: "new", nodeId: "node-1", revision: 2, startedAt: 5000, span: turnSpan(5000) });
    expect(screen.getByRole("heading", { name: "Summarize the notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "最新运行" })).toBeTruthy();
  });

  it("filters by child failure, preserves selection and focus on live events, and resets on a node switch", async () => {
    const { emit, rerender } = setupTrace();
    fireEvent.click(await screen.findByRole("button", { name: "仅异常" }));
    expect(screen.getByRole("heading", { name: "Review my draft" })).toBeTruthy();
    const output = screen.getByRole("button", { name: "复制输出" });
    output.focus();
    emit({ type: "turn_start", operation: "send", turnId: "new", nodeId: "node-1", revision: 2, startedAt: 5000, span: turnSpan(5000) });
    expect(document.activeElement).toBe(output);
    expect(screen.getByRole("article", { name: "第 2 步" }).textContent).toContain("File missing");
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    rerender(<Workbench nodeId="node-2" />);
    expect(await screen.findByText("Other node")).toBeTruthy();
    expect(screen.getByRole("button", { name: "仅异常" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
