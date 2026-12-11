const assert = require("node:assert/strict");
const { readdirSync } = require("node:fs");
const { join, resolve } = require("node:path");

const archive = resolve(process.argv[2]);
assert.equal(process.arch, "arm64");
assert(readdirSync(archive).sort().join(",") === "node_modules,out,package.json", "Unexpected package contents");
assert(readdirSync(join(archive, "out")).sort().join(",") === "main,preload,renderer", "Unexpected build output");

// Use Electron's ABI to test the native addon shipped in the archive.
const Database = require(join(archive, "node_modules", "better-sqlite3"));
const db = new Database(":memory:");
try {
  assert.equal(db.prepare("SELECT 1 AS ok").get().ok, 1);
} finally {
  db.close();
}
console.log("ARM64 package contents and bundled SQLite verified");
