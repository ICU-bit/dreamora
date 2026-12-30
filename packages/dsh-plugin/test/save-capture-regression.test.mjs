// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import ToolsService from "@deepseek-ai/dsh-tools";
import * as nativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import { createScope } from "@deepseek-ai/dsh-scope";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import * as dreamoraPlugin from "../dist/index.js";

let callSeq = 0;

/**
 * 通过真实 Cordis ToolsService 管线调用工具，确保 schema 校验、render、isError 行为与线上一致。
 * @param {Context} rootCtx
 * @param {unknown} agent
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
async function callTool(rootCtx, agent, name, args) {
  callSeq += 1;
  const batch = await rootCtx.tools.execute({
    calls: [{ type: "tool-call", id: ToolCallId(`save-reg-${callSeq}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
    agent: /** @type {any} */ (agent),
  });
  const r = batch.results[0]?.result;
  assert.ok(r !== undefined, "expected one tool result");
  return r;
}

/**
 * 挂载真实 Dreamora 插件到最小合成宿主（内存外临时目录 SQLite，零外网、零模型调用）。
 * @param {import('node:test').TestContext} t
 */
async function createHost(t) {
  const rootDir = mkdtempSync(join(tmpdir(), "dreamora-save-reg-"));
  const wsDir = join(rootDir, "ws-main");
  mkdirSync(wsDir);
  const dbFile = join(rootDir, "data", "memory.sqlite");

  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map();
  const fakeWorkspaceRegistry = {
    resolveBySession: (/** @type {string} */ id) => wsBySession.get(id),
    environments: { mainDirectory: () => wsDir },
  };
  /** @type {Map<string, Map<number, any>>} */
  const sessionEvents = new Map();
  const fakeSessionQuery = {
    readEvent: async (/** @type {{ sessionId: string, seq: number }} */ { sessionId, seq }) => {
      const eventsMap = sessionEvents.get(sessionId);
      if (eventsMap === undefined || !eventsMap.has(seq)) throw new Error("event missing");
      return { session: { id: sessionId }, inheritedEventCount: 0, target: eventsMap.get(seq) };
    },
  };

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

  const deadline = Date.now() + 4000;
  while (!dreamoraPlugin.TOOL_NAMES.every(n => rootCtx.get("tools")?.getAll().some(d => d.name === n))) {
    if (Date.now() > deadline) throw new Error("timed out waiting for dreamora tools");
    await new Promise(r => setTimeout(r, 15));
  }

  /** @type {Array<ReturnType<typeof createScope>>} */
  const scopes = [];
  function addAgent(/** @type {string} */ sessionId, /** @type {{ origin?: string }} */ agentOpts = {}) {
    wsBySession.set(sessionId, { id: "ws-main-1", defaultEnvironmentId: "env-1" });
    const header = {
      id: sessionId,
      createdAt: Date.now(),
      cwd: wsDir,
      ...(agentOpts.origin !== undefined ? { origin: agentOpts.origin } : {}),
    };
    const eventsMap = new Map();
    sessionEvents.set(sessionId, eventsMap);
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
    return { agent, session, scope, eventsMap, nextSeq: 10 };
  }

  /** 构造一条尚未落盘的真实用户消息（对应宿主 inbox.claim 拿到的对象）。 */
  function makeUserMessage(/** @type {ReturnType<typeof addAgent>} */ handle, /** @type {string} */ text) {
    const seq = handle.nextSeq;
    return {
      id: `m-${handle.session.id}-${seq}`,
      role: "user",
      content: [{ type: "text", text }],
      source: { kind: "user" },
    };
  }

  /** 模拟真实 loop.step：把 pre-step 批准的消息逐条 append 到 session 并同步触发 session/event。 */
  function persistMessages(/** @type {ReturnType<typeof addAgent>} */ handle, /** @type {any[]} */ messages) {
    for (const message of messages) {
      const seq = handle.nextSeq++;
      const event = { type: "user/message", seq, time: Date.now(), data: message };
      handle.eventsMap.set(seq, event);
      Reflect.apply(rootCtx.emit, rootCtx, ["session/event", handle.session, event]);
    }
  }

  /** 触发真实 agent/pre-step waterfall（payload.messages 为 inbox.claim 的本步输入，decision.messages 为本步准入上下文）。 */
  async function runPreStep(/** @type {ReturnType<typeof addAgent>} */ handle, /** @type {any[]} */ batchMessages, /** @type {number} */ step = 1) {
    const wf = Reflect.get(handle.agent.ctx, "waterfall");
    return Reflect.apply(wf, handle.agent.ctx, [
      "agent/pre-step",
      { agent: handle.agent, messages: batchMessages, signal: new AbortController().signal, turn: 1, step, modelSelection: { provider: "test", model: "test" } },
      async () => ({ kind: "enter", messages: [...batchMessages, { id: `ctx-${Date.now()}`, role: "user", content: [{ type: "text", text: "<runtime-context/>" }], source: { kind: "runtime-context" } }] }),
    ]);
  }

  t.after(async () => {
    for (const s of scopes.splice(0).reverse()) { try { await s.dispose(); } catch { /* ignore */ } }
    await rootCtx.fiber.dispose();
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
  });

  return { rootCtx, wsDir, addAgent, makeUserMessage, persistMessages, runPreStep };
}

