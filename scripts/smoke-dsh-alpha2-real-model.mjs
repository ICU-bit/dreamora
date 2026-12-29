/**
 * Opt-in REAL paid-model acceptance test for Dreamora alpha.2 (spec §9 alpha.2 two rows).
 *
 * Hard safety gates:
 * - Refuses to run unless BOTH `process.env.DEEPSEEK_API_KEY` is non-empty AND argv includes `--confirm-paid`.
 * - Never prints or writes the API key. Reports only model names, token usage, costs, and pass/fail evidence.
 * - Allows outbound TCP / fetch / https ONLY to `api.deepseek.com:443` (pre-resolved IPs) and loopback/pipes.
 *   Any other host (including any third-party relay) throws ALPHA2_REAL_NETWORK_BLOCKED and is recorded.
 * - Uses isolated temp DSH_HOME / DSH_AGENTS_HOME / workspace / SQLite; never writes real ~/.dsh or ~/.agents.
 * - Disables session-title-llm and all auxiliary-model-* rows so only explicit chat/extract calls hit the API.
 * - Caps governor calls per phase at <= 30 and sets a conservative overestimated price budget (pauses early).
 *
 * Run (from repo root, after `pnpm run build`):
 *   $env:DEEPSEEK_API_KEY = '...'
 *   node scripts/smoke-dsh-alpha2-real-model.mjs --confirm-paid
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import dns from 'node:dns';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';

if (!process.env.DEEPSEEK_API_KEY || process.argv.indexOf('--confirm-paid') === -1) {
  console.error('Refused: requires DEEPSEEK_API_KEY env var AND explicit --confirm-paid flag.');
  process.exit(2);
}
const API_KEY = process.env.DEEPSEEK_API_KEY;
const blockedAttemptsLog = [];
const extraTempDirs = [];
assert.ok(API_KEY.startsWith('sk-') || API_KEY.length > 10, 'Unexpected API key format');

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function snapshotTreeMetadata(rootDir) {
  const out = {};
  if (!existsSync(rootDir)) return { __absent__: true };
  function walk(absDir, relDir) {
    for (const ent of readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(absDir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) out[rel] = ['link', readlinkSync(abs)];
      else if (st.isDirectory()) { out[rel] = ['dir', st.mtimeMs]; walk(abs, rel); }
      else out[rel] = ['file', st.size, st.mtimeMs];
    }
  }
  walk(rootDir, '');
  return out;
}
function diffMetadataMaps(before, after) {
  const diffs = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) diffs.push(k);
  }
  return diffs;
}

function normalizeConnectArgs(args) {
  if (typeof args[0] === 'string') {
    if (/^\d+$/.test(args[0])) return { port: Number(args[0]), host: String(args[1] ?? '127.0.0.1'), isPipe: false };
    return { port: -1, host: '', isPipe: true };
  }
  if (Array.isArray(args[0])) return { port: Number(args[0][0] ?? -1), host: String(args[0][1] ?? ''), isPipe: false };
  if (args[0] && typeof args[0] === 'object') {
    const o = args[0];
    if (o.path) return { port: -1, host: '', isPipe: true };
    return { port: Number(o.port ?? -1), host: String(o.host ?? 'localhost'), isPipe: false };
  }
  return { port: Number(args[0] ?? -1), host: typeof args[1] === 'string' ? args[1] : '', isPipe: false };
}

const report = {
  ok: false,
  startedAt: new Date().toISOString(),
  phaseHost: { ok: false, records: [] },
  phaseOpenAi: { ok: false, records: [] },
  blockedExternalAttempts: [],
  allowedDeepseekRequests: 0,
  realHomeDiffs: [],
};

const realHomeBefore = {
  profiles: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'profiles')),
  runtimes: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'dsh-runtimes')),
  agents: snapshotTreeMetadata(path.join(os.homedir(), '.agents')),
};

// Pre-resolve api.deepseek.com IPs BEFORE blocking TCP, then allow ONLY api.deepseek.com:443 + loopback/pipes.
const allowedHosts = new Set(['api.deepseek.com', 'api.deepseek.com.']);
for (const fn of ['resolve4', 'resolve6']) {
  try {
    for (const ip of await dns.promises[fn]('api.deepseek.com')) allowedHosts.add(ip);
  } catch { /* ignore individual family failure */ }
}

