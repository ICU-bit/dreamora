// @ts-check
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { MemoryError, MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

/** @typedef {import("../packages/core/dist/index.js").Scope} Scope */

/** @param {() => unknown} operation @param {import("../packages/core/dist/index.js").MemoryErrorCode} code */
function rejected(operation, code) {
  assert.throws(operation, (/** @type {unknown} */ error) => error instanceof MemoryError && error.code === code);
}

/** @param {string} filename */
function snapshot(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return {
      applicationId: db.prepare("PRAGMA application_id").get()?.application_id,
      userVersion: db.prepare("PRAGMA user_version").get()?.user_version,
      schema: db.prepare("SELECT name, type, sql FROM sqlite_schema ORDER BY name").all(),
    };
  } finally { db.close(); }
}

test("real SQLite: a separate Node process reopens and changes only its explicit project", (t) => {
  const { filename } = temporaryDatabase(t);
  const parent = MemoryStore.open(filename);
  try {
    parent.create(projectA, { memoryId: "decision-a", eventId: "create-a", body: "合成：甲项目使用 pnpm。" });
    parent.create(projectB, { memoryId: "decision-b", eventId: "create-b", body: "合成：乙项目使用 bun。" });
  } finally { parent.close(); }

  const script = fileURLToPath(new URL("./sqlite-cli.mjs", import.meta.url));
  childProcess.execFileSync(process.execPath, [script, filename], { stdio: "inherit", timeout: 30_000 });

  const reopened = MemoryStore.open(filename);
  try {
    assert.equal(reopened.get(projectA, "decision-a")?.body, "合成：本项目使用 npm。");
    assert.equal(reopened.search(projectA, { query: "pnpm" }).length, 0);
    assert.equal(reopened.search(projectA, { query: "npm" }).length, 1);
    assert.equal(reopened.get(projectB, "decision-a"), undefined);
    assert.equal(reopened.get(projectB, "decision-b")?.body, "合成：乙项目使用 bun。");
  } finally { reopened.close(); }
});

test("real SQLite: two connections reject stale revisions and deletion cannot be replayed into life", (t) => {
  const { filename } = temporaryDatabase(t);
  const first = MemoryStore.open(filename);
  try { first.create(projectA, { memoryId: "stale-target", eventId: "create-stale", body: "合成：版本一。", tags: ["old-tag"] }); }
  finally { first.close(); }
  const left = MemoryStore.open(filename);
  const right = MemoryStore.open(filename);
  try {
    assert.equal(left.get(projectA, "stale-target")?.revision, 1);
    const update = right.update(projectA, "stale-target", { eventId: "update-v2", revision: 1, body: "合成：版本二。", tags: ["new-tag"] });
    assert.equal(update.revision, 2);
    rejected(() => left.update(projectA, "stale-target", { eventId: "stale-update", revision: 1, body: "合成：旧任务。" }), "REVISION_CONFLICT");
    rejected(() => left.remove(projectA, "stale-target", { eventId: "stale-delete", revision: 1 }), "REVISION_CONFLICT");
    assert.equal(left.get(projectA, "stale-target")?.body, "合成：版本二。");
    assert.deepEqual(left.get(projectA, "stale-target")?.tags, ["new-tag"]);
    assert.equal(right.remove(projectA, "stale-target", { eventId: "delete-v3", revision: 2 }).revision, 3);
    assert.equal(left.get(projectA, "stale-target"), undefined);
    assert.equal(left.search(projectA, { query: "版本二" }).length, 0);
    rejected(() => left.create(projectA, { memoryId: "stale-target", eventId: "new-create", body: "合成：不复活。" }), "EVENT_CONFLICT");
    assert.equal(left.create(projectA, { memoryId: "stale-target", eventId: "create-stale", body: "合成：原事件重放。" }).outcome, "replayed");
    assert.equal(left.get(projectA, "stale-target"), undefined);
  } finally { left.close(); right.close(); }

  const reopened = MemoryStore.open(filename);
  try {
    assert.deepEqual(reopened.update(projectA, "stale-target", { eventId: "update-v2", revision: 1, body: "合成：版本二。" }),
      { outcome: "replayed", revision: 2 });
    assert.equal(reopened.remove(projectA, "stale-target", { eventId: "delete-v3", revision: 2 }).outcome, "replayed");
    rejected(() => reopened.create(projectA, { memoryId: "different", eventId: "create-stale", body: "合成：已处理事件。" }), "EVENT_CONFLICT");
    rejected(() => reopened.create(projectB, { memoryId: "stale-target", eventId: "new-id", body: "合成：不复活。" }), "EVENT_CONFLICT");
    rejected(() => reopened.update(projectA, "stale-target", { eventId: "new-edit", revision: 3, body: "合成：不复活。" }), "MEMORY_DELETED");
    assert.deepEqual(reopened.list(projectA), []);
  } finally { reopened.close(); }

  const raw = new DatabaseSync(filename, { readOnly: true });
  try {
    const row = raw.prepare("SELECT body, tags_json, is_deleted, revision FROM memories WHERE memory_id = ?").get("stale-target");
    assert.deepEqual({ ...row }, { body: null, tags_json: null, is_deleted: 1, revision: 3 });
    const events = raw.prepare("SELECT event_id, action, revision FROM memory_events WHERE memory_id = ? ORDER BY revision").all("stale-target");
    assert.deepEqual(events.map(e => [e.event_id, e.action, e.revision]), [
      ["create-stale", "create", 1], ["update-v2", "update", 2], ["delete-v3", "delete", 3],
    ]);
  } finally { raw.close(); }
});

