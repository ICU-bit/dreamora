// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import ToolsService from "@deepseek-ai/dsh-tools";
import * as nativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import { createScope } from "@deepseek-ai/dsh-scope";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { MemoryStore } from "../../core/dist/index.js";
import * as dreamoraPlugin from "../dist/index.js";

/**
 * @param {Context} ctx
 * @param {string} name
 * @param {unknown[]} args
 */
function emitHost(ctx, name, ...args) {
  Reflect.apply(ctx.emit, ctx, [name, ...args]);
}

/**
 * @param {() => boolean} cond
 * @param {string} label
 */
async function waitFor(cond, label) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try { if (cond()) return; } catch { /* still settling */ }
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`Timed out: ${label}`);
}

/**
 * Mount real plugin on synthetic Cordis host (mirrors host-integration.test.mjs harness).
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} pluginConfig
 * @param {{ llm?: unknown, seedDb?: (dbFile: string) => void, databasePathTransform?: (nativePath: string) => string }} [opts]
 */
async function createAutoHost(t, pluginConfig, opts = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), "dreamora-auto-host-"));
  const ws1Dir = join(rootDir, "ws1");
  const wsLocalDir = join(rootDir, "wsLocal");
  mkdirSync(ws1Dir);
  mkdirSync(wsLocalDir);
  const dbFile = join(rootDir, "data", "dreamora.sqlite");
  if (opts.seedDb !== undefined) opts.seedDb(dbFile);

  const wsBySession = new Map();
  const envDirs = new Map([["env-1", ws1Dir], ["env-local", wsLocalDir]]);
  const windows = new Map();

  const fakeWorkspaceRegistry = {
    resolveBySession: (/** @type {string} */ id) => {
      const ws = wsBySession.get(id);
      return ws === undefined ? undefined : { id: ws.id, defaultEnvironmentId: ws.defaultEnvironmentId };
    },
    environments: { mainDirectory: (/** @type {string} */ envId) => envDirs.get(String(envId)) ?? ws1Dir },
  };
  const fakeSessionQuery = {
    readEvent: async (/** @type {{ sessionId: unknown, seq: unknown }} */ req) => {
      const win = windows.get(`${String(req.sessionId)}:${Number(req.seq)}`);
      if (win === undefined) throw new Error("event missing");
      return win;
    },
  };

  const rootCtx = new Context();
  rootCtx.provide("systemPrompt", { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 });
  rootCtx.provide("workspaceRegistry", fakeWorkspaceRegistry);
  rootCtx.provide("sessionQuery", fakeSessionQuery);
  if (opts.llm !== undefined) rootCtx.provide("llm", opts.llm);

  rootCtx.plugin(ToolsService);
  rootCtx.plugin({ name: nativeToolRegistry.name, inject: nativeToolRegistry.inject, apply: nativeToolRegistry.apply });
  const configuredDbFile = opts.databasePathTransform !== undefined ? opts.databasePathTransform(dbFile) : dbFile;
  rootCtx.plugin(
    { name: dreamoraPlugin.name, inject: dreamoraPlugin.inject, Config: dreamoraPlugin.Config, apply: dreamoraPlugin.apply },
    { databasePath: configuredDbFile, ...pluginConfig },
  );

  await waitFor(() => dreamoraPlugin.TOOL_NAMES.every(n => rootCtx.get("tools")?.getAll().some(d => d.name === n)), "tools registered");

  /** @type {Array<ReturnType<typeof createScope>>} */
  const scopes = [];
  function addAgent(/** @type {string} */ sessionId, /** @type {string} */ workspaceId, /** @type {{ origin?: string }} */ agentOpts = {}) {
    const envId = workspaceId === "ws-local" ? "env-local" : "env-1";
    wsBySession.set(sessionId, { id: workspaceId, defaultEnvironmentId: envId });
    const header = {
      id: sessionId,
      createdAt: Date.now(),
      cwd: envId === "env-local" ? wsLocalDir : ws1Dir,
      ...(agentOpts.origin !== undefined ? { origin: agentOpts.origin } : {}),
    };
    const eventsMap = new Map();
    const session = {
      id: sessionId,
      header,
      inheritedEventCount: 0,
      surface: { nodes: new Set() },
      get seq() { return eventsMap.size; },
      eventAt: (/** @type {unknown} */ seq) => eventsMap.get(Number(seq)),
    };
    const agentSeed = { id: sessionId, session };
    const scope = createScope(rootCtx, agentSeed);
    scopes.push(scope);
    const agent = Object.assign(agentSeed, { ctx: scope.ctx });
    return { agent, session, scope, nextSeq: 10 };
  }

  function emitUser(/** @type {ReturnType<typeof addAgent>} */ handle, /** @type {string} */ text) {
    const seq = handle.nextSeq++;
    const event = {
      type: "user/message",
      seq,
      time: Date.now(),
      data: { id: `m-${handle.session.id}-${seq}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" } },
    };
    windows.set(`${handle.session.id}:${seq}`, { session: handle.session.header, inheritedEventCount: 0, target: event });
    emitHost(rootCtx, "session/event", handle.session, event);
    return { seq, locator: dreamoraPlugin.formatMessageLocator(String(handle.session.id), seq) };
  }

  /** @param {string} name @param {Record<string, unknown>} args @param {unknown} agent */
  async function callTool(name, args, agent) {
    const batch = await rootCtx.tools.execute({
      calls: [{ type: "tool-call", id: ToolCallId(`auto-${Date.now()}-${Math.random()}`), name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
      agent: /** @type {any} */ (agent),
    });
    const r = batch.results[0]?.result;
    assert.ok(r !== undefined);
    return r;
  }

  t.after(async () => {
    for (const s of scopes.splice(0).reverse()) { try { await s.dispose(); } catch { /* ignore */ } }
    await rootCtx.fiber.dispose();
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
  });

  return { rootCtx, dbFile, addAgent, emitUser, callTool };
}

test("host integration: default config keeps alpha.1 behavior (autoExtract off, zero model calls, status service present)", async (t) => {
  const h = await createAutoHost(t, {});
  const service = h.rootCtx.get("dreamoraAutomation");
  assert.ok(service !== undefined, "dreamoraAutomation service provided");
  const status = service.status();
  assert.equal(status.autoExtractMode, "off");
  assert.equal(status.autoRecallEnabled, false);
  assert.equal(status.governor, null);

  const handle = h.addAgent("s-default", "ws-1");
  h.emitUser(handle, "这句自然语言不希望触发任何后台模型调用，数据库喜欢用 PostgreSQL");
  await new Promise(r => setTimeout(r, 120));
  // Only local stores may exist via rule capture; non-prefix writes nothing.
  const store = MemoryStore.open(h.dbFile);
  try {
    const rows = store.list({ kind: "workspace", id: "ws-1" });
    assert.equal(rows.length, 0);
  } finally { store.close(); }
});

test("host integration: autoExtract='host' extracts natural user messages via host llm service and blocks local-only workspace", async (t) => {
  /** @type {Array<{ provider: string, model: string, system?: string, user: string }>} */
  const modelCalls = [];
  const fakeLlm = /** @type {import('../dist/index.js').HostLlmRuntimeLike} */ ({
    async prepareCall(config) {
      return {
        config: { ...config, maxTokens: 600 },
        stream(options) {
          const firstBlock = options.messages[0]?.content?.[0];
          const userText = firstBlock && typeof firstBlock === "object" && "text" in firstBlock ? String(firstBlock.text) : JSON.stringify(options.messages[0]?.content ?? []);
          modelCalls.push({ provider: config.provider, model: config.model, ...(options.system === undefined ? {} : { system: options.system }), user: userText });
          const text = userText.includes("TypeScript") && !userText.includes("local-only")
            ? '{"candidates":[{"body":"团队新后端服务统一使用 TypeScript 编写","tags":["技术栈"]}]}'
            : '{"candidates":[]}';
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "text" };
            yield { type: "text-delta", index: 0, text };
            yield { type: "block-end", index: 0, block: { type: "text", text } };
            yield { type: "usage", usage: { inputTokens: 80, outputTokens: 20 } };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    },
  });

  const h = await createAutoHost(t, {
    autoExtract: "host",
    hostProvider: "deepseek-official",
    hostModel: "deepseek-v4-flash",
    extractionDebounceMs: 0,
    localOnlyWorkspaceIds: ["ws-local"],
    enableAdminHttpApi: false,
  }, { llm: fakeLlm });

  const mainAgent = h.addAgent("s-auto-1", "ws-1");
  const sent = h.emitUser(mainAgent, "最近大家在讨论后端重构，我觉得新写的后端服务以后都统一用 TypeScript 会更省心");

  await waitFor(() => {
    const st = h.rootCtx.get("dreamoraAutomation")?.status();
    return (st?.extract?.candidatesCreated ?? 0) >= 1;
  }, "auto-extracted candidate persisted");

  const store = MemoryStore.open(h.dbFile);
  try {
    const items = store.list({ kind: "workspace", id: "ws-1" });
    assert.equal(items.length, 1);
    assert.equal(items[0]?.body, "团队新后端服务统一使用 TypeScript 编写");
    assert.deepEqual(items[0]?.sources, [{ kind: "message", id: sent.locator }]);
  } finally { store.close(); }

  const snap = h.rootCtx.get("dreamoraAutomation")?.status();
  assert.equal(snap?.governor?.totalCallsSucceeded, 1);
  assert.ok(modelCalls.length >= 1);
  assert.equal(modelCalls[0]?.provider, "deepseek-official");

  // Local-only workspace message must never trigger model call.
  const localAgent = h.addAgent("s-local-1", "ws-local");
  h.emitUser(localAgent, "这是我们本地限定工作区的内部秘密讨论，关于 TypeScript 的内部规划");
  await new Promise(r => setTimeout(r, 150));
  assert.ok(!modelCalls.some(c => c.user.includes("本地限定工作区")), "local-only workspace content reached model prompt!");
  assert.equal(h.rootCtx.get("dreamoraAutomation")?.status().governor?.totalCallsStarted, 1);
});

test("host integration: host model auth failure pauses further automatic model calls and never touches local search tools", async (t) => {
  let calls = 0;
  const fakeLlm = /** @type {import('../dist/index.js').HostLlmRuntimeLike} */ ({
    async prepareCall(config) {
      return {
        config,
        stream() {
          calls += 1;
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "text" };
            yield { type: "block-end", index: 0, block: { type: "text", text: "" } };
            yield { type: "finish", reason: { kind: "error", failure: { code: "AUTH_INVALID_KEY", message: "unauthorized" } } };
          })();
        },
      };
    },
  });
  const h = await createAutoHost(t, {
    autoExtract: "host",
    hostProvider: "deepseek-official",
    hostModel: "m",
    extractionDebounceMs: 0,
    enableAdminHttpApi: false,
  }, { llm: fakeLlm });

  const handle = h.addAgent("s-auth", "ws-1");
  h.emitUser(handle, "第一条自然语言触发一次模型鉴权失败然后暂停后续后台重试");
  await waitFor(() => h.rootCtx.get("dreamoraAutomation")?.status().extract?.authFailurePaused === true, "auth failure pauses background extractor");
  assert.equal(calls, 1);

  h.emitUser(handle, "第二条自然语言在授权失效后也不应反复重试后台模型调用");
  await new Promise(r => setTimeout(r, 150));
  assert.equal(calls, 1, "auth failure must not retry endlessly");
  assert.equal(h.rootCtx.get("dreamoraAutomation")?.status().governor?.totalCallsStarted, 1);

  // Local read tools still function even though background model failed auth.
  const toolResult = await h.callTool("dreamora_search", { query: "PostgreSQL" }, handle.agent);
  assert.equal(toolResult.isError, false, `local recall tool must work after model auth failure: ${JSON.stringify(toolResult)}`);
});

test("host integration: autoRecall=true injects memory via REAL Cordis agent/pre-step waterfall with zero extra model calls", async (t) => {
  let modelCalls = 0;
  const fakeLlm = /** @type {import('../dist/index.js').HostLlmRuntimeLike} */ ({
    async prepareCall(config) {
      return {
        config,
        stream() {
          modelCalls += 1;
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "text" };
            yield { type: "text-delta", index: 0, text: '{"candidates":[]}' };
            yield { type: "block-end", index: 0, block: { type: "text", text: '{"candidates":[]}' } };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    },
  });
  const h = await createAutoHost(t, {
    autoRecall: true,
    autoRecallMaxItems: 5,
    autoRecallMaxChars: 1200,
    autoRecallTimeoutMs: 200,
    autoExtract: "host",
    hostProvider: "deepseek-official",
    hostModel: "m",
    enableAdminHttpApi: false,
  }, {
    llm: fakeLlm,
    seedDb: (/** @type {string} */ file) => {
      mkdirSync(dirname(file), { recursive: true });
      const seed = MemoryStore.open(file);
      try {
        seed.create({ kind: "workspace", id: "ws-1" }, { memoryId: "seed-1", eventId: "seed-ev1", body: "部署流水线固定在北京时间凌晨两点灰度发布", tags: ["发布"] });
      } finally { seed.close(); }
    },
  });

  const handle = h.addAgent("s-recall", "ws-1");
  const userMsg = { id: "u-recall-1", role: "user", content: [{ type: "text", text: "我们的灰度发布流水线安排在几点？" }], source: { kind: "user" } };

  // Dispatch through real Cordis scoped waterfall (`scope.ctx.waterfall('agent/pre-step', ...)`).
  const runWaterfall = async () => {
    const waterfall = Reflect.get(handle.agent.ctx, "waterfall");
    const decision = await Reflect.apply(waterfall, handle.agent.ctx, [
      "agent/pre-step",
      { agent: handle.agent, messages: [userMsg], signal: new AbortController().signal, turn: 1, step: 1 },
      async () => ({ kind: "enter", messages: [userMsg] }),
    ]);
    return decision;
  };

  const d1 = await runWaterfall();
  assert.equal(d1.kind, "enter");
  const injected = d1.kind === "enter" ? d1.messages.filter((/** @type {any} */ m) => m.source?.kind === "dreamora-recall") : [];
  assert.equal(injected.length, 1, `expected one recall message via real Cordis waterfall: ${JSON.stringify({ status: h.rootCtx.get("dreamoraAutomation")?.status(), d1 })}`);
  assert.ok(String(injected[0]?.content?.[0]?.text).includes("凌晨两点"));
  assert.equal(modelCalls, 0, "pure recall must not call any LLM");
  assert.equal(h.rootCtx.get("dreamoraAutomation")?.status().recall?.publishedMessages, 1);

  // Subagent scope waterfall must skip recall.
  const sub = h.addAgent("s-recall-sub", "ws-1", { origin: "subagent" });
  const dSub = await Reflect.apply(Reflect.get(sub.agent.ctx, "waterfall"), sub.agent.ctx, [
    "agent/pre-step",
    { agent: sub.agent, messages: [userMsg], signal: new AbortController().signal, turn: 1, step: 1 },
    async () => ({ kind: "enter", messages: [userMsg] }),
  ]);
  assert.ok(!dSub.messages.some((/** @type {any} */ m) => m.source?.kind === "dreamora-recall"), "subagent must not receive recall via global listener");
});



test("host integration: dreamora_correct during in-flight model aborts stale batch write via real onMemoryCorrected wiring", async (t) => {
  let releaseModel = () => {};
  const gate = new Promise(r => { releaseModel = () => { r(undefined); }; });
  let notifyStarted = () => {};
  const startedP = new Promise(r => { notifyStarted = () => { r(undefined); }; });
  let extractCalls = 0;
  const fakeLlm = /** @type {import('../dist/index.js').HostLlmRuntimeLike} */ ({
    async prepareCall(config) {
      return {
        config,
        stream() {
          extractCalls += 1;
          if (extractCalls === 1) {
            notifyStarted();
            return (async function* () {
              await gate;
              const body = JSON.stringify({ candidates: [{ body: "旧内网缓存节点地址 192.0.2.44" }] });
              yield { type: "block-start", index: 0, blockType: "text" };
              yield { type: "text-delta", index: 0, text: body };
              yield { type: "block-end", index: 0, block: { type: "text", text: body } };
              yield { type: "usage", usage: { inputTokens: 30, outputTokens: 10 } };
              yield { type: "finish", reason: { kind: "stop" } };
            })();
          }
          const empty = '{"candidates":[]}';
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "text" };
            yield { type: "text-delta", index: 0, text: empty };
            yield { type: "block-end", index: 0, block: { type: "text", text: empty } };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    },
  });
  const h = await createAutoHost(t, {
    autoExtract: "host",
    hostProvider: "dreamora-fake",
    hostModel: "m",
    extractionDebounceMs: 0,
    enableAdminHttpApi: false,
  }, { llm: fakeLlm });

  const handle = h.addAgent("s-corr-host", "ws-1");
  const saved = await h.callTool("dreamora_save", { body: "缓存节点初始配置", tags: [] }, handle.agent);
  assert.equal(saved.isError, false);
  const savedVal = saved.value;
  assert.ok(savedVal !== null && typeof savedVal === "object" && !Array.isArray(savedVal));
  const savedId = String(savedVal["memoryId"]);
  const savedRev = Number(savedVal["revision"]);

  h.emitUser(handle, "我们在讨论旧内网缓存节点地址的排查历史");
  await startedP;

  // Main agent corrects the memory while background model is in-flight (produces a DIFFERENT body candidate).
  const corr = await h.callTool("dreamora_correct", { memoryId: savedId, revision: savedRev, body: "缓存节点已全部迁移到新内网", scope: "workspace" }, handle.agent);
  assert.equal(corr.isError, false, JSON.stringify(corr));
  releaseModel();

  await waitFor(() => (h.rootCtx.get("dreamoraAutomation")?.status().extract?.invalidatedAfterDeleteOrRevoke ?? 0) >= 1, "in-flight batch invalidated by manual correction");
  await new Promise(r => setTimeout(r, 80));

  const store = MemoryStore.open(h.dbFile);
  try {
    const rows = store.list({ kind: "workspace", id: "ws-1" });
    assert.ok(!rows.some(r => r.body.includes("192.0.2.44")), "stale candidate from pre-correction batch must NOT write after dreamora_correct");
    assert.equal(rows.length, 1);
    const onlyRow = rows[0];
    assert.ok(onlyRow !== undefined);
    assert.equal(onlyRow.body, "缓存节点已全部迁移到新内网");
    assert.equal(onlyRow.revision, 2);
  } finally { store.close(); }
});

test("host integration: forward-slash absolute databasePath mounts and persists on Windows (issue #17)", async (t) => {
  // 回归 #17：Windows 正斜杠绝对路径原本过配置校验却在 Core checkLocation 报 DATABASE_LOCATION。
  const h = await createAutoHost(t, { enableAdminHttpApi: false }, {
    databasePathTransform: (nativePath) => nativePath.replaceAll("\\", "/"),
  });
  const handle = h.addAgent("s-fwd-slash", "ws-1");
  const saved = await h.callTool("dreamora_save", { body: "正斜杠数据库路径保存验证", tags: [] }, handle.agent);
  assert.equal(saved.isError, false, `save via forward-slash databasePath failed: ${JSON.stringify(saved)}`);

  // 用原生反斜杠路径重新打开同一库，确认插件确实写到了预期文件。
  const store = MemoryStore.open(h.dbFile);
  try {
    const rows = store.list({ kind: "workspace", id: "ws-1" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.body, "正斜杠数据库路径保存验证");
  } finally { store.close(); }
});

test("host integration: host fallback route prefers extracting session route, most-recent order, and dispose cleanup (issue #18)", async (t) => {
  // 回归 #18：空 hostProvider/hostModel 时，A/B 会话不同模型路由不得互相串用。
  /** @type {Array<{ provider: string, model: string }>} */
  const routesUsed = [];
  const fakeLlm = /** @type {import('../dist/index.js').HostLlmRuntimeLike} */ ({
    async prepareCall(config) {
      routesUsed.push({ provider: String(config.provider), model: String(config.model) });
      const text = '{"candidates":[]}';
      return {
        config,
        stream() {
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "text" };
            yield { type: "text-delta", index: 0, text };
            yield { type: "block-end", index: 0, block: { type: "text", text } };
            yield { type: "usage", usage: { inputTokens: 20, outputTokens: 5 } };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    },
  });
  const h = await createAutoHost(t, {
    autoExtract: "host",
    hostProvider: "",
    hostModel: "",
    extractionDebounceMs: 0,
    enableAdminHttpApi: false,
  }, { llm: fakeLlm });

  /** 通过真实 Cordis scoped waterfall 触发 pre-step，并带上宿主模型选择。 */
  const observeRoute = async (/** @type {{ agent: any }} */ handle, /** @type {string} */ provider, /** @type {string} */ model) => {
    const waterfall = Reflect.get(handle.agent.ctx, "waterfall");
    await Reflect.apply(waterfall, handle.agent.ctx, [
      "agent/pre-step",
      {
        agent: handle.agent,
        messages: [],
        modelSelection: { provider, model },
        signal: new AbortController().signal,
        turn: 1,
        step: 1,
      },
      async () => ({ kind: "enter", messages: [] }),
    ]);
  };

  const a = h.addAgent("s-route-a", "ws-1");
  const b = h.addAgent("s-route-b", "ws-1");
  const c = h.addAgent("s-route-c", "ws-1");

  // 先记录 A 再记录 B，随后再次记录 A（A 最近活跃；Map 顺序应从 A,B 刷新为 B,A）。
  await observeRoute(a, "p-a", "m-a");
  await observeRoute(b, "p-b", "m-b");
  await observeRoute(a, "p-a", "m-a");

  // B 抽取：即使最近活跃路由是 A，也必须优先用 B 自己的 p-b/m-b（旧实现会错用第一个插入的 p-a/m-a）。
  h.emitUser(b, "会话 B 的自然语言抽取必须使用会话 B 自己选定的模型路由配置");
  await waitFor(() => routesUsed.length >= 1, "session B extraction call");
  assert.deepEqual(routesUsed[0], { provider: "p-b", model: "m-b" });

  // A 抽取：同样用自己的路由。
  h.emitUser(a, "会话 A 的自然语言抽取也必须使用会话 A 自己选定的模型路由配置");
  await waitFor(() => routesUsed.length >= 2, "session A extraction call");
  assert.deepEqual(routesUsed[1], { provider: "p-a", model: "m-a" });

  // 未记录过路由的会话 C：退到最近观察到的活跃会话（A 刚刷新过，应为 p-a/m-a）。
  h.emitUser(c, "未记录路由的会话应当退到最近观察到的活跃主会话模型而不是最老缓存");
  await waitFor(() => routesUsed.length >= 3, "unobserved session C fallback extraction call");
  assert.deepEqual(routesUsed[2], { provider: "p-a", model: "m-a" });

  // 销毁最近活跃的 A 后，缓存应清理 A，回退到次新的 B 路由（p-b/m-b）。
  emitHost(h.rootCtx, "agent/disposed", { agent: a.agent });
  const d = h.addAgent("s-route-d", "ws-1");
  h.emitUser(d, "销毁最近会话后未记录路由的新会话应当回退到次新活跃模型路由");
  await waitFor(() => routesUsed.length >= 4, "post-dispose fallback extraction call");
  assert.deepEqual(routesUsed[3], { provider: "p-b", model: "m-b" });
});


