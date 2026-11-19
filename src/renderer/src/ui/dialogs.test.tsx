// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal, ModalPanel } from "./dialogs";

afterEach(cleanup);

describe("ModalPanel", () => {
  it("renders an accessible title, description, body, and footer", () => {
    render(
      <Modal open onOpenChange={vi.fn()} ariaLabel="Test dialog">
        <ModalPanel title="Panel title" description="Panel description" footer={<button type="button">Save</button>}>
          <p>Panel body</p>
        </ModalPanel>
      </Modal>,
    );

    expect(screen.getByRole("heading", { name: "Panel title" })).toBeTruthy();
    expect(screen.getByText("Panel description")).toBeTruthy();
    expect(screen.getByText("Panel body")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it.each(["close button", "Escape"])("reports closing exactly once via %s", async (method) => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      <Modal open onOpenChange={onOpenChange} ariaLabel="Test dialog">
        <ModalPanel title="Panel title" description="Panel description" showClose>Body</ModalPanel>
      </Modal>,
    );

    if (method === "Escape") await user.keyboard("{Escape}");
    else await user.click(screen.getByRole("button", { name: "关闭" }));

    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });
});
