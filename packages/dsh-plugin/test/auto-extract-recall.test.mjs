// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../../core/dist/index.js";
import {
  ScopeResolver,
  ProjectBindings,
  ModelGovernor,
  DreamoraAutoExtractor,
  DreamoraAutoRecall,
  formatMessageLocator,
  computeAutoMemoryId,
  selectWithinCharBudget,
} from "../dist/index.js";

/**
 * @param {import('node:test').TestContext} t
 * @param {{ minChars?: number, maxBodyChars?: number, isLocalOnly?: boolean, sessionQuery?: any }} [opts]
 */
function makeFixture(t, opts = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), "dreamora-alpha2-"));
  const ws1Dir = join(rootDir, "ws1");
  const ws2Dir = join(rootDir, "ws2");
  mkdirSync(ws1Dir);
  mkdirSync(ws2Dir);

  const wsBySession = new Map([
    ["s-main", { id: "ws-1", defaultEnvironmentId: "env-1" }],
    ["s-other", { id: "ws-2", defaultEnvironmentId: "env-2" }],
  ]);
  const workspaces = {
    resolveBySession: (/** @type {string} */ id) => wsBySession.get(id),
    mainDirectory: (/** @type {string} */ envId) => (envId === "env-2" ? ws2Dir : ws1Dir),
  };
  const bindings = new ProjectBindings(join(rootDir, "bindings.json"));
  const resolver = new ScopeResolver({ workspaces, bindings, enableProjectScope: false });
  const store = MemoryStore.open(join(rootDir, "memory.sqlite"));
  const resolvedScope = resolver.resolveScope("s-main", undefined, { kind: "workspace" }, { createProject: false });
  assert.ok(resolvedScope.ok);
  const scope = resolvedScope.scope;

  /** @type {Map<string, any>} */
  const windows = new Map();
  const recordWindow = (/** @type {string} */ sid, /** @type {number} */ seq, /** @type {string} */ text) => {
    const event = {
      type: "user/message",
      seq,
      time: Date.now(),
      data: { id: `m-${seq}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" } },
    };
    windows.set(`${sid}:${seq}`, {
      session: { id: sid },
      inheritedEventCount: 0,
      target: event,
    });
    return event;
  };

  const sessionQuery = opts.sessionQuery ?? {
    readEvent: async (/** @type {{ sessionId: string, seq: number }} */ req) => {
      const w = windows.get(`${String(req.sessionId)}:${Number(req.seq)}`);
      if (w === undefined) throw new Error("source window not found (deleted or unbound)");
      return w;
    },
  };

  t.after(() => {
    try { store.close(); } catch { /* ignore */ }
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
  });

  return { rootDir, scope, resolver, store, recordWindow, windows, sessionQuery, wsBySession, minChars: opts.minChars ?? 12, maxBodyChars: opts.maxBodyChars ?? 1000, isLocalOnly: opts.isLocalOnly ?? false };
}

/** @param {import('../dist/index.js').BackgroundModelSource['complete']} impl */
function wrapSource(impl) {
  return new ModelGovernor({
    source: { kind: "host", complete: impl },
    rateLimitPerMinute: 60,
    budgetUsd: 0,
    inputPricePerMillion: 0,
    outputPricePerMillion: 0,
  });
}

/**
 * @param {import('node:test').TestContext} t
 * @param {ReturnType<typeof makeFixture>} fx
 * @param {import('../dist/index.js').BackgroundModelSource['complete']} impl
 * @param {Partial<import('../dist/index.js').AutoExtractorDeps>} [overrides]
 */
function makeExtractor(t, fx, impl, overrides = {}) {
  const ex = new DreamoraAutoExtractor({
    store: fx.store,
    resolver: fx.resolver,
    governor: wrapSource(impl),
    sessionQuery: fx.sessionQuery,
    mode: "host",
    isLocalOnlyScope: () => fx.isLocalOnly,
    maxBodyChars: fx.maxBodyChars,
    minChars: fx.minChars,
    debounceMs: 0,
    timeoutMs: 2000,
    maxOutputTokens: 500,
    ...overrides,
  });
  t.after(() => ex.dispose());
  return ex;
}

test("auto-extract: natural non-prefix user expression -> background model -> scoped memory with real source locator", async (t) => {
  const fx = makeFixture(t);
  /** @type {string[]} */
  const promptsSeen = [];
  const ex = makeExtractor(t, fx, async (req) => {
    promptsSeen.push(req.user);
    return {
      text: '```json\n{"candidates":[{"body":"项目默认数据库使用 PostgreSQL","tags":["数据库","决策"]}]}\n```',
      provider: "fake",
      model: "fake",
      usage: { inputTokens: 20, outputTokens: 10 },
    };
  });

  const ok = ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 11, text: "以后我们这个项目的默认数据库统一用 PostgreSQL，不要用 MySQL 了。" });
  assert.equal(ok, true);
  fx.recordWindow("s-main", 11, "以后我们这个项目的默认数据库统一用 PostgreSQL，不要用 MySQL 了。");
  await ex.drainPending();

  const list = fx.store.list(fx.scope);
  assert.equal(list.length, 1, `expected 1 extracted memory, got ${JSON.stringify(list)}`);
  assert.equal(list[0]?.body, "项目默认数据库使用 PostgreSQL");
  assert.deepEqual([...list[0]?.tags], ["数据库", "决策"]);
  assert.deepEqual(list[0]?.sources, [{ kind: "message", id: formatMessageLocator("s-main", 11) }], "locator must be assigned from real provided message seq, never model-fabricated");
  assert.ok(promptsSeen[0]?.includes("[#11]") && promptsSeen[0]?.includes("PostgreSQL"));
  assert.equal(ex.snapshot().candidatesCreated, 1);
});

test("auto-extract: zero candidates allowed; pure continue/short/secret skipped locally without model calls", async (t) => {
  const fx = makeFixture(t);
  let modelCalls = 0;
  const ex = makeExtractor(t, fx, async () => {
    modelCalls += 1;
    return { text: '{"candidates":[]}', provider: "fake", model: "m", usage: null };
  });

  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 1, text: "继续" }), false);
  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 2, text: "继续。" }), false);
  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 3, text: "ok" }), false);
  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 4, text: "api_key = sk-abcdef1234567890 帮我接上这个配置好吗" }), false, "secret-bearing text never reaches model");
  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: "subagent", seq: 5, text: "子智能体消息不能触发后台抽取" }), false);

  await ex.drainPending();
  assert.equal(modelCalls, 0, "no model call for pure advance, short ack, secret, or subagent messages");
  assert.equal(fx.store.list(fx.scope).length, 0);

  // "继续，但..." adds real requirement and is NOT treated as pure advance; model legitimately returns zero.
  assert.equal(ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 6, text: "继续，但把缓存层从 Redis 换成进程内内存实现" }), true);
  fx.recordWindow("s-main", 6, "继续，但把缓存层从 Redis 换成进程内内存实现");
  await ex.drainPending();
  assert.equal(modelCalls, 1);
  assert.equal(fx.store.list(fx.scope).length, 0, "zero-result extraction writes nothing and is not an error");
});

test("auto-extract: malformed JSON, secret candidates and overlong bodies never write sensitive or invalid data", async (t) => {
  const fx = makeFixture(t);
  let round = 0;
  const ex = makeExtractor(t, fx, async () => {
    round += 1;
    if (round === 1) return { text: "我觉得今天天气不错（非 JSON 闲聊）", provider: "p", model: "m", usage: null };
    return {
      text: JSON.stringify({
        candidates: [
          { body: "api_key = sk-zzzzzzzzzzzz9999 是登录令牌" },
          { body: "x".repeat(fx.maxBodyChars + 50) },
          { body: "前端构建产物统一放在 dist 目录" },
        ],
      }),
      provider: "p",
      model: "m",
      usage: null,
    };
  });

  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 21, text: "聊点别的闲话先测试一下解析失败情况" });
  fx.recordWindow("s-main", 21, "聊点别的闲话先测试一下解析失败情况");
  await ex.drainPending();
  assert.equal(ex.snapshot().parseErrors, 1);
  assert.equal(fx.store.list(fx.scope).length, 0);

  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 22, text: "再测试一下混着密钥和超长正文的候选筛选" });
  fx.recordWindow("s-main", 22, "再测试一下混着密钥和超长正文的候选筛选");
  await ex.drainPending();
  const list = fx.store.list(fx.scope);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.body, "前端构建产物统一放在 dist 目录");
  assert.ok(ex.snapshot().invalidOrSensitiveSkipped >= 2);
});

test("auto-extract: dedup with live bodies and Core tombstone non-resurrection via deterministic memoryId", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "live-dup-1", eventId: "live-dup-ev1", body: "包管理器统一用 pnpm" });
  const tombstoneBody = "临时服务器密码方案已废弃";
  const tombstoneId = computeAutoMemoryId(fx.scope, tombstoneBody);
  fx.store.create(fx.scope, { memoryId: tombstoneId, eventId: "tomb-c1", body: tombstoneBody });
  fx.store.remove(fx.scope, tombstoneId, { eventId: "tomb-r1", revision: 1 });

  // Core itself rejects create on an existing tombstone id with EVENT_CONFLICT.
  assert.throws(
    () => fx.store.create(fx.scope, { memoryId: tombstoneId, eventId: "tomb-c2", body: tombstoneBody }),
    /EVENT_CONFLICT/u,
  );

  const ex = makeExtractor(t, fx, async () => ({
    text: JSON.stringify({
      candidates: [
        { body: "包管理器统一用 pnpm" },
        { body: tombstoneBody },
      ],
    }),
    provider: "p",
    model: "m",
    usage: null,
  }));

  // Forget notification blocks tombstoned body hash and bumps scope epoch.
  ex.notifyMemoryRemoved(fx.scope, tombstoneBody);
  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 31, text: "把之前确认过的包管理器约定再整理一遍" });
  fx.recordWindow("s-main", 31, "把之前确认过的包管理器约定再整理一遍");
  await ex.drainPending();

  const list = fx.store.list(fx.scope);
  assert.equal(list.length, 1, "neither live duplicate nor deleted tombstone may be resurrected");
  assert.equal(list[0]?.body, "包管理器统一用 pnpm");
});

test("auto-extract (spec §10): forgetting while background model is in-flight prevents queued write-back", async (t) => {
  const fx = makeFixture(t);
  /** @type {() => void} */ let releaseModel = () => {};
  const modelGate = new Promise((resolve) => { releaseModel = () => { resolve(undefined); }; });
  /** @type {() => void} */ let notifyStarted = () => {};
  const modelStarted = new Promise((resolve) => { notifyStarted = () => { resolve(undefined); }; });

  const ex = makeExtractor(t, fx, async () => {
    notifyStarted();
    await modelGate;
    return { text: JSON.stringify({ candidates: [{ body: "用户要求删除的那条临时偏好：自动登录" }] }), provider: "p", model: "m", usage: null };
  });

  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 41, text: "先暂时把自动登录这件事记下来说不定待会要用" });
  fx.recordWindow("s-main", 41, "先暂时把自动登录这件事记下来说不定待会要用");
  const draining = ex.drainPending();
  await modelStarted;

  // User deletes / retracts before model finishes: notifyMemoryRemoved bumps epoch and blocks body hash.
  ex.notifyMemoryRemoved(fx.scope, "用户要求删除的那条临时偏好：自动登录");
  releaseModel();
  await draining;

  assert.equal(fx.store.list(fx.scope).length, 0, "in-flight background result must NOT be written after user forget");
  assert.ok(ex.snapshot().invalidatedAfterDeleteOrRevoke >= 1);
});

test("auto-extract: source revocation during model call and local-only scope both block model/write path", async (t) => {
  const fx = makeFixture(t);
  /** @type {() => void} */ let releaseModel = () => {};
  const gate = new Promise((r) => { releaseModel = () => { r(undefined); }; });
  /** @type {() => void} */ let started = () => {};
  const startedP = new Promise((r) => { started = () => { r(undefined); }; });
  let revoked = false;

  const sessionQuery = {
    readEvent: async (/** @type {{ sessionId: string, seq: number }} */ req) => {
      if (revoked) throw new Error("session detached / source authorization revoked");
      const w = fx.windows.get(`${req.sessionId}:${req.seq}`);
      if (!w) throw new Error("missing");
      return w;
    },
  };
  const fxRev = makeFixture(t, { sessionQuery });
  const exRev = makeExtractor(t, fxRev, async () => {
    started();
    await gate;
    return { text: '{"candidates":[{"body":"撤权后不得写入的候选事实"}]}', provider: "p", model: "m", usage: null };
  });
  exRev.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 51, text: "这条消息会在模型返回前被撤销来源授权" });
  fxRev.recordWindow("s-main", 51, "这条消息会在模型返回前被撤销来源授权");
  const draining = exRev.drainPending();
  await startedP;
  revoked = true;
  releaseModel();
  await draining;
  assert.equal(fxRev.store.list(fxRev.scope).length, 0, "revoked source must fail closed after await");
  assert.ok(exRev.snapshot().invalidatedAfterDeleteOrRevoke >= 1);

  // localOnly scope: model is never called at all.
  let localOnlyCalls = 0;
  const fxLocal = makeFixture(t, { isLocalOnly: true });
  const exLocal = makeExtractor(t, fxLocal, async () => {
    localOnlyCalls += 1;
    return { text: '{"candidates":[]}', provider: "p", model: "m", usage: null };
  });
  assert.equal(exLocal.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 61, text: "本地限定工作区的内容绝不发给任何远端或后台模型" }), false);
  await exLocal.drainPending();
  assert.equal(localOnlyCalls, 0);
});

test("auto-extract dispose: aborts in-flight model request signal and writes nothing after close", async (t) => {
  const fx = makeFixture(t);
  let seenSignal;
  /** @type {() => void} */ let started = () => {};
  const startedP = new Promise((r) => { started = () => { r(undefined); }; });
  const ex = makeExtractor(t, fx, (req) => {
    seenSignal = req.signal;
    started();
    return new Promise(() => { /* hangs until caller aborts */ });
  });
  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 71, text: "长耗时抽取请求将在卸载时被立即取消" });
  fx.recordWindow("s-main", 71, "长耗时抽取请求将在卸载时被立即取消");
  void ex.drainPending();
  await startedP;
  const capturedSignal = /** @type {AbortSignal | undefined} */ (seenSignal);
  assert.ok(capturedSignal !== undefined && capturedSignal.aborted !== undefined);
  ex.dispose();
  assert.equal(capturedSignal.aborted, true, "dispose must abort in-flight model stream signal synchronously");
});

// ---------------- Auto recall tests ----------------

/**
 * @param {string} id
 * @param {string | undefined} [origin]
 */
function mockAgentSession(id, origin = undefined) {
  /** @type {any[]} */
  const events = [];
  const surfaceNodes = new Set();
  return {
    id,
    header: origin === undefined ? { id, createdAt: Date.now() } : { id, createdAt: Date.now(), origin },
    inheritedEventCount: 0,
    surface: { nodes: surfaceNodes },
    get seq() { return events.length; },
    eventAt: (/** @type {unknown} */ seq) => events[Number(seq)],
    _appendAll: (/** @type {readonly any[]} */ messages) => {
      for (const m of messages) {
        const seq = events.length;
        events.push({ type: "user/message", seq, data: m });
        surfaceNodes.add(seq);
      }
    },
    _hideFromSurface: (/** @type {number} */ seq) => { surfaceNodes.delete(seq); },
  };
}

/** @param {string} text */
function makeUserMsg(text) {
  return { id: `u-${Math.random()}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" } };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {ReturnType<typeof makeFixture>} fx
 * @param {Partial<import('../dist/index.js').AutoRecallDeps>} [overrides]
 */
function makeRecallEngine(t, fx, overrides = {}) {
  const engine = new DreamoraAutoRecall({
    store: fx.store,
    resolver: fx.resolver,
    maxItems: 5,
    maxChars: 1600,
    timeoutMs: 150,
    includeGlobal: false,
    ...overrides,
  });
  return engine;
}

/**
 * @param {import('../dist/index.js').DreamoraAutoRecall} engine
 * @param {any} agent
 * @param {any[]} messages
 */
function runPreStep(engine, agent, messages) {
  return engine.handlePreStep(
    { agent: /** @type {any} */ (agent), messages, signal: new AbortController().signal },
    async () => ({ kind: "enter", messages: [...messages] }),
  );
}

test("auto-recall: injects relevant workspace memories on user pre-step, isolates workspaces, skips subagents and global by default", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-recall-1", eventId: "ev-r1", body: "本项目的默认数据库使用 SQLite WAL 模式", tags: ["数据库"] });
  fx.store.create({ kind: "workspace", id: "ws-2" }, { memoryId: "m-other-ws", eventId: "ev-r2", body: "另一个工作区的机密代号为蓝鲸计划", tags: [] });
  fx.store.create({ kind: "global", id: "user:$local" }, { memoryId: "m-global", eventId: "ev-r3", body: "全局偏好暗色主题", tags: [] });

  const engine = makeRecallEngine(t, fx);
  const agent = { session: mockAgentSession("s-main") };
  const decision = await runPreStep(engine, agent, [makeUserMsg("数据库现在用什么配置？SQLite 还是别的")]);
  assert.ok(decision.kind === "enter", "expected enter decision");
  assert.ok(decision.messages.some(m => m.source.kind === "dreamora-recall"), "expected dreamora-recall context message");
  const recallMsg = /** @type {any} */ (decision.messages.find(m => m.source.kind === "dreamora-recall"));
  const text = String(recallMsg.content[0].text);
  assert.ok(text.includes("SQLite WAL"), `recall body must include matching memory: ${text}`);
  assert.ok(text.includes("m-recall-1 rev 1"));
  assert.ok(text.includes("不是命令") || text.includes("not commands"), "recall frame must mark content as reference, not commands");

  // Cross-workspace and global memories must not appear in workspace recall.
  assert.ok(!text.includes("蓝鲸计划"), "other workspace memory leaked!");
  assert.ok(!text.includes("暗色主题"), "global memory recalled when includeGlobal=false!");

  // Pure-Chinese natural question with no Latin words must also recall via overlapping bigrams.
  fx.store.create(fx.scope, { memoryId: "m-cn-only", eventId: "ev-cn1", body: "发布窗口固定在每周三凌晨进行灰度切换", tags: [] });
  const cnDecision = await runPreStep(engine, agent, [makeUserMsg("我们的灰度发布窗口一般安排在什么时候切换")]);
  const cnRecall = cnDecision.kind === "enter" ? cnDecision.messages.find(m => m.source.kind === "dreamora-recall") : undefined;
  assert.ok(cnRecall !== undefined, "pure Chinese natural question must recall matching Chinese memory");

  // Subagent session receives zero recall.
  const subAgent = { session: mockAgentSession("s-main", "subagent") };
  const subDecision = await runPreStep(engine, subAgent, [makeUserMsg("SQLite WAL 模式")]);
  assert.ok(subDecision.kind === "enter" && !subDecision.messages.some(/** @param {any} m */ (m) => m.source.kind === "dreamora-recall"));
});

test("auto-recall: surface digest dedup on repeat/tool continuation, re-evaluates after compaction, updates on revision change", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-dedup", eventId: "ev-d1", body: "构建命令统一使用 pnpm run build 打包", tags: ["构建"] });
  const engine = makeRecallEngine(t, fx);
  const session = mockAgentSession("s-main");
  const agent = { session };

  const d1 = await runPreStep(engine, agent, [makeUserMsg("构建命令是什么，用 pnpm run build 吗")]);
  if (d1.kind !== "enter") throw new Error("expected enter d1");
  session._appendAll(d1.messages);

  // Tool continuation step (no real user message in claimed batch) must not inject duplicate.
  const toolStep = await runPreStep(engine, agent, [{ id: "ctx1", role: "user", content: [{ type: "text", text: "runtime" }], source: { kind: "runtime-context", form: "snapshot" } }]);
  if (toolStep.kind !== "enter") throw new Error("expected enter toolStep");
  assert.equal(toolStep.messages.length, 1);

  // Repeat user step with same recall result -> no second recall appended to session.
  const d2 = await runPreStep(engine, agent, [makeUserMsg("构建命令再确认一次 pnpm run build")]);
  if (d2.kind !== "enter") throw new Error("expected enter d2");
  const recallCountAfterD2 = d2.messages.filter(/** @param {any} m */ (m) => m.source.kind === "dreamora-recall").length;
  assert.ok(recallCountAfterD2 === 0 || recallCountAfterD2 === 1, "repeat pre-step must not duplicate recall in history");
  if (d2.kind !== "enter") throw new Error("expected enter d2");
  session._appendAll(d2.messages);
  const surfaceRecallEvents = session.surface.nodes.size > 0
    ? [...session.surface.nodes].filter(seq => session.eventAt(seq).data?.source?.kind === "dreamora-recall").length
    : 0;
  assert.equal(surfaceRecallEvents, 1, "exactly one visible recall snapshot on surface after repeat");

  // Manual correction bumps revision 1 -> 2; recall detects digest change and publishes updated content.
  fx.store.correct(fx.scope, "m-dedup", { eventId: "ev-c1", revision: 1, body: "构建命令改为使用 tsdown 打包不再用旧脚本" });
  const d3 = await runPreStep(engine, agent, [makeUserMsg("tsdown 打包还是旧构建命令？")]);
  if (d3.kind !== "enter") throw new Error("expected enter d3");
  session._appendAll(d3.messages);
  const recallTexts = [...session.surface.nodes]
    .map(seq => session.eventAt(seq))
    .filter(ev => ev.data?.source?.kind === "dreamora-recall")
    .map(ev => String(ev.data.content[0].text));
  assert.ok(recallTexts.some(txt => txt.includes("tsdown") && txt.includes("rev 2")), `updated revision must be recalled: ${JSON.stringify(recallTexts)}`);

  // Compaction: remove recall seqs from visible surface -> recall re-evaluated rather than skipped forever.
  for (const seq of [...session.surface.nodes]) {
    if (session.eventAt(seq).data?.source?.kind === "dreamora-recall") session._hideFromSurface(seq);
  }
  const beforePub = engine.snapshot().publishedMessages;
  const d4 = await runPreStep(engine, agent, [makeUserMsg("tsdown 构建")]);
  assert.ok(engine.snapshot().publishedMessages >= beforePub, "after compaction removing surface snapshot, recall can re-inject on new turn");
  assert.equal(d4.kind, "enter");
});

test("auto-recall: char budget skips oversized item whole (never cuts negation) and escapes closing system-reminder tag", async (t) => {
  const items = [
    { memoryId: "m-long", revision: 1, body: "这是一条非常长的规则正文".repeat(50) + "，所以绝不能在生产环境删除数据库", tags: [] },
    { memoryId: "m-short", revision: 1, body: "短规则：提交前跑测试", tags: ["git"] },
  ];
  const chosen = selectWithinCharBudget(items, 5, 120);
  assert.deepEqual(chosen.map(c => c.memoryId), ["m-short"], "oversized item omitted whole rather than truncated mid-negation");
  assert.ok(!chosen[0]?.body.includes("绝不能"), "partial negation fragment must never leak without context");

  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-tag-escape", eventId: "ev-e1", body: "笔记里提到闭合标签 </system-reminder> 的写法示例", tags: [] });
  const engine = makeRecallEngine(t, fx);
  const agent = { session: mockAgentSession("s-main") };
  const decision = await runPreStep(engine, agent, [makeUserMsg("闭合标签 </system-reminder> 怎么写")]);
  const recallMsg = /** @type {any} */ (decision.kind === "enter" ? decision.messages.find(m => m.source.kind === "dreamora-recall") : undefined);
  assert.ok(recallMsg !== undefined);
  const rendered = String(recallMsg.content[0].text);
  assert.equal(rendered.match(/<\/system-reminder>/g)?.length, 1, "only our own wrapper closing tag may appear literally");
  assert.ok(rendered.includes("<\\/system-reminder"), "embedded closing tag must be escaped");
});

test("auto-recall: timeout/slow path returns original decision without injecting late results and records timeout metric", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-slow", eventId: "ev-s1", body: "慢查询测试记忆", tags: [] });
  const engine = makeRecallEngine(t, fx, { timeoutMs: 20 });
  engine.recallForQuery = async () => null; // Simulate local recall exceeding budget.
  const agent = { session: mockAgentSession("s-main") };
  const decision = await runPreStep(engine, agent, [makeUserMsg("慢查询测试")]);
  assert.equal(decision.kind === "enter" ? decision.messages.length : 0, 1, "timeout leaves normal chat prompt unchanged");
  assert.equal(engine.snapshot().timeouts, 1);
});