test("real SQLite: body and tags roll back together when the event transaction fails", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "rollback-target", eventId: "rollback-create", body: "合成：保留原文。", tags: ["before"] });
    const raw = new DatabaseSync(filename);
    try {
      raw.exec(`CREATE TRIGGER reject_synthetic_event BEFORE INSERT ON memory_events
        WHEN NEW.event_id = 'explode' BEGIN SELECT RAISE(ABORT, 'synthetic event failure'); END`);
    } finally { raw.close(); }
    assert.throws(() => db.update(projectA, "rollback-target", { eventId: "explode", revision: 1,
      body: "合成：未提交正文。", tags: ["after"] }), /synthetic event failure/);
    assert.deepEqual(db.get(projectA, "rollback-target"), {
      scope: projectA, memoryId: "rollback-target", eventId: "rollback-create", revision: 1,
      body: "合成：保留原文。", tags: ["before"], sources: [],
    });
    const cleanup = new DatabaseSync(filename);
    try { cleanup.exec("DROP TRIGGER reject_synthetic_event"); }
    finally { cleanup.close(); }
    assert.equal(db.update(projectA, "rollback-target", { eventId: "explode", revision: 1,
      body: "合成：可重试。", tags: ["after"] }).revision, 2);
  } finally { db.close(); }
});

test("a competing writer lock fails without poisoning the connection", (t) => {
  const { filename } = temporaryDatabase(t);
  const first = MemoryStore.open(filename);
  first.create(projectA, { memoryId: "lock-target", eventId: "lock-create", body: "合成：锁前内容。" });
  const second = MemoryStore.open(filename);
  const locker = new DatabaseSync(filename);
  try {
    locker.exec("BEGIN IMMEDIATE");
    const change = { eventId: "lock-retry", revision: 1, body: "合成：锁后重试。" };
    const reader = MemoryStore.open(filename);
    try { assert.equal(reader.get(projectA, "lock-target")?.revision, 1); }
    finally { reader.close(); }
    rejected(() => second.update(projectA, "lock-target", change), "DATABASE_BUSY");
    locker.exec("ROLLBACK");
    assert.deepEqual(second.update(projectA, "lock-target", change), { outcome: "written", revision: 2 });
    assert.equal(second.get(projectA, "lock-target")?.body, "合成：锁后重试。");
  } finally {
    if (locker.isTransaction) locker.exec("ROLLBACK");
    locker.close();
    second.close();
    first.close();
  }
});

