import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { it, expect, vi } from "vitest";
import { migrate } from "./store/migrations";
import { MessageQueue, type Outcome } from "./messageQueue";
import type { QueueAction, QueueTarget } from "../common/messageQueue";

const node: QueueTarget = "node:a";
const input = { text: "A", images: [], selectionNotes: [], mentions: [], skillIds: [] };
function setup() {
  const db = new Database(":memory:");
  migrate(db);
  const finish: Array<(o: Outcome) => void> = [];
  const run = vi.fn(() => new Promise<Outcome>((resolve) => finish.push(resolve)));
  const ports = { run, emit: vi.fn(), capture: () => input, steer: vi.fn(async () => true) };
  const q = new MessageQueue(db, ports);
  const act = (a: QueueAction, target: QueueTarget = node) => q.change({ ...a, target, version: q.read(target).version });
  const add = (id: string, target = node) => act({ op: "enqueue", id, input }, target);
  return { q, db, ports, act, finish, run, add };
}
it("runs independent targets, ignores duplicate requests and completion, and advances FIFO", async () => {
  const { add, finish, run, q } = setup();
  await add("A");
  await add("A");
  await add("B");
  await add("C");
  await add("A", "node:b");
  expect(run).toHaveBeenCalledTimes(2);
  finish[0]({ status: "completed" });
  finish[0]({ status: "completed" });
  await vi.waitFor(() => expect(q.read(node).active?.id).toBe("B"));
  expect(q.read(node).items.map((x) => x.id)).toEqual(["C"]);
  await add("A");
  expect(q.read(node).items).toHaveLength(1);
});
it("rejects invalid attachments, the 51st waiting message and stale edits", async () => {
  const { add, act, q } = setup();
  await act({ op: "pause" });
  expect(
    await act(
      { op: "enqueue", input: { ...input, images: [{ mimeType: "image/png", data: "invalid" }] }, id: "bad" },
      "external:x",
    ),
  ).toMatchObject({ ok: false });
  for (let i = 0; i < 50; i++) await add(String(i));
  expect(await add("50")).toEqual({ ok: false, reason: "full" });
  expect(await q.change({ target: node, op: "edit", id: "0", version: 0 })).toMatchObject({ ok: false });
  expect(q.read(node).items).toHaveLength(50);
});
it("holds the edited head and allows reorder, undo and promotion", async () => {
  const { q, act, add, finish } = setup();
  await add("A");
  await add("B");
  await add("C");
  await add("D");
  await act({ op: "remove", id: "B" });
  await act({ op: "undo" });
  await act({ op: "move", id: "C", index: 0 });
  await act({ op: "promote", id: "D" });
  await act({ op: "edit", id: "C" });
  finish[0]({ status: "completed" });
  await vi.waitFor(() => expect(q.read(node).active).toBeUndefined());
  expect(q.read(node).items.map((x) => x.id)).toEqual(["C", "B"]);
  await act({ op: "save", id: "C", input });
  expect(q.read(node).active?.id).toBe("C");
});
it("pauses on failure, retries with a fresh attempt and preserves pending messages on stop", async () => {
  const { q, act, add, finish } = setup();
  await add("A");
  await add("B");
  const old = q.read(node).active;
  finish[0]({ status: "failed", error: "why" });
  await vi.waitFor(() => expect(q.read(node).error).toBe("why"));
  await act({ op: "retry" });
  expect(q.read(node).active?.attempt).not.toBe(old?.attempt);
  q.stop(node);
  finish[1]({ status: "cancelled" });
  await vi.waitFor(() => expect(q.read(node).active).toBeUndefined());
  expect(q.read(node).paused).toBe("paused");
  await act({ op: "resume" });
  expect(q.read(node).active?.id).toBe("B");
});
it("restores uncertain attempts separately from untouched and completed work", async () => {
  const { q, db, ports, add, finish } = setup();
  await add("A");
  await add("B");
  await add("C");
  finish[0]({ status: "completed" });
  await vi.waitFor(() => expect(q.read(node).active?.id).toBe("B"));
  const restored = new MessageQueue(db, ports);
  expect(restored.read(node).paused).toBe("unknown");
  expect(restored.read(node).items.map((x) => x.id)).toEqual(["B", "C"]);
  expect(ports.run).toHaveBeenCalledTimes(2);
});
it("removes payloads with a deleted node and ignores late completion", async () => {
  const { q, db, add, finish } = setup();
  db.pragma("foreign_keys=OFF");
  db.exec("INSERT INTO nodes(id,project_id,session_id) VALUES('a','p','s')");
  db.pragma("foreign_keys=ON");
  await add("A");
  await add("B");
  db.exec("DELETE FROM nodes WHERE id='a'");
  finish[0]({ status: "completed" });
  await new Promise((r) => setTimeout(r, 5));
  expect(q.list()).toEqual([]);
  expect(db.prepare("SELECT * FROM queue_entries").all()).toEqual([]);
});
it("reopens a paused on-disk queue after migration without losing submissions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-queue-"));
  try {
    const file = join(dir, "db");
    let db = new Database(file);
    migrate(db);
    const { ports } = setup();
    const q = new MessageQueue(db, ports);
    await q.change({ op: "pause", target: node, version: 0 });
    await q.change({ op: "enqueue", target: node, version: 1, id: "x", input });
    db.close();
    db = new Database(file);
    migrate(db);
    const restored = new MessageQueue(db, ports);
    expect(restored.read(node).paused).toBe("recovered");
    expect(
      await restored.change({ op: "detail", id: "x", target: node, version: restored.read(node).version }),
    ).toMatchObject({ input });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("queues behind transcript regeneration until its actual terminal result", async () => {
  const { q, add, run } = setup();
  let release!: (r: { ok: boolean }) => void;
  q.observe(
    node,
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await add("B");
  expect(run).not.toHaveBeenCalled();
  release({ ok: true });
  await vi.waitFor(() => expect(q.read(node).active?.id).toBe("B"));
});
it("retains rejected and uncertain promotions and never automatically replays them", async () => {
  const { q, ports, add, act } = setup();
  await add("A");
  await add("B");
  ports.steer.mockResolvedValueOnce(false);
  await act({ op: "promote", id: "B" });
  expect(q.read(node).items[0].id).toBe("B");
  ports.steer.mockRejectedValueOnce(new Error("disconnected"));
  await act({ op: "promote", id: "B" });
  expect(q.read(node).paused).toBe("unknown");
  expect(q.read(node).items[0].id).toBe("B");
});
it("requires separate decisions for an interrupted turn and its unconfirmed steer", async () => {
  const { q, ports, db, add, act } = setup();
  await add("A");
  await add("B");
  await add("C");
  ports.steer.mockImplementationOnce(() => new Promise<boolean>(() => {}));
  void act({ op: "promote", id: "C" });
  const restored = new MessageQueue(db, ports);
  await restored.change({ target: node, op: "skip", version: restored.read(node).version });
  expect(restored.read(node)).toMatchObject({ paused: "unknown", items: [{ id: "C" }, { id: "B" }] });
  expect(ports.run).toHaveBeenCalledTimes(1);
});
it("does not remove a message on malformed IPC", async () => {
  const { q, act, add } = setup();
  await add("A");
  await add("B");
  expect(await act({ op: "remove" } as QueueAction)).toMatchObject({ ok: false });
  expect(q.read(node).items).toHaveLength(1);
});
