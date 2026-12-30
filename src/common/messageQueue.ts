import type { FileMentionRef } from "./fileMentions";
import type { SelectionContextNote } from "./selectionContext";

export type QueueTarget = `node:${string}` | `external:${string}`;
export interface QueueInput {
  text: string;
  images: { data: string; mimeType: string }[];
  skillIds: string[];
  mentions: FileMentionRef[];
  selectionNotes: SelectionContextNote[];
  model?: string;
  thinkingLevel?: string;
}
export interface QueueRow {
  id: string;
  preview: string;
  model?: string;
  attachments: number;
  uncertain?: boolean;
}
export interface QueueView {
  target: QueueTarget;
  version: number;
  items: QueueRow[];
  active?: QueueRow & { attempt: string };
  paused?: "paused" | "recovered" | "failed" | "unknown";
  error?: string;
  editing?: string;
  steering?: string;
  undo?: { row: QueueRow; index: number; expires: number };
}
export type QueueAction =
  | { op: "enqueue" | "steer"; id: string; input: QueueInput }
  | { op: "save"; id: string; input: QueueInput }
  | { op: "edit" | "cancelEdit" | "detail" | "remove" | "promote"; id: string }
  | { op: "move"; id: string; index: number }
  | { op: "pause" | "resume" | "skip" | "retry" | "undo" | "clear" };
export type QueueRequest = QueueAction & { target: QueueTarget; version: number };
export type QueueError = "invalid" | "full" | "conflict" | "unavailable" | "storage";
export type QueueResponse = { ok: true; input?: QueueInput } | { ok: false; reason: QueueError };
export interface QueueApi {
  list(): Promise<QueueView[]>;
  change(request: QueueRequest): Promise<QueueResponse>;
  subscribe(listener: (view: QueueView) => void): () => void;
}