test("an interrupted SQLite writer is recovered without applying its uncommitted body", (t) => {
  const { filename } = temporaryDatabase(t);
  const initial = MemoryStore.open(filename);
  initial.create(projectA, { memoryId: "crash-target", eventId: "crash-create", body: "合成：中断前内容。" });
  initial.close();

  const script = fileURLToPath(new URL("./sqlite-crash.mjs", import.meta.url));
  childProcess.execFileSync(process.execPath, [script, filename], { stdio: "inherit", timeout: 30_000 });

  const recovered = MemoryStore.open(filename);
  try {
    assert.equal(recovered.get(projectA, "crash-target")?.body, "合成：中断前内容。");
    assert.equal(recovered.update(projectA, "crash-target", { eventId: "crash-retry", revision: 1, body: "合成：恢复后重试。" }).revision, 2);
  } finally { recovered.close(); }
});

test("literal search keeps quote, slash and newline characters intact", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    const body = "合成：引号 \"双引号\"、反斜线 \\ 与换行\n继续。";
    db.create(projectA, { memoryId: "quoted", eventId: "quoted-event", body });
    db.create(projectA, { memoryId: "case-sensitive", eventId: "case-event", body: "Synthetic: SQLite stays case-sensitive." });
    assert.equal(db.search(projectA, { query: "\"双引号\"" })[0]?.memoryId, "quoted");
    assert.equal(db.search(projectA, { query: "反斜线 \\" })[0]?.memoryId, "quoted");
    assert.equal(db.search(projectA, { query: "换行\n继续" })[0]?.memoryId, "quoted");
    assert.equal(db.search(projectA, { query: "SQLite" })[0]?.memoryId, "case-sensitive");
    assert.deepEqual(db.search(projectA, { query: "sqlite" }), []);
    for (const query of ['\\"双引号\\"', "反斜线 \\\\", "换行\\n继续", "%", "_", "' OR 1=1 --"]) {
      assert.deepEqual(db.search(projectA, { query }), []);
    }
    assert.equal(db.search(projectB, { query: "双引号" }).length, 0);
    assert.equal(db.search(projectA, { query: "不存在" }).length, 0);
  } finally { db.close(); }
});

test("foreign and unsupported files are rejected without changing their schema or rows", (t) => {
  const { dir } = temporaryDatabase(t);
  const foreign = join(dir, "foreign.sqlite");
  const unsupported = join(dir, "unsupported.sqlite");
  const empty = join(dir, "empty.sqlite");
  const raw = new DatabaseSync(foreign);
  try { raw.exec("CREATE TABLE outside_data (body TEXT); INSERT INTO outside_data VALUES ('synthetic foreign content')"); }
  finally { raw.close(); }
  if (process.platform !== "win32") chmodSync(foreign, 0o600);
  const beforeForeign = snapshot(foreign);
  const bytes = readFileSync(foreign);
  rejected(() => MemoryStore.open(foreign), "DATABASE_FORMAT");
  assert.deepEqual(snapshot(foreign), beforeForeign);
  assert.deepEqual(readFileSync(foreign), bytes);

  writeFileSync(empty, "", { mode: 0o600 });
  const beforeEmpty = readFileSync(empty);
  rejected(() => MemoryStore.open(empty), "DATABASE_FORMAT");
  assert.deepEqual(readFileSync(empty), beforeEmpty, "existing empty files are not initialized or rewritten");

  const valid = MemoryStore.open(unsupported);
  valid.close();
  const rawUnsupported = new DatabaseSync(unsupported);
  try { rawUnsupported.exec("PRAGMA user_version = 99"); }
  finally { rawUnsupported.close(); }
  const beforeUnsupported = snapshot(unsupported);
  rejected(() => MemoryStore.open(unsupported), "DATABASE_FORMAT");
  assert.deepEqual(snapshot(unsupported), beforeUnsupported);

  const wrong = new DatabaseSync(unsupported);
  try { wrong.exec("PRAGMA user_version = 1; ALTER TABLE memories ADD COLUMN unexpected TEXT"); }
  finally { wrong.close(); }
  const drifted = readFileSync(unsupported);
  rejected(() => MemoryStore.open(unsupported), "DATABASE_FORMAT");
  assert.deepEqual(readFileSync(unsupported), drifted);
});

