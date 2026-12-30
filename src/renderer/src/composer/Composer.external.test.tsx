// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTERNAL_IMAGE_MIMES } from "../../../common/externalPrompt";
import { Composer } from "./Composer";

function ExternalHarness({ onSubmit = vi.fn() }: { onSubmit?: ReturnType<typeof vi.fn> }) {
  const [value, setValue] = useState("");
  return (
    <Composer
      mode="external"
      nodeId="external:test"
      value={value}
      onChange={setValue}
      busy={false}
      placeholder="Ask"
      canRegenerate={false}
      onSubmit={onSubmit}
      onStop={vi.fn()}
      onOpenPersona={vi.fn()}
      onClearNode={vi.fn()}
      onRegenerate={vi.fn()}
      onSetModel={vi.fn()}
      onCompact={vi.fn()}
    />
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete (window as any).api;
});

describe("Composer external mode", () => {
  it("shows the model switcher, hides canvas-only controls and still submits text", () => {
    const onSubmit = vi.fn();
    const { container } = render(<ExternalHarness onSubmit={onSubmit} />);

    expect(container.querySelector(".model-switcher-root")).toBeTruthy();
    expect(container.querySelector(".composer-file-mentions")).toBeNull();
    expect(container.querySelector(".composer-hint")).toBeNull();

    const input = screen.getByPlaceholderText("Ask");
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toBe("hello");
  });

  it("offers image attachment through the shared insert menu with only the external MIME types", () => {
    const { container } = render(<ExternalHarness />);

    fireEvent.click(screen.getByRole("button", { name: "插入" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /附加图片/ })).toBeTruthy();
    expect((container.querySelector('input[type="file"]') as HTMLInputElement).accept).toBe(EXTERNAL_IMAGE_MIMES.join(","));
  });

  it("hides model switcher and image attachment controls when disabled by capabilities", () => {
    const { container } = render(
      <Composer
        mode="external"
        nodeId="external:restricted"
        value=""
        onChange={vi.fn()}
        busy={false}
        placeholder="Ask"
        canRegenerate={false}
        showModelSwitcher={false}
        allowImages={false}
        onSubmit={vi.fn()}
        onStop={vi.fn()}
        onOpenPersona={vi.fn()}
        onClearNode={vi.fn()}
        onRegenerate={vi.fn()}
        onSetModel={vi.fn()}
        onCompact={vi.fn()}
      />,
    );

    expect(container.querySelector(".model-switcher-root")).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "插入" })).toBeNull();
  });
});

it("preserves a draft across queue edits and refuses unavailable steering", async () => {
  const change = vi.fn(async () => ({
    ok: true as const,
    input: { text: "queued", images: [], mentions: [], skillIds: [], selectionNotes: [] },
  }));
  (window as any).api = {
    queue: {
      change,
      subscribe: () => () => {},
      list: async () => [
        {
          target: "external:test",
          version: 4,
          items: [{ id: "B", preview: "queued", attachments: 0 }],
          active: { id: "A", attempt: "1" },
        },
      ],
    },
  };
  const { container } = render(<ExternalHarness />);
  const input = container.querySelector("textarea.ask") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "draft" } });
  const row = await screen.findByTitle("queued");
  fireEvent.keyDown(input, { key: "Enter", metaKey: true });
  expect(change).not.toHaveBeenCalled();
  expect(input.value).toBe("draft");
  fireEvent.click(row);
  await screen.findByDisplayValue("queued");
  fireEvent.keyDown(input, { key: "Escape" });
  await screen.findByDisplayValue("draft");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ op: "cancelEdit", id: "B" }));
});
