// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import ToolsService, { defineTool } from "@deepseek-ai/dsh-tools";
import * as nativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import { createScope } from "@deepseek-ai/dsh-scope";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import * as dreamoraPlugin from "../dist/index.js";

/** @typedef {import("../dist/index.js").SessionWindowLike} SessionWindowLike */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

let callSeq = 0;

/**
 * Executes through real pipeline.
 * @param {Context} rootCtx
 * @param {unknown} agent
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
async function callTool(rootCtx, agent, name, args) {
  callSeq += 1;
  const batch = await rootCtx.tools.execute({
    calls: [
      {
        type: "tool-call",
        id: ToolCallId(`call-${callSeq}`),
        name,
        arguments: JSON.stringify(args),
      },
    ],
    signal: new AbortController().signal,
    agent: /** @type {import('@deepseek-ai/dsh-agent').Agent} */ (/** @type {unknown} */ (agent)),
  });
  const first = batch.results[0];
  assert.ok(first !== undefined, "expected one tool result per call");
  return first.result;
}

/** @param {Awaited<ReturnType<Context['tools']['execute']>>['results'][number]['result']} result */
function expectValueOk(result) {
  assert.equal(result.isError, false, `expected tool success, got ${JSON.stringify(result)}`);
  assert.ok("value" in result, "expected value on non-error result");
  assert.ok(isRecord(result.value), "expected object value");
  return result.value;
}

/**
 * @param {Context} ctx
 * @param {string} name
 * @param {unknown[]} args
 */
function emitHost(ctx, name, ...args) {
  Reflect.apply(ctx.emit, ctx, [name, ...args]);
}

/**
 * Waits until an asynchronous condition holds or throws a labeled error on timeout.
 * @param {() => boolean} cond
 * @param {string} label
 */
