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
      body: "合成：保留原文。", tags: ["before"],
    });
    const cleanup = new DatabaseSync(filename);
    try { cleanup.exec("DROP TRIGGER reject_synthetic_event"); }
    finally { cleanup.close(); }
    assert.equal(db.update(projectA, "rollback-target", { eventId: "explode", revision: 1,
      body: "合成：可重试。", tags: ["after"] }).revision, 2);
  } finally { db.close(); }
});

test("literal search keeps quote, slash and newline characters intact", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    const body = "合成：引号 \"双引号\"、反斜线 \\ 与换行\n继续。";
    db.create(projectA, { memoryId: "quoted", eventId: "quoted-event", body });
    assert.equal(db.search(projectA, { query: "\"双引号\"" })[0]?.memoryId, "quoted");
    assert.equal(db.search(projectA, { query: "反斜线 \\" })[0]?.memoryId, "quoted");
    assert.equal(db.search(projectA, { query: "换行\n继续" })[0]?.memoryId, "quoted");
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
  try { rawUnsupported.exec("PRAGMA user_version = 2"); }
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
