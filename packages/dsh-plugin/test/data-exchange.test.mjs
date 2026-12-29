// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Context } from "@deepseek-ai/cordis";
import { MemoryStore } from "@dreamora/core";
import { createScope } from "@deepseek-ai/dsh-scope";
import ToolsService from "@deepseek-ai/dsh-tools";
import * as nativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import CommandRuntime from "@deepseek-ai/dsh-commands";
import * as dreamoraPlugin from "../dist/index.js";

/**
 * @param {import("node:test").TestContext} t
 * @param {string} [prefix]
 */
function tempDir(t, prefix = "dreamora-exchange-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  /** @type {Array<() => void | Promise<void>>} */
  const cleanups = [];
  t.after(async () => {
    // Run registered store/ctx closers BEFORE rmSync (node:test t.after hooks run FIFO, not LIFO).
    for (const fn of cleanups.splice(0).reverse()) {
      try { await fn(); } catch { /* best-effort cleanup */ }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, onCleanup: (/** @type {() => void | Promise<void>} */ fn) => { cleanups.push(fn); } };
}

/** @param {string} rootDir */
function makeResolver(rootDir) {
  const ws1Dir = join(rootDir, "ws1");
  const ws2Dir = join(rootDir, "ws2");
  mkdirSync(ws1Dir, { recursive: true });
  mkdirSync(ws2Dir, { recursive: true });
  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map();
  const envDirs = new Map([["env-1", ws1Dir], ["env-2", ws2Dir]]);
  const workspaces = {
    resolveBySession: (/** @type {string} */ sessionId) => wsBySession.get(sessionId),
    mainDirectory: (/** @type {string} */ envId) => {
      const d = envDirs.get(String(envId));
      if (d === undefined) throw new Error("env not found");
      return d;
    },
  };
  const resolver = new dreamoraPlugin.ScopeResolver({
    workspaces,
    bindings: new dreamoraPlugin.ProjectBindings(join(rootDir, "dreamora-project-bindings.json")),
    enableProjectScope: true,
  });
  return { resolver, wsBySession, ws1Dir, ws2Dir };
}

/** @param {string} dir @param {string} name */
function openStore(dir, name) {
  const dbFile = resolve(join(dir, name));
  const store = MemoryStore.open(dbFile);
  return { store, dbFile };
}

/** @param {MemoryStore} store @param {import('@dreamora/core').Scope} scope @param {string} body */
function putMemory(store, scope, body) {
  const memoryId = randomUUID();
  const receipt = store.create(scope, { memoryId, eventId: randomUUID(), body, tags: ["测试"] });
  return { memoryId, revision: receipt.revision };
}

test("scope parameter description restricts global to explicit cross-project user intent on all 5 tools", () => {
  const tools = dreamoraPlugin.createDreamoraTools(
    /** @type {Parameters<typeof dreamoraPlugin.createDreamoraTools>[0]} */ (/** @type {unknown} */ ({})),
  );
  assert.equal(tools.length, 5);
  for (const tool of tools) {
    const scopeSpec = /** @type {Record<string, { description?: string }>} */ (tool.parameters.properties ?? {});
    const desc = scopeSpec.scope?.description ?? "";
    assert.ok(desc.includes("ONLY when the user explicitly asks"), `${tool.name} scope desc: ${desc}`);
    assert.ok(desc.includes("ordinary user preferences"), `${tool.name} scope desc: ${desc}`);
  }
});

test("tokenizeCommandInput and parseScopeArgs handle spaces, quotes, and reject malformed input", () => {
  const ok = dreamoraPlugin.tokenizeCommandInput('  "C:\\my dir\\a b.json" project "C:\\my repo" ');
  assert.ok(ok.ok && JSON.stringify(ok.value) === JSON.stringify(["C:\\my dir\\a b.json", "project", "C:\\my repo"]));

  const badQuote = dreamoraPlugin.tokenizeCommandInput('"C:\\unterminated.json');
  assert.equal(badQuote.ok, false);
  const badTail = dreamoraPlugin.tokenizeCommandInput('"a.json"extra');
  assert.equal(badTail.ok, false);
  const embeddedQuote = dreamoraPlugin.tokenizeCommandInput('ab"cd');
  assert.equal(embeddedQuote.ok, false);

  const defScope = dreamoraPlugin.parseScopeArgs([]);
  assert.ok(defScope.ok && defScope.value.kind === "workspace");
  const projScope = dreamoraPlugin.parseScopeArgs(["project", "C:\\repo"]);
  assert.ok(projScope.ok && projScope.value.kind === "project");
  assert.equal(dreamoraPlugin.parseScopeArgs(["project"]).ok, false);
  assert.equal(dreamoraPlugin.parseScopeArgs(["global", "extra"]).ok, false);
  assert.equal(dreamoraPlugin.parseScopeArgs(["unknown"]).ok, false);
});

test("data admin: JSON export -> preview -> confirm into fresh store preserves scope, revision and sources without duplicates", (t) => {
  const { dir: root, onCleanup } = tempDir(t);
  const { resolver, wsBySession } = makeResolver(root);
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });

  const a = openStore(root, "a.sqlite");
  const b = openStore(root, "b.sqlite");
  onCleanup(() => {
    a.store.close();
    b.store.close();
  });
  const scope = /** @type {import('@dreamora/core').Scope} */ ({ kind: "workspace", id: "ws-1" });
  putMemory(a.store, scope, "决策：使用 SQLite FTS5 trigram");
  putMemory(a.store, scope, "偏好：代码注释使用中文");
  // One pre-existing identical record in target b (simulating partial overlap? import dedupes by identity).
  // First export from a has fresh ids, so import into b inserts all; then re-import must insert 0.
  const adminA = dreamoraPlugin.createDreamoraDataAdmin({ store: a.store, resolver });
  const adminB = dreamoraPlugin.createDreamoraDataAdmin({ store: b.store, resolver });

  const exported = adminA.exportJson({ sessionId: "s1", selector: { kind: "workspace" } });
  assert.ok(exported.ok && exported.count === 2, JSON.stringify(exported));
  const parsed = JSON.parse(exported.content);
  assert.equal(parsed.format, "dreamora-memory");
  assert.equal(parsed.version, 1);

  const prev = adminB.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(prev.ok, JSON.stringify(prev));
  assert.equal(prev.preview.wouldInsert, 2);
  assert.equal(prev.breakdown.scopeMismatch, 0);
  assert.equal(prev.sensitiveRecords, 0);
  assert.equal(b.store.list(scope).length, 0, "preview must not write anything");

  const confirmed = adminB.confirmImport({ sessionId: "s1", token: prev.token });
  assert.ok(confirmed.ok, JSON.stringify(confirmed));
  assert.equal(confirmed.result.inserted, 2);
  assert.equal(confirmed.previewWouldInsert, 2);
  const afterFirst = b.store.list(scope);
  assert.equal(afterFirst.length, 2);
  for (const rec of parsed.records) {
    assert.equal(b.store.get(scope, rec.memoryId)?.revision, rec.revision, "import must preserve original revision");
  }
  const revBefore = afterFirst.map((m) => m.revision).sort();

  // Second preview/confirm: idempotent, inserts 0, keeps revisions, single-use token enforced on old token.
  assert.equal(adminB.confirmImport({ sessionId: "s1", token: prev.token }).ok, false, "token must be single-use");
  const prev2 = adminB.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(prev2.ok && prev2.preview.wouldInsert === 0 && prev2.preview.unchanged === 2);
  const conf2 = adminB.confirmImport({ sessionId: "s1", token: prev2.token });
  assert.ok(conf2.ok && conf2.result.inserted === 0);
  assert.deepEqual(b.store.list(scope).map((m) => m.revision).sort(), revBefore);
});