test("a version-one library migrates to the current format without losing memories", (t) => {
  const { filename } = temporaryDatabase(t);
  const current = MemoryStore.open(filename);
  current.close();
  const legacy = new DatabaseSync(filename);
  try {
    const currentEventSql = legacy.prepare("SELECT sql FROM sqlite_schema WHERE name = 'memory_events'").get()?.sql;
    if (typeof currentEventSql !== "string") throw new Error("missing current event schema");
    const legacyEventSql = currentEventSql.replace(
      /,\s*created_at INTEGER NOT NULL DEFAULT 0 CHECK \(created_at >= 0\),\s*writer_kind TEXT NOT NULL CHECK \(writer_kind IN \('automatic', 'manual', 'legacy'\)\)/u, "");
    assert.notEqual(legacyEventSql, currentEventSql);
    legacy.exec("DROP TABLE memory_search; DROP INDEX evidence_by_memory; DROP TABLE memory_evidence; PRAGMA foreign_keys = OFF; BEGIN; ALTER TABLE memory_events RENAME TO memory_events_v2;");
    legacy.exec(`${legacyEventSql};`);
    legacy.exec("INSERT INTO memory_events (event_id, memory_id, action, revision) SELECT event_id, memory_id, action, revision FROM memory_events_v2; DROP TABLE memory_events_v2; PRAGMA user_version = 1; COMMIT; PRAGMA foreign_keys = ON;");
    legacy.prepare("INSERT INTO memories (memory_id, scope_kind, scope_id, revision, body, tags_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run("legacy-memory", "project", projectA.id, 1, "合成：迁移后仍存在。", "[]");
    legacy.prepare("INSERT INTO memory_events (event_id, memory_id, action, revision) VALUES (?, ?, ?, ?)")
      .run("legacy-create", "legacy-memory", "create", 1);
  } finally { legacy.close(); }

  const db = MemoryStore.open(filename);
  try {
    assert.equal(db.get(projectA, "legacy-memory")?.body, "合成：迁移后仍存在。");
    assert.deepEqual(db.search(projectA, { query: "迁移后" }).map(memory => memory.memoryId), ["legacy-memory"]);
    assert.equal(db.update(projectA, "legacy-memory", { eventId: "legacy-update", revision: 1, body: "合成：迁移后可继续写入。" }).revision, 2);
  } finally { db.close(); }
  const migrated = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(migrated.prepare("PRAGMA user_version").get()?.user_version, 4);
    assert.equal(migrated.prepare("SELECT created_at FROM memory_events WHERE event_id = ?").get("legacy-create")?.created_at, 0);
    assert.equal(migrated.prepare("SELECT writer_kind FROM memory_events WHERE event_id = ?").get("legacy-create")?.writer_kind, "legacy");
  } finally { migrated.close(); }
});

test("version-two libraries migrate event provenance while preserving event timestamps", (t) => {
  const { filename } = temporaryDatabase(t);
  const current = MemoryStore.open(filename);
  current.create(projectA, { memoryId: "v2-memory", eventId: "v2-create", body: "合成：v2 内容。" });
  current.close();
  const legacy = new DatabaseSync(filename);
  const createdAt = 1720000000000;
  try {
    const currentEventSql = legacy.prepare("SELECT sql FROM sqlite_schema WHERE name = 'memory_events'").get()?.sql;
    if (typeof currentEventSql !== "string") throw new Error("missing current event schema");
    const v2EventSql = currentEventSql.replace(
      /,\s*writer_kind TEXT NOT NULL CHECK \(writer_kind IN \('automatic', 'manual', 'legacy'\)\)/u, "");
    assert.notEqual(v2EventSql, currentEventSql);
    legacy.exec("DROP TABLE memory_search; DROP INDEX evidence_by_memory; DROP TABLE memory_evidence");
    legacy.exec("ALTER TABLE memory_events RENAME TO memory_events_v3");
    legacy.exec(v2EventSql);
    legacy.exec("INSERT INTO memory_events (event_id, memory_id, action, revision, created_at) SELECT event_id, memory_id, action, revision, created_at FROM memory_events_v3; DROP TABLE memory_events_v3; PRAGMA user_version = 2");
    legacy.prepare("UPDATE memory_events SET created_at=? WHERE event_id=?").run(createdAt, "v2-create");
  } finally { legacy.close(); }

  const migrated = MemoryStore.open(filename);
  try {
    assert.equal(migrated.get(projectA, "v2-memory")?.body, "合成：v2 内容。");
    assert.deepEqual(migrated.get(projectA, "v2-memory")?.sources, []);
    assert.deepEqual(migrated.search(projectA, { query: "v2 内容" }).map(memory => memory.memoryId), ["v2-memory"]);
  } finally { migrated.close(); }
  const verify = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(verify.prepare("PRAGMA user_version").get()?.user_version, 4);
    const migratedEvent = verify.prepare("SELECT created_at, writer_kind FROM memory_events WHERE event_id = ?").get("v2-create");
    assert.deepEqual({ ...migratedEvent }, { created_at: createdAt, writer_kind: "legacy" });
  } finally { verify.close(); }
});

