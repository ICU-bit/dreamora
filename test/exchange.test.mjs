// @ts-check
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createScope, MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

/** @param {import('node:test').TestContext} t */
function library(t) {
  // Node runs after-hooks in registration order. Close SQLite before removing its directory on Windows.
  /** @type {MemoryStore | undefined} */ let db;
  t.after(() => db?.close());
  const { filename } = temporaryDatabase(t);
  db = MemoryStore.open(filename);
  return { db, filename };
}

const sample = { memoryId: "a", eventId: "a1", body: "合成：导出前。", tags: ["甲"] };

test("source changes enforce the cumulative bound and never misreport a correction as an automatic replay", (t) => {
  const { db } = library(t);
  const sources = Array.from({ length: 128 }, (_, i) => ({ kind: /** @type {const} */ ("message"), id: `ref-${i}` }));
  db.create(projectA, { ...sample, sources });
  const change = { eventId: "a2", revision: 1, addSources: [{ kind: /** @type {const} */ ("manual"), id: "one-more" }] };
  assert.throws(() => db.correct(projectA, "a", change), { code: "INVALID_INPUT" });
  assert.equal(db.get(projectA, "a")?.revision, 1);
  assert.equal(db.correct(projectA, "a", { ...change, removeSources: sources.slice(0, 1) }).revision, 2);
  assert.throws(() => db.update(projectA, "a", change), { code: "EVENT_CONFLICT" });
  assert.equal(db.previewImport(projectA, db.exportJson(projectA)).unchanged, 1);
});

test("scoped JSON round-trip preserves revision, provenance, sources, index and bare tombstones", (t) => {
  const { db } = library(t);
  const { db: target, filename } = library(t);
  const space = createScope("workspace", projectA.id);
  const global = createScope("global", "user:$local");
  assert.throws(() => createScope("global", "user:other"), { code: "INVALID_SCOPE" });
  assert.throws(() => createScope("project", ""), { code: "INVALID_SCOPE" });
  db.create(projectA, sample);
  db.correct(projectA, "a", { eventId: "a2", revision: 1, body: "合成：中文导出。",
    addSources: [{ kind: "message", id: "a-ref" }, { kind: "message", id: "Z-ref" }] });
  db.create(projectA, { memoryId: "deleted", eventId: "d1", body: "旧正文", tags: ["已删标签"],
    sources: [{ kind: "message", id: "deleted-ref" }] });
  db.remove(projectA, "deleted", { revision: 1, eventId: "d2" });
  for (const scope of [space, global, projectB]) {
    const id = `excluded-${scope.kind}`;
    db.create(scope, { memoryId: id, eventId: id, body: "不应导出" });
  }
  const text = db.exportJson(projectA);
  assert.doesNotMatch(text, /旧正文|已删标签|deleted-ref|excluded|不应导出|导出前/);
  assert.equal(JSON.parse(text).records[0].writerKind, "manual");
  const preview = target.previewImport(projectA, text);
  assert.deepEqual(preview, { total: 2, sourceScope: projectA, targetScope: projectA, wouldInsert: 2, unchanged: 0, conflicts: [] });
  assert.deepEqual(target.list(projectA), []);
  assert.equal(target.importJson(projectA, text).inserted, 2);
  assert.equal(target.exportJson(projectA), text);
  const reversed = JSON.parse(text);
  reversed.records[0].sources.reverse();
  assert.equal(target.importJson(projectA, JSON.stringify(reversed)).unchanged, 2);
  assert.deepEqual(target.search(projectA, { query: "中文导出" }), db.list(projectA));
  assert.throws(() => target.create(projectA, { ...sample, eventId: "new-id", memoryId: "deleted" }), { code: "EVENT_CONFLICT" });
  target.close();
  const reopened = MemoryStore.open(filename);
  try {
    assert.equal(reopened.exportJson(projectA), text);
    assert.equal(reopened.correct(projectA, "a", { revision: 2, eventId: "a3", body: "合成：下次更正。" }).revision, 3);
  } finally { reopened.close(); }
});