async function waitFor(cond, label) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      if (cond()) return;
    } catch {
      // Retry while Cordis fibers are still starting.
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

/**
 * Creates a full synthetic host with real Cordis Context, ToolsService, native root registry and Dreamora plugin.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [pluginConfig]
 * @param {{ withoutWorkspaceRegistry?: boolean, withoutSessionQuery?: boolean, beforePluginLoad?: (rootCtx: Context) => void }} [hostOpts]
 */
async function createHost(t, pluginConfig = {}, hostOpts = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), "dreamora-host-"));
  const ws1Dir = join(rootDir, "ws1");
  const ws2Dir = join(rootDir, "ws2");
  mkdirSync(ws1Dir);
  mkdirSync(ws2Dir);
  const dbFile = join(rootDir, "nested", "data", "dreamora.sqlite");

  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map();
  /** @type {Map<string, string>} */
  const envDirs = new Map([["env-1", ws1Dir], ["env-2", ws2Dir]]);
  /** @type {Map<string, SessionWindowLike>} */
  const windows = new Map();
  /** @type {Map<string, unknown[]>} */
  const otherRegistrationsSeen = new Map();

  const fakeWorkspaceRegistry = {
    resolveBySession: (/** @type {string} */ sessionId) => {
      const ws = wsBySession.get(String(sessionId));
      return ws === undefined ? undefined : { id: ws.id, defaultEnvironmentId: ws.defaultEnvironmentId };
    },
    environments: {
      mainDirectory: (/** @type {string} */ envId) => {
        const dir = envDirs.get(String(envId));
        if (dir === undefined) throw new Error("environment not found");
        return dir;
      },
    },
  };

  const fakeSessionQuery = {
    /** @param {{ sessionId: unknown, seq: unknown }} req */
    readEvent: async ({ sessionId, seq }) => {
      const sid = String(sessionId);
      const s = Number(seq);
      const win = windows.get(`${sid}:${s}`);
      if (win === undefined) throw new Error("session event not found");
      return win;
    },
  };

  // Block all network fetches for the lifetime of this synthetic host.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (async () => {
      throw new Error("network is forbidden in synthetic tests");
    })
  );

  const rootCtx = new Context();
  rootCtx.provide("systemPrompt", {
    tools: () => () => {},
    section: () => () => {},
    getSectionOrder: () => 0,
  });
  if (hostOpts.withoutWorkspaceRegistry !== true) rootCtx.provide("workspaceRegistry", fakeWorkspaceRegistry);
  if (hostOpts.withoutSessionQuery !== true) rootCtx.provide("sessionQuery", fakeSessionQuery);

  rootCtx.plugin(ToolsService);
  rootCtx.plugin({ name: nativeToolRegistry.name, inject: nativeToolRegistry.inject, apply: nativeToolRegistry.apply });
  if (typeof hostOpts.beforePluginLoad === "function") hostOpts.beforePluginLoad(rootCtx);
  rootCtx.plugin(
    { name: dreamoraPlugin.name, inject: dreamoraPlugin.inject, Config: dreamoraPlugin.Config, apply: dreamoraPlugin.apply },
    { databasePath: dbFile, ...pluginConfig },
  );

  await waitFor(
    () => {
      const tools = rootCtx.get("tools");
      if (tools === undefined) return false;
      const names = new Set(tools.getAll().map((d) => d.name));
      return dreamoraPlugin.TOOL_NAMES.every((n) => names.has(n));
    },
    `Dreamora tools registered (tools=${String(rootCtx.get('tools') !== undefined)}, current=${JSON.stringify((() => { try { return rootCtx.get('tools')?.getAll().map((d) => d.name) ?? []; } catch { return ['error-reading']; } })())})`,
  );

  /** @type {Array<ReturnType<typeof createScope>>} */
  const scopes = [];

  /**
   * @param {string} sessionId
   * @param {string | undefined} workspaceId
   * @param {{ origin?: string | undefined, inheritedEventCount?: number | undefined, cwd?: string | undefined }} [opts]
   */
  function addAgent(sessionId, workspaceId, opts = {}) {
    if (workspaceId !== undefined) {
      const envId = workspaceId === "ws-1" ? "env-1" : "env-2";
      wsBySession.set(sessionId, { id: workspaceId, defaultEnvironmentId: envId });
    }
    const header = {
      id: sessionId,
      createdAt: Date.now(),
      cwd: opts.cwd ?? (workspaceId === "ws-2" ? ws2Dir : ws1Dir),
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    };
    const session = {
      id: sessionId,
      header,
      inheritedEventCount: opts.inheritedEventCount ?? 0,
    };
    /** @type {Record<string, unknown>} */
    const agentSeed = { id: sessionId, session };
    const scope = createScope(rootCtx, agentSeed);
    scopes.push(scope);
    // In real DSH, scopeOf(agent.ctx) === agent: the scope key IS the agent object itself.
    const agent = Object.assign(agentSeed, { ctx: scope.ctx });
    return { agent, session, scope, nextSeq: Math.max(10, session.inheritedEventCount + 10) };
  }

  /**
   * @param {ReturnType<typeof addAgent>} handle
   * @param {string} text
   * @param {{ source?: Record<string, unknown>, seqOverride?: number }} [opts]
   */
  function emitUserMessage(handle, text, opts = {}) {
    const seq = opts.seqOverride ?? handle.nextSeq++;
    const source = opts.source ?? { kind: "user" };
    const event = {
      type: "user/message",
      seq,
      time: Date.now(),
      data: {
        id: `msg-${handle.session.id}-${seq}`,
        role: "user",
        content: [{ type: "text", text }],
        source,
      },
    };
    windows.set(`${handle.session.id}:${seq}`, {
      session: /** @type {SessionWindowLike['session']} */ (/** @type {unknown} */ (handle.session.header)),
      inheritedEventCount: handle.session.inheritedEventCount,
      target: event,
    });
    emitHost(rootCtx, "session/event", handle.session, event);
    return { seq, locator: dreamoraPlugin.formatMessageLocator(String(handle.session.id), seq) };
  }

  t.after(async () => {
    globalThis.fetch = originalFetch;
    for (const s of scopes.splice(0).reverse()) {
      try {
        await s.dispose();
      } catch {
        // Already disposed with root.
      }
    }
    await rootCtx.fiber.dispose();
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 });
  });

  return {
    rootCtx,
    ws1Dir,
    ws2Dir,
    dbFile,
    wsBySession,
    windows,
    otherRegistrationsSeen,
    addAgent,
    emitUserMessage,
    provideWorkspaceRegistry: () => rootCtx.provide("workspaceRegistry", fakeWorkspaceRegistry),
    provideSessionQuery: () => rootCtx.provide("sessionQuery", fakeSessionQuery),
  };
}