/** 从非 error 的工具结果里取出结构化 value。 @param {any} result */
function okValue(result) {
  assert.equal(result.isError, false, `expected non-error pipeline result: ${JSON.stringify(result)}`);
  assert.ok("value" in result && result.value && typeof result.value === "object");
  return /** @type {Record<string, any>} */ (result.value);
}

test("dreamora_save 把 memoryId='' + revision=0 视为新建，且非空 memoryId 的 revision=0 返回精确文案", async (t) => {
  const h = await createHost(t);
  const main = h.addAgent("s-create-empty");

  // 1) 复现线上参数形态：memoryId=''、revision=0；改为 workspace 新建应立即成功。
  const created = okValue(await callTool(h.rootCtx, main.agent, "dreamora_save", {
    body: "本项目测试暗号是「蓝鲸 7391」。",
    memoryId: "",
    revision: 0,
    scope: "workspace",
    tags: ["测试暗号"],
  }));
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.outcome, "written");
  assert.equal(created.revision, 1);

  // 2) 非空 memoryId 但 revision=0：报 INVALID_REVISION，文案针对 revision，不得再甩锅给 body/tags 长度。
  const badRev = okValue(await callTool(h.rootCtx, main.agent, "dreamora_save", {
    memoryId: created.memoryId,
    revision: 0,
    scope: "workspace",
    body: "本项目测试暗号是「蓝鲸 7392」。",
  }));
  assert.equal(badRev.ok, false);
  assert.equal(badRev.code, "INVALID_REVISION");
  assert.match(String(badRev.message), /revision must be an integer >= 1/);
  assert.doesNotMatch(String(badRev.message), /32 tags/);

  // 3) scope='workspace' 时模型顺手带的 repoDir 不得把记忆写进 project scope。
  const createdWithRepo = okValue(await callTool(h.rootCtx, main.agent, "dreamora_save", {
    body: "另一条工作区约定：默认编辑器使用 VS Code",
    memoryId: "",
    revision: 0,
    scope: "workspace",
    repoDir: h.wsDir,
  }));
  assert.equal(createdWithRepo.ok, true, JSON.stringify(createdWithRepo));
  const wsSearch = okValue(await callTool(h.rootCtx, main.agent, "dreamora_search", {
    query: "默认编辑器使用 VS Code",
    scope: "workspace",
  }));
  assert.equal(wsSearch.memories.length, 1);
});

