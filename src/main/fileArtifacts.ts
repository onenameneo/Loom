import { randomUUID } from "node:crypto";
import { promises as fs, realpathSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import {
  ARTIFACT_IMAGE_MAX_BYTES,
  ARTIFACT_TABLE_MAX_BYTES,
  ARTIFACT_TABLE_MAX_COLUMNS,
  ARTIFACT_TABLE_MAX_ROWS,
  type FileArtifactAction,
  type FileArtifactActionResult,
  type FileArtifactImageDataResult,
  type FileArtifactImageMimeType,
  type FileArtifactKind,
  type FileArtifactOperation,
  type FileArtifactProjectIdentity,
  type FileArtifactRecord,
  type FileArtifactRef,
  type FileArtifactTableCell,
  type FileArtifactTableDataResult,
} from "../common/fileArtifacts";
import { fileVersion } from "./agent/tools/projectFiles/access";

export interface FileArtifactRegistrationInput {
  id?: string;
  absolutePath: string;
  name?: string;
  displayPath?: string;
  kind: FileArtifactKind;
  operation: FileArtifactOperation;
  project?: FileArtifactProjectIdentity;
  version?: string;
}

export type FileArtifactResolution = {
  ok: true;
  record: FileArtifactRecord;
} | {
  ok: false;
  error: NonNullable<FileArtifactActionResult["error"]>;
  message: string;
};

const highRiskExtensions = new Set([
  ".app", ".bat", ".cmd", ".com", ".command", ".exe", ".msi", ".ps1", ".sh", ".vb", ".vbs", ".workflow",
]);

const tableExtensions = new Set([".json", ".csv", ".tsv"]);

const imageMimeByExtension: Record<string, FileArtifactImageMimeType> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

const decimalNumberPattern = /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$|^[+-]?\.[0-9]+(?:[eE][+-]?[0-9]+)?$/;

function coerceTableCell(raw: unknown): FileArtifactTableCell {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return null;
    if (decimalNumberPattern.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return num;
    }
    return raw;
  }
  return String(raw);
}

