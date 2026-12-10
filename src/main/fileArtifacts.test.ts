import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ARTIFACT_TABLE_MAX_ROWS, parseArtifactImageReadRequest, parseArtifactTableReadRequest } from "../common/fileArtifacts";
import { FileArtifactRegistry } from "./fileArtifacts";

const tempRoot = join(process.cwd(), ".tmp-file-artifacts-test");

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("FileArtifactRegistry", () => {
  it("registers project and out-of-project files with public refs that hide absolute paths", () => {
    mkdirSync(tempRoot, { recursive: true });
    const projectFile = join(tempRoot, "report.docx");
    const externalFile = join(tempRoot, "export.pdf");
    writeFileSync(projectFile, "doc");
    writeFileSync(externalFile, "pdf");
    const registry = new FileArtifactRegistry();

    const project = registry.register({
      absolutePath: projectFile,
      name: "report.docx",
      displayPath: "docs/report.docx",
      kind: "document",
      operation: "created",
      project: { projectId: "p1", root: "project:0", path: "docs/report.docx" },
    });
    const external = registry.register({
      absolutePath: externalFile,
      name: "export.pdf",
      displayPath: externalFile,
      kind: "document",
      operation: "exported",
    });

    expect(project.ref.id).toMatch(/^artifact_/);
    expect(project.ref).not.toHaveProperty("absolutePath");
    expect(external.ref.displayPath).toBe(externalFile);
    expect(registry.resolve(project.ref.id, "open").ok).toBe(true);
    const restored = registry.registerRecord(project.record);
    expect(restored.ref.id).toBe(project.ref.id);
    expect(restored.ref.displayPath).toBe(project.ref.displayPath);
  });

  it("allows revealing updated files but rejects high-risk open actions", () => {
    mkdirSync(tempRoot, { recursive: true });
    const file = join(tempRoot, "script.sh");
    writeFileSync(file, "echo one");
    const registry = new FileArtifactRegistry();
    const artifact = registry.register({ absolutePath: file, name: "script.sh", displayPath: file, kind: "other", operation: "created" });
    expect(registry.resolve(artifact.ref.id, "open")).toMatchObject({ ok: false, error: "unsupported" });

    writeFileSync(file, "echo two");
    expect(registry.resolve(artifact.ref.id, "reveal")).toMatchObject({ ok: true });
  });

  it("only resolves registered opaque ids and permits project preview", () => {
    mkdirSync(tempRoot, { recursive: true });
    const file = join(tempRoot, "notes.md");
    writeFileSync(file, "notes");
    const registry = new FileArtifactRegistry();
    const artifact = registry.register({ absolutePath: file, name: "notes.md", displayPath: "notes.md", kind: "text", operation: "updated", project: { projectId: "p1", root: "project:0", path: "notes.md" } });

    expect(registry.resolve("/tmp/notes.md", "open")).toMatchObject({ ok: false, error: "not-found" });
    expect(registry.resolve(artifact.ref.id, "preview")).toMatchObject({ ok: true, record: { absolutePath: file } });
    expect(readFileSync(file, "utf8")).toBe("notes");
  });

  it("canonicalizes symlinked files and reports deleted files as unavailable", () => {
    mkdirSync(tempRoot, { recursive: true });
    const file = join(tempRoot, "notes.md");
    const link = join(tempRoot, "alias.md");
    writeFileSync(file, "notes");
    symlinkSync(file, link);
    const registry = new FileArtifactRegistry();
    const artifact = registry.register({ absolutePath: link, name: "alias.md", displayPath: "alias.md", kind: "text", operation: "created" });

    expect(artifact.record.absolutePath).toBe(file);
    rmSync(file);
    expect(registry.resolve(artifact.ref.id, "reveal")).toMatchObject({ ok: false, error: "unavailable" });
  });
});