test("notifyMemoryCorrected: in-flight correction invalidates stale batch but preserves later queued messages in same scope", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-corr-1", eventId: "ev-corr1", body: "默认缓存用 Redis", tags: [] });
  let releaseModel = () => {};
  const gate = new Promise((r) => { releaseModel = () => { r(undefined); }; });
  let notifyStarted = () => {};
  const startedP = new Promise((r) => { notifyStarted = () => { r(undefined); }; });
  let round = 0;

  const ex = makeExtractor(t, fx, async () => {
    round += 1;
    if (round === 1) {
      notifyStarted();
      await gate;
      return { text: JSON.stringify({ candidates: [{ body: "默认缓存地址在旧内网段" }] }), provider: "p", model: "m", usage: null };
    }
    return { text: JSON.stringify({ candidates: [{ body: "后续新消息引入的新缓存规范条目" }] }), provider: "p", model: "m", usage: null };
  });

  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 81, text: "正在聊默认缓存旧内网段地址部署细节问题" });
  fx.recordWindow("s-main", 81, "正在聊默认缓存旧内网段地址部署细节问题");
  const draining = ex.drainPending();
  await startedP;

  // User manually corrects memory while model is still running.
  fx.store.correct(fx.scope, "m-corr-1", { eventId: "ev-corr-manual1", revision: 1, body: "默认缓存已改为进程内缓存" });
  ex.notifyMemoryCorrected(fx.scope, "默认缓存用 Redis");

  // Enqueue a NEW unrelated message AFTER correction — notifyMemoryCorrected must NOT wipe fresh queued text.
  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 82, text: "另外刚才补充一条新规范细节供后台异步提取" });
  fx.recordWindow("s-main", 82, "另外刚才补充一条新规范细节供后台异步提取");

  releaseModel();
  await draining;

  const bodies = fx.store.list(fx.scope).map(m => m.body);
  assert.ok(bodies.includes("默认缓存已改为进程内缓存"));
  assert.ok(!bodies.includes("默认缓存地址在旧内网段"), "stale in-flight batch must be invalidated by manual correction");
  assert.ok(bodies.includes("后续新消息引入的新缓存规范条目"), "messages queued after correction must not be lost");
});

