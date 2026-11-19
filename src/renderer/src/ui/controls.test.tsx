// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoomField, LoomSearchableSelect, LoomSelect, LoomSelectItem } from "./controls";

afterEach(cleanup);

describe("LoomField", () => {
  it("renders a labeled field with a hint", () => {
    render(
      <LoomField label="Name" hint="Optional">
        <input aria-label="Name" />
      </LoomField>,
    );

    expect(screen.getByText("Name")).toBeTruthy();
    expect(screen.getByText("Optional")).toBeTruthy();
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });
});

describe("LoomSelect", () => {
  it("selects an option through the shared primitive", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(
      <LoomSelect value="a" onValueChange={onValueChange} placeholder="Choose" ariaLabel="Choice">
        <LoomSelectItem value="a">Option A</LoomSelectItem>
        <LoomSelectItem value="b">Option B</LoomSelectItem>
      </LoomSelect>,
    );

    await user.click(screen.getByRole("combobox", { name: "Choice" }));
    await user.click(screen.getByRole("option", { name: "Option B" }));

    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("keeps the trigger disabled when requested", () => {
    render(
      <LoomSelect value="a" onValueChange={vi.fn()} placeholder="Choose" ariaLabel="Choice" disabled>
        <LoomSelectItem value="a">Option A</LoomSelectItem>
      </LoomSelect>,
    );

    expect(screen.getByRole("combobox", { name: "Choice" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("LoomSearchableSelect", () => {
  it("confirms an option from the visible results using the keyboard", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(
      <LoomSearchableSelect
        value="old"
        onValueChange={onValueChange}
        options={[{ value: "old", label: "Old option" }, { value: "new", label: "New option" }]}
        placeholder="Choose"
        searchPlaceholder="Search"
        emptyLabel="No results"
        ariaLabel="Choice"
      />,
    );

    const trigger = screen.getByRole("button", { name: "Choice" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const search = screen.getByRole("combobox", { name: "Search" });
    expect(search).toBe(document.activeElement);
    await user.type(search, "missing{Enter}");
    expect(screen.getByRole("status").textContent).toBe("No results");
    expect(search.hasAttribute("aria-activedescendant")).toBe(false);
    expect(onValueChange).not.toHaveBeenCalled();

    await user.clear(search);
    await user.type(search, "new");
    expect(search.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: "New option" }).id);
    await user.keyboard("{Enter}");
    expect(onValueChange.mock.calls).toEqual([["new"]]);
    expect(trigger).toBe(document.activeElement);
  });
});
