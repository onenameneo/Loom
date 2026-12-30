import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  QueueInput,
  QueueTarget,
  QueueRow,
  QueueView,
  QueueResponse,
  QueueRequest,
  QueueError,
} from "../common/messageQueue";
import { selectionContextPrompt } from "../common/selectionContext";
import { parsePromptImages } from "./externalAgents/promptImages";
import { isThinkingLevel } from "./modelConfig/thinkingLevels";

export type Job = QueueInput & { persona?: string };
export type Outcome = { status: "completed" | "cancelled" | "unknown" | "failed"; error?: string };
interface Ports {
  capture(target: QueueTarget, input: QueueInput): Job | undefined;
  run(target: QueueTarget, job: Job, signal: AbortSignal): Promise<Outcome>;
  steer(target: QueueTarget, job: Job): Promise<boolean>;
  emit(view: QueueView): void;
}
const reject = (reason: QueueError): QueueResponse => ({ ok: false, reason });
const ok: QueueResponse = { ok: true };
const validId = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 512;
function valid(target: QueueTarget, p: QueueInput) {
  if (
    !p ||
    typeof p.text !== "string" ||
    ![p.images, p.mentions, p.skillIds, p.selectionNotes].every(Array.isArray) ||
    !p.skillIds.every(validId) ||
    !p.mentions.every((m) => m && typeof m.path === "string" && typeof m.root === "string") ||
    !selectionContextPrompt(p.selectionNotes).ok ||
    (p.model !== undefined && typeof p.model !== "string") ||
    (p.thinkingLevel !== undefined && !isThinkingLevel(p.thinkingLevel))
  )
    return false;
  if (
    target.startsWith("external:") &&
    (p.mentions.length || p.selectionNotes.length || p.skillIds.length || !parsePromptImages(p.images))
  )
    return false;
  if (
    !p.images.every(
      (i) =>
        i &&
        typeof i.mimeType === "string" &&
        i.mimeType.startsWith("image/") &&
        typeof i.data === "string" &&
        /^[A-Za-z0-9+/]+=*$/.test(i.data),
    )
  )
    return false;
  return !!(p.text.trim() || p.images.length || p.mentions.length || p.selectionNotes.length);
}
function summary(id: string, p: QueueInput): QueueRow {
  return {
    id,
    preview: p.text.trim().slice(0, 160),
    attachments: p.images.length + p.mentions.length + p.selectionNotes.length,
    model: p.model,
  };
}

