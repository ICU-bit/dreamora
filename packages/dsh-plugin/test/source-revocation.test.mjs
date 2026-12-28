// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "@dreamora/core";
import {
  ProjectBindings,
  ScopeResolver,
  formatMessageLocator,
  readAuthorizedSource,
} from "../dist/index.js";

/** @typedef {import("../dist/index.js").SessionWindowLike} SessionWindowLike */

/**
 * Mutable synthetic host state. Every test mutates the live state to simulate workspace deletion,
 * session migration, session removal, source revocation and async races.
 */
/** @param {import('node:test').TestContext} t */
function createFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "dreamora-src-"));
  const wsDir1 = join(dir, "ws1");
  const wsDir2 = join(dir, "ws2");
  mkdirSync(wsDir1);
  mkdirSync(wsDir2);

  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map();
  /** @type {Map<string, string>} */
  const envDirs = new Map([["env-1", wsDir1], ["env-2", wsDir2]]);
  wsBySession.set("caller-1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  wsBySession.set("src-1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  wsBySession.set("caller-2", { id: "ws-2", defaultEnvironmentId: "env-2" });

  /** @type {Map<string, SessionWindowLike>} */
  const windows = new Map();
  const stats = { readEventCalls: 0 };
  /** @type {((sessionId: string, seq: number) => void) | undefined} */
  let onDuringRead;

  const workspaces = {
    resolveBySession: (/** @type {string} */ sid) => wsBySession.get(sid),
    mainDirectory: (/** @type {string} */ envId) => {
      const d = envDirs.get(envId);
      if (d === undefined) throw new Error("env missing");
      return d;
    },
  };

  const sessionQuery = {
    /** @param {{ sessionId: string, seq: number }} req */
    readEvent: async ({ sessionId, seq }) => {
      stats.readEventCalls += 1;
      // Force a real microtask yield so the adapter's post-await re-check is exercised.
      await Promise.resolve();
      if (onDuringRead !== undefined) onDuringRead(sessionId, seq);
      const found = windows.get(`${sessionId}:${seq}`);
      if (found === undefined) {
        throw new Error(`ENOENT: C:\\secret-host-path\\sessions\\${sessionId}.jsonl missing`);
      }
      return found;
    },
  };

  const store = MemoryStore.open(join(dir, "source.sqlite"));
  const bindings = new ProjectBindings(join(dir, "bindings.json"));
  const resolver = new ScopeResolver({ workspaces, bindings, enableProjectScope: true });

  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  return {
    store,
    resolver,
    workspaces,
    sessionQuery,
    wsBySession,
    windows,
    stats,
    setDuringRead: (/** @type {(sid: string, seq: number) => void} */ fn) => { onDuringRead = fn; },
  };
}

/**
 * @param {ReturnType<typeof createFixture>} fx
 * @param {string} sessionId
 * @param {number} seq
 * @param {string} text
 * @param {{ origin?: string, inheritedEventCount?: number, source?: Record<string, unknown>, type?: string }} [opts]
 */
function putUserEvent(fx, sessionId, seq, text, opts = {}) {
  /** @type {SessionWindowLike} */
  const win = {
    session: opts.origin !== undefined ? { id: sessionId, origin: opts.origin } : { id: sessionId },
    inheritedEventCount: opts.inheritedEventCount ?? 0,
    target: {
      type: opts.type ?? "user/message",
      seq,
      time: 1700000000000 + seq,
      data: {
        id: `m-${sessionId}-${seq}`,
        role: "user",
        content: [{ type: "text", text }],
        source: opts.source ?? { kind: "user" },
      },
    },
  };
  fx.windows.set(`${sessionId}:${seq}`, win);
}

