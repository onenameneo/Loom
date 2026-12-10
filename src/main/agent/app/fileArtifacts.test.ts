import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverArtifactPaths, operationFromArtifactDetails, persistedArtifactRecords } from "./fileArtifacts";

const root = join(process.cwd(), ".tmp-agent-artifact-test");

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("agent artifact extraction", () => {
  it("finds existing absolute files mentioned by an assistant", () => {
    mkdirSync(root, { recursive: true });
    const file = join(root, "hello-world.docx");
    writeFileSync(file, "doc");
    expect(discoverArtifactPaths(`已创建 ${file}。`)).toEqual([file]);
    expect(discoverArtifactPaths(`路径不存在 ${join(root, "missing.pdf")}`)).toEqual([]);
  });

  it("accepts only file-producing operations from tool details", () => {
    expect(operationFromArtifactDetails({ operation: "create" })).toBe("created");
    expect(operationFromArtifactDetails({ operation: "created" })).toBe("created");
    expect(operationFromArtifactDetails({ operation: "exported" })).toBe("exported");
    expect(operationFromArtifactDetails({ operation: "overwrite" })).toBe("updated");
    expect(operationFromArtifactDetails({ operation: "updated" })).toBe("updated");
    expect(operationFromArtifactDetails({ operation: "edit" })).toBe("updated");
    expect(operationFromArtifactDetails({ operation: "edit-all" })).toBe("updated");
    expect(operationFromArtifactDetails({ operation: "edit-one" })).toBe("updated");
    expect(operationFromArtifactDetails({ operation: "read" })).toBeUndefined();
  });

  it("keeps legacy message metadata readable and restores multiple artifact records", () => {
    expect(persistedArtifactRecords(undefined)).toEqual([]);
    expect(persistedArtifactRecords({ usage: { totalTokens: 4 } })).toEqual([]);
    const records = [
      { id: "artifact_12345678", absolutePath: "/tmp/a.txt", name: "a.txt" },
      { id: "artifact_abcdefgh", absolutePath: "/tmp/b.txt", name: "b.txt" },
    ];
    expect(persistedArtifactRecords({ fileArtifacts: records })).toEqual(records);
  });
});


it("discovers quoted and URL-encoded paths with spaces and parentheses", () => {
  mkdirSync(root, { recursive: true });
  const file = join(root, "my report (final).md");
  writeFileSync(file, "report");
  expect(discoverArtifactPaths("`" + file + "`")).toEqual([file]);
  expect(discoverArtifactPaths('[查看](<' + file + '>)')).toEqual([file]);
  expect(discoverArtifactPaths('[查看](file://' + encodeURI(file).replaceAll("(", "%28").replaceAll(")", "%29") + ')')).toEqual([file]);
});

it("discovers relative Markdown image paths inside baseDirs while rejecting traversal outside", () => {
  const workDir = join(root, "work");
  mkdirSync(workDir, { recursive: true });
  const chart = join(workDir, "细菌检出谱_专业图.png");
  const outside = join(root, "secret.png");
  writeFileSync(chart, "png");
  writeFileSync(outside, "png");
  expect(discoverArtifactPaths("![细菌检出谱三联专业图](细菌检出谱_专业图.png)", [workDir])).toEqual([chart]);
  expect(discoverArtifactPaths("![越界](../secret.png)", [workDir])).toEqual([]);
});