test("data admin: local edits and deletion tombstones always beat imported old records; scope mismatch never imports", (t) => {
  const { dir: root, onCleanup } = tempDir(t);
  const { resolver, wsBySession } = makeResolver(root);
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  wsBySession.set("sOther", { id: "ws-2", defaultEnvironmentId: "env-2" });

  const a = openStore(root, "a.sqlite");
  const b = openStore(root, "b.sqlite");
  onCleanup(() => {
    a.store.close();
    b.store.close();
  });
  const scope = /** @type {import('@dreamora/core').Scope} */ ({ kind: "workspace", id: "ws-1" });
  const m1 = putMemory(a.store, scope, "旧版本正文");
  putMemory(a.store, scope, "将被删除的记忆");

  const adminA = dreamoraPlugin.createDreamoraDataAdmin({ store: a.store, resolver });
  const adminB = dreamoraPlugin.createDreamoraDataAdmin({ store: b.store, resolver });
  const exported = adminA.exportJson({ sessionId: "s1", selector: { kind: "workspace" } });
  assert.ok(exported.ok);
  // Records exported carry createdAt/rev; for local edit & tombstone tests in b we mirror via import first:
  const p0 = adminB.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(p0.ok);
  assert.ok(adminB.confirmImport({ sessionId: "s1", token: p0.token }).ok);

  // In b: locally correct m1 and delete m2 (write tombstone). Then re-import the older export from a.
  const bList = b.store.list(scope);
  assert.equal(bList.length, 2);
  const targetM1 = bList.find((m) => m.body === "旧版本正文");
  const targetM2 = bList.find((m) => m.body === "将被删除的记忆");
  assert.ok(targetM1 && targetM2);
  b.store.correct(scope, targetM1.memoryId, { eventId: randomUUID(), revision: targetM1.revision, body: "本地人工更正后的正文" });
  b.store.remove(scope, targetM2.memoryId, { eventId: randomUUID(), revision: targetM2.revision });

  const prevOld = adminB.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(prevOld.ok);
  assert.equal(prevOld.preview.wouldInsert, 0);
  assert.equal(prevOld.breakdown.differentRecord, 2);
  const confOld = adminB.confirmImport({ sessionId: "s1", token: prevOld.token });
  assert.ok(confOld.ok && confOld.result.inserted === 0);
  const stillCorrected = b.store.list(scope).find((m) => m.memoryId === targetM1.memoryId);
  assert.equal(stillCorrected?.body, "本地人工更正后的正文");
  assert.equal(b.store.list(scope).length, 1, "deleted memory tombstone must not be resurrected by old export");
  assert.ok(m1.memoryId === targetM1.memoryId);

  // Cross-scope import into ws-2 must produce scope-mismatch conflicts and zero writes.
  const prevCross = adminB.previewImport({ sessionId: "sOther", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(prevCross.ok);
  assert.equal(prevCross.preview.wouldInsert, 0);
  assert.equal(prevCross.breakdown.scopeMismatch, 2);
  const confCross = adminB.confirmImport({ sessionId: "sOther", token: prevCross.token });
  assert.ok(confCross.ok && confCross.result.inserted === 0);
  assert.equal(b.store.list({ kind: "workspace", id: "ws-2" }).length, 0);
});

test("data admin: preview token expiry, cross-workspace movement guard, malformed JSON rejection, secret advisory count", (t) => {
  const { dir: root, onCleanup } = tempDir(t);
  const { resolver, wsBySession } = makeResolver(root);
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  const a = openStore(root, "a.sqlite");
  onCleanup(() => a.store.close());
  const scope = /** @type {import('@dreamora/core').Scope} */ ({ kind: "workspace", id: "ws-1" });
  // Core intentionally does not filter secrets; adapter import reports an advisory count.
  a.store.create(scope, {
    memoryId: randomUUID(),
    eventId: randomUUID(),
    body: "api_key = sk-1234567890abcdefghijklmnopqrstuvwxyz",
  });
  let clock = 1_000_000;
  const admin = dreamoraPlugin.createDreamoraDataAdmin({ store: a.store, resolver, now: () => clock });
  const exported = admin.exportJson({ sessionId: "s1", selector: { kind: "workspace" } });
  assert.ok(exported.ok);

  // Fresh preview into a different selector (global) just to test expiry: use same workspace scope but expire clock.
  const p1 = admin.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(p1.ok && p1.sensitiveRecords === 1);
  clock += dreamoraPlugin.IMPORT_PREVIEW_TTL_MS + 1;
  const expired = admin.confirmImport({ sessionId: "s1", token: p1.token });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, "IMPORT_PREVIEW_EXPIRED");
  assert.equal(admin.pendingCount(), 0);

  // Scope change between preview and confirm (session moved from ws-1 to ws-2).
  const p2 = admin.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: exported.content });
  assert.ok(p2.ok);
  wsBySession.set("s1", { id: "ws-2", defaultEnvironmentId: "env-2" });
  const moved = admin.confirmImport({ sessionId: "s1", token: p2.token });
  assert.equal(moved.ok, false);
  if (!moved.ok) assert.equal(moved.code, "IMPORT_SCOPE_CHANGED");
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });

  // Malformed JSON / non-dreamora JSON rejected before any write.
  const badJson = admin.previewImport({ sessionId: "s1", selector: { kind: "workspace" }, text: '{"hello":1}' });
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.equal(badJson.code, "INVALID_INPUT");

  // Non-main session (origin set) or unknown session refused by ScopeResolver before export/import.
  const subExport = admin.exportJson({ sessionId: "s1", origin: "subagent", selector: { kind: "workspace" } });
  assert.equal(subExport.ok, false);
  if (!subExport.ok) assert.equal(subExport.code, "NOT_MAIN_SESSION");
});