test("an inconsistent v2 database fails snapshot validation before DDL and can be retried after repair", (t) => {
  const { filename } = temporaryDatabase(t);
  const current = MemoryStore.open(filename);
  current.create(projectA, { memoryId: "migration-retry", eventId: "migration-retry-create", body: "合成：迁移恢复。" });
  current.close();
  const legacy = new DatabaseSync(filename);
  try {
    const currentEventSql = legacy.prepare("SELECT sql FROM sqlite_schema WHERE name = 'memory_events'").get()?.sql;
    if (typeof currentEventSql !== "string") throw new Error("missing current event schema");
    const v2EventSql = currentEventSql.replace(
      /,\s*writer_kind TEXT NOT NULL CHECK \(writer_kind IN \('automatic', 'manual', 'legacy'\)\)/u, "");
    legacy.exec("DROP TABLE memory_search; DROP INDEX evidence_by_memory; DROP TABLE memory_evidence; ALTER TABLE memory_events RENAME TO memory_events_v3");
    legacy.exec(v2EventSql);
    legacy.exec("INSERT INTO memory_events (event_id, memory_id, action, revision, created_at) SELECT event_id, memory_id, action, revision, created_at FROM memory_events_v3; DROP TABLE memory_events_v3; PRAGMA user_version = 2");
    legacy.exec("PRAGMA foreign_keys = OFF; DELETE FROM memories WHERE memory_id = 'migration-retry'");
  } finally { legacy.close(); }

  const before = snapshot(filename);
  rejected(() => MemoryStore.open(filename), "DATABASE_FORMAT");
  assert.deepEqual(snapshot(filename), before, "failed migration must roll back schema and user_version");
  const repair = new DatabaseSync(filename);
  try {
    repair.exec("PRAGMA foreign_keys = OFF");
    repair.prepare("INSERT INTO memories (memory_id, scope_kind, scope_id, revision, body, tags_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run("migration-retry", "project", projectA.id, 1, "合成：迁移恢复。", "[]");
  } finally { repair.close(); }

  const migrated = MemoryStore.open(filename);
  try { assert.equal(migrated.get(projectA, "migration-retry")?.body, "合成：迁移恢复。"); }
  finally { migrated.close(); }
});

test("source links are scoped through memories and manual corrections are versioned", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "source-memory", eventId: "source-create", body: "合成：初始内容。",
      sources: [{ kind: "message", id: "opaque-session-message-1" }] });
    assert.deepEqual(db.get(projectA, "source-memory")?.sources, [{ kind: "message", id: "opaque-session-message-1" }]);
    assert.equal(db.get(projectB, "source-memory"), undefined);

    db.update(projectA, "source-memory", { eventId: "source-add", revision: 1,
      addSources: [{ kind: "import", id: "opaque-export-record-7" }] });
    assert.deepEqual(db.get(projectA, "source-memory")?.sources, [
      { kind: "import", id: "opaque-export-record-7" }, { kind: "message", id: "opaque-session-message-1" },
    ]);

    db.correct(projectA, "source-memory", { eventId: "source-correct", revision: 2,
      body: "合成：人工更正后的内容。", removeSources: [{ kind: "message", id: "opaque-session-message-1" }] });
    assert.deepEqual(db.get(projectA, "source-memory"), {
      scope: projectA, memoryId: "source-memory", eventId: "source-correct", revision: 3,
      body: "合成：人工更正后的内容。", tags: [], sources: [{ kind: "import", id: "opaque-export-record-7" }],
    });
    rejected(() => db.update(projectA, "source-memory", { eventId: "queued-old-write", revision: 2,
      body: "合成：旧后台任务不能覆盖更正。" }), "REVISION_CONFLICT");
    const reopened = MemoryStore.open(filename);
    try { assert.deepEqual(reopened.get(projectA, "source-memory")?.sources, [{ kind: "import", id: "opaque-export-record-7" }]); }
    finally { reopened.close(); }

    assert.equal(db.update(projectA, "source-memory", { eventId: "source-add", revision: 1,
      addSources: [{ kind: "manual", id: "opaque-replay-must-not-add" }] }).outcome, "replayed");
    assert.deepEqual(db.get(projectA, "source-memory")?.sources, [{ kind: "import", id: "opaque-export-record-7" }]);

    const raw = new DatabaseSync(filename, { readOnly: true });
    try { assert.equal(raw.prepare("SELECT writer_kind FROM memory_events WHERE event_id = ?").get("source-correct")?.writer_kind, "manual"); }
    finally { raw.close(); }

    db.remove(projectA, "source-memory", { eventId: "source-delete", revision: 3 });
    assert.equal(db.get(projectA, "source-memory"), undefined);
    assert.equal(db.list(projectA).length, 0);
    const deleted = new DatabaseSync(filename, { readOnly: true });
    try {
      assert.equal(deleted.prepare("SELECT count(*) AS n FROM memory_evidence WHERE memory_id = ?").get("source-memory")?.n, 0);
      assert.equal(deleted.prepare("SELECT body, is_deleted FROM memories WHERE memory_id = ?").get("source-memory")?.is_deleted, 1);
    } finally { deleted.close(); }
    rejected(() => db.update(projectA, "source-memory", { eventId: "source-late", revision: 4,
      addSources: [{ kind: "manual", id: "opaque-late" }] }), "MEMORY_DELETED");
  } finally { db.close(); }
});