test("source baseline: linked real user message readable; unlinked source or cross-scope memoryId never triggers readEvent", async (t) => {
  const fx = createFixture(t);
  const locator = formatMessageLocator("src-1", 3);
  putUserEvent(fx, "src-1", 3, "原始决定：数据库端口用 5432");
  putUserEvent(fx, "src-1", 4, "另一条未关联消息");

  const wsScope = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(wsScope.ok, true);
  if (!wsScope.ok) return;

  fx.store.create(wsScope.scope, {
    memoryId: "mem-1",
    eventId: "ev-1",
    body: "数据库端口是 5432",
    sources: [{ kind: "message", id: locator }],
  });

  const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };
  const base = await readAuthorizedSource(deps, {
    sessionId: "caller-1",
    selector: { kind: "workspace" },
    memoryId: "mem-1",
    sourceId: locator,
  });
  assert.deepEqual(base, { ok: true, text: "原始决定：数据库端口用 5432", sessionId: "src-1", seq: 3 });

  const callsBefore = fx.stats.readEventCalls;
  const unlinked = await readAuthorizedSource(deps, {
    sessionId: "caller-1",
    selector: { kind: "workspace" },
    memoryId: "mem-1",
    sourceId: formatMessageLocator("src-1", 4),
  });
  assert.equal(unlinked.ok, false);
  if (!unlinked.ok) assert.equal(unlinked.code, "SOURCE_NOT_LINKED");
  assert.equal(fx.stats.readEventCalls, callsBefore, "unlinked source must be refused before touching host logs");

  const crossScope = await readAuthorizedSource(deps, {
    sessionId: "caller-2",
    selector: { kind: "workspace" },
    memoryId: "mem-1",
    sourceId: locator,
  });
  assert.equal(crossScope.ok, false);
  if (!crossScope.ok) assert.equal(crossScope.code, "NOT_FOUND");
});

test("source revocation: workspace deleted, session moved, session deleted — memory body vs source body behavior", async (t) => {
  // Subcase 1: global memory stays visible, but cross-workspace source text refused (source ws deleted).
  {
    const fx = createFixture(t);
    const loc = formatMessageLocator("src-1", 7);
    putUserEvent(fx, "src-1", 7, "甲工作区的私人上下文原文");
    const globalScope = fx.resolver.resolveScope("caller-1", undefined, { kind: "global" }, { createProject: false });
    assert.equal(globalScope.ok, true);
    if (!globalScope.ok) return;
    fx.store.create(globalScope.scope, {
      memoryId: "g-mem",
      eventId: "g-ev",
      body: "用户偏好：总结结论先行",
      sources: [{ kind: "message", id: loc }],
    });

    // Caller in ws-2 reads global memory body: allowed. Source read: source session in ws-1 != caller ws-2 -> refused.
    const bodyFromWs2 = fx.store.get(globalScope.scope, "g-mem");
    assert.equal(bodyFromWs2?.body, "用户偏好：总结结论先行");

    const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };
    const crossWsSource = await readAuthorizedSource(deps, {
      sessionId: "caller-2",
      selector: { kind: "global" },
      memoryId: "g-mem",
      sourceId: loc,
    });
    assert.equal(crossWsSource.ok, false);
    if (!crossWsSource.ok) {
      assert.equal(crossWsSource.code, "SOURCE_REVOKED");
      assert.equal("text" in crossWsSource, false);
    }

    // Caller in ws-1 reads baseline first, then source workspace removed from registry.
    const before = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "global" },
      memoryId: "g-mem",
      sourceId: loc,
    });
    assert.equal(before.ok, true);

    // Remove source workspace binding (workspace deleted / session unaccounted)
    fx.wsBySession.delete("src-1");
    const afterWsDeleted = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "global" },
      memoryId: "g-mem",
      sourceId: loc,
    });
    assert.equal(afterWsDeleted.ok, false);
    if (!afterWsDeleted.ok) assert.equal(afterWsDeleted.code, "SOURCE_REVOKED");
  }

  // Subcase 2: source session moved to another workspace -> memory body still visible, source refused.
  {
    const fx = createFixture(t);
    const loc = formatMessageLocator("src-1", 10);
    putUserEvent(fx, "src-1", 10, "来源会话原始指令");
    const r = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    fx.store.create(r.scope, { memoryId: "m-move", eventId: "e-move", body: "摘要结论", sources: [{ kind: "message", id: loc }] });
    const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };

    fx.wsBySession.set("src-1", { id: "ws-2", defaultEnvironmentId: "env-2" });
    assert.equal(fx.store.get(r.scope, "m-move")?.body, "摘要结论");
    const res = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "workspace" },
      memoryId: "m-move",
      sourceId: loc,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "SOURCE_REVOKED");
  }

  // Subcase 3: source session deleted (readEvent throws) -> error detail not leaked, text omitted.
  {
    const fx = createFixture(t);
    const loc = formatMessageLocator("src-1", 11);
    putUserEvent(fx, "src-1", 11, "将被删除的来源消息");
    const r = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    fx.store.create(r.scope, { memoryId: "m-del", eventId: "e-del", body: "保留的记忆摘要", sources: [{ kind: "message", id: loc }] });
    const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };

    fx.windows.delete("src-1:11");
    const res = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "workspace" },
      memoryId: "m-del",
      sourceId: loc,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, "SOURCE_REVOKED");
      assert.equal(JSON.stringify(res).includes("secret-host-path"), false, "filesystem error path must not leak");
    }
    assert.equal(fx.store.get(r.scope, "m-del")?.body, "保留的记忆摘要");
  }

  // Subcase 4: caller workspace deleted -> ALL scope access fails closed (body also unavailable).
  {
    const fx = createFixture(t);
    const loc = formatMessageLocator("src-1", 12);
    putUserEvent(fx, "src-1", 12, "来源原文");
    const r = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    fx.store.create(r.scope, { memoryId: "m-cw", eventId: "e-cw", body: "工作区记忆", sources: [{ kind: "message", id: loc }] });

    fx.wsBySession.delete("caller-1");
    const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };
    const src = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "workspace" },
      memoryId: "m-cw",
      sourceId: loc,
    });
    assert.equal(src.ok, false);
    if (!src.ok) assert.equal(src.code, "SCOPE_UNAVAILABLE");
    assert.equal(fx.resolver.resolveScope("caller-1", undefined, { kind: "global" }, { createProject: false }).ok, false);
  }
});

