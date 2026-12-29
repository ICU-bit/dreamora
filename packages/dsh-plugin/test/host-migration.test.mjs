// @ts-check
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";

// Vendored DSH Cordis `const enum FiberState`: PENDING=0, LOADING=1, ACTIVE=2, FAILED=3, DISPOSED=4, UNLOADING=5.
const FIBER_STATE_ACTIVE = 2;
const FIBER_FAILED_OR_CLEANING_STATES = [3, 4, 5];
import ToolsService from "@deepseek-ai/dsh-tools";
import * as nativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import { MemoryStore } from "../../core/dist/index.js";
import * as dreamoraPlugin from "../dist/index.js";

/** @type {import("../../core/dist/index.js").Scope} */
const scope = { kind: "project", id: "synthetic-host-migration-项目" };

/**
 * Build a real v3 database (user_version=3, memory_search dropped) with live and tombstoned records.
 * @param {string} filename
 */
function makeV3Database(filename) {
  const db = MemoryStore.open(filename);
  try {
    db.create(scope, { memoryId: "m-host-1", eventId: "ev-create-1", body: "宿主组合根旧库保留锚点：长安城的酒肆" });
    db.correct(scope, "m-host-1", {
      eventId: "ev-correct-1",
      revision: 1,
      body: "宿主组合根旧库保留锚点：长安城的酒肆与灯笼",
      addSources: [{ kind: "manual", id: "manual-host-1" }],
    });
    db.create(scope, { memoryId: "m-removed", eventId: "ev-create-rm", body: "宿主已删内容不应重现" });
    db.remove(scope, "m-removed", { revision: 1, eventId: "ev-del-1" });
  } finally {
    db.close();
  }
  const raw = new DatabaseSync(filename);
  try {
    raw.exec("DROP TABLE memory_search; PRAGMA user_version=3");
  } finally {
    raw.close();
  }
}

/**
 * Mount real host tool pipeline + Dreamora plugin on a fresh Cordis root and return its Fiber.
 * @param {string} dbFile
 */
function mountHost(dbFile) {
  const rootCtx = new Context();
  rootCtx.provide("systemPrompt", {
    tools: () => () => {},
    section: () => () => {},
    getSectionOrder: () => 0,
  });
  rootCtx.plugin(ToolsService);
  rootCtx.plugin({ name: nativeToolRegistry.name, inject: nativeToolRegistry.inject, apply: nativeToolRegistry.apply });
  const fiber = rootCtx.plugin(
    { name: dreamoraPlugin.name, inject: dreamoraPlugin.inject, Config: dreamoraPlugin.Config, apply: dreamoraPlugin.apply },
    { databasePath: dbFile },
  );
  return { rootCtx, fiber };
}

/** @param {Context} rootCtx */
function dreamoraToolNames(rootCtx) {
  const tools = rootCtx.get("tools");
  if (!tools) return [];
  return tools.getAll().map((t) => t.name).filter((n) => n.startsWith("dreamora_"));
}