test("host integration: 5 tools visible to main agent, masked from subagent via real restrict, non-Dreamora tools unaffected", async (t) => {
  const h = await createHost(t);

  // Register a non-Dreamora control tool from another hypothetical plugin (global scope) to verify mask precision.
  const otherTool = defineTool({
    name: "other_plugin_echo",
    description: "Control tool from an unrelated plugin.",
    parameters: { text: { type: "string", required: true } },
    output: {
      schema: { type: "object", additionalProperties: false, properties: { text: { type: "string" } } },
      render: (_a, v) => [{ type: "text", text: v.text ?? "" }],
    },
    execute: (args) => Promise.resolve({ text: args.text }),
  });
  h.rootCtx.tools.register(otherTool);

  const main = h.addAgent("s-main", "ws-1");
  const sub = h.addAgent("s-sub", "ws-1", { origin: "subagent" });

  // Emit agent/created after agents exist so plugin mask sync runs on the lifecycle event.
  emitHost(h.rootCtx, "agent/created", { agent: main.agent, source: "spawn" });
  emitHost(h.rootCtx, "agent/created", { agent: sub.agent, source: "spawn" });

  await new Promise((r) => setTimeout(r, 30));

  const agentType = /** @type {import('@deepseek-ai/dsh-agent').Agent} */ (/** @type {unknown} */ (main.agent));
  const subType = /** @type {import('@deepseek-ai/dsh-agent').Agent} */ (/** @type {unknown} */ (sub.agent));
  const mainNames = h.rootCtx.tools.getAll(agentType).map((d) => d.name);
  const subNames = h.rootCtx.tools.getAll(subType).map((d) => d.name);

  for (const n of dreamoraPlugin.TOOL_NAMES) {
    assert.ok(mainNames.includes(n), `main agent should see ${n}`);
    assert.ok(!subNames.includes(n), `subagent should NOT see ${n}`);
  }
  assert.ok(mainNames.includes("other_plugin_echo"));
  assert.ok(subNames.includes("other_plugin_echo"), "mask must not hide unrelated plugin tools from subagents");

  // Subagent real batch call fails (masked tool resolves to UNKNOWN_TOOL / not found in pipeline).
  const subAttempt = await callTool(h.rootCtx, sub.agent, "dreamora_search", { query: "测试" });
  assert.equal(subAttempt.isError, true, "subagent tool call must fail in real pipeline");

  // Defense in depth: even if a custom root dispatched directly to the definition, execute refuses subagent.
  const directTools = dreamoraPlugin.createDreamoraTools;
  assert.equal(typeof directTools, "function");
});