describe("artifact update regressions", () => {
  it("opens latest content after edits and history restoration", () => {
    mkdirSync(tempRoot, { recursive: true });
    const file = join(tempRoot, "report.md");
    writeFileSync(file, "first");
    const registry = new FileArtifactRegistry();
    const artifact = registry.register({ absolutePath: file, kind: "text", operation: "created" });
    writeFileSync(file, "latest content");
    expect(registry.resolve(artifact.ref.id, "open")).toMatchObject({ ok: true });
    registry.clear();
    registry.registerRecord(artifact.record);
    expect(registry.resolve(artifact.ref.id, "open")).toMatchObject({ ok: true });
  });

  it("does not follow a replaced path to a different file, including after history restoration", () => {
    mkdirSync(tempRoot, { recursive: true });
    const file = join(tempRoot, "report.md");
    const other = join(tempRoot, "other.md");
    writeFileSync(file, "first");
    writeFileSync(other, "other");
    const registry = new FileArtifactRegistry();
    const artifact = registry.register({ absolutePath: file, kind: "text", operation: "created" });
    rmSync(file);
    symlinkSync(other, file);
    expect(registry.resolve(artifact.ref.id, "open")).toMatchObject({ ok: false, error: "stale" });
    registry.clear();
    registry.registerRecord(artifact.record);
    expect(registry.resolve(artifact.ref.id, "open")).toMatchObject({ ok: false, error: "stale" });
  });
});