test("scope mismatch, colliding IDs and stale previews never overwrite local state", (t) => {
  const { db } = library(t);
  const { db: target, filename } = library(t);
  db.create(projectA, sample);
  for (const id of ["b", "c", "d", "e"]) db.create(projectA, { ...sample, memoryId: id, eventId: id + 1 });
  const text = db.exportJson(projectA);
  assert.equal(target.previewImport(projectA, text).wouldInsert, 5);
  const wrong = target.importJson(projectB, text);
  assert.equal(wrong.inserted, 0);
  assert.equal(wrong.conflicts.length, 5);
  assert.ok(wrong.conflicts.every(c => c.reason === "scope-mismatch"));
  const concurrent = MemoryStore.open(filename);
  try {
    concurrent.create(projectA, sample);
    concurrent.remove(projectA, "a", { revision: 1, eventId: "a2" });
    concurrent.create(projectB, { ...sample, memoryId: "b", eventId: "other", body: "合成：另一范围" });
    concurrent.create(projectA, { ...sample, memoryId: "local", eventId: "c1" });
    concurrent.create(projectA, { ...sample, memoryId: "d", eventId: "d-new", body: "合成：保留更正" });
  } finally { concurrent.close(); }
  const result = target.importJson(projectA, text);
  assert.equal(result.inserted, 1);
  assert.deepEqual(result.conflicts.map(c => c.reason), ["different-record", "different-record", "event-id-conflict", "different-record"]);
  assert.equal(target.get(projectA, "a"), undefined);
  assert.equal(target.get(projectA, "b"), undefined);
  assert.equal(target.get(projectA, "d")?.body, "合成：保留更正");
  assert.equal(target.get(projectA, "e")?.revision, 1);
  db.remove(projectA, "e", { eventId: "e2", revision: 1 });
  assert.equal(target.importJson(projectA, db.exportJson(projectA)).inserted, 0);
  assert.equal(target.get(projectA, "e")?.revision, 1, "an imported deletion is not permission to erase a local memory");
});

test("malformed bundles and ambiguous identities are rejected before writes; Markdown is one-way", (t) => {
  const { db } = library(t);
  const { db: target } = library(t);
  db.create(projectA, { ...sample, body: "合成：阅读副本\n<img src='synthetic'>" });
  const bundle = JSON.parse(db.exportJson(projectA));
  const record = bundle.records[0];
  const md = db.exportMarkdown(projectA);
  assert.match(md, /\n    <img/);
  assert.throws(() => target.importJson(projectA, md), { code: "INVALID_INPUT" });
  assert.throws(() => target.importJson(projectA, "{"), { code: "INVALID_INPUT" });
  for (const invalid of [{ ...bundle, version: 2 }, { ...bundle, extra: true }, { ...bundle, sourceScope: {} },
    { ...bundle, records: [record, record] }, { ...bundle, records: [record, { ...record, memoryId: "b" }] },
    ...[{ body: "" }, { revision: 2 }, { createdAt: -1 }, { deleted: true, action: "delete", revision: 2 },
      { tags: [" invalid"] }, { writerKind: "actor" }, { sources: [{ kind: "message", id: "s", raw: "text" }] }]
      .map(patch => ({ ...bundle, records: [{ ...record, ...patch }] }))]) {
    assert.throws(() => target.previewImport(projectA, JSON.stringify(invalid)), { code: "INVALID_INPUT" });
    assert.throws(() => target.importJson(projectA, JSON.stringify(invalid)), { code: "INVALID_INPUT" });
  }
  assert.deepEqual(target.list(projectA), []);
  assert.equal(db.get(projectA, "a")?.revision, 1);
});

test("late import failure rolls back the entire batch, including FTS, events and references", (t) => {
  const { db } = library(t);
  const { db: target, filename } = library(t);
  db.create(projectA, { ...sample, sources: [{ kind: "manual", id: "first" }] });
  db.create(projectA, { ...sample, memoryId: "b", eventId: "b1", sources: [{ kind: "manual", id: "second" }] });
  const text = db.exportJson(projectA);
  const observer = new DatabaseSync(filename);
  try {
    observer.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON memory_evidence WHEN NEW.source_id = 'second'
      BEGIN SELECT RAISE(ABORT, 'synthetic import failure'); END`);
    assert.throws(() => target.importJson(projectA, text), /synthetic import failure/);
    for (const table of ["memories", "memory_events", "memory_evidence", "memory_search"]) {
      assert.equal(observer.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n, 0);
    }
    observer.exec("DROP TRIGGER fail_second");
    assert.equal(target.importJson(projectA, text).inserted, 2);
  } finally { observer.close(); }
});
