// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

const acknowledge = /** @type {const} */ ({ acknowledgeRollback: true });

/** @param {string} filename */
function seed(filename) {
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "id-a", eventId: "create-a", body: "合成：原值。" });
    db.correct(projectA, "id-a", { eventId: "correct-a", revision: 1, body: "合成：校验备份。",
      addSources: [{ kind: "manual", id: "manual-1" }] });
    db.create(projectB, { memoryId: "id-b", eventId: "create-b", body: "合成：乙项目。" });
    db.create(projectA, { memoryId: "removed", eventId: "create-old", body: "合成：已删除内容。" });
    db.remove(projectA, "removed", { revision: 1, eventId: "delete-old" });
  } finally { db.close(); }
}

/** @param {string} filename */
function makeV3(filename) {
  seed(filename);
  const db = new DatabaseSync(filename);
  try { db.exec("DROP TABLE memory_search; PRAGMA user_version=3"); }
  finally { db.close(); }
}

test("backup includes all scopes and historical event IDs; restore needs acknowledgement and a new file", (t) => {
  const { dir, filename } = temporaryDatabase(t);
  seed(filename);
  const backup = join(dir, "backup.sqlite"), copy = join(dir, "restored.sqlite");
  const db = MemoryStore.open(filename);
  try {
    db.backupTo(backup);
    const bytes = readFileSync(backup);
    db.remove(projectA, "id-a", { revision: 2, eventId: "after-backup" });
    assert.throws(() => db.backupTo(backup), { code: "DATABASE_LOCATION" });
    assert.throws(() => MemoryStore.restoreBackup(backup, filename, acknowledge), { code: "DATABASE_LOCATION" });
    // @ts-expect-error A caller at the JS boundary must acknowledge rollback too.
    assert.throws(() => MemoryStore.restoreBackup(backup, copy, {}), { code: "INVALID_INPUT" });
    assert.equal(existsSync(copy), false);
    MemoryStore.restoreBackup(backup, copy, acknowledge);
    const restored = MemoryStore.open(copy);
    try {
      assert.deepEqual(restored.search(projectA, { query: "校验备份" })[0]?.sources, [{ kind: "manual", id: "manual-1" }]);
      assert.equal(restored.get(projectB, "id-b")?.body, "合成：乙项目。");
      assert.deepEqual(restored.search(projectA, { query: "已删除内容" }), []);
      assert.equal(restored.create(projectA, { memoryId: "removed", eventId: "create-old", body: "合成：不能复活。" }).outcome, "replayed");
      assert.equal(restored.get(projectA, "removed"), undefined);
      assert.equal(restored.get(projectA, "id-a")?.revision, 2);
      assert.equal(db.get(projectA, "id-a"), undefined);
    } finally { restored.close(); }
    assert.deepEqual(readFileSync(backup), bytes);
    assert.equal(readdirSync(dir).length, 3);
  } finally { db.close(); }
  assert.throws(() => db.backupTo(copy), { code: "CLOSED" });
});

test("foreign, missing, inconsistent or occupied snapshot paths never publish or overwrite data", (t) => {
  const { dir, filename } = temporaryDatabase(t);
  const target = join(dir, "output.sqlite");
  const restore = () => MemoryStore.restoreBackup(filename, target, acknowledge);
  assert.throws(restore, { code: "DATABASE_LOCATION" });
  assert.equal(existsSync(filename), false);
  const foreign = join(dir, "foreign.sqlite");
  writeFileSync(foreign, "", { mode: 0o600 });
  assert.throws(() => MemoryStore.restoreBackup(foreign, target, acknowledge), { code: "DATABASE_FORMAT" });
  seed(filename);
  const raw = new DatabaseSync(filename);
  try { raw.exec("DELETE FROM memory_search WHERE memory_id='id-a'"); }
  finally { raw.close(); }
  assert.throws(restore, { code: "DATABASE_FORMAT" });
  assert.deepEqual(readdirSync(dir).sort(), ["foreign.sqlite", "synthetic-memory.sqlite"]);
  writeFileSync(target, "keep");
  assert.throws(restore, { code: "DATABASE_LOCATION" });
  assert.equal(readFileSync(target, "utf8"), "keep");
});

test("v3 migration first preserves a verified v3 snapshot and rebuilds only live FTS rows", (t) => {
  const { dir, filename } = temporaryDatabase(t);
  makeV3(filename);
  const db = MemoryStore.open(filename);
  try {
    assert.equal(db.search(projectA, { query: "校验备份" })[0]?.revision, 2);
    assert.equal(db.search(projectB, { query: "校验备份" }).length, 0);
    assert.equal(db.search(projectA, { query: "已删除内容" }).length, 0);
  } finally { db.close(); }
  MemoryStore.open(filename).close();
  const backups = readdirSync(dir).filter(path => path.includes(".pre-v3-"));
  assert.equal(backups.length, 1);
  const old = new DatabaseSync(join(dir, String(backups[0])), { readOnly: true });
  try {
    assert.equal(old.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.equal(old.prepare("SELECT count(*) AS n FROM memory_events").get()?.n, 5);
    assert.equal(old.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get(), undefined);
  } finally { old.close(); }
});

test("an exception after DDL and user_version causes an immediate rollback and safe retry", (t) => {
  const { dir, filename } = temporaryDatabase(t);
  makeV3(filename);
  const script = fileURLToPath(new URL("./migration-crash.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [script, filename, "throw"], { stdio: "inherit", timeout: 30_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 74);
  assert.equal(existsSync(filename + "-journal"), false);
  assert.equal(readdirSync(dir).filter(path => path.includes(".pre-v3-")).length, 1);
  const old = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(old.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.equal(old.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get(), undefined);
    assert.equal(old.prepare("SELECT count(*) AS n FROM memory_events").get()?.n, 5);
  } finally { old.close(); }
  MemoryStore.open(filename).close();
});

test("interrupted migration retains the prior snapshot and retries without losing a revision", (t) => {
  const { dir, filename } = temporaryDatabase(t);
  makeV3(filename);
  const script = fileURLToPath(new URL("./migration-crash.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [script, filename], { stdio: "inherit", timeout: 30_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 73, "child stopped inside the migration before COMMIT");
  assert.equal(readdirSync(dir).filter(path => path.includes(".pre-v3-")).length, 1);
  assert.equal(existsSync(filename + "-journal"), true);
  const reader = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.throws(() => reader.prepare("PRAGMA user_version").get(), { errcode: 776 });
  } finally { reader.close(); }
  const db = MemoryStore.open(filename);
  try {
    assert.equal(db.get(projectA, "id-a")?.revision, 2);
    assert.equal(db.get(projectA, "removed"), undefined);
    assert.equal(db.search(projectA, { query: "校验备份" })[0]?.memoryId, "id-a");
    assert.equal(db.correct(projectA, "id-a", { eventId: "retry", revision: 2, body: "合成：可继续写入。" }).revision, 3);
  } finally { db.close(); }
  assert.equal(readdirSync(dir).filter(path => path.includes(".pre-v3-")).length, 2);
});