function deduplicateColumns(rawColumns: string[]): string[] {
  const seen = new Map<string, number>();
  return rawColumns.map((col, idx) => {
    const base = col.trim() || `col_${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });
}

function parseDelimitedBounded(
  content: string,
  delimiter: "," | "\t",
  maxDataRows: number,
): { header: string[] | null; rows: string[][]; totalRows: number; truncated: boolean } {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  let header: string[] | null = null;
  const rows: string[][] = [];
  let totalRows = 0;
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let hasContentInRow = false;

  const commitRow = () => {
    const isEmptyLine = !hasContentInRow && row.length === 0 && field === "";
    if (!isEmptyLine) {
      if (header === null) {
        row.push(field);
        header = row;
      } else {
        totalRows++;
        if (rows.length < maxDataRows) {
          row.push(field);
          rows.push(row);
        }
      }
    }
    row = [];
    field = "";
    hasContentInRow = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          if (header === null || rows.length < maxDataRows) field += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else if (header === null || rows.length < maxDataRows) {
        field += ch;
      }
      hasContentInRow = true;
      continue;
    }

    if (ch === "\"" && field.length === 0) {
      inQuotes = true;
      hasContentInRow = true;
    } else if (ch === delimiter) {
      if (header === null || rows.length < maxDataRows) {
        row.push(field);
      }
      field = "";
      hasContentInRow = true;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      commitRow();
    } else {
      if (header === null || rows.length < maxDataRows) field += ch;
      hasContentInRow = true;
    }
  }

  if (hasContentInRow || field !== "" || row.length > 0) {
    commitRow();
  }
  return { header, rows, totalRows, truncated: totalRows > maxDataRows };
}

function parseDelimitedTable(content: string, delimiter: "," | "\t"): FileArtifactTableDataResult {
  const parsed = parseDelimitedBounded(content, delimiter, ARTIFACT_TABLE_MAX_ROWS);
  if (!parsed.header || parsed.header.length === 0) {
    return { ok: false, error: "invalid-data", message: "Table file is empty." };
  }
  const columns = deduplicateColumns(parsed.header);
  if (columns.length > ARTIFACT_TABLE_MAX_COLUMNS) {
    return {
      ok: false,
      error: "too-large",
      message: `Table exceeds the ${ARTIFACT_TABLE_MAX_COLUMNS}-column limit.`,
    };
  }
  const rows = parsed.rows.map((cells) => {
    const record: Record<string, FileArtifactTableCell> = {};
    for (let i = 0; i < columns.length; i++) {
      record[columns[i]!] = coerceTableCell(cells[i] ?? null);
    }
    return record;
  });
  return { ok: true, columns, rows, totalRows: parsed.totalRows, truncated: parsed.truncated };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonTable(content: string): FileArtifactTableDataResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, error: "invalid-data", message: "JSON artifact could not be parsed." };
  }

  const rawRows = Array.isArray(parsed)
    ? parsed
    : isPlainObject(parsed) && Array.isArray(parsed.rows)
      ? parsed.rows
      : isPlainObject(parsed) && Array.isArray(parsed.data)
        ? parsed.data
        : null;

  if (!rawRows || !rawRows.every((item) => isPlainObject(item))) {
    return { ok: false, error: "invalid-data", message: "JSON table artifact must be an array of objects." };
  }

  const totalRows = rawRows.length;
  const truncated = totalRows > ARTIFACT_TABLE_MAX_ROWS;
  const bounded = truncated ? rawRows.slice(0, ARTIFACT_TABLE_MAX_ROWS) : rawRows;

  const columnSet = new Set<string>();
  for (const item of bounded) {
    for (const key of Object.keys(item)) {
      columnSet.add(key);
      if (columnSet.size > ARTIFACT_TABLE_MAX_COLUMNS) {
        return {
          ok: false,
          error: "too-large",
          message: `Table exceeds the ${ARTIFACT_TABLE_MAX_COLUMNS}-column limit.`,
        };
      }
    }
  }
  const columns = Array.from(columnSet);
  const rows = bounded.map((item) => {
    const record: Record<string, FileArtifactTableCell> = {};
    for (const col of columns) {
      const value = item[col];
      record[col] =
        typeof value === "number" && Number.isFinite(value)
          ? value
          : typeof value === "boolean" || value === null
            ? value
            : value === undefined
              ? null
              : typeof value === "string"
                ? value
                : JSON.stringify(value);
    }
    return record;
  });

  return { ok: true, columns, rows, totalRows, truncated };
}

function publicRef(record: FileArtifactRecord): FileArtifactRef {
  const { absolutePath, ...ref } = record;
  // Also upgrade historical records whose displayPath was project-relative.
  return { ...ref, displayPath: absolutePath };
}

function isHighRiskPath(path: string): boolean {
  return highRiskExtensions.has(extname(path).toLowerCase()) || path.toLowerCase().endsWith(".app");
}

export class FileArtifactRegistry {
  private readonly records = new Map<string, FileArtifactRecord>();

  register(input: FileArtifactRegistrationInput): { ref: FileArtifactRef; record: FileArtifactRecord } {
    const absolutePath = realpathSync(resolve(input.absolutePath));
    const stat = statSync(absolutePath);
    if (!stat.isFile()) throw new Error("Artifact path is not a file.");
    const record: FileArtifactRecord = {
      id: input.id ?? `artifact_${randomUUID().replaceAll("-", "")}`,
      name: input.name || basename(absolutePath),
      displayPath: input.displayPath || absolutePath,
      kind: input.kind,
      operation: input.operation,
      status: "available",
      ...(input.project ? { project: input.project } : {}),
      version: input.version ?? fileVersion(stat),
      absolutePath,
    };
    this.records.set(record.id, record);
    return { record: { ...record }, ref: publicRef(record) };
  }

  registerRecord(input: FileArtifactRecord): { ref: FileArtifactRef; record: FileArtifactRecord } {
    // Persisted paths are already canonical. Do not re-canonicalize on restore:
    // that would silently authorize a symlink substituted since registration.
    const record = { ...input };
    this.records.set(record.id, record);
    const resolved = this.resolve(record.id, "reveal");
    record.status = resolved.ok ? "available" : resolved.error === "stale" ? "stale" : "unavailable";
    record.error = resolved.ok ? undefined : resolved.message;
    return { ref: publicRef(record), record: { ...record } };
  }

  get(id: string): FileArtifactRef | undefined {
    const record = this.records.get(id);
    return record ? publicRef(record) : undefined;
  }

  resolve(id: string, action: FileArtifactAction): FileArtifactResolution {
    const record = this.records.get(id);
    if (!record) return { ok: false, error: "not-found", message: "File artifact was not found." };
    if (action === "preview" && !record.project) return { ok: false, error: "unsupported", message: "Only project files can be previewed in Loom." };
    if (action === "open" && isHighRiskPath(record.absolutePath)) return { ok: false, error: "unsupported", message: "This file type can only be revealed in its folder." };
    let currentPath: string;
    try {
      currentPath = realpathSync(record.absolutePath);
      const stat = statSync(currentPath);
      if (!stat.isFile()) throw new Error("not a file");
      if (currentPath !== record.absolutePath) {
        return { ok: false, error: "stale", message: "The generated file path now points to a different location." };
      }
    } catch {
      return { ok: false, error: "unavailable", message: "The generated file is no longer available." };
    }
    return { ok: true, record: { ...record, status: "available", absolutePath: currentPath } };
  }

  clear(): void {
    this.records.clear();
  }

  async readTableData(id: string): Promise<FileArtifactTableDataResult> {
    const resolved = this.resolve(id, "reveal");
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error === "open-failed" ? "read-failed" : resolved.error,
        message: resolved.message,
      };
    }
    const filePath = resolved.record.absolutePath;
    const ext = extname(filePath).toLowerCase();
    if (!tableExtensions.has(ext)) {
      return {
        ok: false,
        error: "unsupported",
        message: "Only .json, .csv, and .tsv artifacts can be read as table data.",
      };
    }

    try {
      const stat = await fs.stat(filePath);
      if (stat.size > ARTIFACT_TABLE_MAX_BYTES) {
        return {
          ok: false,
          error: "too-large",
          message: "Table artifact exceeds the 5 MiB size limit.",
        };
      }
      const buffer = await fs.readFile(filePath);
      if (buffer.byteLength > ARTIFACT_TABLE_MAX_BYTES) {
        return {
          ok: false,
          error: "too-large",
          message: "Table artifact exceeds the 5 MiB size limit.",
        };
      }
      const content = buffer.toString("utf8");
      if (ext === ".json") return parseJsonTable(content);
      return parseDelimitedTable(content, ext === ".tsv" ? "\t" : ",");
    } catch {
      return {
        ok: false,
        error: "read-failed",
        message: "Failed to read table artifact.",
      };
    }
  }

  async readImageData(id: string): Promise<FileArtifactImageDataResult> {
    const resolved = this.resolve(id, "reveal");
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error === "open-failed" ? "read-failed" : resolved.error,
        message: resolved.message,
      };
    }
    const filePath = resolved.record.absolutePath;
    const mimeType = imageMimeByExtension[extname(filePath).toLowerCase()];
    if (!mimeType) {
      return {
        ok: false,
        error: "unsupported",
        message: "Only image artifacts can be read as image data.",
      };
    }

    try {
      const stat = await fs.stat(filePath);
      if (stat.size > ARTIFACT_IMAGE_MAX_BYTES) {
        return {
          ok: false,
          error: "too-large",
          message: "Image artifact exceeds the 8 MiB size limit.",
        };
      }
      const buffer = await fs.readFile(filePath);
      if (buffer.byteLength > ARTIFACT_IMAGE_MAX_BYTES) {
        return {
          ok: false,
          error: "too-large",
          message: "Image artifact exceeds the 8 MiB size limit.",
        };
      }
      return {
        ok: true,
        mimeType,
        dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
      };
    } catch {
      return {
        ok: false,
        error: "read-failed",
        message: "Failed to read image artifact.",
      };
    }
  }
}

export async function revealFile(path: string, showItemInFolder: (path: string) => void): Promise<void> {
  await fs.access(path);
  showItemInFolder(path);
}

export function isHighRiskArtifact(path: string): boolean {
  return isHighRiskPath(path);
}
