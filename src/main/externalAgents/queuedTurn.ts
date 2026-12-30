import { existsSync } from "node:fs";
import type { Job, Outcome } from "../messageQueue";
import type { ExternalAgentRegistry } from "./registry";
import { parsePromptImages } from "./promptImages";

// Driver.prompt acknowledges submission. Only a terminal driver event closes
// the turn. Subscribe before prompting to handle synchronous test/driver replies.
export async function runExternalTurn(
  registry: Pick<ExternalAgentRegistry, "get" | "subscribe" | "setModel" | "prompt" | "cancel">,
  id: string,
  job: Job,
  signal: AbortSignal,
): Promise<Outcome> {
  const session = registry.get(id);
  const images = parsePromptImages(job.images);
  if (
    !session ||
    !existsSync(session.cwd) ||
    !images ||
    (images.length && !session.capabilities.images) ||
    ["thinking", "waiting", "starting"].includes(session.status)
  )
    return { status: "failed", error: "unavailable" };
  if (job.model && job.model !== session.model) {
    await registry.setModel(id, job.model);
    if (registry.get(id)?.model !== job.model) return { status: "failed", error: "model" };
  }
  if (signal.aborted) return { status: "cancelled" };
  let finish!: (out: Outcome) => void;
  const terminal = new Promise<Outcome>((resolve) => {
    finish = resolve;
  });
  const off = registry.subscribe((event) => {
    if (event.type === "session") {
      if (event.session.id === id && event.session.status === "stopped")
        finish({ status: signal.aborted ? "cancelled" : "unknown" });
      return;
    }
    if (!("sessionId" in event) || event.sessionId !== id) return;
    if (event.type === "turn_end") finish({ status: event.reason, error: event.message });
    if (event.type === "error") finish({ status: event.disconnected ? "unknown" : "failed", error: event.message });
  });
  const cancel = () => {
    void registry.cancel(id).catch(() => finish({ status: "unknown" }));
  };
  signal.addEventListener("abort", cancel);
  try {
    await registry.prompt(id, job.text, images);
    return await terminal;
  } finally {
    signal.removeEventListener("abort", cancel);
    off();
  }
}
