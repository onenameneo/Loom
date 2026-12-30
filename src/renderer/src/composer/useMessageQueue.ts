import { useSyncExternalStore } from "react";
import type { QueueApi, QueueTarget, QueueView } from "../../../common/messageQueue";

type Views = Partial<Record<QueueTarget, QueueView>>;
let views: Views = {};
const listeners = new Set<() => void>();
let disconnect: (() => void) | undefined;

function connect(api: QueueApi) {
  let disposed = false;
  function receive(view: QueueView) {
    if (disposed || (views[view.target]?.version ?? -1) >= view.version) return;
    // Each event carries the complete list of summaries, so even a revision
    // gap can be applied without replaying deltas or reloading attachments.
    views = { ...views, [view.target]: view };
    for (const notify of listeners) notify();
  }
  const off = api.subscribe(receive);
  void api.list().then((all) => all.forEach(receive));
  return () => {
    disposed = true;
    off();
    views = {};
  };
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (!disconnect && window.api?.queue) disconnect = connect(window.api.queue);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}
export function useQueues() {
  return useSyncExternalStore(subscribe, () => views);
}
export function useMessageQueue(target: QueueTarget) {
  return useSyncExternalStore(subscribe, () => views[target]);
}
export function subtreeCount(views: Views, root: string, nodes: { id: string; parentId?: string }[]) {
  const ids = new Set([root]);
  for (const id of ids) for (const node of nodes) if (node.parentId === id) ids.add(node.id);
  return [...ids].reduce((n, id) => n + (views[`node:${id}`]?.items.length ?? 0), 0);
}