test("source provenance: subagent session, fork-inherited prefix, non-user source, form injection all refused", async (t) => {
  const fx = createFixture(t);
  const ws = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(ws.ok, true);
  if (!ws.ok) return;
  const deps = { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery };

  const scenarios = [
    { key: "sub", seq: 20, eventOpts: { origin: "subagent" } },
    { key: "fork", seq: 21, eventOpts: { inheritedEventCount: 50 } },
    { key: "kind", seq: 22, eventOpts: { source: { kind: "plugin-dreamora" } } },
    { key: "form", seq: 23, eventOpts: { source: { kind: "user", form: "notice" } } },
    { key: "type", seq: 24, eventOpts: { type: "assistant/message" } },
  ];
  let i = 0;
  for (const sc of scenarios) {
    i += 1;
    const sid = `src-${sc.key}`;
    fx.wsBySession.set(sid, { id: "ws-1", defaultEnvironmentId: "env-1" });
    putUserEvent(fx, sid, sc.seq, `不应暴露的原文-${sc.key}`, sc.eventOpts);
    const loc = formatMessageLocator(sid, sc.seq);
    const memId = `m-${sc.key}`;
    fx.store.create(ws.scope, { memoryId: memId, eventId: `ev-${i}`, body: `摘要-${sc.key}`, sources: [{ kind: "message", id: loc }] });
    const res = await readAuthorizedSource(deps, {
      sessionId: "caller-1",
      selector: { kind: "workspace" },
      memoryId: memId,
      sourceId: loc,
    });
    assert.equal(res.ok, false, `scenario ${sc.key} must be refused`);
    if (!res.ok) assert.equal(res.code, "SOURCE_REVOKED");
  }
});

test("source TOCTOU: revocation that lands during async readEvent is caught by post-await recheck", async (t) => {
  const fx = createFixture(t);
  const loc = formatMessageLocator("src-1", 30);
  putUserEvent(fx, "src-1", 30, "敏感原始上下文");
  const ws = fx.resolver.resolveScope("caller-1", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(ws.ok, true);
  if (!ws.ok) return;
  fx.store.create(ws.scope, {
    memoryId: "m-toctou",
    eventId: "e-toctou",
    body: "含来源的记忆",
    sources: [{ kind: "message", id: loc }],
  });

  // Migration happens AFTER pre-check passed, WHILE readEvent is awaiting.
  fx.setDuringRead(() => {
    fx.wsBySession.set("src-1", { id: "ws-2", defaultEnvironmentId: "env-2" });
  });

  const res = await readAuthorizedSource(
    { store: fx.store, resolver: fx.resolver, workspaces: fx.workspaces, sessionQuery: fx.sessionQuery },
    {
      sessionId: "caller-1",
      selector: { kind: "workspace" },
      memoryId: "m-toctou",
      sourceId: loc,
    },
  );
  assert.equal(fx.stats.readEventCalls, 1, "readEvent was entered (pre-check had passed)");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, "SOURCE_REVOKED");
    assert.equal(JSON.stringify(res).includes("敏感原始上下文"), false);
  }
});
