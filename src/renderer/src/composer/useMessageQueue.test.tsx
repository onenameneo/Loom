// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { QueueView } from "../../../common/messageQueue";
import { useMessageQueue } from "./useMessageQueue";

it("shares snapshots across hosts, ignores stale hydration, and reconnects after unmount", async () => {
  const off = vi.fn();
  let emit!: (q: QueueView) => void;
  const view: QueueView = { target: "node:x", items: [], version: 1 };
  const list = vi.fn(async () => [view]);
  (window as any).api = {
    queue: {
      list,
      subscribe: (fn: typeof emit) => {
        emit = fn;
        return off;
      },
    },
  };
  try {
    const a = renderHook(() => useMessageQueue("node:x"));
    const b = renderHook(() => useMessageQueue("node:x"));
    await act(async () => emit({ ...view, version: 8, paused: "paused" }));
    expect(a.result.current?.version).toBe(8);
    expect(b.result.current).toEqual(a.result.current);
    a.unmount();
    expect(off).not.toHaveBeenCalled();
    b.unmount();
    expect(off).toHaveBeenCalledOnce();
    const c = renderHook(() => useMessageQueue("node:x"));
    await act(async () => {});
    expect(c.result.current).toEqual(view);
    expect(list).toHaveBeenCalledTimes(2);
    c.unmount();
  } finally {
    delete (window as any).api;
  }
});