test("an evidence insert failure rolls back body, event and search index", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "source-rollback", eventId: "source-rollback-create", body: "合成：旧内容。",
      sources: [{ kind: "manual", id: "opaque-before" }] });
    const raw = new DatabaseSync(filename);
    try { raw.exec("CREATE TRIGGER reject_synthetic_evidence BEFORE INSERT ON memory_evidence WHEN NEW.source_id = 'opaque-after' BEGIN SELECT RAISE(ABORT, 'synthetic evidence failure'); END"); }
    finally { raw.close(); }
    assert.throws(() => db.correct(projectA, "source-rollback", { eventId: "source-explode", revision: 1,
      body: "合成：不能提交。", addSources: [{ kind: "message", id: "opaque-after" }],
      removeSources: [{ kind: "manual", id: "opaque-before" }] }), /synthetic evidence failure/);
    assert.deepEqual(db.get(projectA, "source-rollback"), {
      scope: projectA, memoryId: "source-rollback", eventId: "source-rollback-create", revision: 1,
      body: "合成：旧内容。", tags: [], sources: [{ kind: "manual", id: "opaque-before" }],
    });
    assert.deepEqual(db.search(projectA, { query: "旧内容。" }).map(memory => memory.memoryId), ["source-rollback"]);
    assert.deepEqual(db.search(projectA, { query: "不能提交" }), []);
  } finally { db.close(); }
});

test("a blocked rollback journal makes initial creation fail without leaving a reserved file", (t) => {
  const { filename } = temporaryDatabase(t);
  mkdirSync(`${filename}-journal`);
  rejected(() => MemoryStore.open(filename), "DATABASE_FORMAT");
  assert.equal(existsSync(filename), false);
  assert.equal(existsSync(`${filename}-journal`), true);
});

test("POSIX existing libraries must not be group/world accessible", { skip: process.platform === "win32" && "POSIX modes only" }, (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  db.close();
  chmodSync(filename, 0o644);
  rejected(() => MemoryStore.open(filename), "DATABASE_LOCATION");
  chmodSync(filename, 0o600);
  const reopened = MemoryStore.open(filename);
  reopened.close();
});

