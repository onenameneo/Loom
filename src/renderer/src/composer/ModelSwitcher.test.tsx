// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelSwitcher } from "./ModelSwitcher";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("ModelSwitcher", () => {
  it("shows default option name or localized default label instead of no-models when options exist", () => {
    const { rerender } = render(
      <ModelSwitcher
        options={[
          { id: "claude-sonnet-4-5", name: "Sonnet" },
          { id: "claude-opus-5", name: "Opus" },
        ]}
        onSelect={vi.fn()}
        preferOptionName
      />,
    );
    expect(screen.getByRole("button", { name: "默认模型" })).toBeTruthy();

    rerender(
      <ModelSwitcher
        options={[
          { id: "claude-sonnet-4-5", name: "Sonnet", isDefault: true },
          { id: "claude-opus-5", name: "Opus" },
        ]}
        onSelect={vi.fn()}
        preferOptionName
      />,
    );
    expect(screen.getByRole("button", { name: "Sonnet" })).toBeTruthy();

    rerender(<ModelSwitcher options={[]} loading onSelect={vi.fn()} />);
    expect(screen.getByRole("button", { name: "加载模型中…" })).toBeTruthy();

    rerender(<ModelSwitcher options={[]} loading={false} onSelect={vi.fn()} />);
    expect(screen.getByRole("button", { name: "没有可用的模型" })).toBeTruthy();
  });

  it("injects a selected fallback row at the top when the current model is missing from options", () => {
    render(
      <ModelSwitcher
        model="claude-legacy-3"
        options={[
          { id: "claude-sonnet-4-5", name: "Sonnet" },
          { id: "claude-opus-5", name: "Opus" },
        ]}
        onSelect={vi.fn()}
        preferOptionName
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "claude-legacy-3" }));
    const items = screen.getAllByRole("menuitem");
    expect(items[0].textContent).toContain("claude-legacy-3");
    expect(items[0].getAttribute("data-selected")).toBe("true");
  });

  it("closes the menu on select and suppresses redundant onSelect when clicking the current item", () => {
    const onSelect = vi.fn();
    render(
      <ModelSwitcher
        model="claude-sonnet-4-5"
        options={[
          { id: "claude-sonnet-4-5", name: "Sonnet" },
          { id: "claude-opus-5", name: "Opus" },
        ]}
        onSelect={onSelect}
        preferOptionName
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sonnet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Sonnet/ }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Sonnet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Opus/ }));
    expect(onSelect).toHaveBeenCalledWith("claude-opus-5");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("enables keyword filtering when more than 8 models are present and triggers refresh", () => {
    const onRefresh = vi.fn();
    const options = Array.from({ length: 9 }, (_, index) => ({
      id: `model-${index + 1}`,
      name: index === 8 ? "Special Opus" : `Model ${index + 1}`,
    }));
    render(
      <ModelSwitcher
        options={options}
        onSelect={vi.fn()}
        onRefresh={onRefresh}
        footerHint="模型切换将在下一轮对话生效"
        preferOptionName
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "默认模型" }));
    const search = screen.getByPlaceholderText("搜索模型…");
    fireEvent.change(search, { target: { value: "special" } });
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    expect(screen.getByRole("menuitem", { name: /Special Opus/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "刷新模型列表" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("模型切换将在下一轮对话生效")).toBeTruthy();
  });
});
