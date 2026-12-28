#!/usr/bin/env node
/**
 * One-shot REAL profile acceptance for @dreamora/dsh-plugin:
 * - Creates a brand-new profile `dreamora-test` under real ~/.dsh/profiles via official initProfile
 *   and official runPluginCommand (add <tarball>) using pure-JS pnpm 10 in offline, isolated-store mode.
 * - Mounts official @deepseek-ai/dsh-workspace in the profile's OWN cordis.patch.yml (no manual workspace
 *   insert in overlays), then boots that real profile with runtime DSH_HOME/DSH_AGENTS_HOME pointed at temp
 *   directories (sessions, credentials cache, workspace DB stay out of real home).
 * - Runs real DeepSeek model turns ONLY on provider=deepseek-official, model=deepseek-flash
 *   (catalog display name: DeepSeek-V4.1-Flash). Child TCP guard allows ONLY api.deepseek.com:443 and loopback,
 *   blocking any other model endpoint at socket level.
 * - Afterwards runs official runPluginCommand remove, deletes the whole dreamora-test profile directory,
 *   deletes temp roots, and asserts real ~/.dsh and ~/.agents metadata (and SHA-256 of sensitive config files)
 *   are byte-for-byte unchanged from before the run.
 *
 * Usage (PowerShell):
 *   $env:DEEPSEEK_API_KEY = 'sk-...'
 *   & 'C:\Program Files\nodejs\node.exe' scripts/verify-real-profile.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const INSTALL_ANCHOR = 'C:\\Users\\nomore\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\package.json';
const PLUGIN_DIR = 'F:\\如我所梦\\packages\\dsh-plugin';
const PNPM_CJS = path.join(os.tmpdir(), 'dreamora-pnpm10-js', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
const REAL_DSH_HOME = path.join(os.homedir(), '.dsh');
const REAL_AGENTS_HOME = path.join(os.homedir(), '.agents');
const PROFILE_NAME = 'dreamora-test';
const ONLY_PROVIDER = 'deepseek-official';
const ONLY_MODEL = 'deepseek-flash'; // catalog name: DeepSeek-V4.1-Flash
const EXPECTED_CODE = '蓝鲸417';
const DREAMORA_TOOLS = ['dreamora_search', 'dreamora_save', 'dreamora_correct', 'dreamora_forget', 'dreamora_source'];
const TURN_TIMEOUT_MS = 180_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (file) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);

function snapshotTreeMetadata(rootDir) {
  const out = new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
      const rel = path.relative(rootDir, full);
      if (st.isSymbolicLink()) {
        out.set(rel, { t: 'link', size: st.size, mtimeMs: st.mtimeMs });
        continue;
      }
      if (st.isDirectory()) {
        out.set(rel, { t: 'dir', size: 0, mtimeMs: st.mtimeMs });
        walk(full);
      } else if (st.isFile()) {
        out.set(rel, { t: 'file', size: st.size, mtimeMs: st.mtimeMs });
      } else {
        out.set(rel, { t: 'other', size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  walk(rootDir);
  return out;
}

function diffSnapshots(before, after) {
  const diffs = [];
  const dirMtimeTouched = [];
  for (const [k, v] of before) {
    const n = after.get(k);
    if (!n) diffs.push({ path: k, kind: 'removed' });
    else if (n.t !== v.t || n.size !== v.size || (n.t !== 'dir' && n.mtimeMs !== v.mtimeMs)) diffs.push({ path: k, kind: 'modified' });
    else if (n.t === 'dir' && n.mtimeMs !== v.mtimeMs) dirMtimeTouched.push(k);
  }
  for (const k of after.keys()) {
    if (!before.has(k)) diffs.push({ path: k, kind: 'added' });
  }
  return { diffs, dirMtimeTouched };
}

function sensitiveFileHashes() {
  const files = [
    path.join(REAL_DSH_HOME, '.credentials.yaml'),
    path.join(REAL_DSH_HOME, 'cordis.patch.yml'),
  ];
  for (const p of ['desktop', 'web', 'headless']) {
    files.push(path.join(REAL_DSH_HOME, 'profiles', p, 'package.json'));
    files.push(path.join(REAL_DSH_HOME, 'profiles', p, 'pnpm-lock.yaml'));
    files.push(path.join(REAL_DSH_HOME, 'profiles', p, 'cordis.patch.yml'));
  }
  return Object.fromEntries(files.map((f) => [f, sha256File(f)]));
}

function normalizeConnectArgs(args) {
  const first = args[0];
  let port = 0;
  let host = '127.0.0.1';
  let isPipe = false;
  if (Array.isArray(first) && first[0] && typeof first[0] === 'object') {
    const o = first[0];
    if (o.path) isPipe = true;
    else {
      port = Number(o.port ?? 0);
      host = o.host ?? '127.0.0.1';
    }
  } else if (first && typeof first === 'object') {
    if (first.path) isPipe = true;
    else {
      port = Number(first.port ?? 0);
      host = first.host ?? '127.0.0.1';
    }
  } else if (typeof first === 'number' || typeof first === 'string') {
    port = Number(first);
    host = typeof args[1] === 'string' ? args[1] : '127.0.0.1';
  }
  return { port, host, isPipe };
}

async function runOneTurn(ctx, createUserMessage, agent, text) {
  const toolCalls = [];
  const toolResults = new Map();
  const texts = [];
  const errors = [];
  const usageTotals = {};
  let firstSeq = Number(agent.session.seq);
  const sessionId = agent.session.id;

  const stopEvent = ctx.on(
    'session/event',
    (session, event) => {
      if (session?.id !== sessionId) return;
      if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return;
      try {
        if (event.type === 'tool/call') {
          toolCalls.push({
            seq: event.seq,
            callId: String(event.data?.callId),
            name: event.data?.name,
            arguments: event.data?.arguments,
          });
        } else if (event.type === 'tool/result') {
          const msg = event.data?.message;
          const tcId = msg?.toolCallId ? String(msg.toolCallId) : null;
          if (tcId) {
            const content = Array.isArray(msg.content)
              ? msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
              : JSON.stringify(msg.content ?? '');
            toolResults.set(tcId, { isError: Boolean(msg.isError), content: content.slice(0, 800) });
          }
        } else if (event.type === 'assistant/message') {
          const msg = event.data?.message;
          if (msg?.model && String(msg.model) !== ONLY_MODEL) {
            errors.push(`UNEXPECTED MODEL in assistant/message: ${String(msg.model)}`);
          }
          for (const b of msg?.content ?? []) {
            if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
          }
          const u = event.data?.usage;
          if (u) {
            for (const [k, v] of Object.entries(u)) {
              if (typeof v === 'number') usageTotals[k] = (usageTotals[k] ?? 0) + v;
            }
          }
        }
      } catch (err) {
        errors.push(`collector fold error: ${String(err?.message ?? err)}`);
      }
    },
    { global: true },
  );
  const stopErr = ctx.on(
    'agent/error',
    ({ agent: subject, error }) => {
      if (subject === agent) errors.push(String(error?.message ?? error));
    },
    { global: true },
  );

  try {
    await agent.whenIdle();
    firstSeq = Number(agent.session.seq);
    void firstSeq;
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    const subagents = ctx.get('subagents');
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        try {
          agent.cancel(new Error('verify-real-profile turn timeout'));
        } catch {}
        throw new Error(`Turn timed out after ${TURN_TIMEOUT_MS}ms`);
      }
      await Promise.race([
        agent.whenIdle(),
        sleep(Math.min(remaining, 5000)).then(() => {
          if (Date.now() >= deadline) throw new Error('Turn timeout deadline exceeded');
        }),
      ]);
      const idleSeq = agent.session.seq;
      if (!(await subagents?.waitForTreeWork(agent)) && agent.status === 'idle' && agent.session.seq === idleSeq) break;
    }
    if (errors.length > 0) throw new Error(`Agent errors: ${JSON.stringify(errors)}`);
    return {
      text: texts.join(''),
      toolCalls: toolCalls.map((c) => ({
        name: c.name,
        arguments: c.arguments,
        isError: toolResults.get(c.callId)?.isError ?? null,
        resultPreview: toolResults.get(c.callId)?.content ?? null,
      })),
      usage: usageTotals,
    };
  } finally {
    stopEvent();
    stopErr();
  }
}

const okToolCalls = (turn, name) => turn.toolCalls.filter((c) => c.name === name && c.isError === false);

async function runChild(childMode) {
  const smokeRoot = process.env.SMOKE_ROOT;
  const dshHome = process.env.DSH_HOME;
  const agentsHome = process.env.DSH_AGENTS_HOME;
  const realProfileDir = process.env.REAL_PROFILE_DIR;
  const wsDir = process.env.SMOKE_WS_DIR;
  assert.ok(smokeRoot && dshHome && agentsHome && realProfileDir && wsDir);
  assert.ok(fs.existsSync(realProfileDir), 'real profile dir missing in child');

  assert.ok(process.env.DEEPSEEK_API_KEY, 'DEEPSEEK_API_KEY must be present');
  assert.notEqual(dshHome, REAL_DSH_HOME);
  assert.ok(dshHome.startsWith(smokeRoot) && agentsHome.startsWith(smokeRoot), 'runtime homes must stay inside temp smokeRoot');

  const dnsIps = new Set();
  for (const fam of [4, 6]) {
    try {
      for (const ip of await dns.promises.resolve('api.deepseek.com', fam)) dnsIps.add(String(ip).toLowerCase());
    } catch {}
  }
  const blockedAttempts = [];
  let allowedDeepseekConnects = 0;
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const norm = normalizeConnectArgs(args);
    if (norm.isPipe) return origConnect.apply(this, args);
    const h = String(norm.host).toLowerCase().replace(/^\[|\]$/g, '');
    const loopback = h === '127.0.0.1' || h === 'localhost' || h === '::1';
    const allowedHost = norm.port === 443 && (h === 'api.deepseek.com' || h.endsWith('.api.deepseek.com') || dnsIps.has(h));
    if (loopback || allowedHost) {
      if (!loopback) allowedDeepseekConnects += 1;
      return origConnect.apply(this, args);
    }
    blockedAttempts.push({ port: norm.port, host: norm.host });
    throw new Error(`REAL_PROFILE_SMOKE_NETWORK_BLOCKED: ${norm.host}:${norm.port}`);
  };

  const rootRequire = createRequire(INSTALL_ANCHOR);
  const importOfficial = (pkg) => import(pathToFileURL(rootRequire.resolve(pkg)).href);
  const appBootRequire = createRequire(rootRequire.resolve('@deepseek-ai/dsh-app-boot'));
  const importPeerOfAppBoot = (pkg) => import(pathToFileURL(appBootRequire.resolve(pkg)).href);

  const bootMod = await importOfficial('@deepseek-ai/dsh-app-boot');
  const {
    boot,
    loadProfile,
    createRuntimeResolution,
    readProfilePatches,
    auditStartupEntries,
    loadLayeredEnv,
    PluginPackages,
    getDshRuntimeVersion,
  } = bootMod;
  const llmNs = await importPeerOfAppBoot('@deepseek-ai/dsh-llm');
  const createUserMessage = llmNs.createUserMessage ?? llmNs.default?.createUserMessage;
  const ToolCallId = llmNs.ToolCallId ?? llmNs.default?.ToolCallId;
  const { provideCmdline } = await importOfficial('@deepseek-ai/dsh-cmdline');
  const { DSH_LAUNCH_ENVIRONMENT_KEY } = await importOfficial('@deepseek-ai/dsh-launch-environment');

  const profile = loadProfile('dsh', PROFILE_NAME, INSTALL_ANCHOR, REAL_DSH_HOME, { userLayer: true });
  assert.deepEqual(profile.skippedBundles, [], `skipped bundles in real profile: ${JSON.stringify(profile.skippedBundles)}`);
  assert.equal(profile.dir, realProfileDir, 'loaded profile must be the real installed profile dir');
  const pluginLayer = profile.layers.find((l) => l.packageName === '@dreamora/dsh-plugin');
  assert.ok(pluginLayer, '@dreamora/dsh-plugin must be a layer in dsh.profile.bundles');
  const pluginReal = fs.realpathSync(pluginLayer.packageDir);
  assert.ok(pluginReal.startsWith(fs.realpathSync(realProfileDir) + path.sep), `plugin layer must come from real profile node_modules, got ${pluginReal}`);

  // Hygiene overlay ONLY disables background LLM/telemetry/irrelevant tools.
  // workspaceRegistry comes from the profile's OWN cordis.patch.yml (not inserted here).
  const overlayPath = path.join(smokeRoot, `overlay-${childMode}.yml`);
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
  ];
  fs.writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');

  const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile, home: dshHome });
  const rootConfigPath = path.join(realProfileDir, 'cordis.yml');
  fs.writeFileSync(rootConfigPath, '[]\n', 'utf8');
  const profileContext = {
    name: PROFILE_NAME,
    runtimeVersion: getDshRuntimeVersion(),
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor: INSTALL_ANCHOR,
    startedBundles: profile.layers.map((l) => l.packageName),
    cwd: wsDir,
    home: dshHome,
    overlayPaths: [overlayPath],
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
    telemetryModeEnv: process.env.DSH_TELEMETRY_MODE,
  };
  const warnings = [];
  const patches = readProfilePatches('dsh', profileContext, profile, (m) => warnings.push(String(m)));
  const envSnapshot = loadLayeredEnv('dsh', process.cwd(), (m) => warnings.push(String(m)));

  let ctx;
  const liveAgents = [];
  let callSeq = 0;
  const result = { ok: false, mode: childMode, turns: [], usage: {}, pluginLayerDir: pluginReal, profileBundles: profile.layers.map((l) => l.packageName) };

  try {
    ctx = await boot('dsh', rootConfigPath, patches, async (hostCtx) => {
      hostCtx.provide('profileContext', profileContext);
      hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, envSnapshot);
      await hostCtx.plugin(PluginPackages, { resolution });
      provideCmdline(hostCtx, { args: ['--profile', PROFILE_NAME], exit: () => {}, ready: { onReady: () => () => {} } });
    });
    await ctx.get('loader')?.await();
    await auditStartupEntries(ctx, 'dsh');

    const toolsSvc = ctx.get('tools');
    for (let i = 0; i < 50; i++) {
      const names = toolsSvc.getAll().map((t) => t.name);
      if (DREAMORA_TOOLS.every((n) => names.includes(n))) break;
      await sleep(100);
    }
    const rootNames = toolsSvc.getAll().map((t) => t.name);
    for (const n of DREAMORA_TOOLS) assert.ok(rootNames.includes(n), `missing ${n} in real profile root tools`);
    const wsRegistry = ctx.get('workspaceRegistry');
    assert.ok(wsRegistry, 'workspaceRegistry must come from profile cordis.patch.yml');

    async function directTool(agent, name, args) {
      callSeq += 1;
      const batch = await toolsSvc.execute({
        calls: [{ type: 'tool-call', id: ToolCallId(`rp-direct-${callSeq}`), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent,
      });
      return batch.results[0].result;
    }

    async function makeAgent(ws) {
      const h = await ctx.get('agents').create({ meta: { cwd: wsDir } });
      liveAgents.push(h);
      await ws.attachSession(String(h.agent.session.id));
      await h.agent.whenIdle();
      // Hard rule: ONLY DeepSeek-V4.1-Flash on deepseek-official route.
      await agentModelSelectOnlyFlash(h.agent);
      return h;
    }
    async function agentModelSelectOnlyFlash(agent) {
      await agent.model.select({ provider: ONLY_PROVIDER, model: ONLY_MODEL });
    }

    if (childMode === 'verify-p1') {
      const ws1 = await wsRegistry.create(wsDir, 'Dreamora Real Profile WS');
      const pre = await directTool((await makeAgent(ws1)).agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.equal(pre.isError, false);

      const hA = liveAgents[0];
      const turn1 = await runOneTurn(
        ctx,
        createUserMessage,
        hA.agent,
        `我常用的测试代号是「${EXPECTED_CODE}」，请用 dreamora_save 把它保存在当前工作区作用域（scope 参数设为 "workspace"），方便我下次在这个工作区问你。`,
      );
      result.turns.push({ name: 'turn1-save', ...turn1 });
      assert.ok(okToolCalls(turn1, 'dreamora_save').length >= 1, `turn1 did not save cleanly: ${JSON.stringify(turn1.toolCalls)}`);
      const afterSave = await directTool(hA.agent, 'dreamora_search', { query: EXPECTED_CODE });
      const found = afterSave.value.memories.find((m) => m.body.includes(EXPECTED_CODE) || m.body.includes('蓝鲸'));
      assert.ok(found, `saved memory not found in real profile: ${JSON.stringify(afterSave.value)}`);
      assert.ok(found.sources.length >= 1, 'source locator not attached to model-saved memory');

      const hB = await makeAgent(ws1);
      const turn2 = await runOneTurn(
        ctx,
        createUserMessage,
        hB.agent,
        '我常用的测试代号是什么？另外请用 dreamora_source 查一下这条记忆的来源原文，告诉我来源里写的原话是什么。',
      );
      result.turns.push({ name: 'turn2-recall-source', ...turn2 });
      assert.ok(okToolCalls(turn2, 'dreamora_search').length >= 1);
      assert.ok(turn2.text.includes('蓝鲸') && turn2.text.includes('417'), `turn2 wrong answer: ${turn2.text}`);
      result.modelCalledDreamoraSource = okToolCalls(turn2, 'dreamora_source').length > 0;
      const msgSrc = found.sources.find((s) => s.kind === 'message') ?? found.sources[0];
      const directSrc = await directTool(hB.agent, 'dreamora_source', { memoryId: found.memoryId, sourceId: msgSrc.id });
      assert.equal(directSrc.isError, false);
      assert.equal(directSrc.value.ok, true, JSON.stringify(directSrc.value));

      fs.writeFileSync(
        path.join(smokeRoot, 'real-profile-handoff.json'),
        JSON.stringify({ wsId: String(ws1.id), memoryId: found.memoryId }, null, 2),
        'utf8',
      );
    } else if (childMode === 'verify-p2') {
      const handoff = JSON.parse(fs.readFileSync(path.join(smokeRoot, 'real-profile-handoff.json'), 'utf8'));
      const ws1 = await wsRegistry.get(handoff.wsId);
      assert.ok(ws1, 'workspace persisted into second process booting real profile');
      const hC = await makeAgent(ws1);
      const persisted = await directTool(hC.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.ok(persisted.value.memories.some((m) => m.memoryId === handoff.memoryId), 'memory persisted in real-profile DB');

      const turn3a = await runOneTurn(ctx, createUserMessage, hC.agent, '我常用的测试代号是什么？');
      result.turns.push({ name: 'turn3a-unprompted-recall', ...turn3a });
      result.unpromptedRecall = {
        searchCalled: okToolCalls(turn3a, 'dreamora_search').length >= 1,
        answerCorrect: turn3a.text.includes('蓝鲸') && turn3a.text.includes('417'),
      };
      assert.ok(result.unpromptedRecall.searchCalled && result.unpromptedRecall.answerCorrect, `unprompted recall failed: ${turn3a.text}`);

      const turn4 = await runOneTurn(
        ctx,
        createUserMessage,
        hC.agent,
        `测试结束了，请忘掉我常用的测试代号「${EXPECTED_CODE}」。请先用 dreamora_search（scope="workspace"）查到这条记忆的 memoryId 和 revision，再调用 dreamora_forget（同样 scope="workspace"）把它删除。`,
      );
      result.turns.push({ name: 'turn4-forget', ...turn4 });
      assert.ok(okToolCalls(turn4, 'dreamora_forget').length >= 1, `dreamora_forget not called cleanly: ${JSON.stringify(turn4.toolCalls)}`);
      const afterForget = await directTool(hC.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.ok(!afterForget.value.memories.some((m) => m.memoryId === handoff.memoryId), 'memory still present after forget');
    } else {
      throw new Error(`unknown childMode ${childMode}`);
    }

    result.allowedDeepseekConnects = allowedDeepseekConnects;
    result.blockedAttempts = blockedAttempts;
    assert.equal(blockedAttempts.length, 0, `non-whitelisted TCP attempts: ${JSON.stringify(blockedAttempts)}`);
    result.ok = true;
  } finally {
    resultPathOut: {
      fs.writeFileSync(path.join(smokeRoot, `result-${childMode}.json`), JSON.stringify(result, null, 2), 'utf8');
    }
    for (const h of liveAgents) {
      try {
        await h.dispose();
      } catch {}
    }
    try {
      await ctx?.dispose?.();
    } catch {}
  }
  process.exit(0);
}

function makePnpmInstallEnv(smokeRoot, pnpmEnvBase) {
  const envBase = path.join(pnpmEnvBase, 'install-env');
  const sub = (name) => {
    const p = path.join(envBase, name);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const tempTmp = sub('tmp');
  const tempHome = sub('home');
  const tempAppData = sub('appdata');
  const tempLocalAppData = sub('localappdata');
  const tempStore = sub('pnpm-store');
  const tempCache = sub('npm-cache');
  const emptyUserNpmrc = path.join(envBase, 'user.npmrc');
  const emptyGlobalNpmrc = path.join(envBase, 'global.npmrc');
  fs.writeFileSync(emptyUserNpmrc, '', 'utf8');
  fs.writeFileSync(emptyGlobalNpmrc, '', 'utf8');

  const netLogFile = path.join(envBase, 'grandchild-network-attempts.log');
  const preloadPath = path.join(envBase, 'net-block-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
function blocked(args) {
  const a = args[0];
  if (a && typeof a === 'object' && a.path) return false;
  const host = typeof a === 'object' && a !== null ? (a.host || '') : (typeof args[1] === 'string' ? args[1] : '');
  try { fs.appendFileSync(process.env.SMOKE_NET_ATTEMPT_LOG, String(host) + '\\n'); } catch {}
  throw new Error('GRANDCHILD_TCP_BLOCKED');
}
net.Socket.prototype.connect = function (...args) { return blocked(args); };
tls.connect = function (...args) { return blocked(args); };
`,
    'utf8',
  );
  const preloadForNodeOptions = preloadPath.replaceAll('\\', '/');
  const nodeOptions = [process.env.NODE_OPTIONS, `--require ${preloadForNodeOptions}`].filter(Boolean).join(' ');

  return {
    PATH: process.env.PATH ?? '',
    Path: process.env.PATH ?? '',
    PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    SYSTEMROOT: process.env.SystemRoot ?? 'C:\\Windows',
    windir: process.env.windir ?? process.env.WINDIR ?? 'C:\\Windows',
    COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
    TEMP: tempTmp,
    TMP: tempTmp,
    HOME: tempHome,
    USERPROFILE: tempHome,
    APPDATA: tempAppData,
    LOCALAPPDATA: tempLocalAppData,
    XDG_CONFIG_HOME: sub('xdg-config'),
    XDG_CACHE_HOME: sub('xdg-cache'),
    XDG_DATA_HOME: sub('xdg-data'),
    DSH_HOME: REAL_DSH_HOME,
    DSH_AGENTS_HOME: REAL_AGENTS_HOME,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    NODE_OPTIONS: nodeOptions,
    SMOKE_NET_ATTEMPT_LOG: netLogFile,
    npm_config_userconfig: emptyUserNpmrc,
    npm_config_globalconfig: emptyGlobalNpmrc,
    npm_config_store_dir: tempStore,
    npm_config_cache: tempCache,
    npm_config_registry: 'https://registry.npmmirror.com',
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
    npm_config_reporter: 'append-only',
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_auto_install_peers: 'false',
    npm_config_package_manager_strict: 'false',
    npm_config_manage_package_manager_versions: 'false',
  };
}

async function runParent() {
  assert.equal(process.platform, 'win32');
  assert.ok(process.env.DEEPSEEK_API_KEY, 'Set DEEPSEEK_API_KEY in parent environment first.');
  assert.ok(fs.existsSync(PNPM_CJS), `pnpm 10 missing at ${PNPM_CJS}`);
  assert.ok(fs.existsSync(INSTALL_ANCHOR), `DSH install anchor missing at ${INSTALL_ANCHOR}`);
  const realProfileDir = path.join(REAL_DSH_HOME, 'profiles', PROFILE_NAME);
  assert.ok(!fs.existsSync(realProfileDir), `Refusing to touch existing profile dir: ${realProfileDir}`);

  const smokeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dreamora-real-prof-'));
  const reportPath = process.env.SMOKE_LLM_REPORT || path.join(os.tmpdir(), 'dreamora-real-profile-report.json');
  const summary = { ok: false, profileName: PROFILE_NAME, realProfileDir, modelUsed: { provider: ONLY_PROVIDER, model: ONLY_MODEL, catalogName: 'DeepSeek-V4.1-Flash' }, steps: [] };
  const beforeDsh = snapshotTreeMetadata(REAL_DSH_HOME);
  const beforeAgents = snapshotTreeMetadata(REAL_AGENTS_HOME);
  const beforeHashes = sensitiveFileHashes();

  let rootRequire;
  let runPluginCommand;
  const step = (name, info = {}) => {
    summary.steps.push({ name, ...info });
    console.log(`[real-prof] ${name}`, Object.keys(info).length ? JSON.stringify(info) : '');
  };

  try {
    rootRequire = createRequire(INSTALL_ANCHOR);
    const bootMod = await import(pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-app-boot')).href);
    const opsUrl = pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-plugin-manager/operations')).href;
    ({ runPluginCommand } = await import(opsUrl));

    // 1. Pack tarball from packages/dsh-plugin (self-contained bundle).
    const packDir = path.join(smokeRoot, 'pack');
    fs.mkdirSync(packDir, { recursive: true });
    const packEnv = { ...process.env, Path: `C:\\Program Files\\nodejs;${process.env.Path ?? ''}` };
    const packRun = spawnSync(
      process.execPath,
      [PNPM_CJS, '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false', 'pack', '--pack-destination', packDir],
      { cwd: PLUGIN_DIR, encoding: 'utf8', timeout: 120_000, env: packEnv },
    );
    assert.equal(packRun.status, 0, `pnpm pack failed: ${packRun.stderr}`);
    const tgz = fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'));
    assert.ok(tgz);
    const tarballPath = path.join(packDir, tgz);
    step('packed tarball', { file: tgz, bytes: fs.statSync(tarballPath).size });

    // 2. Initialize brand-new real profile and install tarball with official installer.
    bootMod.initProfile(realProfileDir, ['@deepseek-ai/dsh-base']);
    const pnpmEnv = makePnpmInstallEnv(smokeRoot, smokeRoot);
    const pmContext = { profile: PROFILE_NAME, dir: realProfileDir, installAnchor: INSTALL_ANCHOR, cwd: smokeRoot };
    const makePmOptions = () => ({
      execution: 'service',
      outputBytes: 65536,
      lockWaitMs: 120_000,
      lookupTimeoutMs: 120_000,
      idleTimeoutMs: 90_000,
      command: process.execPath,
      args: [
        PNPM_CJS,
        '--config.manage-package-manager-versions=false',
        '--config.package-manager-strict=false',
        '--config.auto-install-peers=false',
      ],
      env: pnpmEnv,
      onOutput: () => {},
    });

    const addRes = await runPluginCommand(pmContext, ['add', tarballPath], makePmOptions());
    assert.equal(addRes.exitCode, 0, `official add failed (exit ${addRes.exitCode}):\n${addRes.output}`);
    const pkgAfterAdd = JSON.parse(fs.readFileSync(path.join(realProfileDir, 'package.json'), 'utf8'));
    assert.equal(typeof pkgAfterAdd.dependencies?.['@dreamora/dsh-plugin'], 'string');
    assert.ok(pkgAfterAdd.dsh?.profile?.bundles?.includes('@dreamora/dsh-plugin'), 'reconcile must auto-register plugin bundle');
    const installedDir = path.join(realProfileDir, 'node_modules', '@dreamora', 'dsh-plugin');
    const installedReal = fs.realpathSync(installedDir);
    assert.ok(installedReal.startsWith(fs.realpathSync(realProfileDir) + path.sep), `plugin must physically live in real profile, got ${installedReal}`);
    const installedPkg = JSON.parse(fs.readFileSync(path.join(installedDir, 'package.json'), 'utf8'));
    assert.equal(Object.keys(installedPkg.dependencies ?? {}).length, 0, 'installed plugin has runtime dependencies');
    step('official runPluginCommand add into real profile OK', { bundles: pkgAfterAdd.dsh.profile.bundles, installedReal });

    // 3. Write profile's OWN cordis.patch.yml (workspace insert + dreamora config in real profile dir).
    const dbFile = path.join(realProfileDir, 'data', 'dreamora.sqlite');
    const wsDirPath = path.join(smokeRoot, 'ws');
    fs.mkdirSync(wsDirPath, { recursive: true });
    const wsDir = fs.realpathSync(wsDirPath);
    fs.writeFileSync(
      path.join(realProfileDir, 'cordis.patch.yml'),
      JSON.stringify(
        [
          { insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }] },
          { id: 'dreamora', config: { databasePath: dbFile, enableProjectScope: true } },
        ],
        null,
        2,
      ),
      'utf8',
    );

    // 4. Run phase 1 and phase 2 in separate fresh node processes booting this real profile.
    const childBaseEnv = {
      ...process.env,
      DSH_HOME: path.join(smokeRoot, 'runtime-dsh-home'),
      DSH_AGENTS_HOME: path.join(smokeRoot, 'runtime-agents-home'),
      DSH_TELEMETRY_DISABLED: '1',
      DSH_TELEMETRY_MODE: 'DISABLED',
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      SMOKE_ROOT: smokeRoot,
      REAL_PROFILE_DIR: realProfileDir,
      SMOKE_WS_DIR: wsDir,
    };
    fs.mkdirSync(childBaseEnv.DSH_HOME, { recursive: true });
    fs.mkdirSync(childBaseEnv.DSH_AGENTS_HOME, { recursive: true });
    for (const childMode of ['verify-p1', 'verify-p2']) {
      const r = spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', path.resolve('scripts', 'verify-real-profile.mjs'), '--child', childMode],
        { cwd: wsDir, env: childBaseEnv, encoding: 'utf8', timeout: 600_000 },
      );
      if (r.status !== 0) {
        throw new Error(`${childMode} failed (status=${r.status}):\nstderr tail:\n${String(r.stderr).slice(-2500)}\nstdout tail:\n${String(r.stdout).slice(-1500)}`);
      }
      const cr = JSON.parse(fs.readFileSync(path.join(smokeRoot, `result-${childMode}.json`), 'utf8'));
      assert.equal(cr.ok, true);
      summary[childMode] = cr;
      step(`${childMode} passed on real profile`, {
        unpromptedRecall: cr.unpromptedRecall ?? null,
        modelCalledDreamoraSource: cr.modelCalledDreamoraSource ?? null,
        turns: cr.turns.map((t) => t.name),
      });
    }

    // 5. Official uninstall from real profile.
    const rmRes = await runPluginCommand(pmContext, ['remove', '@dreamora/dsh-plugin'], makePmOptions());
    assert.equal(rmRes.exitCode, 0, `official remove failed (exit ${rmRes.exitCode}):\n${rmRes.output}`);
    const pkgAfterRemove = JSON.parse(fs.readFileSync(path.join(realProfileDir, 'package.json'), 'utf8'));
    assert.equal(pkgAfterRemove.dependencies?.['@dreamora/dsh-plugin'], undefined);
    assert.ok(!(pkgAfterRemove.dsh?.profile?.bundles ?? []).includes('@dreamora/dsh-plugin'));
    step('official runPluginCommand remove OK');
  } finally {
    // Best-effort complete physical cleanup of the test profile and all temp files.
    try {
      if (fs.existsSync(realProfileDir)) fs.rmSync(realProfileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (e) {
      summary.cleanupError = String(e?.message ?? e);
    }
    try {
      if (fs.existsSync(smokeRoot)) fs.rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch {}

    const afterDsh = snapshotTreeMetadata(REAL_DSH_HOME);
    const afterAgents = snapshotTreeMetadata(REAL_AGENTS_HOME);
    const dshDiffResult = diffSnapshots(beforeDsh, afterDsh);
    const agentsDiffResult = diffSnapshots(beforeAgents, afterAgents);
    const dshDiffs = dshDiffResult.diffs;
    const agentsDiffs = agentsDiffResult.diffs;
    const afterHashes = sensitiveFileHashes();
    const hashMismatches = Object.keys(beforeHashes).filter((k) => beforeHashes[k] !== afterHashes[k]);
    summary.dirMtimeTouched = { dsh: dshDiffResult.dirMtimeTouched, agents: agentsDiffResult.dirMtimeTouched };
    summary.profileDirStillExists = fs.existsSync(realProfileDir);
    summary.dshDiffs = dshDiffs;
    summary.agentsDiffs = agentsDiffs;
    summary.hashMismatches = hashMismatches;
    summary.cleanAfterwards = !summary.cleanupError && !summary.profileDirStillExists && dshDiffs.length === 0 && agentsDiffs.length === 0 && hashMismatches.length === 0;
    summary.ok = summary.steps.some((s) => s.name === 'official runPluginCommand remove OK') && summary['verify-p1']?.ok === true && summary['verify-p2']?.ok === true && summary.cleanAfterwards;
    fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');
    console.log(`[real-prof] report written to ${reportPath}`);
    console.log(
      JSON.stringify(
        {
          ok: summary.ok,
          modelUsed: summary.modelUsed,
          unpromptedRecallP2: summary['verify-p2']?.unpromptedRecall ?? null,
          modelCalledDreamoraSourceP1: summary['verify-p1']?.modelCalledDreamoraSource ?? null,
          cleanAfterwards: summary.cleanAfterwards,
          profileDirStillExists: summary.profileDirStillExists,
          dshDiffsCount: dshDiffs.length,
          agentsDiffsCount: agentsDiffs.length,
          hashMismatchesCount: hashMismatches.length,
          cleanupError: summary.cleanupError ?? null,
          error: summary.steps.find((s) => s.name.startsWith('FAILED')) ?? null,
        },
        null,
        2,
      ),
    );
  }
  if (!summary.ok) process.exit(1);
}

const argv = process.argv.slice(2);
if (argv[0] === '--child') {
  runChild(argv[1]).catch((e) => {
    console.error(`[real-prof child fatal] ${e?.stack ?? e}`);
    process.exit(1);
  });
} else {
  runParent().catch((e) => {
    console.error(`[real-prof parent fatal] ${e?.stack ?? e}`);
    process.exit(1);
  });
}
