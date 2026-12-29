/**
 * Offline end-to-end smoke for Dreamora alpha.2 (auto-extract from natural user speech + auto-recall injection).
 *
 * Safety contract:
 * - ZERO paid or real model calls: registers an in-memory fake LlmAdapter on provider 'dreamora-fake-provider'
 *   and pins hostProvider/hostModel to it; chat model is also selected to that fake route.
 * - Blocks ALL non-loopback TCP connects at net.Socket.prototype.connect BEFORE any model/network module runs.
 * - Never touches real ~/.dsh or ~/.agents for profiles/data: uses fresh temp DSH_HOME / DSH_AGENTS_HOME and
 *   verifies real ~/.dsh/profiles, ~/.dsh/dsh-runtimes and ~/.agents metadata stay unchanged (live desktop app's
 *   cache/session-search sqlite churn under ~/.dsh/cache is excluded and reported separately).
 *
 * Usage:
 *   node scripts/smoke-dsh-auto-alpha2.mjs
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin');
const DREAMORA_TOOLS = ['dreamora_search', 'dreamora_save', 'dreamora_correct', 'dreamora_forget', 'dreamora_source'];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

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

async function main() {
  const realHomeProtectedBefore = {
    profiles: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'profiles')),
    runtimes: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'dsh-runtimes')),
    agents: snapshotTreeMetadata(path.join(os.homedir(), '.agents')),
  };

  const blockedExternalTcp = [];
  const origSocketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const n = normalizeConnectArgs(args);
    if (n.isPipe || n.host === '127.0.0.1' || n.host === 'localhost' || n.host === '::1') {
      return origSocketConnect.apply(this, args);
    }
    blockedExternalTcp.push({ host: n.host, port: n.port });
    throw new Error(`ALPHA2_SMOKE_NETWORK_BLOCKED: ${n.host}:${n.port}`);
  };

  const installAnchor = process.env.DSH_INSTALL_ANCHOR || path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json',
  );
  assert.ok(existsSync(installAnchor), `install anchor missing: ${installAnchor}`);

  const smokeRoot = mkdtempSync(path.join(os.tmpdir(), 'dreamora-alpha2-e2e-'));
  const dshHome = path.join(smokeRoot, 'dsh-home');
  const agentsHome = path.join(smokeRoot, 'agents-home');
  const wsDir = path.join(smokeRoot, 'ws');
  const dbFile = path.join(smokeRoot, 'db', 'dreamora.sqlite');
  for (const d of [dshHome, agentsHome, wsDir]) mkdirSync(d, { recursive: true });

  const report = { ok: false, runtimeVersion: '', checks: [], chatRequestsCount: 0, extractRequestsCount: 0, blockedExternalTcp, realHomeDiffs: [] };
  const record = (name, detail) => { report.checks.push(detail === undefined ? name : { name, detail }); console.log(`  - ${typeof detail === 'undefined' ? name : `${name}: ${JSON.stringify(detail)}`}`); };

  let ctx = null;
  const liveAgents = [];
  try {
    process.env.DSH_HOME = dshHome;
    process.env.DSH_AGENTS_HOME = agentsHome;

    const rootRequire = createRequire(installAnchor);
    const importOfficial = (pkg) => import(pathToFileURL(rootRequire.resolve(pkg)).href);
    const bootMod = await importOfficial('@deepseek-ai/dsh-app-boot');
    const {
      boot, initProfile, loadProfile, createRuntimeResolution, readProfilePatches,
      auditStartupEntries, loadLayeredEnv, PluginPackages, getDshRuntimeVersion,
    } = bootMod;
    const appBootRequire = createRequire(rootRequire.resolve('@deepseek-ai/dsh-app-boot'));
    const importPeerOfAppBoot = (pkg) => import(pathToFileURL(appBootRequire.resolve(pkg)).href);
    const llmNs = await importPeerOfAppBoot('@deepseek-ai/dsh-llm');
    const { LlmAdapter } = llmNs;
    const createUserMessage = llmNs.createUserMessage ?? llmNs.default?.createUserMessage;
    const ToolCallId = llmNs.ToolCallId ?? llmNs.default?.ToolCallId;
    const { provideCmdline } = await importOfficial('@deepseek-ai/dsh-cmdline');
    const { DSH_LAUNCH_ENVIRONMENT_KEY } = await importOfficial('@deepseek-ai/dsh-launch-environment');
    const { EXTRACTION_SYSTEM_PROMPT } = await import(pathToFileURL(path.join(PLUGIN_DIR, 'dist', 'index.js')).href);

    report.runtimeVersion = getDshRuntimeVersion();
    assert.match(report.runtimeVersion, /^0\.4\.0(?:-|$)/u);

    const profileName = 'dreamora-alpha2-e2e';
    const profileDir = path.join(dshHome, 'profiles', profileName);
    initProfile(profileDir, ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']);
    const scopeDir = path.join(profileDir, 'node_modules', '@dreamora');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(PLUGIN_DIR, path.join(scopeDir, 'dsh-plugin'), 'junction');

    writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify([{
        id: 'dreamora',
        config: {
          databasePath: dbFile,
          enableProjectScope: true,
          enableAdminHttpApi: false,
          autoExtract: 'host',
          hostProvider: 'dreamora-fake-provider',
          hostModel: 'dreamora-fake-extract-model',
          extractionDebounceMs: 30,
          extractionTimeoutMs: 10000,
          rateLimitPerMinute: 30,
          autoRecall: true,
          autoRecallMaxItems: 5,
          autoRecallMaxChars: 1600,
          autoRecallTimeoutMs: 500,
        },
      }], null, 2),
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
    assert.deepEqual(profile.skippedBundles, []);
    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: profileName,
      runtimeVersion: report.runtimeVersion,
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

    const toolsSvc = ctx.get('tools');
    for (let i = 0; i < 50 && !DREAMORA_TOOLS.every(n => toolsSvc.getAll().some(t => t.name === n)); i++) await sleep(100);
    assert.ok(DREAMORA_TOOLS.every(n => toolsSvc.getAll().some(t => t.name === n)), '5 dreamora tools must be active');
    record('official dsh-base + plugin booted with autoExtract=host and autoRecall=true; 5 tools active, engines.dsh gate passed', { runtime: report.runtimeVersion });

    // In-memory fake model adapter: distinguishes background one-shot extraction vs main agent chat loop.
    const chatRequests = [];
    const extractRequests = [];
    class FakeAdapter extends LlmAdapter {
      async listModels() {
        return [
          { id: 'dreamora-fake-chat-model', name: 'Fake Chat' },
          { id: 'dreamora-fake-extract-model', name: 'Fake Extract' },
        ];
      }
      async resolveModel(provider, model) {
        return { provider, id: model, name: model, contextWindow: 128000 };
      }
      stream(options) {
        const isExtract = options.system === EXTRACTION_SYSTEM_PROMPT;
        const chunks = isExtract
          ? (() => {
              extractRequests.push({ model: options.model, hasTools: Array.isArray(options.tools) && options.tools.length > 0, user: String(options.messages[0]?.content?.map(b => b.text ?? '').join('') ?? '') });
              const userPrompt = String(options.messages[0]?.content?.map(b => b.text ?? '').join('') ?? '');
              const body = JSON.stringify({
                candidates: userPrompt.includes('青隼小组')
                  ? [{ body: '研发测试小组的代号定为青隼小组', tags: ['团队'] }]
                  : [],
              });
              return [
                { type: 'block-start', index: 0, blockType: 'text' },
                { type: 'text-delta', index: 0, text: body },
                { type: 'block-end', index: 0, block: { type: 'text', text: body } },
                { type: 'usage', usage: { inputTokens: 120, outputTokens: 18 } },
                { type: 'finish', reason: { kind: 'stop' } },
              ];
            })()
          : (() => {
              chatRequests.push({ model: options.model, messages: options.messages });
              const reply = '收到，我记住了代号与发布安排。';
              return [
                { type: 'block-start', index: 0, blockType: 'text' },
                { type: 'text-delta', index: 0, text: reply },
                { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
                { type: 'usage', usage: { inputTokens: 200, outputTokens: 15 } },
                { type: 'finish', reason: { kind: 'stop' } },
              ];
            })();
        return (async function* () { for (const c of chunks) yield c; })();
      }
    }
    const llmSvc = ctx.get('llm');
    assert.ok(llmSvc, 'host llm service mounted');
    llmSvc.registerAdapter(['dreamora-fake-provider'], new FakeAdapter());

    const wsRegistry = ctx.get('workspaceRegistry');
    const agentsReg = ctx.get('agents');
    const ws = await wsRegistry.create(wsDir, 'Alpha2 Offline Smoke WS');
    const h = await agentsReg.create({ meta: { cwd: wsDir } });
    liveAgents.push(h);
    await ws.attachSession(String(h.agent.session.id));
    await h.agent.whenIdle();
    await h.agent.model.select({ provider: 'dreamora-fake-provider', model: 'dreamora-fake-chat-model' });
    record('real DSH agent created and pinned to fake chat route (no real credentials or network used)');

    let callSeq = 0;
    const directTool = async (name, args) => {
      callSeq += 1;
      const batch = await toolsSvc.execute({
        calls: [{ type: 'tool-call', id: ToolCallId(`a2-e2e-${callSeq}`), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent: h.agent,
      });
      return batch.results[0].result;
    };

    // Pre-seed one workspace fact for recall.
    const seedSave = await directTool('dreamora_save', { body: '灰度发布流水线固定在每周三凌晨两点执行切换', tags: ['发布'] });
    assert.equal(seedSave.isError, false, JSON.stringify(seedSave));
    record('seeded workspace fact via real dreamora_save pipeline');

    // Drive ONE real user turn through dsh-agent-loop.
    h.agent.followup(createUserMessage({
      content: [{ type: 'text', text: '以后我们研发测试小组的代号就叫青隼小组了，另外问下灰度发布流水线一般周几凌晨切换？' }],
      source: { kind: 'user' },
    }));
    await Promise.race([
      h.agent.whenIdle(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('agent.whenIdle timeout (120s)')), 120_000)),
    ]);

    assert.ok(chatRequests.length >= 1, 'real agent loop must call model adapter for chat');
    const firstChat = chatRequests[0];
    assert.equal(firstChat.model, 'dreamora-fake-chat-model');
    const chatSerialized = JSON.stringify(firstChat.messages);
    assert.ok(chatSerialized.includes('<system-reminder>') && chatSerialized.includes('凌晨两点'), 'auto-recall injected seeded memory into REAL model request messages on turn 1');
    record('auto-recall verified inside real agent-loop GenerateOptions.messages', { chatModel: firstChat.model });

    // Wait for background extraction to persist candidate (zero paid calls, served by FakeAdapter).
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const st = ctx.get('dreamoraAutomation')?.status();
      if ((st?.extract?.candidatesCreated ?? 0) >= 1) break;
      await sleep(100);
    }
    const searchExtracted = await directTool('dreamora_search', { query: '青隼小组', scope: 'workspace' });
    assert.equal(searchExtracted.isError, false, JSON.stringify(searchExtracted));
    const extractedMem = searchExtracted.value.memories.find(m => m.body.includes('青隼小组'));
    assert.ok(extractedMem, `background model extraction from natural non-prefix speech must persist memory: ${JSON.stringify(searchExtracted.value)}`);
    assert.equal(extractedMem.sources.length, 1);
    assert.ok(String(extractedMem.sources[0].id).startsWith(`dsh-session://${String(h.agent.session.id)}/`), `source locator must point to real session message: ${extractedMem.sources[0].id}`);

    const status = ctx.get('dreamoraAutomation').status();
    assert.equal(status.governor.unknownUsageCalls, 0);
    assert.ok(status.governor.knownInputTokens > 0);
    assert.ok(extractRequests.every(r => r.model === 'dreamora-fake-extract-model' && r.hasTools === false), 'background extract calls must use separate model route and carry no tools');
    assert.equal(chatRequests.at(-1).model, 'dreamora-fake-chat-model', 'background extraction must never change main chat model route');
    assert.equal(blockedExternalTcp.length, 0, `zero external TCP connections attempted, got ${JSON.stringify(blockedExternalTcp)}`);
    report.chatRequestsCount = chatRequests.length;
    report.extractRequestsCount = extractRequests.length;
    record('background natural-language extraction persisted with real message locator; budget/usage metered; 0 external TCP', {
      extractCalls: extractRequests.length, chatCalls: chatRequests.length, tokens: status.governor.knownInputTokens,
    });

    report.ok = true;
  } finally {
    for (const h of liveAgents.splice(0).reverse()) {
      try { await h.dispose?.(); } catch { try { await h.agent?.dispose?.(); } catch { /* ignore */ } }
    }
    if (ctx) {
      try { await Promise.race([ctx.fiber.dispose(), sleep(15_000)]); } catch { /* ignore */ }
    }
    net.Socket.prototype.connect = origSocketConnect;
    const afterProtected = {
      profiles: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'profiles')),
      runtimes: snapshotTreeMetadata(path.join(os.homedir(), '.dsh', 'dsh-runtimes')),
      agents: snapshotTreeMetadata(path.join(os.homedir(), '.agents')),
    };
    for (const key of Object.keys(realHomeProtectedBefore)) {
      report.realHomeDiffs.push(...diffMetadataMaps(realHomeProtectedBefore[key], afterProtected[key]).map(d => `${key}:${d}`));
    }
    if (!process.env.SMOKE_KEEP_TEMP || !report.ok) {
      try { rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
    }
  }

  assert.equal(report.realHomeDiffs.length, 0, `real ~/.dsh profiles/runtimes or ~/.agents changed: ${report.realHomeDiffs.join(', ')}`);
  assert.equal(report.ok, true);
  console.log(`\n[SMOKE ALPHA2 PASS] isolated DSH ${report.runtimeVersion} verified: auto-recall in real agent-loop request + background host-model extraction with provenance + zero network + zero real-profile writes.`);
}

main().catch(err => {
  console.error('[SMOKE ALPHA2 FAIL]', err);
  process.exitCode = 1;
});
