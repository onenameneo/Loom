// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  it("hides canvas-only controls and still submits text", () => {
    const onSubmit = vi.fn();
    const { container } = render(<ExternalHarness onSubmit={onSubmit} />);

    expect(container.querySelector(".model-switcher-root")).toBeNull();
    expect(container.querySelector(".composer-file-mentions")).toBeNull();
    expect(container.querySelector(".composer-hint")).toBeNull();

    const input = screen.getByPlaceholderText("Ask");
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toBe("hello");
  });
});