test("repository descendants cannot become test database paths", (t) => {
  const { filename } = temporaryDatabase(t);
  const candidate = join(fileURLToPath(new URL("..", import.meta.url)), `synthetic-rejected-${process.pid}-${Date.now()}.sqlite`);
  assert.equal(existsSync(candidate), false);
  rejected(() => MemoryStore.open(candidate), "DATABASE_LOCATION");
  assert.equal(existsSync(candidate), false);
  const db = MemoryStore.open(filename);
  try { assert.equal(db.list(projectA).length, 0); }
  finally { db.close(); }
});

test("the default library uses an isolated user-data subdirectory", (t) => {
  const { dir } = temporaryDatabase(t);
  const db = MemoryStore.openDefault({ dataDirectory: dir });
  try {
    db.create(projectA, { memoryId: "default-path", eventId: "default-create", body: "合成：默认位置。" });
    assert.equal(db.get(projectA, "default-path")?.body, "合成：默认位置。");
  } finally { db.close(); }
  assert.equal(existsSync(join(dir, "Dreamora", "memory.sqlite")), true);
  const reopened = MemoryStore.openDefault({ dataDirectory: dir });
  try { assert.equal(reopened.list(projectB).length, 0); }
  finally { reopened.close(); }
});

test("default path construction rejects repository roots before creating folders", () => {
  const repository = fileURLToPath(new URL("..", import.meta.url));
  rejected(() => MemoryStore.openDefault({ dataDirectory: repository }), "DATABASE_LOCATION");
  assert.equal(existsSync(join(repository, "Dreamora")), false);
});

test("each operation requires an exact explicit scope and closed stores fail", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  /** @type {Scope} */ const workspace = { kind: "workspace", id: projectA.id };
  /** @type {Scope} */ const global = { kind: "global", id: "user:$local" };
  db.create(projectA, { memoryId: "scope-test", eventId: "scope-create", body: "合成：只属于甲项目。" });
  db.create(workspace, { memoryId: "workspace-test", eventId: "workspace-create", body: "合成：只属于工作区。" });
  db.create(global, { memoryId: "global-test", eventId: "global-create", body: "合成：显式全局内容。" });
  assert.equal(db.get(projectB, "scope-test"), undefined);
  assert.equal(db.get(workspace, "workspace-test")?.scope.kind, "workspace");
  assert.equal(db.get(global, "global-test")?.scope.kind, "global");
  assert.equal(db.list(projectB).length, 0);
  assert.equal(db.search(projectB, { query: "只属于甲" }).length, 0);
  rejected(() => db.update(projectB, "scope-test", { eventId: "foreign-update", revision: 1, body: "合成：越界。" }), "NOT_FOUND");
  rejected(() => db.create(projectB, { memoryId: "other", eventId: "scope-create", body: "合成：越界。" }), "EVENT_CONFLICT");
  for (const value of [undefined, null, {}, { kind: "project" }, { kind: "project", id: " " },
    { kind: "global", id: "wrong" }, { kind: "workspace", id: "" }, { ...projectA, fallback: global }]) {
    const scope = /** @type {Scope} */ (value);
    rejected(() => db.list(scope), "INVALID_SCOPE");
    rejected(() => db.get(scope, "global-test"), "INVALID_SCOPE");
    rejected(() => db.search(scope, { query: "合成" }), "INVALID_SCOPE");
    rejected(() => db.create(scope, { memoryId: "bad", eventId: "bad", body: "合成：越界。" }), "INVALID_SCOPE");
    rejected(() => db.update(scope, "global-test", { revision: 1, eventId: "edit", body: "合成：越界。" }), "INVALID_SCOPE");
    rejected(() => db.remove(scope, "global-test", { revision: 1, eventId: "delete" }), "INVALID_SCOPE");
  }
  rejected(() => db.create(projectA, { memoryId: "bad-id", eventId: "", body: "合成。" }), "INVALID_INPUT");
  rejected(() => db.update(projectA, "scope-test", { eventId: "empty-edit", revision: 1 }), "INVALID_INPUT");
  rejected(() => db.search(projectA, { query: "合成", limit: 0 }), "INVALID_INPUT");
  assert.deepEqual(db.list(global).map(m => m.eventId), ["global-create"]);
  db.close();
  rejected(() => db.list(projectA), "CLOSED");
});