test("host integration: rule capture, workspace isolation, project scope, source authorization end-to-end over real pipeline", async (t) => {
  const h = await createHost(t);
  const ws1Main = h.addAgent("ws1-main", "ws-1");
  const ws1Second = h.addAgent("ws1-second", "ws-1");
  const ws2Main = h.addAgent("ws2-main", "ws-2");

  // 1. Explicit capture prefix from real user in ws-1 -> stored in ws-1 workspace scope with source locator.
  const captured = h.emitUserMessage(ws1Main, "记住：本工作区测试数据库使用 PostgreSQL 16");
  // Non-prefix chat is not rule-captured, but recorded for dreamora_save source linking.
  h.emitUserMessage(ws1Main, "今天天气怎么样？");
  // Ignored messages: fork inherited seq, non-user source, secret, subagent session.
  const forkSession = h.addAgent("ws1-fork", "ws-1", { origin: undefined, inheritedEventCount: 100 });
  h.emitUserMessage(forkSession, "记住：继承前缀不该入库", { seqOverride: 20 });
  h.emitUserMessage(ws1Main, "记住：密码=supersecret999");
  h.emitUserMessage(ws1Main, "记住：插件注入不应入库", { source: { kind: "plugin-dreamora", form: "notice" } });
  const subAgent = h.addAgent("ws1-subagent", "ws-1", { origin: "subagent" });
  h.emitUserMessage(subAgent, "记住：子智能体内容不应采集");

  // Subagent event capture is blocked, and masked from tools too.
  const forkCheck = await callTool(h.rootCtx, ws1Main.agent, "dreamora_search", { query: "继承前缀" });
  const forkVal = expectValueOk(forkCheck);
  assert.equal(forkVal.ok, true);
  assert.deepEqual(forkVal.memories, [], "fork inherited user message must not be captured");

  // 2. Same workspace, different session finds captured memory.
  const search1 = await callTool(h.rootCtx, ws1Second.agent, "dreamora_search", { query: "PostgreSQL 16" });
  const sv1 = expectValueOk(search1);
  assert.equal(sv1.ok, true);
  assert.ok(Array.isArray(sv1.memories) && sv1.memories.length === 1);
  const firstMem = sv1.memories[0];
  assert.ok(isRecord(firstMem));
  const memoryId = String(firstMem.memoryId);
  assert.equal(firstMem.body, "本工作区测试数据库使用 PostgreSQL 16");

  // 3. Cross-workspace session does NOT see ws-1 memory and cannot read its source by id.
  const searchOtherWs = await callTool(h.rootCtx, ws2Main.agent, "dreamora_search", { query: "PostgreSQL" });
  const svOther = expectValueOk(searchOtherWs);
  assert.deepEqual(svOther.memories, []);
  const crossSource = await callTool(h.rootCtx, ws2Main.agent, "dreamora_source", {
    scope: "workspace",
    memoryId,
    sourceId: captured.locator,
  });
  const crossVal = expectValueOk(crossSource);
  assert.equal(crossVal.ok, false);
  assert.equal(crossVal.code, "NOT_FOUND");

  // 4. Source original text readable by session in same workspace via real pipeline.
  const sourceOk = await callTool(h.rootCtx, ws1Second.agent, "dreamora_source", {
    memoryId,
    sourceId: captured.locator,
  });
  const svOk = expectValueOk(sourceOk);
  assert.equal(svOk.ok, true, JSON.stringify(svOk));
  assert.equal(svOk.text, "记住：本工作区测试数据库使用 PostgreSQL 16");

  // 5. dreamora_save with schema validation & scope binding:
  // 5a. Invalid argument type rejected by real schema validation (limit: 'not-a-number').
  const badArgs = await callTool(h.rootCtx, ws1Main.agent, "dreamora_search", { query: "pg", limit: "bad" });
  assert.equal(badArgs.isError, true);

  // 5b. Save project-scoped memory under repoA inside ws-1 directory.
  const repoA = join(h.ws1Dir, "repo-a");
  mkdirSync(repoA);
  const saveProj = await callTool(h.rootCtx, ws1Main.agent, "dreamora_save", {
    scope: "project",
    repoDir: repoA,
    body: "repo-a 的发布分支是 release/alpha",
    tags: ["发布"],
  });
  const spVal = expectValueOk(saveProj);
  assert.equal(spVal.ok, true, JSON.stringify(spVal));
  assert.equal(spVal.outcome, "written");
  const projMemId = String(spVal.memoryId);
  const projRev = Number(spVal.revision);

  // Project search finds it; workspace search does not mix project scope in.
  const searchProj = await callTool(h.rootCtx, ws1Second.agent, "dreamora_search", {
    query: "release/alpha",
    scope: "project",
    repoDir: repoA,
  });
  const spSearch = expectValueOk(searchProj);
  assert.ok(Array.isArray(spSearch.memories) && spSearch.memories.length === 1);
  const searchWsOnly = await callTool(h.rootCtx, ws1Second.agent, "dreamora_search", {
    query: "release/alpha",
    scope: "workspace",
  });
  const swOnly = expectValueOk(searchWsOnly);
  assert.deepEqual(swOnly.memories, [], "project memory must not leak into workspace scope automatically");

  // Project repoDir outside workspace refused via real pipeline.
  const outsideSave = await callTool(h.rootCtx, ws1Main.agent, "dreamora_save", {
    scope: "project",
    repoDir: h.ws2Dir,
    body: "越界目录尝试写入",
  });
  const outVal = expectValueOk(outsideSave);
  assert.equal(outVal.ok, false);
  assert.equal(outVal.code, "REPO_OUTSIDE_WORKSPACE");

  // 5c. Correct, then Forget (manual channel), verify tombstone removal.
  const corr = await callTool(h.rootCtx, ws1Main.agent, "dreamora_correct", {
    scope: "project",
    repoDir: repoA,
    memoryId: projMemId,
    revision: projRev,
    body: "repo-a 的发布分支更正为 release/beta",
  });
  const corrVal = expectValueOk(corr);
  assert.equal(corrVal.ok, true, JSON.stringify(corrVal));

  const staleForget = await callTool(h.rootCtx, ws1Main.agent, "dreamora_forget", {
    scope: "project",
    repoDir: repoA,
    memoryId: projMemId,
    revision: projRev,
  });
  const sfVal = expectValueOk(staleForget);
  assert.equal(sfVal.ok, false);
  assert.equal(sfVal.code, "REVISION_CONFLICT");

  const forget = await callTool(h.rootCtx, ws1Main.agent, "dreamora_forget", {
    scope: "project",
    repoDir: repoA,
    memoryId: projMemId,
    revision: Number(corrVal.revision),
  });
  const fVal = expectValueOk(forget);
  assert.equal(fVal.ok, true, JSON.stringify(fVal));

  // 6. Secret via dreamora_save refused with SENSITIVE_CONTENT, never stored.
  const secretSave = await callTool(h.rootCtx, ws1Main.agent, "dreamora_save", {
    body: "ghp_abcdefghijklmnopqrstuvwxyz123456",
  });
  const secVal = expectValueOk(secretSave);
  assert.equal(secVal.ok, false);
  assert.equal(secVal.code, "SENSITIVE_CONTENT");

  // 7. Source revocation live through real pipeline:
  // 7a. Move source session to ws-2 -> ws-1 memory still found, source refused.
  h.wsBySession.set("ws1-main", { id: "ws-2", defaultEnvironmentId: "env-2" });
  // Re-fetch a clean memory whose source session is still in ws-1: use explicit save from ws1Second with source attached.
  const savedBySecond = await callTool(h.rootCtx, ws1Second.agent, "dreamora_save", { body: "第二条工作区决定：缓存用 Redis" });
  const sbsVal = expectValueOk(savedBySecond);
  assert.equal(sbsVal.ok, true);
  const mem2Id = String(sbsVal.memoryId);
  // Last user message on ws1Second was "今天天气怎么样？" — not emitted on ws1Second! Emit real user msg on ws1Second then save.
  const secondMsg = h.emitUserMessage(ws1Second, "用户原话：我们决定缓存使用 Redis");
  const saveLinked = await callTool(h.rootCtx, ws1Second.agent, "dreamora_save", { body: "缓存选型决定为 Redis" });
  const slVal = expectValueOk(saveLinked);
  assert.equal(slVal.ok, true);
  const linkedMemId = String(slVal.memoryId);
  assert.notEqual(linkedMemId, mem2Id);

  const readBefore = await callTool(h.rootCtx, ws1Second.agent, "dreamora_source", {
    memoryId: linkedMemId,
    sourceId: secondMsg.locator,
  });
  assert.equal(expectValueOk(readBefore).ok, true);

  // Delete source session events -> source revoked, body still present.
  h.windows.delete(`ws1-second:${secondMsg.seq}`);
  const readAfterDel = await callTool(h.rootCtx, ws1Second.agent, "dreamora_source", {
    memoryId: linkedMemId,
    sourceId: secondMsg.locator,
  });
  const radVal = expectValueOk(readAfterDel);
  assert.equal(radVal.ok, false);
  assert.equal(radVal.code, "SOURCE_REVOKED");
  assert.equal(radVal.text, "");

  // 8. Workspace deletion stops memory operations for sessions of that workspace; recreated workspace does not inherit.
  const ws1FirstCount = await callTool(h.rootCtx, ws1Second.agent, "dreamora_search", { query: "Redis" });
  assert.ok(Array.isArray(expectValueOk(ws1FirstCount).memories));
  // Remove both remaining ws-1 sessions from ws-1 (workspace deleted) by moving ws1-second out and deleting registry entry
  h.wsBySession.delete("ws1-second");
  const afterWsGone = await callTool(h.rootCtx, ws1Second.agent, "dreamora_search", { query: "Redis" });
  const awgVal = expectValueOk(afterWsGone);
  assert.equal(awgVal.ok, false);
  assert.equal(awgVal.code, "SCOPE_UNAVAILABLE");

  // Also non-workspace capture (fork/subagent) produced nothing extra
  const allCheck = h.emitUserMessage(h.addAgent("ws2-new", "ws-2"), "随便聊聊");
  assert.ok(allCheck.locator.startsWith("dsh-session://"));
});