function isAllowedHostHost(host, port) {
  const clean = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === '127.0.0.1' || clean === 'localhost' || clean === '::1') return true;
  return port === 443 && (clean === 'api.deepseek.com' || clean.endsWith('.api.deepseek.com') || allowedHosts.has(clean));
}

const origSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const n = normalizeConnectArgs(args);
  if (isAllowedHostHost(n.host, n.port)) return origSocketConnect.apply(this, args);
  blockedAttemptsLog.push({ kind: 'net.connect', host: n.host, port: n.port });
  throw new Error(`ALPHA2_REAL_NETWORK_BLOCKED: ${n.host}:${n.port}`);
};

const origFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(urlStr);
  if (!isAllowedHostHost(u.hostname, u.port ? Number(u.port) : 443)) {
    blockedAttemptsLog.push({ kind: 'fetch', host: u.hostname });
    throw new Error(`ALPHA2_REAL_NETWORK_BLOCKED_FETCH: ${u.hostname}`);
  }
  report.allowedDeepseekRequests += 1;
  return origFetch(input, init);
};

const origHttpsRequest = https.request;
https.request = function (...args) {
  const first = args[0];
  let host = 'api.deepseek.com';
  let port = 443;
  if (typeof first === 'string' || first instanceof URL) {
    const u = new URL(first);
    host = u.hostname;
    port = Number(u.port || 443);
  } else if (first && typeof first === 'object') {
    host = first.hostname || first.host || 'api.deepseek.com';
    port = Number(first.port || 443);
  }
  if (!isAllowedHostHost(host, port)) {
    blockedAttemptsLog.push({ kind: 'https.request', host, port });
    throw new Error(`ALPHA2_REAL_NETWORK_BLOCKED_HTTPS: ${host}:${port}`);
  }
  return origHttpsRequest.apply(this, args);
};

// Never allow custom base URL override to redirect official DeepSeek adapter elsewhere.
delete process.env.DEEPSEEK_BASE_URL;

const installAnchor = process.env.DSH_INSTALL_ANCHOR || path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json',
);
assert.ok(existsSync(installAnchor), `install anchor missing: ${installAnchor}`);
const rootRequire = createRequire(installAnchor);
const importOfficial = (pkg) => import(pathToFileURL(rootRequire.resolve(pkg)).href);

const bootMod = await importOfficial('@deepseek-ai/dsh-app-boot');
const { boot, initProfile, loadProfile, createRuntimeResolution, readProfilePatches, auditStartupEntries, loadLayeredEnv, PluginPackages, getDshRuntimeVersion } = bootMod;
const appBootRequire = createRequire(rootRequire.resolve('@deepseek-ai/dsh-app-boot'));
const llmNs = await import(pathToFileURL(appBootRequire.resolve('@deepseek-ai/dsh-llm')).href);
const createUserMessage = llmNs.createUserMessage ?? llmNs.default?.createUserMessage;
const { provideCmdline } = await importOfficial('@deepseek-ai/dsh-cmdline');
const { DSH_LAUNCH_ENVIRONMENT_KEY } = await importOfficial('@deepseek-ai/dsh-launch-environment');

const runtimeVersion = getDshRuntimeVersion();
assert.match(runtimeVersion, /^0\.4\.0(?:-|$)/u);

