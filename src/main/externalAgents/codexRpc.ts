import type { ChildProcessWithoutNullStreams } from "child_process";

type Json = Record<string, unknown>;

export interface CodexRpcHandlers {
  onNotification(method: string, params: Json): void;
  onRequest(method: string, params: Json): Promise<unknown>;
  onExit(message: string): void;
}

export interface CodexRpcRequestOptions {
  timeoutMs?: number;
  fatalOnTimeout?: boolean;
}

export interface CodexRpc {
  request(method: string, params?: Json, options?: CodexRpcRequestOptions): Promise<Json>;
  notify(method: string, params?: Json): void;
  close(): void;
}

const MAX_LINE_BYTES = 128 * 1024 * 1024;

/** Codex app-server 的 stdio JSON-RPC：换行分隔，双向请求。 */
export function createCodexRpc(child: ChildProcessWithoutNullStreams, handlers: CodexRpcHandlers): CodexRpc {
  let seq = 0;
  let buffer = "";
  let closed = false;
  const pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  const send = (payload: Json) => {
    if (closed) return;
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => { if (error) shutdown(error.message); });
    } catch (error) {
      shutdown(String((error as Error)?.message ?? error));
    }
  };

  const respond = (id: number | string, result: unknown) => send({ id, result });
  const respondError = (id: number | string, message: string) =>
    send({ id, error: { code: -32603, message } });

  const dispatch = (line: string) => {
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    const id = message.id;
    const method = message.method;
    if (typeof method === "string") {
      const params = (message.params && typeof message.params === "object" ? message.params : {}) as Json;
      if (id !== undefined) {
        void handlers
          .onRequest(method, params)
          .then((result) => respond(id as number | string, result))
          .catch((error: unknown) => respondError(id as number | string, String((error as Error)?.message ?? error)));
      } else {
        handlers.onNotification(method, params);
      }
      return;
    }
    if (typeof id === "number") {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      if (message.error && typeof message.error === "object") {
        const error = message.error as { message?: unknown };
        entry.reject(new Error(typeof error.message === "string" ? error.message : "Codex request failed."));
      } else {
        entry.resolve((message.result && typeof message.result === "object" ? message.result : {}) as Json);
      }
    }
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > MAX_LINE_BYTES) {
      buffer = "";
      shutdown("Codex app-server sent an oversized message.");
      return;
    }
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) dispatch(line);
      index = buffer.indexOf("\n");
    }
  });

  const shutdown = (message: string) => {
    if (closed) return;
    closed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
    pending.clear();
    handlers.onExit(message);
  };

  child.stdin.on("error", (error) => shutdown(error.message));
  child.stdout.on("error", (error) => shutdown(error.message));
  child.stdout.once("end", () => shutdown("Codex app-server closed its output stream."));
  child.once("exit", (code, signal) => shutdown(`Codex app-server exited (${signal ?? code ?? "unknown"}).`));
  child.once("error", (error) => shutdown(String(error?.message ?? error)));

  return {
    request(method, params, options) {
      if (closed) return Promise.reject(new Error("Codex app-server is not running."));
      const id = ++seq;
      const timeoutMs = options?.timeoutMs ?? 30_000;
      const fatalOnTimeout = options?.fatalOnTimeout ?? true;
      return new Promise<Json>((resolve, reject) => {
        // Bounds the RPC acknowledgement, never the duration of a model turn or user approval.
        const timer = setTimeout(() => {
          const message = `Codex app-server timed out waiting for ${method}.`;
          if (fatalOnTimeout) {
            shutdown(message);
            return;
          }
          if (!pending.delete(id)) return;
          reject(new Error(message));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
    notify(method, params) {
      send(params === undefined ? { method } : { method, params });
    },
    close() {
      shutdown("Codex app-server closed.");
    },
  };
}