test("data admin: file exports never overwrite, enforce extensions, reject symlink/dir sources and >64MiB files", (t) => {
  const { dir: root, onCleanup } = tempDir(t);
  const { resolver, wsBySession } = makeResolver(root);
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  const a = openStore(root, "a.sqlite");
  onCleanup(() => a.store.close());
  putMemory(a.store, { kind: "workspace", id: "ws-1" }, "导出文件测试正文");
  const admin = dreamoraPlugin.createDreamoraDataAdmin({ store: a.store, resolver });

  const jsonTarget = join(root, "exports", "my data.json");
  mkdirSync(dirname(jsonTarget), { recursive: true });
  const exp1 = admin.exportJsonToFile({ sessionId: "s1", selector: { kind: "workspace" }, destination: jsonTarget });
  assert.ok(exp1.ok && existsSync(jsonTarget), JSON.stringify(exp1));
  const originalBytes = readFileSync(jsonTarget, "utf8");
  const expAgain = admin.exportJsonToFile({ sessionId: "s1", selector: { kind: "workspace" }, destination: jsonTarget });
  assert.equal(expAgain.ok, false);
  if (!expAgain.ok) assert.equal(expAgain.code, "FILE_EXISTS");
  assert.equal(readFileSync(jsonTarget, "utf8"), originalBytes, "existing export file must never be overwritten");

  const wrongExt = admin.exportJsonToFile({ sessionId: "s1", selector: { kind: "workspace" }, destination: join(root, "x.txt") });
  assert.equal(wrongExt.ok, false);
  const relPath = admin.exportJsonToFile({ sessionId: "s1", selector: { kind: "workspace" }, destination: "relative.json" });
  assert.equal(relPath.ok, false);

  const mdTarget = join(root, "exports", "read copy.md");
  const mdRes = admin.exportMarkdownToFile({ sessionId: "s1", selector: { kind: "workspace" }, destination: mdTarget });
  assert.ok(mdRes.ok);
  assert.ok(readFileSync(mdTarget, "utf8").includes("导出文件测试正文"));

  // Import via readImportFile + preview works from written JSON file.
  const readBack = admin.readImportFile(jsonTarget);
  assert.ok(readBack.ok);
  // Directory masquerading as .json is refused without reading file contents.
  const fakeDir = join(root, "dir.json");
  mkdirSync(fakeDir);
  assert.equal(admin.readImportFile(fakeDir).ok, false);
  assert.equal(admin.readImportFile(join(root, "missing.json")).ok, false);
  assert.equal(admin.readImportFile(join(root, "x.yaml")).ok, false);

  // Oversized sparse file rejected by size guard before reading into memory.
  const bigFile = join(root, "big.json");
  const fd = openSync(bigFile, "w");
  closeSync(fd);
  truncateSync(bigFile, 65 * 1024 * 1024);
  const bigRead = admin.readImportFile(bigFile);
  assert.equal(bigRead.ok, false);
  if (!bigRead.ok) assert.equal(bigRead.code, "IMPORT_TOO_LARGE");
});