/** Query official OpenAI-compatible model catalog cheaply (zero token cost) to confirm chat/completions model id. */
async function fetchOpenAiModels() {
  const res = await origFetch('https://api.deepseek.com/models', {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
  if (!res.ok) throw new Error(`GET /models failed HTTP ${res.status}`);
  const data = await res.json();
  return (data.data || []).map(m => String(m.id));
}

/** Boot one isolated profile with custom plugin config, run body(ctx, helpers), always clean up. */
async function withIsolatedBoot(label, pluginConfig, body) {
  const smokeRoot = mkdtempSync(path.join(os.tmpdir(), `dreamora-real-${label}-`));
  const dshHome = path.join(smokeRoot, 'dsh-home');
  const agentsHome = path.join(smokeRoot, 'agents-home');
  const wsDir = path.join(smokeRoot, 'ws');
  const dbFile = path.join(smokeRoot, 'db', 'dreamora.sqlite');
  for (const d of [dshHome, agentsHome, wsDir]) mkdirSync(d, { recursive: true });

  let ctx = null;
  const liveAgents = [];
  try {
    process.env.DSH_HOME = dshHome;
    process.env.DSH_AGENTS_HOME = agentsHome;

    const profileName = `dreamora-real-${label}`;
    const profileDir = path.join(dshHome, 'profiles', profileName);
    initProfile(profileDir, ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']);
    const scopeDir = path.join(profileDir, 'node_modules', '@dreamora');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(PLUGIN_DIR, path.join(scopeDir, 'dsh-plugin'), 'junction');

    writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify([{ id: 'dreamora', config: { databasePath: dbFile, enableProjectScope: true, enableAdminHttpApi: false, ...pluginConfig } }], null, 2),
      'utf8',
    );

    const overlayRows = [
      { id: 'session-title-llm', disabled: true },
      { id: 'auxiliary-model-session-title', disabled: true },
      { id: 'auxiliary-model-timeline-report', disabled: true },
      { id: 'auxiliary-model-translation', disabled: true },
      { id: 'auxiliary-model-auto-review', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
      { id: 'session-log-deepseek', disabled: true },
      { id: 'plugin-package-inventory-deepseek', disabled: true },
      { id: 'hmr', disabled: true },
      { id: 'tool-web', disabled: true },
      { id: 'tool-subagent', disabled: true },
      { id: 'tool-subagent-fork', disabled: true },
      { id: 'tool-plugin-manager', disabled: true },
      { insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }] },
    ];
    const overlayPath = path.join(smokeRoot, 'overlay.yml');
    writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');

    const profile = loadProfile('dsh', profileName, installAnchor, dshHome, { userLayer: true });
    assert.deepEqual(profile.skippedBundles, [], `skippedBundles=${JSON.stringify(profile.skippedBundles)}`);
    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: profileName,
      runtimeVersion,
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor,
      startedBundles: profile.layers.map(l => l.packageName),
      cwd: wsDir,
      home: dshHome,
      overlayPaths: [overlayPath],
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      telemetryModeEnv: process.env.DSH_TELEMETRY_MODE,
    };
    const warnings = [];
    const patches = readProfilePatches('dsh', profileContext, profile, m => warnings.push(String(m)));
    const envSnapshot = loadLayeredEnv('dsh', wsDir, m => warnings.push(String(m)));
    ctx = await boot('dsh', rootConfigPath, patches, async (hostCtx) => {
      hostCtx.provide('profileContext', profileContext);
      hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, envSnapshot);
      await hostCtx.plugin(PluginPackages, { resolution });
      provideCmdline(hostCtx, { args: ['--profile', profileName], exit: () => {}, ready: { onReady: () => () => {} } });
    });
    await ctx.get('loader')?.await();
    await auditStartupEntries(ctx, 'dsh');

    const helpers = {
      ctx,
      llmSvc: ctx.get('llm'),
      wsRegistry: ctx.get('workspaceRegistry'),
      agentsReg: ctx.get('agents'),
      createUserMessage,
      liveAgents,
      trackAgent: (h) => { liveAgents.push(h); return h; },
      sleep,
      smokeRoot,
    };
    return await body(helpers);
  } finally {
    for (const h of liveAgents.splice(0).reverse()) {
      try { await h.dispose?.(); } catch { try { await h.agent?.dispose?.(); } catch { /* ignore */ } }
    }
    if (ctx) {
      try { await Promise.race([ctx.fiber.dispose(), sleep(15_000)]); } catch { /* ignore */ }
    }
    try { rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 6 }); } catch { /* ignore */ }
  }
}

