import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { describe, expect, it, vi } from "vitest";
import type { ChildProcessWithoutNullStreams } from "child_process";
import { createCodexRpc } from "./codexRpc";

class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = 1234;
}

function lines(stream: PassThrough): string[] {
  return stream.read()?.toString().split("\n").filter(Boolean) ?? [];
}

describe("createCodexRpc", () => {
  it("sends requests and resolves responses by id", async () => {
    const child = new FakeChild();
    const rpc = createCodexRpc(child as unknown as ChildProcessWithoutNullStreams, {
      onNotification: () => {},
      onRequest: async () => ({}),
      onExit: () => {},
    });

    const pending = rpc.request("thread/start", { cwd: "/tmp" });
    const sent = JSON.parse(lines(child.stdin)[0]);
    expect(sent).toMatchObject({ id: 1, method: "thread/start", params: { cwd: "/tmp" } });

    child.stdout.write(`${JSON.stringify({ id: 1, result: { thread: { id: "t1" } } })}\n`);
    await expect(pending).resolves.toEqual({ thread: { id: "t1" } });
  });

  it("routes server requests and notifications", async () => {
    const child = new FakeChild();
    const notifications: string[] = [];
    const requests: string[] = [];
    const rpc = createCodexRpc(child as unknown as ChildProcessWithoutNullStreams, {
      onNotification: (method) => notifications.push(method),
      onRequest: async (method) => {
        requests.push(method);
        return { decision: "accept" };
      },
      onExit: () => {},
    });

    child.stdout.write(
      `${JSON.stringify({
        id: "srv-1",
        method: "item/commandExecution/requestApproval",
        params: { itemId: "i1" },
      })}\n`,
    );
    child.stdout.write(
      `${JSON.stringify({ method: "item/agentMessage/delta", params: { delta: "hi" } })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(requests).toEqual(["item/commandExecution/requestApproval"]);
    expect(notifications).toEqual(["item/agentMessage/delta"]);
    const response = JSON.parse(lines(child.stdin)[0]);
    expect(response).toEqual({ id: "srv-1", result: { decision: "accept" } });
    rpc.close();
  });

  it("fails fast when stdin cannot accept a request", async () => {
    const child = new FakeChild();
    let exited = "";
    const rpc = createCodexRpc(child as unknown as ChildProcessWithoutNullStreams, {
      onNotification: () => {},
      onRequest: async () => ({}),
      onExit: (message) => { exited = message; },
    });
    child.stdin.destroy();
    await expect(rpc.request("turn/start", {})).rejects.toThrow(/destroyed/);
    expect(exited).toMatch(/destroyed/);
    rpc.close();
  });

  it("times out an unanswered request without replaying it", async () => {
    vi.useFakeTimers();
    try {
      const child = new FakeChild();
      const onExit = vi.fn();
      const rpc = createCodexRpc(child as unknown as ChildProcessWithoutNullStreams, {
        onNotification: () => {}, onRequest: async () => ({}), onExit,
      });
      const rejected = expect(rpc.request("turn/start")).rejects.toThrow(/timed out waiting for turn\/start/);
      vi.advanceTimersByTime(30_000);
      await rejected;
      expect(lines(child.stdin)).toHaveLength(1);
      rpc.close();
      expect(onExit).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("rejects pending requests when the process exits", async () => {
    const child = new FakeChild();
    let exitMessage = "";
    const rpc = createCodexRpc(child as unknown as ChildProcessWithoutNullStreams, {
      onNotification: () => {},
      onRequest: async () => ({}),
      onExit: (message) => {
        exitMessage = message;
      },
    });

    const pending = rpc.request("thread/start", {});
    child.emit("exit", 1, null);

    await expect(pending).rejects.toThrow(/exited/);
    expect(exitMessage).toContain("exited");
  });
});