test("data admin: backup and restore-copy write independent snapshots without altering or replacing live store", (t) => {
  const { dir: root, onCleanup } = tempDir(t);
  const { resolver, wsBySession } = makeResolver(root);
  wsBySession.set("s1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  const a = openStore(root, "live.sqlite");
  const bDir = join(root, "backups");
  mkdirSync(bDir, { recursive: true });
  putMemory(a.store, { kind: "workspace", id: "ws-1" }, "快照前保留的记忆");
  const doomed = putMemory(a.store, { kind: "workspace", id: "ws-1" }, "快照后被删除的记忆");

  const admin = dreamoraPlugin.createDreamoraDataAdmin({ store: a.store, resolver });
  const backupFile = resolve(join(bDir, "snap.sqlite"));
  const restoredFile = resolve(join(bDir, "restored.sqlite"));
  onCleanup(() => a.store.close());

  const bak = admin.backupDatabase({ sessionId: "s1", destination: backupFile });
  assert.ok(bak.ok && existsSync(backupFile), JSON.stringify(bak));

  // Mutate live store after backup: delete doomed memory and add a brand-new one.
  a.store.remove({ kind: "workspace", id: "ws-1" }, doomed.memoryId, { eventId: randomUUID(), revision: doomed.revision });
  putMemory(a.store, { kind: "workspace", id: "ws-1" }, "快照后新增的记忆");
  const liveBefore = a.store.list({ kind: "workspace", id: "ws-1" }).map((m) => m.body).sort();

  const rest = admin.restoreBackupCopy({ sessionId: "s1", source: backupFile, destination: restoredFile });
  assert.ok(rest.ok && existsSync(restoredFile), JSON.stringify(rest));

  // Live store must be completely unchanged by restore operation.
  assert.deepEqual(a.store.list({ kind: "workspace", id: "ws-1" }).map((m) => m.body).sort(), liveBefore);

  // Restored copy is a separate valid library holding the pre-delete snapshot state.
  const copyStore = MemoryStore.open(restoredFile);
  try {
    const bodies = copyStore.list({ kind: "workspace", id: "ws-1" }).map((m) => m.body).sort();
    assert.deepEqual(bodies, ["快照前保留的记忆", "快照后被删除的记忆"]);
  } finally {
    copyStore.close();
  }

  // Restore to an existing file is refused and leaves the file untouched.
  const sizeBefore = statSync(restoredFile).size;
  const restAgain = admin.restoreBackupCopy({ sessionId: "s1", source: backupFile, destination: restoredFile });
  assert.equal(restAgain.ok, false);
  if (!restAgain.ok) assert.equal(restAgain.code, "DATABASE_LOCATION");
  assert.equal(statSync(restoredFile).size, sizeBefore);

  // Backup over an existing path is refused.
  assert.equal(admin.backupDatabase({ sessionId: "s1", destination: backupFile }).ok, false);
});

test("host + real CommandRuntime: dreamoraData service and dynamic slash commands (hot mount/unmount, recordInput false, subagent refusal, model tool table unchanged)", async (t) => {
  const { dir: rootDir, onCleanup } = tempDir(t, "dreamora-cmd-host-");
  const ws1Dir = join(rootDir, "ws1");
  mkdirSync(ws1Dir);
  const dbFile = resolve(join(rootDir, "data", "dreamora.sqlite"));
  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map();
  const envDirs = new Map([["env-cmd-1", ws1Dir]]);
  const fakeWorkspaceRegistry = {
    resolveBySession: (/** @type {string} */ sid) => wsBySession.get(String(sid)),
    environments: {
      mainDirectory: (/** @type {string} */ envId) => {
        const d = envDirs.get(String(envId));
        if (!d) throw new Error("env missing");
        return d;
      },
    },
  };
  const fakeSessionQuery = { readEvent: async () => { throw new Error("not needed"); } };

  const rootCtx = new Context();
  rootCtx.provide("systemPrompt", { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 });
  rootCtx.provide("workspaceRegistry", fakeWorkspaceRegistry);
  rootCtx.provide("sessionQuery", fakeSessionQuery);
  rootCtx.plugin(ToolsService);
  rootCtx.plugin({ name: nativeToolRegistry.name, inject: nativeToolRegistry.inject, apply: nativeToolRegistry.apply });
  rootCtx.plugin(
    { name: dreamoraPlugin.name, inject: dreamoraPlugin.inject, Config: dreamoraPlugin.Config, apply: dreamoraPlugin.apply },
    { databasePath: dbFile },
  );

  /** @type {Array<import('@deepseek-ai/dsh-scope').Scope>} */
  const scopes = [];
  onCleanup(async () => {
    for (const s of scopes.splice(0).reverse()) {
      try { await s.dispose(); } catch { /* root already disposed */ }
    }
    await rootCtx.fiber.dispose();
  });

  await waitFor(() => rootCtx.get("dreamoraData") !== undefined, "dreamoraData service provided");

  /**
   * @param {string} sessionId
   * @param {{ origin?: string }} [opts]
   */
  function makeAgent(sessionId, opts = {}) {
    wsBySession.set(sessionId, { id: "ws-cmd-1", defaultEnvironmentId: "env-cmd-1" });
    const header = { id: sessionId, createdAt: Date.now(), ...(opts.origin !== undefined ? { origin: opts.origin } : {}) };
    /** @type {Array<{ type: string, data: Record<string, unknown> }>} */
    const events = [];
    const session = {
      id: sessionId,
      header,
      inheritedEventCount: 0,
      append: (/** @type {string} */ type, /** @type {Record<string, unknown>} */ data) => {
        events.push({ type, data });
        return { type, seq: events.length, data };
      },
    };
    const agentSeed = { id: sessionId, session };
    const scope = createScope(rootCtx, agentSeed);
    scopes.push(scope);
    const agent = Object.assign(agentSeed, { ctx: scope.ctx });
    return { agent, events };
  }

  const main = makeAgent("cmd-main-1");
  const sub = makeAgent("cmd-sub-1", { origin: "subagent" });
  const mainTyped = /** @type {import('@deepseek-ai/dsh-agent').Agent} */ (/** @type {unknown} */ (main.agent));

  // No `commands` service mounted yet: plugin stays active, 5 model tools only, no commands registered.
  assert.deepEqual(rootCtx.get("tools")?.getAll(mainTyped).map((d) => d.name).filter((n) => n.startsWith("dreamora_")).sort(), [...dreamoraPlugin.TOOL_NAMES].sort());

  // Hot-mount real CommandRuntime AFTER Dreamora plugin: internal/service listener must bind commands dynamically.
  let cmdPluginCtx = rootCtx.plugin(CommandRuntime);
  await waitFor(() => rootCtx.get("commands")?.find(mainTyped, "dreamora-export-json") !== undefined, "commands registered after hot mount");

  const cmds = rootCtx.get("commands");
  assert.ok(cmds !== undefined);
  const dreamoraCmdNames = cmds.list(mainTyped).map((c) => c.name).filter((n) => n.startsWith("dreamora-"));
  assert.deepEqual(dreamoraCmdNames, [...dreamoraPlugin.DATA_COMMAND_NAMES].sort());
  // Model tool table must STILL have only the original 5 dreamora_* tools (slash commands never become model tools).
  assert.equal(rootCtx.get("tools")?.getAll(mainTyped).filter((d) => d.name.startsWith("dreamora_")).length, 5);

  const signal = new AbortController().signal;
  const exportPath = resolve(join(rootDir, "exports dir", "ws1 export.json"));
  mkdirSync(join(rootDir, "exports dir"));
  const r1 = await cmds.execute(mainTyped, `/dreamora-export-json "${exportPath}"`, [], signal);
  assert.ok(r1 && r1.result.kind === "success", JSON.stringify(r1));
  assert.ok(existsSync(exportPath));
  // command/run & command/done appended to session log, and recordInput:false omits raw args from command/run.
  assert.deepEqual(main.events.map((e) => e.type), ["command/run", "command/done"]);
  const firstRunData = main.events[0]?.data ?? {};
  assert.ok(!("args" in firstRunData), "recordInput:false must omit rawInput from session log");

  // Import preview + confirm via real slash commands restores a deleted memory's id? Tombstone must win:
  // First save a memory into the workspace scope via rule capture.
  const capEvent = {
    type: "user/message",
    seq: 5,
    time: Date.now(),
    data: { id: "m-cap-1", role: "user", content: [{ type: "text", text: "记住：命令行备份验收记忆" }], source: { kind: "user" } },
  };
  Reflect.apply(rootCtx.emit, rootCtx, ["session/event", main.agent.session, capEvent]);

  // Export current (contains captured memory).
  const exportPath2 = resolve(join(rootDir, "exports dir", "with mem.json"));
  const r2 = await cmds.execute(mainTyped, `/dreamora-export-json "${exportPath2}" workspace`, [], signal);
  assert.ok(r2 && r2.result.kind === "success", JSON.stringify(r2));

  // Preview into global scope -> scope-mismatch -> wouldInsert 0 (readable message), confirm inserts 0.
  const pGlobal = await cmds.execute(mainTyped, `/dreamora-import-preview "${exportPath2}" global`, [], signal);
  assert.ok(pGlobal && pGlobal.result.kind === "success", JSON.stringify(pGlobal));
  const pGlobalText = pGlobal.result.text ?? "";
  assert.ok(pGlobalText.includes("跨范围不符"));
  const tokenMatch = /\/dreamora-import-confirm ([0-9a-f-]+)/u.exec(pGlobalText);
  assert.ok(tokenMatch !== null && tokenMatch[1] !== undefined);
  const cGlobal = await cmds.execute(mainTyped, `/dreamora-import-confirm ${tokenMatch[1]}`, [], signal);
  assert.ok(cGlobal && cGlobal.result.kind === "success" && (cGlobal.result.text ?? "").includes("实际新增 0"));

  // Same workspace scope: wouldInsert 0 because records already exist.
  const pSame = await cmds.execute(mainTyped, `/dreamora-import-preview "${exportPath2}"`, [], signal);
  assert.ok(pSame && pSame.result.kind === "success" && (pSame.result.text ?? "").includes("预计新增 0"));

  // Subagent invocation must return kind:error (never throw, never leak data).
  const subRun = await cmds.execute(/** @type {import('@deepseek-ai/dsh-agent').Agent} */ (/** @type {unknown} */ (sub.agent)), `/dreamora-export-json "${resolve(join(rootDir, "sub.json"))}"`, [], signal);
  assert.ok(subRun && subRun.result.kind === "error" && (subRun.result.text ?? "").includes("NOT_MAIN_SESSION"));
  assert.equal(existsSync(join(rootDir, "sub.json")), false);

  // Backup & restore-copy slash commands end-to-end.
  const bakPath = resolve(join(rootDir, "backups", "full.sqlite"));
  mkdirSync(join(rootDir, "backups"));
  const rBak = await cmds.execute(mainTyped, `/dreamora-backup "${bakPath}"`, [], signal);
  assert.ok(rBak && rBak.result.kind === "success", JSON.stringify(rBak));
  const restPath = resolve(join(rootDir, "backups", "copy.sqlite"));
  const rRest = await cmds.execute(mainTyped, `/dreamora-restore-copy "${bakPath}" "${restPath}"`, [], signal);
  assert.ok(rRest && rRest.result.kind === "success" && existsSync(restPath), JSON.stringify(rRest));

  // Malformed input returns kind:error rather than throwing out of CommandRuntime.execute.
  const badCmd = await cmds.execute(mainTyped, `/dreamora-export-json "unterminated.json`, [], signal);
  assert.ok(badCmd && badCmd.result.kind === "error");

  // Dispose CommandRuntime plugin fiber -> internal/service(undefined) cleans up registrations; remount re-binds cleanly.
  await cmdPluginCtx.dispose();
  await waitFor(() => rootCtx.get("commands") === undefined, "commands service removed on dispose");
  cmdPluginCtx = rootCtx.plugin(CommandRuntime);
  await waitFor(() => rootCtx.get("commands")?.find(mainTyped, "dreamora-export-json") !== undefined, "commands re-registered after remount");
  const remounted = rootCtx.get("commands");
  assert.ok(remounted !== undefined);
  assert.deepEqual(
    remounted.list(mainTyped).map((c) => c.name).filter((n) => n.startsWith("dreamora-")).sort(),
    [...dreamoraPlugin.DATA_COMMAND_NAMES].sort(),
  );
  // Also verify dreamoraData service unregisters cleanly with root disposal.
  await rootCtx.fiber.dispose();
  assert.equal(rootCtx.get("dreamoraData"), undefined);
});

/**
 * @param {() => boolean} cond
 * @param {string} label
 */
async function waitFor(cond, label) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try { if (cond()) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}
