// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAgentEvent, ExternalAgentSessionDto } from "../../../common/externalAgents";
import { EXTERNAL_MAX_IMAGE_BYTES } from "../../../common/externalPrompt";
import { ExternalAgentPanel, type ExternalAgentPanelProps } from "./ExternalAgentPanel";

const source = Array(14).fill("完整原文，包含足够多的行。").join("\n");
const placeholder = "随心输入…（Enter 发送，Shift+Enter 换行）";

function session(id: string): ExternalAgentSessionDto {
  return {
    id, tool: "claude", nativeSessionId: id, cwd: "/tmp", source: "loom", projectCwd: "/tmp", status: "ready",
    createdAt: 1, updatedAt: 1,
    capabilities: { resume: true, fork: true, steer: true, subagents: true, usage: true, plan: true, modelSwitch: "live", images: true },
  };
}

type Prompt = ExternalAgentPanelProps["onPrompt"];

function Harness({ onPrompt = vi.fn(async () => ({ ok: true })), events = {} }: {
  onPrompt?: Prompt;
  events?: Record<string, ExternalAgentEvent[]>;
}) {
  const [activeId, setActiveId] = useState("a");
  const props: ExternalAgentPanelProps = {
    sessions: [session("a"), session("b")],
    events,
    activeId,
    onPickDir: vi.fn(async () => undefined),
    onStart: vi.fn(async () => ({ ok: true })),
    onStop: vi.fn(async () => {}),
    onCancel: vi.fn(async () => {}),
    onPrompt,
    onPermission: vi.fn(async () => {}),
    onAnswer: vi.fn(async () => {}),
  };
  return <>
    <ExternalAgentPanel {...props} />
    <button type="button" onClick={() => setActiveId((id) => id === "a" ? "b" : "a")}>切换会话</button>
  </>;
}

const input = () => screen.getByPlaceholderText(placeholder) as HTMLTextAreaElement;
const switchSession = () => fireEvent.click(screen.getByRole("button", { name: "切换会话" }));
const paste = () => fireEvent.paste(input(), { clipboardData: { items: [], getData: () => source } });
const chips = () => screen.queryAllByRole("button", { name: "移除图片" });
const imageSrc = (container: HTMLElement) => container.querySelector(".composer-image img")?.getAttribute("src");

function imageFile(name = "a.png", size = 16, type = "image/png") {
  return new File([new Uint8Array(size)], name, { type });
}

function selectImages(container: HTMLElement, files: File[]) {
  const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(fileInput, "files", { configurable: true, value: files });
  fireEvent.change(fileInput);
}

function pasteImage(file: File) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { items: [{ kind: "file", type: file.type, getAsFile: () => file }], getData: () => "" },
  });
  fireEvent(input(), event);
}

afterEach(() => { cleanup(); localStorage.clear(); delete (window as any).api; });

it("shows the active session’s plan and last reported context beside the composer", () => {
  render(<Harness events={{ a: [
    { type: "plan", sessionId: "a", planId: "p", steps: [{ id: "1", content: "Inspect project", status: "completed" }] },
    { type: "context_usage", sessionId: "a", usage: { usedTokens: 6000, windowTokens: 100000 } },
  ] }} />);

  expect(screen.getByRole("region", { name: "执行计划" }).textContent).toContain("1 / 1");
  expect(screen.getByRole("listitem").textContent).toBe("Inspect project");
  fireEvent.click(screen.getByRole("button", { name: /6%.*最近报告的上下文用量/ }));
  expect(screen.getByRole("dialog").textContent).toContain("100,000");
  switchSession();
  expect(screen.queryByRole("region", { name: "执行计划" })).toBeNull();
  expect(screen.queryByRole("button", { name: /最近报告的上下文用量/ })).toBeNull();
  const unavailable = screen.getByRole("button", { name: /上下文不可用/ });
  expect(unavailable.textContent).toBe("—");
  fireEvent.click(unavailable);
  expect(screen.getByRole("dialog").textContent).toContain("这次会话还没有上报上下文用量");
});