test("前缀自动采集经真实宿主时序（先 pre-step 再 session/event 落盘）下发一次性回执、来源可查且重复 save 幂等", async (t) => {
  const h = await createHost(t);
  const main = h.addAgent("s-prefix-loop");
  const userText = "记住：本项目测试暗号是蓝鲸 7391";
  // 真实宿主顺序：pre-step 跑在用户消息 append 进 session 之前。
  const userMsg = h.makeUserMessage(main, userText);
  const d1 = await h.runPreStep(main, [userMsg], 1);
  assert.equal(d1.kind, "enter");
  const notices1 = d1.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture");
  assert.equal(notices1.length, 1, JSON.stringify(d1.messages));
  const savedId = notices1[0].source.memoryId;
  assert.match(notices1[0].content[0].text, /ALREADY SAVED/);
  assert.match(notices1[0].content[0].text, /scope="workspace"/);
  assert.match(notices1[0].content[0].text, /Do NOT call dreamora_save again/);

  // pre-step 刚结束时 session/event 尚未触发；随后 loop 持久化 decision.messages 时同步完成写库与来源绑定。
  await h.persistMessages(main, d1.messages);

  // 工具续步（step >= 2）与重复 pre-step：不再重复注入回执。
  const dToolContinuation = await h.runPreStep(main, [userMsg], 2);
  assert.equal(dToolContinuation.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture").length, 0);
  const dRepeat = await h.runPreStep(main, [...[userMsg], ...d1.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture")], 1);
  assert.equal(dRepeat.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture").length, 1);

  // 下一回合发普通非前缀消息：不注入旧回执。
  const nextTurnMsg = h.makeUserMessage(main, "今天天气怎么样");
  await h.persistMessages(main, [nextTurnMsg]);
  const dNextTurn = await h.runPreStep(main, [nextTurnMsg], 1);
  assert.equal(dNextTurn.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture").length, 0);

  // 前缀采集的记忆带来源证据，dreamora_source 能回查原话（且不会被回执消息二次采集）。
  const wsFound = okValue(await callTool(h.rootCtx, main.agent, "dreamora_search", {
    query: "蓝鲸 7391",
    scope: "workspace",
  }));
  assert.equal(wsFound.memories.length, 1);
  assert.equal(wsFound.memories[0].memoryId, savedId);
  const sources = wsFound.memories[0].sources;
  assert.ok(Array.isArray(sources) && sources.length === 1, JSON.stringify(wsFound.memories[0]));
  const sourceRead = okValue(await callTool(h.rootCtx, main.agent, "dreamora_source", {
    scope: "workspace",
    memoryId: savedId,
    sourceId: sources[0].id,
  }));
  assert.equal(sourceRead.ok, true, JSON.stringify(sourceRead));
  assert.equal(sourceRead.text, userText);

  // 即使模型不知道已自动采集而再次保存同义正文（带「」和句号、memoryId=''、revision=0）：幂等返回原 memoryId，不新增第二条。
  const secondSave = okValue(await callTool(h.rootCtx, main.agent, "dreamora_save", {
    body: "本项目测试暗号是「蓝鲸 7391」。",
    memoryId: "",
    revision: 0,
    scope: "workspace",
    tags: ["测试暗号"],
  }));
  assert.equal(secondSave.ok, true, JSON.stringify(secondSave));
  assert.equal(secondSave.code, "ALREADY_EXISTS");
  assert.equal(secondSave.memoryId, savedId);
  assert.equal(secondSave.revision, 1);

  // project 范围仍严格隔离、且空结果提示不跨 scope。
  const projSeed = okValue(await callTool(h.rootCtx, main.agent, "dreamora_save", {
    body: "项目级独立约定：日志级别使用 DEBUG",
    memoryId: "",
    revision: 0,
    scope: "project",
    repoDir: h.wsDir,
  }));
  assert.equal(projSeed.ok, true, JSON.stringify(projSeed));

  const projectEmpty = await callTool(h.rootCtx, main.agent, "dreamora_search", {
    query: "蓝鲸 7391",
    scope: "project",
    repoDir: h.wsDir,
  });
  assert.equal(projectEmpty.isError, false);
  const projectText = projectEmpty.content.map(/** @param {any} b */ b => b.type === 'text' ? b.text : '').join('');
  assert.match(projectText, /never auto-expand/);
});

test("非主会话（subagent origin）不注入前缀采集回执", async (t) => {
  const h = await createHost(t);
  const sub = h.addAgent("s-sub-capture", { origin: "subagent" });
  const userMsg = { id: "u-sub", role: "user", content: [{ type: "text", text: "记住：子会话内容" }], source: { kind: "user" } };
  const d = await h.runPreStep(sub, [userMsg]);
  assert.equal(d.messages.filter(/** @param {any} m */ m => m.source?.kind === "dreamora-capture").length, 0);
});