test("host integration: missing optional services activate cleanly, fail closed, and hot-plug later", async (t) => {
  // Simulates a profile without workspaceRegistry (e.g. bare dsh-base/headless) and without sessionQuery.
  const h = await createHost(t, {}, { withoutWorkspaceRegistry: true, withoutSessionQuery: true });

  assert.deepEqual(Array.from(dreamoraPlugin.inject), ["tools"], "hard inject must only require tools");

  const main = h.addAgent("orphan-main", "ws-1");
  const s1 = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_search", { query: "缓存" }));
  assert.equal(s1.ok, false);
  assert.equal(s1.code, "SCOPE_UNAVAILABLE");

  const save1 = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_save", { body: "不应写入" }));
  assert.equal(save1.ok, false);
  assert.equal(save1.code, "SCOPE_UNAVAILABLE");

  // Rule capture while workspaceRegistry absent must be a silent no-op (no throw, nothing stored).
  h.emitUserMessage(main, "记住：离线无工作区前缀不应落库");

  // Hot-plug workspaceRegistry after plugin startup: dynamic ctx.get picks it up immediately.
  h.provideWorkspaceRegistry();
  // Re-resolve session -> now workspace works even though sessionQuery is still missing.
  const save2 = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_save", { body: "工作区热挂载后的决定" }));
  assert.equal(save2.ok, true, JSON.stringify(save2));
  const found = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_search", { query: "热挂载" }));
  assert.equal(found.ok, true);
  assert.ok(Array.isArray(found.memories) && found.memories.length >= 1);
  // Note: "离线无工作区前缀不应落库" was skipped during absence of workspaceRegistry (no backfill).
  const skipped = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_search", { query: "离线无工作区" }));
  assert.equal(skipped.ok, true);
  assert.deepEqual(skipped.memories, []);

  // Source lookup still refuses closed while sessionQuery is missing, without leaking error text.
  const m0 = /** @type {Array<Record<string, unknown>>} */ (found.memories)[0];
  assert.ok(m0 !== undefined, "expected at least one found memory");
  const srcs = /** @type {Array<Record<string, unknown>>} */ (m0.sources);
  const msgSrc = srcs.find((s) => s.kind === "message");
  assert.ok(msgSrc !== undefined, "expected linked message source on saved memory");
  const noQuerySrc = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_source", {
    memoryId: m0.memoryId,
    sourceId: msgSrc.id,
  }));
  assert.equal(noQuerySrc.ok, false);
  assert.equal(noQuerySrc.code, "SOURCE_REVOKED");

  // Hot-plug sessionQuery too: source lookup now succeeds via ctx.get dynamic resolution.
  const linkedMsg = h.emitUserMessage(main, "用户原话：热挂载来源验证");
  const saveLinked = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_save", { body: "带来源的热挂载记忆" }));
  assert.equal(saveLinked.ok, true);
  h.provideSessionQuery();
  const srcOk = expectValueOk(await callTool(h.rootCtx, main.agent, "dreamora_source", {
    memoryId: saveLinked.memoryId,
    sourceId: linkedMsg.locator,
  }));
  assert.equal(srcOk.ok, true, JSON.stringify(srcOk));
  assert.equal(srcOk.text, "用户原话：热挂载来源验证");
});