describe("ExternalAgentPanel model selection", () => {
  it("does not show a Claude model discovery error after switching to Codex", async () => {
    const onListModels = vi.fn<NonNullable<ExternalAgentPanelProps["onListModels"]>>(async (tool) =>
      tool === "claude"
        ? { ok: false, message: "Claude native process could not be started" }
        : { ok: true, models: [{ id: "codex-model", name: "Codex model" }] },
    );
    render(
      <ExternalAgentPanel
        sessions={[]}
        events={{}}
        activeId={null}
        onPickDir={vi.fn(async () => undefined)}
        onStart={vi.fn(async () => ({ ok: true }))}
        onStop={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
        onPrompt={vi.fn(async () => ({ ok: true }))}
        onPermission={vi.fn(async () => {})}
        onAnswer={vi.fn(async () => {})}
        onListModels={onListModels}
      />,
    );

    expect((await screen.findByRole("alert")).textContent).toContain("Claude native process");
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    expect(screen.queryByText("Claude native process could not be started")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "默认模型" }));
    expect(await screen.findByRole("menuitem", { name: /Codex model/ })).toBeTruthy();
  });

  it("chooses a native model before starting a session", async () => {
    const onListModels = vi.fn(async () => ({
      ok: true,
      models: [
        { id: "claude-sonnet-4-5", name: "Sonnet" },
        { id: "claude-opus-5", name: "Opus" },
      ],
    }));
    const onStart = vi.fn(async () => ({ ok: true }));
    const props = {
      sessions: [], events: {}, activeId: null,
      onPickDir: vi.fn(async () => "/tmp/project"),
      onStart, onStop: vi.fn(async () => {}), onCancel: vi.fn(async () => {}),
      onPrompt: vi.fn(async () => ({ ok: true })),
      onPermission: vi.fn(async () => {}), onAnswer: vi.fn(async () => {}),
      onListModels,
    } as ExternalAgentPanelProps;
    render(<ExternalAgentPanel {...props} />);

    await waitFor(() => expect(onListModels).toHaveBeenCalledWith("claude", undefined));
    fireEvent.click(screen.getByRole("button", { name: /目录/ }));
    await waitFor(() => expect(onListModels).toHaveBeenCalledWith("claude", "/tmp/project"));
    fireEvent.click(screen.getByRole("button", { name: "默认模型" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Sonnet/ }));
    fireEvent.click(screen.getByRole("button", { name: /启动/ }));
    expect(onStart).toHaveBeenCalledWith("claude", "/tmp/project", "claude-sonnet-4-5");
  });

  it("refreshes models on demand and keeps cached models when refresh degrades to stale", async () => {
    const onListModels = vi.fn(async (_tool, _cwd, options?: { forceRefresh?: boolean }) => {
      if (options?.forceRefresh) {
        return {
          ok: true,
          models: [{ id: "claude-sonnet-4-5", name: "Sonnet" }],
          snapshot: {
            tool: "claude" as const,
            scopeKey: "claude::",
            status: "stale" as const,
            models: [{ id: "claude-sonnet-4-5", name: "Sonnet" }],
            fetchedAt: 1,
            error: "network error",
          },
        };
      }
      return {
        ok: true,
        models: [{ id: "claude-sonnet-4-5", name: "Sonnet" }],
        snapshot: {
          tool: "claude" as const,
          scopeKey: "claude::",
          status: "ready" as const,
          models: [{ id: "claude-sonnet-4-5", name: "Sonnet" }],
          fetchedAt: 1,
        },
      };
    });
    render(
      <ExternalAgentPanel
        sessions={[]}
        events={{}}
        activeId={null}
        onPickDir={vi.fn(async () => undefined)}
        onStart={vi.fn(async () => ({ ok: true }))}
        onStop={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
        onPrompt={vi.fn(async () => ({ ok: true }))}
        onPermission={vi.fn(async () => {})}
        onAnswer={vi.fn(async () => {})}
        onListModels={onListModels}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "默认模型" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "默认模型" }));
    fireEvent.click(screen.getByRole("button", { name: "刷新模型列表" }));

    await waitFor(() => expect(onListModels).toHaveBeenCalledWith("claude", undefined, { forceRefresh: true }));
    expect(screen.getByRole("menuitem", { name: /Sonnet/ })).toBeTruthy();
    expect(screen.getByText("模型列表刷新失败，当前显示缓存列表")).toBeTruthy();
  });
});