test("host composition root migration failure preserves old v3 library, rolls back DDL, leaks nothing, and retries cleanly on next boot", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dreamora-host-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbFile = join(dir, "dreamora.sqlite");
  makeV3Database(dbFile);

  // Phase 1: inject failure right after PRAGMA user_version=4 inside the migration transaction.
  const origExec = DatabaseSync.prototype.exec;
  let injected = false;
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === "BEGIN IMMEDIATE") origExec.call(this, "PRAGMA cache_size=1; PRAGMA cache_spill=ON");
    origExec.call(this, sql);
    if (this.isTransaction && sql.startsWith("PRAGMA user_version = 4")) {
      injected = true;
      throw new Error("synthetic host migration interruption");
    }
  };

  let phase1;
  try {
    phase1 = mountHost(dbFile);
    // Cordis Fiber is thenable: an async activation failure settles into FiberState.FAILED (or throws).
    await Promise.resolve(phase1.fiber).catch(() => {});
  } finally {
    DatabaseSync.prototype.exec = origExec;
  }

  assert.ok(injected, "synthetic migration fault must have fired inside the plugin boot transaction");
  assert.ok(FIBER_FAILED_OR_CLEANING_STATES.includes(phase1.fiber.state), `plugin fiber must be FAILED/auto-cleaning after migration throw, never ACTIVE; got state ${phase1.fiber.state}`);

  // No partial plugin surface may remain registered on the host after failed activation.
  assert.deepEqual(dreamoraToolNames(phase1.rootCtx), [], "no dreamora_* model tools may leak after failed migration boot");
  assert.equal(phase1.rootCtx.get("dreamoraData"), undefined, "dreamoraData admin service must not leak after failed migration boot");

  await phase1.rootCtx.fiber.dispose().catch(() => {});

  // Old v3 database must be intact and fully readable; rollback journal cleaned up; verified pre-v3 snapshot exists.
  assert.equal(existsSync(`${dbFile}-journal`), false, "no hot rollback journal may remain after clean failure rollback");
  const raw = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 3, "failed migration must not advance user_version");
    assert.equal(raw.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get(), undefined, "rebuilt FTS table DDL must roll back");
    const bodyRow = raw.prepare("SELECT body, revision FROM memories WHERE memory_id='m-host-1'").get();
    assert.equal(bodyRow?.body, "宿主组合根旧库保留锚点：长安城的酒肆与灯笼");
    assert.equal(bodyRow?.revision, 2);
    assert.equal(raw.prepare("SELECT count(*) AS n FROM memory_events").get()?.n, 4, "all 4 event rows (2 creates, 1 correct, 1 tombstone) preserved");
  } finally {
    raw.close();
  }

  const backups1 = readdirSync(dir).filter((name) => name.includes(".pre-v3-"));
  assert.equal(backups1.length, 1, "exactly one verified pre-v3 snapshot written before failed migration");
  const firstBackup = backups1[0];
  assert.ok(firstBackup);
  const snap = new DatabaseSync(join(dir, firstBackup), { readOnly: true });
  try {
    assert.equal(snap.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.equal(snap.prepare("SELECT count(*) AS n FROM memory_events").get()?.n, 4);
  } finally {
    snap.close();
  }

  // Phase 2: brand-new host composition root on the SAME database (no fault) succeeds and serves intact data.
  const phase2 = mountHost(dbFile);
  try {
    await Promise.resolve(phase2.fiber).catch(() => {});
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && dreamoraToolNames(phase2.rootCtx).length !== 5) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(phase2.fiber.state, FIBER_STATE_ACTIVE, `retry plugin fiber must be ACTIVE, got state ${phase2.fiber.state}`);
    assert.equal(dreamoraToolNames(phase2.rootCtx).length, 5, "after clean restart all 5 dreamora tools mount on migrated store");
    assert.ok(phase2.rootCtx.get("dreamoraData") !== undefined, "dreamoraData admin service active after successful migration");
  } finally {
    await phase2.rootCtx.fiber.dispose().catch(() => {});
  }

  // Post-migration store opens cleanly at current format with zero data loss and zero resurrected tombstones.
  const migrated = MemoryStore.open(dbFile);
  try {
    const item = migrated.get(scope, "m-host-1");
    assert.equal(item?.body, "宿主组合根旧库保留锚点：长安城的酒肆与灯笼");
    assert.equal(item?.revision, 2);
    assert.deepEqual(item?.sources, [{ kind: "manual", id: "manual-host-1" }]);
    assert.equal(migrated.search(scope, { query: "酒肆与灯笼" })[0]?.memoryId, "m-host-1");
    assert.equal(migrated.get(scope, "m-removed"), undefined);
    assert.deepEqual(migrated.search(scope, { query: "不应重现" }), []);
  } finally {
    migrated.close();
  }
  assert.equal(readdirSync(dir).filter((name) => name.includes(".pre-v3-")).length, 2, "retry migration preserved a fresh snapshot alongside the first");
});
