import { expect, it, vi } from "vitest";
import type { ExternalAgentEvent, ExternalAgentSessionDto } from "../../common/externalAgents";
import { runExternalTurn } from "./queuedTurn";

it.each(["completed", "cancelled", "failed", "disconnect"] as const)(
  "waits through submission and approval until %s",
  async (reason) => {
    let emit!: (event: ExternalAgentEvent) => void;
    const off = vi.fn();
    const session = { id: "s", cwd: process.cwd(), status: "ready", model: "m" } as ExternalAgentSessionDto;
    const registry = {
      get: () => session,
      subscribe: (fn: typeof emit) => {
        emit = fn;
        return off;
      },
      prompt: vi.fn(async () => {}),
      setModel: vi.fn(),
      cancel: vi.fn(),
    };
    const done = vi.fn();
    const pending = runExternalTurn(
      registry,
      "s",
      { text: "A", model: "m", skillIds: [], mentions: [], selectionNotes: [], images: [] },
      new AbortController().signal,
    ).then(done);
    emit({ type: "session", session: { ...session, status: "waiting" } });
    emit({ type: "turn_end", sessionId: "other", reason: "completed" });
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    emit(
      reason === "disconnect"
        ? { type: "error", sessionId: "s", message: "lost", disconnected: true }
        : { type: "turn_end", sessionId: "s", reason },
    );
    await pending;
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: reason === "disconnect" ? "unknown" : reason }));
    expect(off).toHaveBeenCalledOnce();
  },
);