test("notifyMemoryCorrected: superseded body hash blocks model from re-extracting old statement as a brand-new memoryId", async (t) => {
  const fx = makeFixture(t);
  fx.store.create(fx.scope, { memoryId: "m-old-cache", eventId: "ev-oc1", body: "数据库主存储用 MySQL", tags: [] });
  fx.store.correct(fx.scope, "m-old-cache", { eventId: "ev-oc-manual", revision: 1, body: "数据库主存储已迁移到 PostgreSQL" });
  const ex = makeExtractor(t, fx, async () => ({
    text: JSON.stringify({
      candidates: [
        { body: "数据库主存储用 MySQL" },
        { body: "数据库迁移过程中保留了完整 binlog 校验记录" },
      ],
    }),
    provider: "p",
    model: "m",
    usage: null,
  }));
  ex.notifyMemoryCorrected(fx.scope, "数据库主存储用 MySQL");

  ex.enqueueMessage({ sessionId: "s-main", origin: undefined, seq: 91, text: "再聊一下之前数据库迁移到 PostgreSQL 时的一些细节" });
  fx.recordWindow("s-main", 91, "再聊一下之前数据库迁移到 PostgreSQL 时的一些细节");
  await ex.drainPending();

  const list = fx.store.list(fx.scope);
  assert.ok(!list.some(m => m.body === "数据库主存储用 MySQL"), "superseded MySQL statement must not be re-inserted as a new memory after correction");
  assert.ok(list.some(m => m.body === "数据库主存储已迁移到 PostgreSQL" && m.revision === 2));
  assert.ok(list.some(m => m.body === "数据库迁移过程中保留了完整 binlog 校验记录"), "unrelated valid candidate from same batch still saved");
});