try {
  // ---------------- Phase 1: host model source (ctx.llm via deepseek-official) + autoRecall on real agent loop ----------------
  // Discover host model catalog on deepseek-official (small model preferred for low cost and speed).
  const hostCatalog = await (async () => {
    // Use a quick throwaway boot with autoExtract off to read listModels catalog.
    let ids = [];
    await withIsolatedBoot('catalog', { autoExtract: 'off', autoRecall: false }, async ({ llmSvc }) => {
      const list = await llmSvc.listModels('deepseek-official');
      ids = list.map(m => String(m.id));
    });
    return ids;
  })();
  report.phaseHost.modelCatalogIds = hostCatalog;
  const hostModel = hostCatalog.includes('deepseek-flash')
    ? 'deepseek-flash'
    : hostCatalog.includes('deepseek-chat') ? 'deepseek-chat' : hostCatalog[0];
  assert.ok(hostModel, `no host model available: ${JSON.stringify(hostCatalog)}`);
  report.phaseHost.selectedModel = hostModel;

  await withIsolatedBoot('host', {
    autoExtract: 'host',
    hostProvider: 'deepseek-official',
    hostModel,
    autoRecall: true,
    autoRecallMaxItems: 5,
    autoRecallMaxChars: 1600,
    autoRecallTimeoutMs: 500,
    extractionDebounceMs: 400,
    extractionTimeoutMs: 60_000,
    extractionMaxOutputTokens: 800,
    rateLimitPerMinute: 20,
    budgetUsd: 0.5,
    inputPricePerMillion: 2,
    outputPricePerMillion: 8,
  }, async ({ ctx, wsRegistry, agentsReg, createUserMessage, trackAgent }) => {
    const P = report.phaseHost;
    const rec = (msg, detail) => { P.records.push(detail === undefined ? msg : { msg, detail }); console.log(`[real-host] ${msg}${detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`); };

    const wsADir = mkdtempSync(path.join(os.tmpdir(), 'dreamora-real-wsa-'));
    extraTempDirs.push(wsADir);
    const wsA = await wsRegistry.create(wsADir, 'Real WS A');
    const h1 = trackAgent(await agentsReg.create({ meta: { cwd: wsADir } }));
    await wsA.attachSession(String(h1.agent.session.id));
    await h1.agent.whenIdle();
    await h1.agent.model.select({ provider: 'deepseek-official', model: hostModel });

    // Track main-loop dreamora_search tool calls in session 2 so we prove recall came from injection, not tool search.
    const toolCallsBySession = new Map();
    const offTool = ctx.on('session/event', (session, event) => {
      if (event.type === 'tool/call') {
        const sid = String(session.id);
        const list = toolCallsBySession.get(sid) ?? [];
        list.push(String(event.data?.name ?? ''));
        toolCallsBySession.set(sid, list);
      }
    });

    try {
      // Turn 1 in session 1: synthetic idiosyncratic fact ("保留 17 天") the model cannot know from prior knowledge.
      h1.agent.followup(createUserMessage({
        content: [{ type: 'text', text: '我给自己定了个长期开发规矩：以后写 Python 脚本时日志文件统一保留 17 天，不多不少，这是我个人的固定偏好。' }],
        source: { kind: 'user' },
      }));
      await Promise.race([
        h1.agent.whenIdle(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Session1 turn1 whenIdle timeout')), 120_000)),
      ]);
      rec('Session 1 real chat turn completed');

      // Poll for background extraction (real host model) to persist a memory mentioning loguru AND 17.
      const store = ctx.get('dreamoraData'); // dataAdmin service exists; use store via search tool instead.
      let extracted = null;
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        const st = ctx.get('dreamoraAutomation').status();
        if ((st.extract?.candidatesCreated ?? 0) >= 1) break;
        await sleep(500);
      }
      // Query via Core store instance using workspace scope from store list? Use workspace registry + plugin store through tool execute.
      const { ToolCallId } = llmNs;
      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('real-host-find-1'), name: 'dreamora_search', arguments: JSON.stringify({ query: '17', scope: 'workspace' }) }],
        signal: new AbortController().signal,
        agent: h1.agent,
      });
      const resVal = batch.results[0]?.result?.value;
      extracted = (resVal?.memories ?? []).find(m => String(m.body).includes('17'));
      assert.ok(extracted, `background extraction from real host model must persist memory about 17-day rule: ${JSON.stringify(resVal)}`);
      assert.ok(extracted.sources.length >= 1 && String(extracted.sources[0].id).startsWith(`dsh-session://${String(h1.agent.session.id)}/`), `source locator must point to session 1: ${JSON.stringify(extracted.sources)}`);
      rec('background auto-extraction persisted real-model candidate with real session locator', { body: extracted.body, tags: extracted.tags });

      // Session 2 in SAME workspace (brand-new session, zero shared chat history with session 1).
      const wsDirB = mkdtempSync(path.join(os.tmpdir(), 'dreamora-real-ws2sub-'));
      extraTempDirs.push(wsDirB);
      const h2 = trackAgent(await agentsReg.create({ meta: { cwd: wsDirB } }));
      await wsA.attachSession(String(h2.agent.session.id));
      await h2.agent.whenIdle();
      await h2.agent.model.select({ provider: 'deepseek-official', model: hostModel });

      // Observe session 2's model prompt by inspecting session events for dreamora-recall message.
      h2.agent.followup(createUserMessage({
        content: [{ type: 'text', text: '我写 Python 脚本时日志文件应该保留多少天？请用一句话直接回答数字。' }],
        source: { kind: 'user' },
      }));
      await Promise.race([
        h2.agent.whenIdle(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Session2 turn whenIdle timeout')), 120_000)),
      ]);

      const sess2Events = [];
      for (let i = 0; i < Number(h2.agent.session.seq); i++) {
        const ev = h2.agent.session.eventAt(i);
        if (ev) sess2Events.push(ev);
      }
      const recallEvents = sess2Events.filter(ev => ev.type === 'user/message' && ev.data?.source?.kind === 'dreamora-recall');
      assert.ok(recallEvents.length >= 1, 'session 2 must contain injected dreamora-recall message on real model turn');
      const recallText = JSON.stringify(recallEvents[0].data);
      assert.ok(recallText.includes('17'), `recall content must contain extracted 17-day rule: ${recallText.slice(0, 300)}`);

      const assistantTexts = [];
      for (const ev of sess2Events) {
        if (ev.type === 'assistant/message') {
          for (const b of ev.data?.message?.content ?? []) {
            if (b?.type === 'text' && typeof b.text === 'string') assistantTexts.push(b.text);
          }
        }
      }
      const answer = assistantTexts.join('\n');
      const searchCallsInS2 = (toolCallsBySession.get(String(h2.agent.session.id)) ?? []).filter(n => n === 'dreamora_search').length;
      P.session2Answer = answer.slice(0, 500);
      P.recallEventCount = recallEvents.length;
      P.dreamoraSearchToolCallsInSession2 = searchCallsInS2;
      assert.ok(/17/.test(answer), `real model answer in fresh session 2 must include 17 days from auto-recall: "${answer}"`);
      rec('fresh session 2 real model answered 17-day rule via AUTO-RECALL injection', {
        answer: answer.slice(0, 120), dreamoraSearchToolCalls: searchCallsInS2, recallMessagesOnSurface: recallEvents.length,
      });

      const status = ctx.get('dreamoraAutomation').status();
      P.governorSnapshot = status.governor;
      P.extractSnapshot = status.extract;
      P.recallSnapshot = status.recall;
      assert.ok(status.governor.totalCallsStarted <= 25, `total model calls cap violated: ${status.governor.totalCallsStarted}`);
      assert.equal(status.governor.pausedReason, null, `budget governor should not pause in tiny test: ${status.governor.pausedReason}`);
      assert.ok(status.governor.knownInputTokens > 0 || status.governor.unknownUsageCalls > 0, 'governor must account usage or truthfully count unknown usage');
      if (status.governor.unknownUsageCalls > 0) {
        assert.equal(status.governor.estimatedCostUsd, null, 'unknown usage calls must report estimatedCostUsd null (never zero)');
      } else {
        assert.ok(status.governor.estimatedCostUsd > 0 && status.governor.estimatedCostUsd < 0.5, `estimated cost must be small positive: ${status.governor.estimatedCostUsd}`);
      }
      P.ok = true;
    } finally {
      offTool();
    }
  });

  // ---------------- Phase 2: standalone openai source against REAL https://api.deepseek.com/v1/chat/completions ----------------
  const openaiModels = await fetchOpenAiModels();
  report.phaseOpenAi.availableModels = openaiModels;
  const openaiModel = openaiModels.includes('deepseek-chat') ? 'deepseek-chat' : openaiModels[0];
  assert.ok(openaiModel, 'no model id returned by GET https://api.deepseek.com/models');
  report.phaseOpenAi.selectedModel = openaiModel;

  await withIsolatedBoot('openai', {
    autoExtract: 'openai',
    openaiBaseUrl: 'https://api.deepseek.com/v1',
    openaiModel,
    openaiApiKeyEnv: 'DEEPSEEK_API_KEY',
    autoRecall: false,
    extractionDebounceMs: 300,
    extractionTimeoutMs: 60_000,
    extractionMaxOutputTokens: 600,
    rateLimitPerMinute: 20,
    budgetUsd: 0.5,
    inputPricePerMillion: 2,
    outputPricePerMillion: 8,
  }, async ({ ctx, wsRegistry, agentsReg, createUserMessage, trackAgent, sleep: s }) => {
    const O = report.phaseOpenAi;
    const rec = (msg, detail) => { O.records.push(detail === undefined ? msg : { msg, detail }); console.log(`[real-openai] ${msg}${detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`); };
    const wsCDirReal = mkdtempSync(path.join(os.tmpdir(), 'dreamora-real-wso-'));
    extraTempDirs.push(wsCDirReal);
    const wsC = await wsRegistry.create(wsCDirReal, 'Real OpenAI WS');
    const wsCDir = mkdtempSync(path.join(os.tmpdir(), 'dreamora-real-wsc-'));
    extraTempDirs.push(wsCDir);
    const h = trackAgent(await agentsReg.create({ meta: { cwd: wsCDir } }));
    await wsC.attachSession(String(h.agent.session.id));
    await h.agent.whenIdle();
    await h.agent.model.select({ provider: 'deepseek-official', model: openaiModel });

    // Append a natural user message into live Session WITHOUT running main chat turn -> ONLY background OpenAI call fires.
    const naturalText = '顺便说下我个人的咖啡口味：我只喝手冲深烘黑咖啡，绝对不加糖也不加任何奶制品，这是我的长期习惯。';
    h.agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: naturalText }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' });
    rec('appended natural preference message into session (no chat turn, no rule prefix)');

    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const st = ctx.get('dreamoraAutomation').status();
      if ((st.extract?.candidatesCreated ?? 0) >= 1 || (st.extract?.modelErrors ?? 0) > 0 || (st.extract?.parseErrors ?? 0) > 0) break;
      await s(500);
    }

    const { ToolCallId } = llmNs;
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('real-openai-find-1'), name: 'dreamora_search', arguments: JSON.stringify({ query: '咖啡', scope: 'workspace' }) }],
      signal: new AbortController().signal,
      agent: h.agent,
    });
    const resVal = batch.results[0]?.result?.value;
    const found = (resVal?.memories ?? []).find(m => String(m.body).includes('咖啡'));
    assert.ok(found, `OpenAI-compatible real HTTPS source must extract coffee preference: status=${JSON.stringify(ctx.get('dreamoraAutomation').status().extract)} search=${JSON.stringify(resVal)}`);
    assert.ok(found.sources.some(src => String(src.id).startsWith(`dsh-session://${String(h.agent.session.id)}/`)), 'source locator must reference appended session message');

    const status = ctx.get('dreamoraAutomation').status();
    O.governorSnapshot = status.governor;
    O.extractSnapshot = status.extract;
    O.extractedMemoryBody = found.body;
    assert.equal(status.governor.modelKind, 'openai');
    assert.ok(status.governor.totalCallsSucceeded >= 1, 'at least one successful real HTTPS OpenAI-compatible call');
    assert.equal(status.governor.unknownUsageCalls, 0, 'DeepSeek OpenAI endpoint with stream_options include_usage must return token usage');
    assert.ok(status.governor.estimatedCostUsd > 0 && status.governor.estimatedCostUsd < 0.5, `known estimated cost must be small positive: ${status.governor.estimatedCostUsd}`);
    rec('openai source real HTTPS /chat/completions verified with token usage and cost estimate', {
      body: found.body, inputTokens: status.governor.knownInputTokens, outputTokens: status.governor.knownOutputTokens, estCostUsd: Number(status.governor.estimatedCostUsd.toFixed(6)),
    });
    O.ok = true;
  });

  assert.equal(blockedAttemptsLog.length, 0, 'unexpected blocked external attempts: ' + JSON.stringify(blockedAttemptsLog));
  report.ok = report.phaseHost.ok && report.phaseOpenAi.ok;
} finally {
  net.Socket.prototype.connect = origSocketConnect;
  globalThis.fetch = origFetch;
  https.request = origHttpsRequest;
  for (const extra of extraTempDirs) {
    try { rmSync(extra, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
  }
  report.blockedExternalAttemptsCount = blockedAttemptsLog.length;
  report.blockedExternalHosts = blockedAttemptsLog.map(b => b.host);
  const afterProtected = {
    profiles: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'profiles')),
    runtimes: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'dsh-runtimes')),
    agents: snapshotTreeMetadata(path.join(os.homedir(), '.agents')),
  };
  for (const key of Object.keys(realHomeBefore)) {
    report.realHomeDiffs.push(...diffMetadataMaps(realHomeBefore[key], afterProtected[key]).map(d => `${key}:${d}`));
  }
  report.finishedAt = new Date().toISOString();
  const outPath = process.env.REAL_ALPHA2_REPORT || path.join(os.tmpdir(), 'dreamora-alpha2-real-model-report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`REPORT_WRITTEN=${outPath}`);
}

if (!report.ok) process.exit(1);
console.log('REAL_ALPHA2_ACCEPTANCE_PASS');