describe("ExternalAgentPanel active model", () => {
  it("switches the active session model from the composer", async () => {
    const onSetModel = vi.fn(async () => ({ ok: true }));
    const onListModels = vi.fn(async () => ({
      ok: true,
      models: [
        { id: "claude-sonnet-4-5", name: "Sonnet" },
        { id: "claude-opus-5", name: "Opus" },
      ],
    }));
    const props = {
      sessions: [{ ...session("a"), model: "claude-sonnet-4-5" }],
      events: {}, activeId: "a",
      onPickDir: vi.fn(async () => undefined),
      onStart: vi.fn(async () => ({ ok: true })),
      onStop: vi.fn(async () => {}), onCancel: vi.fn(async () => {}),
      onPrompt: vi.fn(async () => ({ ok: true })),
      onPermission: vi.fn(async () => {}), onAnswer: vi.fn(async () => {}),
      onListModels, onSetModel,
    } as ExternalAgentPanelProps;
    render(<ExternalAgentPanel {...props} />);

    await waitFor(() => expect(onListModels).toHaveBeenCalledWith("claude", "/tmp"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sonnet" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Sonnet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Opus/ }));
    expect(onSetModel).toHaveBeenCalledWith("a", "claude-opus-5");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows optimistic pending model and rolls back on failure", async () => {
    let settle!: (result: { ok: boolean; message?: string }) => void;
    const onSetModel = vi.fn(() => new Promise<{ ok: boolean; message?: string }>((resolve) => { settle = resolve; }));
    const onListModels = vi.fn(async () => ({
      ok: true,
      models: [
        { id: "claude-sonnet-4-5", name: "Sonnet" },
        { id: "claude-opus-5", name: "Opus" },
      ],
    }));
    render(
      <ExternalAgentPanel
        sessions={[{ ...session("a"), model: "claude-sonnet-4-5" }]}
        events={{}}
        activeId="a"
        onPickDir={vi.fn(async () => undefined)}
        onStart={vi.fn(async () => ({ ok: true }))}
        onStop={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
        onPrompt={vi.fn(async () => ({ ok: true }))}
        onPermission={vi.fn(async () => {})}
        onAnswer={vi.fn(async () => {})}
        onListModels={onListModels}
        onSetModel={onSetModel}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Sonnet" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Sonnet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Opus/ }));

    const pendingBtn = screen.getByRole("button", { name: "Opus" }) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);

    await act(async () => {
      settle({ ok: false, message: "CLI rejected model" });
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "Sonnet" })).toBeTruthy());
    expect(screen.getByText("CLI rejected model")).toBeTruthy();
  });

  it("drives model switcher, image controls, and next_turn hint from capabilities", async () => {
    const noneSession: ExternalAgentSessionDto = {
      ...session("none"),
      capabilities: { ...session("none").capabilities, modelSwitch: "none", images: false },
    };
    const nextTurnSession: ExternalAgentSessionDto = {
      ...session("codex-1"),
      tool: "codex",
      model: "gpt-5.4",
      capabilities: { ...session("codex-1").capabilities, modelSwitch: "next_turn", images: true },
    };
    const onSetModel = vi.fn(async () => ({ ok: true }));
    const onListModels = vi.fn(async () => ({
      ok: true,
      models: [
        { id: "gpt-5.4", name: "GPT-5.4" },
        { id: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
      ],
    }));

    const { container, rerender } = render(
      <ExternalAgentPanel
        sessions={[noneSession, nextTurnSession]}
        events={{}}
        activeId="none"
        onPickDir={vi.fn(async () => undefined)}
        onStart={vi.fn(async () => ({ ok: true }))}
        onStop={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
        onPrompt={vi.fn(async () => ({ ok: true }))}
        onPermission={vi.fn(async () => {})}
        onAnswer={vi.fn(async () => {})}
        onListModels={onListModels}
        onSetModel={onSetModel}
      />,
    );

    expect(container.querySelector(".model-switcher-root")).toBeNull();
    expect(screen.queryByRole("button", { name: "插入" })).toBeNull();

    rerender(
      <ExternalAgentPanel
        sessions={[noneSession, nextTurnSession]}
        events={{}}
        activeId="codex-1"
        onPickDir={vi.fn(async () => undefined)}
        onStart={vi.fn(async () => ({ ok: true }))}
        onStop={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
        onPrompt={vi.fn(async () => ({ ok: true }))}
        onPermission={vi.fn(async () => {})}
        onAnswer={vi.fn(async () => {})}
        onListModels={onListModels}
        onSetModel={onSetModel}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "GPT-5.4" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "GPT-5.4" }));
    expect(screen.getByText("模型切换将在下一轮对话生效")).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /GPT-5\.4 Mini/ }));
    await waitFor(() => expect(onSetModel).toHaveBeenCalledWith("codex-1", "gpt-5.4-mini"));
    expect(screen.getByText("模型切换将在下一轮对话生效")).toBeTruthy();
  });
});