describe("FileArtifactRegistry.readTableData", () => {
  it("parses registered CSV, TSV, and JSON artifacts into structured rows", async () => {
    mkdirSync(tempRoot, { recursive: true });
    const csvFile = join(tempRoot, "deg.csv");
    const tsvFile = join(tempRoot, "deg.tsv");
    const jsonFile = join(tempRoot, "deg.json");
    writeFileSync(csvFile, 'gene,log2FC,sig\nTP53,2.4,"Up, high"\nEGFR,-1.5,Down\n');
    writeFileSync(tsvFile, "gene\tlog2FC\tpadj\nMYC\t3.1\t0.001\n");
    writeFileSync(jsonFile, JSON.stringify([{ gene: "KRAS", log2FC: 1.8, pass: true }]));

    const registry = new FileArtifactRegistry();
    const csv = registry.register({ absolutePath: csvFile, kind: "text", operation: "created" });
    const tsv = registry.register({ absolutePath: tsvFile, kind: "text", operation: "created" });
    const json = registry.register({ absolutePath: jsonFile, kind: "text", operation: "created" });

    expect(await registry.readTableData(csv.ref.id)).toEqual({
      ok: true,
      columns: ["gene", "log2FC", "sig"],
      rows: [
        { gene: "TP53", log2FC: 2.4, sig: "Up, high" },
        { gene: "EGFR", log2FC: -1.5, sig: "Down" },
      ],
      totalRows: 2,
      truncated: false,
    });
    expect(await registry.readTableData(tsv.ref.id)).toEqual({
      ok: true,
      columns: ["gene", "log2FC", "padj"],
      rows: [{ gene: "MYC", log2FC: 3.1, padj: 0.001 }],
      totalRows: 1,
      truncated: false,
    });
    expect(await registry.readTableData(json.ref.id)).toEqual({
      ok: true,
      columns: ["gene", "log2FC", "pass"],
      rows: [{ gene: "KRAS", log2FC: 1.8, pass: true }],
      totalRows: 1,
      truncated: false,
    });
  });

  it("rejects raw paths, unregistered IDs, unsupported extensions, oversized files, and excess columns", async () => {
    mkdirSync(tempRoot, { recursive: true });
    const txtFile = join(tempRoot, "notes.txt");
    const wideFile = join(tempRoot, "wide.csv");
    const hugeFile = join(tempRoot, "huge.csv");
    const badJsonFile = join(tempRoot, "bad.json");
    writeFileSync(txtFile, "a,b\n1,2\n");
    writeFileSync(wideFile, `${Array.from({ length: 65 }, (_, i) => `c${i}`).join(",")}\n`);
    writeFileSync(hugeFile, "a\n" + "1234567890\n".repeat(520_000));
    writeFileSync(badJsonFile, "{broken");

    const registry = new FileArtifactRegistry();
    const txt = registry.register({ absolutePath: txtFile, kind: "text", operation: "created" });
    const wide = registry.register({ absolutePath: wideFile, kind: "text", operation: "created" });
    const huge = registry.register({ absolutePath: hugeFile, kind: "text", operation: "created" });
    const badJson = registry.register({ absolutePath: badJsonFile, kind: "text", operation: "created" });

    expect(() => parseArtifactTableReadRequest({ id: "artifact_12345678", path: "/etc/passwd" })).toThrow(/opaque id/);
    expect(() => parseArtifactTableReadRequest({ id: "../etc/passwd" })).toThrow(/invalid/);
    expect(await registry.readTableData("artifact_unregistered")).toMatchObject({ ok: false, error: "not-found" });
    expect(await registry.readTableData(txt.ref.id)).toMatchObject({ ok: false, error: "unsupported" });
    expect(await registry.readTableData(wide.ref.id)).toMatchObject({ ok: false, error: "too-large" });
    expect(await registry.readTableData(huge.ref.id)).toMatchObject({ ok: false, error: "too-large" });
    expect(await registry.readTableData(badJson.ref.id)).toMatchObject({ ok: false, error: "invalid-data" });
  });

  it("truncates datasets above 50,000 rows with structured truncated metadata", async () => {
    mkdirSync(tempRoot, { recursive: true });
    const bigCsv = join(tempRoot, "many.csv");
    const lines = ["x,y"];
    for (let i = 0; i < ARTIFACT_TABLE_MAX_ROWS + 25; i++) {
      lines.push(`${i},${i * 2}`);
    }
    writeFileSync(bigCsv, lines.join("\n"));

    const registry = new FileArtifactRegistry();
    const big = registry.register({ absolutePath: bigCsv, kind: "text", operation: "created" });
    const result = await registry.readTableData(big.ref.id);
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.totalRows).toBe(ARTIFACT_TABLE_MAX_ROWS + 25);
    expect(result.rows).toHaveLength(ARTIFACT_TABLE_MAX_ROWS);
  });

  it("handles mid-field quotes, duplicate headers, hex/leading-zero IDs, and sparse JSON columns beyond row 50", async () => {
    mkdirSync(tempRoot, { recursive: true });
    const tsvFile = join(tempRoot, "annotations.tsv");
    const jsonFile = join(tempRoot, "sparse.json");
    writeFileSync(
      tsvFile,
      [
        "gene\tnote\tnote\tsample_id\thex_id",
        'TP53\t3" UTR variant\tsecond\t-0123\t0x10',
        "EGFR\tnormal\tthird\t0042\t1.5e-3",
      ].join("\n"),
    );
    const sparseRows = Array.from({ length: 65 }, (_, i) =>
      i === 60 ? { gene: `G${i}`, score: i, lateAnnotation: "pathway-X" } : { gene: `G${i}`, score: i },
    );
    writeFileSync(jsonFile, JSON.stringify(sparseRows));

    const registry = new FileArtifactRegistry();
    const tsv = registry.register({ absolutePath: tsvFile, kind: "text", operation: "created" });
    const json = registry.register({ absolutePath: jsonFile, kind: "text", operation: "created" });

    const tsvResult = await registry.readTableData(tsv.ref.id);
    expect(tsvResult).toEqual({
      ok: true,
      columns: ["gene", "note", "note_2", "sample_id", "hex_id"],
      rows: [
        { gene: "TP53", note: '3" UTR variant', note_2: "second", sample_id: "-0123", hex_id: "0x10" },
        { gene: "EGFR", note: "normal", note_2: "third", sample_id: "0042", hex_id: 0.0015 },
      ],
      totalRows: 2,
      truncated: false,
    });

    const jsonResult = await registry.readTableData(json.ref.id);
    expect(jsonResult.ok).toBe(true);
    expect(jsonResult.columns).toContain("lateAnnotation");
    expect(jsonResult.rows?.[60]).toEqual({ gene: "G60", score: 60, lateAnnotation: "pathway-X" });
  });

  it("reads registered image artifacts as data URLs and rejects invalid requests or non-images", async () => {
    mkdirSync(tempRoot, { recursive: true });
    const pngFile = join(tempRoot, "细菌检出谱_专业图.png");
    const txtFile = join(tempRoot, "notes.txt");
    const pngBytes = Buffer.from("89504e470d0a1a0a", "hex");
    writeFileSync(pngFile, pngBytes);
    writeFileSync(txtFile, "plain text");

    const registry = new FileArtifactRegistry();
    const img = registry.register({ absolutePath: pngFile, kind: "image", operation: "created" });
    const txt = registry.register({ absolutePath: txtFile, kind: "text", operation: "created" });

    expect(() => parseArtifactImageReadRequest({ id: "artifact_12345678", path: "/etc/passwd" })).toThrow(/opaque id/);
    expect(() => parseArtifactImageReadRequest({ id: "../etc/passwd" })).toThrow(/invalid/);

    expect(await registry.readImageData(img.ref.id)).toEqual({
      ok: true,
      mimeType: "image/png",
      dataUrl: `data:image/png;base64,${pngBytes.toString("base64")}`,
    });
    expect(await registry.readImageData(txt.ref.id)).toMatchObject({ ok: false, error: "unsupported" });
    expect(await registry.readImageData("artifact_missing01")).toMatchObject({ ok: false, error: "not-found" });
  });
});
