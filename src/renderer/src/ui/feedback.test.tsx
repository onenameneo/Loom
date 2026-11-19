// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EmptyState } from "./EmptyState";
import { Notice } from "./Notice";

afterEach(cleanup);

describe("EmptyState", () => {
  it("renders title, body, and action", () => {
    render(<EmptyState title="Nothing here" body="Try again" action={<button type="button">Create</button>} />);

    expect(screen.getByText("Nothing here")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
  });
});

describe("Notice", () => {
  it("uses the requested tone and role", () => {
    const view = render(<Notice tone="ok" role="status">Saved</Notice>);

    const notice = screen.getByRole("status");
    expect(notice.className).toContain("ok-note");
    expect(view.container.querySelector(".warn-note")).toBeNull();
  });
});
