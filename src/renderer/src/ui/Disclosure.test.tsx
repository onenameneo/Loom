// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Disclosure } from "./Disclosure";

afterEach(cleanup);

describe("Disclosure", () => {
  it("keeps content mounted but hidden while closed", () => {
    const view = render(
      <Disclosure open={false} onOpenChange={vi.fn()} trigger={<button type="button">Toggle</button>} contentClassName="process-content">
        <div>Details</div>
      </Disclosure>,
    );

    const content = view.container.querySelector(".process-content")!;
    expect(screen.getByText("Details")).toBeTruthy();
    expect(content.getAttribute("aria-hidden")).toBe("true");
    expect(content.hasAttribute("inert")).toBe(true);
  });

  it("exposes content when opened", () => {
    const view = render(
      <Disclosure open onOpenChange={vi.fn()} trigger={<button type="button">Toggle</button>} contentClassName="process-content">
        <div>Details</div>
      </Disclosure>,
    );

    const content = view.container.querySelector(".process-content")!;
    expect(content.getAttribute("aria-hidden")).toBe("false");
    expect(content.hasAttribute("inert")).toBe(false);
  });
});
