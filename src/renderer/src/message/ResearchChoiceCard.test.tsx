// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { NodeMsg } from "../env";
import ChatView from "../canvas/ChatView";
import { ChatThreadNode } from "../canvas/ChatThreadNode";
import { ResearchChoiceCard } from "./ResearchChoiceCard";
import ResearchChoiceSurface from "./ResearchChoiceSurface";
import { choiceSerializer } from "../openui/choiceLibrary";

vi.mock("../titlebar/Titlebar", () => ({ useTitlebarActions: vi.fn() }));
vi.mock("@xyflow/react", async (load) => ({ ...await load<typeof import("@xyflow/react")>(), Handle: () => null }));
const card = { sourceId: "call-1", question: "Where next?", options: [{ id: "a", text: "A <script>" }, { id: "b", text: "B" }], interactive: true, fallbackText: "Where next?\n1. A <script>\n2. B" };
const messages: NodeMsg[] = [
  { role: "user", seq: 0, text: "Start" },
  { role: "tool", seq: 1, text: "offered", toolCall: { name: "offer_choices", id: "tool-1", state: "end", isError: false, startedAt: 0, updatedAt: 0 } },
  { role: "assistant", seq: 2, text: "", thinking: "private process", researchChoice: card },
];
afterEach(() => { cleanup(); vi.restoreAllMocks(); delete (window as any).api; });

it("submits only IDs through the real SDK on Enter, then replays the selected card in canvas without a send", async () => {
  const user = userEvent.setup();
  const selectResearchChoice = vi.fn(async () => ({ ok: true }));
  (window as any).api = { canvas: { selectResearchChoice, onEvent: () => () => {}, models: async () => [], budget: async () => ({}) } };
  const chat = render(<ChatView nodeId="node-1" initialMessages={messages} hasFrozenContext={false} onBranch={vi.fn()} onExpandCanvas={vi.fn()} noKey={false} goSettings={vi.fn()} />);
  expect(screen.getByText("private process").closest('[aria-hidden="true"]')).toBeTruthy();
  const first = await screen.findByRole("button", { name: "A <script>" });
  first.focus();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "B" }));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(selectResearchChoice).toHaveBeenCalledWith("node-1", "call-1", "b"));
  chat.unmount();
  const selected = messages.map(m => m.researchChoice ? { ...m, researchChoice: { ...card, selectedId: "b", interactive: false } } : m);
  render(<ChatThreadNode id="node-1" data={{ messages: selected, title: "Node" }} />);
  const button = await screen.findByRole("button", { pressed: true });
  expect(button.textContent).toContain("B");
  expect(button.matches(":disabled")).toBe(true);
  await user.click(button);
  expect(selectResearchChoice).toHaveBeenCalledTimes(1);
});

it.each(["unknown version", "broken surface"])("renders saved plain text only for %s", async reason => {
  if (reason === "broken surface") {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(choiceSerializer, "serializeResearchChoiceProgram").mockImplementation(() => { throw Error("bad surface"); });
  }
  render(<><input aria-label="Composer" /><ResearchChoiceCard card={reason === "unknown version" ? { ...card, question: "", options: [], interactive: false } : card} nodeId="one" /></>);
  if (reason === "broken surface") await waitFor(() => expect(choiceSerializer.serializeResearchChoiceProgram).toHaveBeenCalled());
  const group = within(screen.getByRole("group"));
  expect(group.getByText(card.fallbackText, { normalizer: value => value })).toBeTruthy();
  expect(group.queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByRole("textbox")).toBeTruthy();
});

it("degrades safely when OpenUI choice program contains an unknown component", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(choiceSerializer, "serializeResearchChoiceProgram").mockReturnValue('root = UnknownChoice("bad")');
  render(<><input aria-label="Composer" /><ResearchChoiceCard card={card} nodeId="one" /></>);
  await waitFor(() => expect(within(screen.getByRole("group")).getByText(card.fallbackText, { normalizer: value => value })).toBeTruthy());
  expect(within(screen.getByRole("group")).queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByRole("textbox")).toBeTruthy();
});

it("ignores non-whitelisted optionIds in ResearchChoiceSurface onAction", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  vi.spyOn(choiceSerializer, "serializeResearchChoiceProgram").mockReturnValue(
    'root = ChoiceSurface("Where next?", [opt0])\nopt0 = ChoiceOption("forged-id", "Forged", false, false, null, @select("forged-id"))',
  );
  render(<ResearchChoiceSurface card={card} onSelect={onSelect} />);
  const forged = await screen.findByRole("button", { name: "Forged" });
  await user.click(forged);
  expect(onSelect).not.toHaveBeenCalled();
});

it("distinguishes a clickable offer from pending and read-only offers", async () => {
  const user = userEvent.setup();
  let finish!: (result: { ok: boolean }) => void;
  const selectResearchChoice = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  (window as any).api = { canvas: { selectResearchChoice } };
  const view = render(<ResearchChoiceCard card={card} nodeId="one" />);
  const button = await screen.findByRole("button", { name: "B" });
  expect(screen.getByText(/选择一项继续|Choose a direction to continue/i)).toBeTruthy();
  await user.click(button);
  expect(selectResearchChoice).toHaveBeenCalledWith("one", card.sourceId, "b");
  expect((await screen.findByRole("button", { name: "B" })).matches(":disabled")).toBe(true);
  expect(screen.getByText(/正在提交|Submitting/i)).toBeTruthy();
  finish({ ok: true });
  view.rerender(<ResearchChoiceCard card={{ ...card, interactive: false }} nodeId="one" />);
  await screen.findByText(/历史记录 · 只读|History · Read-only/i);
  await user.click(screen.getByRole("button", { name: "B" }));
  expect(selectResearchChoice).toHaveBeenCalledTimes(1);
});

it("creates a branch from a row and opens an existing branch when read-only", async () => {
  const user = userEvent.setup();
  const createResearchBranch = vi.fn(async () => ({ ok: true, nodeId: "child-1", node: { id: "child-1" } }));
  const onOpenChild = vi.fn();
  (window as any).api = { canvas: { createResearchBranch } };
  const branchCard = { ...card, kind: "branches" as const };
  const view = render(<ResearchChoiceCard card={branchCard} nodeId="one" onOpenChild={onOpenChild} />);
  expect(screen.getByText(/选择一个方向创建分支|Choose a direction to branch/i)).toBeTruthy();
  await user.click((await screen.findByText("B")).closest("button")!);
  await waitFor(() => expect(createResearchBranch).toHaveBeenCalledWith("one", branchCard.sourceId, "b"));
  expect(onOpenChild).toHaveBeenCalledWith("child-1", expect.objectContaining({ id: "child-1" }));
  view.unmount();

  onOpenChild.mockClear();
  render(<ResearchChoiceCard card={{ ...branchCard, interactive: false, branches: { b: "child-2" } }} nodeId="one" onOpenChild={onOpenChild} />);
  await screen.findByText(/历史记录 · 已建分支可打开|History · Branches open/i);
  const open = (await screen.findByText("B")).closest("button")!;
  expect(open.matches(":disabled")).toBe(false);
  await user.click(open);
  expect(createResearchBranch).toHaveBeenCalledTimes(1);
  expect(onOpenChild).toHaveBeenCalledWith("child-2");
});