describe("ExternalAgentPanel drafts", () => {
  it("keeps plain text drafts separate for each session", () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: "A 草稿" } });
    switchSession();
    expect(input().value).toBe("");
    fireEvent.change(input(), { target: { value: "B 草稿" } });
    switchSession();
    expect(input().value).toBe("A 草稿");
    switchSession();
    expect(input().value).toBe("B 草稿");
  });

  it("keeps pasted cards separate for each session", () => {
    render(<Harness />);
    paste();
    fireEvent.change(input(), { target: { value: "A 指令" } });
    expect(screen.getByRole("button", { name: /文本片段 1.*字符/ })).toBeTruthy();
    switchSession();
    expect(screen.queryByRole("button", { name: /文本片段 1.*字符/ })).toBeNull();
    expect(input().value).toBe("");
    switchSession();
    expect(screen.getByRole("button", { name: /文本片段 1.*字符/ })).toBeTruthy();
    expect(input().value).toBe("A 指令");
  });

  it("does not restore a failed submission onto another session or a newer edit", async () => {
    let fail!: (result: { ok: boolean }) => void;
    const onPrompt: Prompt = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { fail = resolve; }));
    render(<Harness onPrompt={onPrompt} />);

    fireEvent.change(input(), { target: { value: "A 提交" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    switchSession();
    fireEvent.change(input(), { target: { value: "B 较新草稿" } });
    await act(async () => { fail({ ok: false }); });
    expect(input().value).toBe("B 较新草稿");
    switchSession();
    expect(input().value).toBe("A 提交");

    fireEvent.change(input(), { target: { value: "新提交" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.change(input(), { target: { value: "A 较新编辑" } });
    await act(async () => { fail({ ok: false }); });
    expect(input().value).toBe("A 较新编辑");
  });

  it("isolates pasted/selected images per session and sends image-only prompts with three arguments", async () => {
    const onPrompt = vi.fn(async (_id: string, _text: string, _images?: unknown) => ({ ok: true }));
    const { container } = render(<Harness onPrompt={onPrompt} />);
    selectImages(container, [imageFile()]);
    await waitFor(() => expect(chips()).toHaveLength(1));

    pasteImage(imageFile("pasted.png", 24));
    await waitFor(() => expect(chips()).toHaveLength(2));
    fireEvent.click(chips()[0]);
    expect(chips()).toHaveLength(1);

    switchSession();
    expect(chips()).toHaveLength(0);
    selectImages(container, [imageFile("b.png")]);
    await waitFor(() => expect(chips()).toHaveLength(1));
    switchSession();
    await waitFor(() => expect(chips()).toHaveLength(1));

    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(onPrompt).toHaveBeenCalledWith("a", "", [expect.objectContaining({ mimeType: "image/png" })]));
    expect(onPrompt.mock.calls[0]).toHaveLength(3);

    fireEvent.change(input(), { target: { value: "hello" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    const textCall = onPrompt.mock.calls.find((call) => call[1] === "hello");
    expect(textCall).toHaveLength(2);
  });

  it("rejects invalid and oversized images before reading them", async () => {
    const { container } = render(<Harness />);
    pasteImage(imageFile("bad.bmp", 16, "image/bmp"));
    await waitFor(() => expect(screen.getByText(/图片仅支持 PNG\/JPEG\/GIF\/WebP/)).toBeTruthy());
    expect(chips()).toHaveLength(0);

    const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
    try {
      selectImages(container, Array.from({ length: 5 }, (_, index) => imageFile(`many-${index}.png`)));
      expect(read).not.toHaveBeenCalled();
      const oversized = imageFile("big.png");
      Object.defineProperty(oversized, "size", { value: EXTERNAL_MAX_IMAGE_BYTES + 1 });
      selectImages(container, [oversized]);
      expect(read).not.toHaveBeenCalled();
      expect(chips()).toHaveLength(0);
    } finally {
      read.mockRestore();
    }
  });

  it("keeps async reads and failed submissions off another session and newer images", async () => {
    let resolve!: (result: { ok: boolean }) => void;
    const onPrompt = vi.fn(() => new Promise<{ ok: boolean }>((done) => { resolve = done; }));
    const { container } = render(<Harness onPrompt={onPrompt} />);
    selectImages(container, [imageFile()]);
    switchSession();
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    switchSession();
    await waitFor(() => expect(chips()).toHaveLength(1));
    switchSession();
    expect(chips()).toHaveLength(0);
    switchSession();

    fireEvent.keyDown(input(), { key: "Enter" });
    switchSession();
    selectImages(container, [imageFile("b.png", 24)]);
    await waitFor(() => expect(chips()).toHaveLength(1));
    await act(async () => { resolve({ ok: false }); });
    expect(chips()).toHaveLength(1);
    switchSession();
    await waitFor(() => expect(chips()).toHaveLength(1));

    const restoredSrc = imageSrc(container);
    fireEvent.keyDown(input(), { key: "Enter" });
    selectImages(container, [imageFile("new.png", 32)]);
    await waitFor(() => expect(chips()).toHaveLength(1));
    const newerSrc = imageSrc(container);
    expect(newerSrc).not.toBe(restoredSrc);
    await act(async () => { resolve({ ok: false }); });
    expect(imageSrc(container)).toBe(newerSrc);
  });

  it("clears only the submitted session text on success, not a newer edit", async () => {
    let resolve!: (result: { ok: boolean }) => void;
    const onPrompt = vi.fn(() => new Promise<{ ok: boolean }>((done) => { resolve = done; }));
    render(<Harness onPrompt={onPrompt} />);

    fireEvent.change(input(), { target: { value: "A 文本" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    switchSession();
    fireEvent.change(input(), { target: { value: "B 草稿" } });
    await act(async () => { resolve({ ok: true }); });
    expect(input().value).toBe("B 草稿");
    switchSession();
    expect(input().value).toBe("");

    fireEvent.change(input(), { target: { value: "first" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.change(input(), { target: { value: "newer" } });
    await act(async () => { resolve({ ok: true }); });
    expect(input().value).toBe("newer");
  });

  it("shows a localized image count summary on image-only user messages", () => {
    const events = {
      a: [{ type: "user_message", sessionId: "a", text: "", imageCount: 2 }] as unknown as ExternalAgentEvent[],
    };
    render(<Harness events={events} />);
    expect(screen.getByText("2 张图片")).toBeTruthy();
  });
});
