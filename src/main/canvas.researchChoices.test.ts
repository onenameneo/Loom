import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { registerCanvas } from "./canvas";
import type { Store } from "./store/store";

const { handle, select, create } = vi.hoisted(() => ({
  handle: vi.fn(),
  select: vi.fn(() => ({ ok: true })),
  create: vi.fn(() => ({ ok: true, nodeId: "child" })),
}));
vi.mock("electron", () => ({ ipcMain: { handle } }));
vi.mock("./agent/app/session", () => ({ createCanvasRuntime: () => ({
  onTrace: vi.fn(), onLiveTurn: vi.fn(), onApproval: vi.fn(), selectResearchChoice: select, createResearchBranch: create,
}) }));

it("only forwards choice IDs from the active window's main frame", async () => {
  const homeDir = mkdtempSync(join(tmpdir(), "loom-choice-ipc-"));
  const sender = { mainFrame: {} };
  try {
    const canvas = registerCanvas({ homeDir, getWin: () => ({ webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow), store: {} as Store });
    const invoke = handle.mock.calls.find(([name]) => name === "node:select-research-choice")![1];
    const invokeBranch = handle.mock.calls.find(([name]) => name === "node:create-research-branch")![1];
    const event = { sender, senderFrame: sender.mainFrame };
    const input = { nodeId: "node", sourceId: "message", optionId: "option-1" };
    expect(() => invoke({ ...event, sender: {} }, input)).toThrow(/unauthorized/);
    expect(invoke({ ...event, senderFrame: {} }, input)).toMatchObject({ ok: false });
    for (const invalid of [null, { ...input, optionId: 1 }, { ...input, sourceId: "" }, { ...input, nodeId: "n".repeat(257) }]) {
      expect(invoke(event, invalid)).toMatchObject({ ok: false });
      expect(invokeBranch(event, invalid)).toMatchObject({ ok: false });
    }
    expect(select).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(invoke(event, { ...input, text: "untrusted override" })).toEqual({ ok: true });
    expect(select.mock.calls).toEqual([["node", "message", "option-1"]]);
    expect(invokeBranch(event, { ...input, text: "untrusted override" })).toMatchObject({ ok: true, nodeId: "child" });
    expect(create.mock.calls).toEqual([["node", "message", "option-1"]]);
    await canvas.closeMcp();
  } finally { rmSync(homeDir, { force: true, recursive: true }); }
});