// The database is authoritative. Mutations operate on a freshly decoded snapshot;
// a rejected write cannot leak partially changed state to another view.
export class MessageQueue {
  private legacyTurns = new Set<QueueTarget>();
  private running = new Map<QueueTarget, AbortController>();
  constructor(
    private db: Database.Database,
    private ports: Ports,
  ) {
    for (const q of this.list()) {
      q.editing = undefined;
      if (q.active) {
        q.items.unshift({ ...q.active, uncertain: true });
        q.active = undefined;
        q.paused = "unknown";
      }
      if (q.steering) {
        const pending = q.items.find((row) => row.id === q.steering);
        if (pending) pending.uncertain = true;
        q.items.sort((a, b) => Number(!!b.uncertain) - Number(!!a.uncertain));
        q.steering = undefined;
        q.paused = "unknown";
      }
      if (q.paused !== "unknown" && q.paused !== "failed") q.paused = q.items.length ? "recovered" : undefined;
      this.save(q);
      this.expire(q);
    }
  }
  list(): QueueView[] {
    return (this.db.prepare("SELECT state FROM message_queues").pluck().all() as string[]).map((s) => JSON.parse(s));
  }
  read(target: QueueTarget): QueueView {
    const data = this.db.prepare("SELECT state FROM message_queues WHERE target=?").pluck().get(target);
    return data ? JSON.parse(String(data)) : { target, version: 0, items: [] };
  }
  private save(q: QueueView) {
    q.version++;
    this.db
      .prepare("INSERT INTO message_queues VALUES (?,?) ON CONFLICT(target) DO UPDATE SET state=excluded.state")
      .run(q.target, JSON.stringify(q));
  }
  private payload(q: QueueView, id: string): Job {
    return JSON.parse(
      String(this.db.prepare("SELECT payload FROM queue_entries WHERE target=? AND id=?").pluck().get(q.target, id)),
    );
  }
  private write(q: QueueView, id: string, p?: Job) {
    // Retain only the id after consumption to acknowledge delayed IPC retries.
    this.db
      .prepare("UPDATE queue_entries SET payload=? WHERE target=? AND id=?")
      .run(p ? JSON.stringify(p) : null, q.target, id);
  }
  private expire(q: QueueView) {
    if (!q.undo) return;
    const { expires, row } = q.undo;
    setTimeout(
      () => {
        if (!this.db.open) return;
        const latest = this.read(q.target);
        if (latest.undo?.expires !== expires || latest.undo.row.id !== row.id) return;
        this.db.transaction(() => {
          this.write(latest, row.id);
          latest.undo = undefined;
          this.save(latest);
        })();
        this.ports.emit(latest);
      },
      Math.max(0, expires - Date.now()),
    ).unref();
  }
  // Regenerate, selection replies and transcript edits already own their turn.
  // Hold newly queued input until their existing send promise settles.
  observe(target: QueueTarget, result: Promise<{ ok: boolean }>) {
    if (this.legacyTurns.has(target)) return;
    this.legacyTurns.add(target);
    const settle = (ok: boolean) => {
      this.legacyTurns.delete(target);
      if (!this.db.open) return;
      if (ok) this.pump(target);
      else this.stop(target);
    };
    void result.then(
      (r) => settle(r.ok),
      () => settle(false),
    );
  }
  releaseEditors() {
    for (const q of this.list())
      if (q.editing) void this.change({ target: q.target, version: q.version, op: "cancelEdit", id: q.editing });
  }
  stop(target: QueueTarget) {
    const q = this.read(target);
    if (q.active || q.items.length) {
      if (!q.paused) q.paused = "paused";
      this.save(q);
      this.ports.emit(q);
    }
    this.running.get(target)?.abort();
  }
  async change(r: QueueRequest): Promise<QueueResponse> {
    if (!r || !validId(r.target) || !/^(node|external):.+$/.test(r.target) || !Number.isSafeInteger(r.version))
      return reject("invalid");
    const q = this.read(r.target);
    const id = "id" in r ? r.id : "";
    const i = q.items.findIndex((x) => x.id === id);
    if (!q.version && r.op !== "enqueue" && r.op !== "pause") return reject("conflict");
    const fresh = r.op === "enqueue" || r.op === "steer";
    const needsItem = ["save", "edit", "cancelEdit", "detail", "remove", "promote", "move"].includes(r.op);
    if ((fresh || needsItem) && (!validId(id) || (!fresh && i < 0))) return reject("invalid");
    if (fresh && this.db.prepare("SELECT 1 FROM queue_entries WHERE target=? AND id=?").get(q.target, id)) return ok;
    if (!fresh && r.op !== "cancelEdit" && r.version !== q.version) return reject("conflict");
    const blocked = q.paused === "failed" || q.paused === "unknown";
    const steering = r.op === "steer" || r.op === "promote";
    if (steering && (!q.active || q.steering || blocked || q.editing === id || q.target.startsWith("external:")))
      return reject("unavailable");
    let job: Job | undefined;
    if (r.op === "enqueue" || r.op === "save" || r.op === "steer") {
      if (!valid(q.target, r.input)) return reject("invalid");
      job = this.ports.capture(q.target, r.input);
      if (!job) return reject("unavailable");
    }
    if (r.op === "detail") return { ok: true, input: this.payload(q, id) };
    if ((r.op === "enqueue" || r.op === "undo") && q.items.length >= 50) return reject("full");
    if (q.steering && !fresh && r.op !== "pause") return reject("conflict");

    const result = this.db.transaction((): QueueResponse => {
      switch (r.op) {
        case "enqueue":
        case "steer":
          if (!q.version) this.save(q);
          this.db.prepare("INSERT INTO queue_entries VALUES (?,?,?)").run(q.target, id, JSON.stringify(job));
          if (steering) q.items.unshift(summary(id, job!));
          else q.items.push(summary(id, job!));
          break;
        case "promote":
          job = this.payload(q, id);
          break;
        case "pause":
          if (blocked) return reject("conflict");
          q.paused = "paused";
          break;
        case "resume":
          if (blocked) return reject("conflict");
          q.paused = undefined;
          break;
        case "skip":
        case "retry":
          if (!blocked || q.editing) return reject("conflict");
          if (r.op === "skip" && q.items.length) this.write(q, q.items.shift()!.id);
          else if (q.items[0]) q.items[0].uncertain = false;
          q.paused = undefined;
          q.error = undefined;
          break;
        case "edit":
          if (q.editing) return reject("conflict");
          q.editing = id;
          break;
        case "save":
        case "cancelEdit":
          if (q.editing !== id) return reject("conflict");
          if (job) {
            const original = this.payload(q, id);
            this.write(q, id, { ...job, persona: original.persona });
            q.items[i] = { ...summary(id, job), uncertain: q.items[i].uncertain };
          }
          q.editing = undefined;
          break;
        case "move":
          if (
            !Number.isInteger(r.index) ||
            r.index < 0 ||
            r.index >= q.items.length ||
            q.editing ||
            (blocked && (!i || !r.index))
          )
            return reject("invalid");
          q.items.splice(r.index, 0, ...q.items.splice(i, 1));
          break;
        case "remove":
          if (q.editing === id || (blocked && !i)) return reject("conflict");
          if (q.undo) this.write(q, q.undo.row.id);
          q.undo = { index: i, row: q.items.splice(i, 1)[0], expires: Date.now() + 5000 };
          break;
        case "undo":
          if (!q.undo || q.undo.expires < Date.now()) return reject("conflict");
          q.items.splice(Math.max(blocked ? 1 : 0, q.undo.index), 0, q.undo.row);
          q.undo = undefined;
          break;
        case "clear":
          if (q.editing) return reject("conflict");
          for (const row of q.items) this.write(q, row.id);
          if (q.undo) this.write(q, q.undo.row.id);
          q.items = [];
          q.undo = undefined;
          q.paused = undefined;
          q.error = undefined;
          break;
        default:
          return reject("invalid");
      }
      if (steering) q.steering = id;
      this.save(q);
      return r.op === "edit" ? { ok: true, input: this.payload(q, id) } : ok;
    })();
    if (!result.ok) return result;
    this.ports.emit(q);
    if (r.op === "remove") this.expire(q);
    if (steering) {
      const accepted = await this.ports.steer(q.target, job!).catch(() => undefined);
      const latest = this.read(q.target);
      if (latest.steering !== id) return reject("conflict");
      latest.steering = undefined;
      this.db.transaction(() => {
        if (accepted || (accepted === false && fresh)) {
          latest.items = latest.items.filter((x) => x.id !== id);
          if (accepted) this.write(latest, id);
          else this.db.prepare("DELETE FROM queue_entries WHERE target=? AND id=?").run(q.target, id);
        } else if (accepted === undefined) {
          latest.paused = "unknown";
          const pending = latest.items.find((row) => row.id === id);
          if (pending) pending.uncertain = true;
          latest.items.sort((a, b) => Number(b.id === id) - Number(a.id === id));
        }
        this.save(latest);
      })();
      this.ports.emit(latest);
      this.pump(q.target);
      return accepted ? ok : reject("unavailable");
    }
    this.pump(q.target);
    return result;
  }
  private pump(target: QueueTarget) {
    const q = this.read(target);
    const row = q.items[0];
    if (this.legacyTurns.has(target) || !row || q.active || q.steering || q.paused || q.editing === row.id) return;
    if (row.uncertain) {
      q.paused = "unknown";
      this.save(q);
      this.ports.emit(q);
      return;
    }
    const attempt = randomUUID();
    const job = this.payload(q, row.id);
    q.items.shift();
    q.active = { ...row, attempt };
    this.save(q);
    const controller = new AbortController();
    this.running.set(target, controller);
    this.ports.emit(q);
    void this.ports
      .run(target, job, controller.signal)
      .catch((e): Outcome => ({ status: "failed", error: String(e) }))
      .then((out) => {
        this.running.delete(target);
        if (!this.db.open) return;
        const current = this.read(target);
        if (current.active?.attempt !== attempt) return;
        this.db.transaction(() => {
          current.active = undefined;
          if (out.status === "failed" || out.status === "unknown") {
            current.paused = out.status;
            current.error = out.error;
            current.items.unshift({ ...row, uncertain: out.status === "unknown" });
          } else {
            this.write(current, row.id);
            if (out.status === "cancelled" && current.items.length) current.paused = "paused";
            if (!current.items.length && current.paused === "paused") current.paused = undefined;
          }
          this.save(current);
        })();
        this.ports.emit(current);
        this.pump(target);
      })
      .catch((error) => {
        // Persistence may fail after the provider acted. Leave the durable claim
        // intact for conservative recovery and never call the driver again here.
        console.error("Failed to settle message queue", error);
      });
  }
}