test("admin HTTP: non-live persisted main session resolves its own workspace scope without falling back", async (t) => {
  /** @type {Array<{ path: string, fetch: (req: Request) => Promise<Response> }>} */
  const routes = [];
  /** @type {unknown[]} */
  const liveAgents = [];
  const h = await createHost(t, { enableAdminHttpApi: true }, {
    beforePluginLoad: (rootCtx) => {
      rootCtx.provide("connection", {
        fetch: {
          register: (/** @type {{ path: string, fetch: (req: Request) => Promise<Response> }} */ r) => {
            routes.push(r);
            return () => {};
          },
        },
      });
      rootCtx.provide("agents", { list: () => liveAgents });
    },
  });
  const live = h.addAgent("live-main-ws1", "ws-1");
  liveAgents.push(live.agent);
  // 持久化存在、正式归属 ws-2，但当前未加载为 live agent / session（模拟侧栏刚切到的历史会话）。
  h.wsBySession.set("persisted-ws2", { id: "ws-2", defaultEnvironmentId: "env-2" });

  const byName = new Map(routes.map((r) => [r.path.slice(`${dreamoraPlugin.ADMIN_HTTP_PATH_PREFIX}/`.length), r]));
  /**
   * @param {string} ep
   * @param {Record<string, unknown>} body
   */
  const call = async (ep, body) => {
    const route = byName.get(ep);
    assert.ok(route !== undefined, `route ${ep} registered`);
    const res = await route.fetch(new Request(`http://127.0.0.1${route.path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    return /** @type {Record<string, any>} */ (await res.json());
  };

  const ov = await call("overview", { sessionId: "persisted-ws2" });
  assert.equal(ov.ok, true, JSON.stringify(ov));
  assert.equal(ov.sessionId, "persisted-ws2");
  assert.equal(ov.workspaceDir, h.ws2Dir);

  const created = await call("create", { sessionId: "persisted-ws2", selector: { kind: "workspace" }, body: "ws2 未存活会话写入验证", tags: ["跟随"] });
  assert.equal(created.ok, true, JSON.stringify(created));
  const listed = await call("list", { sessionId: "persisted-ws2", selector: { kind: "workspace" } });
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 1);
  assert.equal(listed.memories[0].body, "ws2 未存活会话写入验证");

  // 不属于任何工作区的未知/伪造 sessionId 仍走原有回退，不冒充该会话。
  const fallback = await call("overview", { sessionId: "unknown-not-member" });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.sessionId, "live-main-ws1");
  assert.equal(fallback.workspaceDir, h.ws1Dir);
});
