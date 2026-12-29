#!/usr/bin/env node
/**
 * Real DeepSeek model-loop smoke test for @dreamora/dsh-plugin in an isolated DSH 0.4.0-rc.1 profile.
 *
 * Safety contract:
 * - Opt-in only: real model calls run ONLY when DEEPSEEK_API_KEY is set in the parent environment.
 *   `--dry-run` verifies composition root, tool activation, direct tool calls and the network guard
 *   predicate without making ANY outbound connection or model call.
 * - Never writes to real ~/.dsh or ~/.agents: uses fresh temp DSH_HOME / DSH_AGENTS_HOME and asserts
 *   byte-identical file metadata (path/type/size/mtimeMs) before and after (checked in `finally`).
 * - Child network guard at `net.Socket.prototype.connect`: allows ONLY `api.deepseek.com` on port 443
 *   (or its pre-resolved A/AAAA addresses) plus local named pipes; every other TCP connect attempt is
 *   recorded and blocked.
 * - Disables session-title-llm, all auxiliary-model-* slots, session-log-deepseek,
 *   plugin-package-inventory-deepseek, OTel exporter, HMR, web/subagent/plugin-manager tools.
 * - Workspace scope requires real workspaceRegistry (inserted via overlay on top of dsh-base).
 * - Drives real model turns via official sequence: agent.followup(createUserMessage(...)) ->
 *   agent.whenIdle() loop (mirrors @deepseek-ai/dsh-headless runner).
 *
 * Usage:
 *   node scripts/smoke-dsh-llm.mjs --dry-run
 *   DEEPSEEK_API_KEY=sk-... node scripts/smoke-dsh-llm.mjs
 *   node scripts/smoke-dsh-llm.mjs --account   # DeepSeek account browser sign-in (grant stored only in temp DSH_HOME)
 * Optional env:
 *   DSH_INSTALL_ANCHOR=<abs path to @deepseek-ai/dsh/package.json>
 *   SMOKE_KEEP_TEMP=1   keep temp smokeRoot even on success
 *   SMOKE_LLM_REPORT=<abs file path>  write final JSON report to this file
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fsSync from 'node:fs';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin');
const DREAMORA_TOOLS = [
  'dreamora_search',
  'dreamora_save',
  'dreamora_correct',
  'dreamora_forget',
  'dreamora_source',
];
const EXPECTED_CODE = '蓝鲸417';
const TURN_TIMEOUT_MS = 180_000;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function snapshotTreeMetadata(rootDir) {
  const out = {};
  if (!existsSync(rootDir)) return { __absent__: true };
  function walk(absDir, relDir) {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const ent of entries) {
      const abs = path.join(absDir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        out[rel] = ['link', readlinkSync(abs)];
      } else if (st.isDirectory()) {
        out[rel] = ['dir', st.mtimeMs];
        walk(abs, rel);
      } else {
        out[rel] = ['file', st.size, st.mtimeMs];
      }
    }
  }
  walk(rootDir, '');
  return out;
}

function diffMetadataMaps(before, after) {
  const diffs = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
      diffs.push({ path: k, before: before[k] ?? null, after: after[k] ?? null });
    }
  }
  return diffs;
}

function defaultInstallAnchor() {
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(roaming, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
}

/** Extract { port, host, isPipe } from net.Socket.prototype.connect arguments. */
function normalizeConnectArgs(args) {
  if (typeof args[0] === 'string') {
    // Either named pipe path or port-as-string
    if (/^\d+$/.test(args[0])) {
      const port = Number(args[0]);
      const host = typeof args[1] === 'string' ? args[1] : '127.0.0.1';
      return { port, host, isPipe: false };
    }
    return { port: -1, host: '', isPipe: true };
  }
  if (Array.isArray(args[0])) {
    const [port, host] = args[0];
    return { port: Number(port), host: String(host ?? '127.0.0.1'), isPipe: false };
  }
  if (args[0] && typeof args[0] === 'object') {
    const opts = args[0];
    if (opts.path) return { port: -1, host: '', isPipe: true };
    return {
      port: Number(opts.port ?? -1),
      host: String(opts.host ?? 'localhost'),
      isPipe: false,
    };
  }
  return { port: Number(args[0] ?? -1), host: typeof args[1] === 'string' ? args[1] : '', isPipe: false };
}

function makeTurnCollector(ctx, agent) {
  const toolCalls = [];
  const toolResults = new Map();
  const texts = [];
  const errors = [];
  const turnReasons = [];
  const usageTotals = {};
  let started = false;
  let firstSeq = Number(agent.session.seq);

  const stopEvent = ctx.on(
    'session/event',
    (session, event) => {
      if (String(session.id) !== String(agent.session.id)) return;
      if (Number(event.seq) < firstSeq) return;
      try {
        if (event.type === 'turn/start') started = true;
        if (event.type === 'assistant/message') {
          for (const block of event.data?.message?.content ?? []) {
            if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
          }
          const u = event.data?.usage;
          if (u && typeof u === 'object') {
            for (const [k, v] of Object.entries(u)) {
              if (typeof v === 'number' && Number.isFinite(v)) {
                usageTotals[k] = (usageTotals[k] ?? 0) + v;
              }
            }
          }
        }
        if (event.type === 'tool/call') {
          toolCalls.push({
            callId: String(event.data?.callId ?? ''),
            name: String(event.data?.name ?? ''),
            arguments: String(event.data?.arguments ?? ''),
          });
        }
        if (event.type === 'tool/result') {
          const msg = event.data?.message;
          toolResults.set(String(msg?.toolCallId ?? ''), {
            isError: msg?.isError === true,
            content: JSON.stringify(msg?.content ?? []).slice(0, 600),
          });
        }
        if (event.type === 'turn/end') {
          turnReasons.push(event.data?.reason ?? null);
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

  return {
    resetSeq() {
      firstSeq = Number(agent.session.seq);
      toolCalls.length = 0;
      toolResults.clear();
      texts.length = 0;
      errors.length = 0;
      turnReasons.length = 0;
      started = false;
    },
    get firstSeq() {
      return firstSeq;
    },
    get started() {
      return started;
    },
    result() {
      const calls = toolCalls.map((c) => {
        const res = toolResults.get(c.callId);
        return {
          ...c,
          isError: res ? res.isError : null,
          resultPreview: res ? res.content : null,
        };
      });
      return {
        started,
        text: texts.join(''),
        toolCalls: calls,
        errors: [...errors],
        turnReasons: [...turnReasons],
        usage: { ...usageTotals },
      };
    },
    dispose() {
      stopEvent();
      stopErr();
    },
  };
}

async function runOneTurn(ctx, agent, text) {
  const collector = makeTurnCollector(ctx, agent);
  try {
    await agent.whenIdle();
    collector.resetSeq();
    const createUserMessage = globalThis.__smokeCreateUserMessage;
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }),
    );
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    const subagents = ctx.get('subagents');
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        try {
          agent.cancel(new Error('LLM smoke turn timeout'));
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
      if (
        !(await subagents?.waitForTreeWork(agent)) &&
        agent.status === 'idle' &&
        agent.session.seq === idleSeq
      ) {
        break;
      }
    }
    const out = collector.result();
    if (out.errors.length > 0) {
      throw new Error(`Agent reported errors during turn: ${JSON.stringify(out.errors)}`);
    }
    return out;
  } finally {
    collector.dispose();
  }
}

function toolCallsNamed(turn, name) {
  return turn.toolCalls.filter((c) => c.name === name);
}

function okToolCalls(turn, name) {
  return toolCallsNamed(turn, name).filter((c) => c.isError === false);
}

function mergeUsage(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    if (typeof v === 'number') out[k] = (out[k] ?? 0) + v;
  }
  return out;
}

async function getFreeLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function runChild(mode) {
  const isDryRun = mode === 'dry-run';
  const isLogin = mode === 'login';
  const accountMode = isLogin || process.env.SMOKE_AUTH_MODE === 'account';
  const installAnchor = process.env.DSH_INSTALL_ANCHOR || defaultInstallAnchor();
  const smokeRoot = process.env.SMOKE_ROOT;
  const pluginDir = process.env.SMOKE_PLUGIN_DIR || PLUGIN_DIR;
  const dshHome = process.env.DSH_HOME;
  const agentsHome = process.env.DSH_AGENTS_HOME;
  const wsDir = process.env.SMOKE_WS_DIR;
  const dbFile = path.join(smokeRoot, 'db', 'dreamora.sqlite');

  assert.ok(smokeRoot && dshHome && agentsHome && wsDir, 'child env SMOKE_ROOT/DSH_HOME/DSH_AGENTS_HOME/SMOKE_WS_DIR required');
  assert.ok(path.resolve(dshHome).startsWith(path.resolve(smokeRoot)), 'DSH_HOME must be inside smokeRoot');
  assert.ok(path.resolve(agentsHome).startsWith(path.resolve(smokeRoot)), 'DSH_AGENTS_HOME must be inside smokeRoot');
  if (!accountMode) assert.ok(process.env.DEEPSEEK_API_KEY, 'child requires DEEPSEEK_API_KEY');

  const result = {
    mode,
    ok: false,
    records: [],
    turns: [],
    blockedAttempts: [],
    allowedDeepseekConnects: 0,
    dryRun: isDryRun,
  };
  const record = (msg, data) => {
    const row = data === undefined ? { msg } : { msg, data };
    result.records.push(row);
    console.error(`[llm-smoke:${mode}] ${msg}${data !== undefined ? ' ' + JSON.stringify(data) : ''}`);
  };

  // 1. Pre-resolve official DeepSeek IPs BEFORE patching TCP, then block everything else.
  const allowedHosts = new Set(['api.deepseek.com', 'api.deepseek.com.']);
  if (!isDryRun) {
    const domains = accountMode
      ? ['api.deepseek.com', 'platform.deepseek.com', 'chat.deepseek.com', 'www.deepseek.com']
      : ['api.deepseek.com'];
    for (const d of domains) {
      for (const fn of ['resolve4', 'resolve6']) {
        try {
          const ips = await dns.promises[fn](d);
          for (const ip of ips) allowedHosts.add(ip);
        } catch {}
      }
    }
  }
  assert.ok(allowedHosts.has('api.deepseek.com'));

  const origSocketConnect = net.Socket.prototype.connect;
  const isAllowedTcp = ({ port, host, isPipe }) => {
    if (isPipe) return true;
    const cleanHost = String(host).toLowerCase().replace(/^\[|\]$/g, '');
    if (cleanHost === '127.0.0.1' || cleanHost === 'localhost' || cleanHost === '::1') return true;
    if (port !== 443) return false;
    if (accountMode && (cleanHost === 'deepseek.com' || cleanHost.endsWith('.deepseek.com'))) return true;
    return cleanHost === 'api.deepseek.com' || cleanHost.endsWith('.api.deepseek.com') || allowedHosts.has(cleanHost);
  };

  // Pure guard predicate assertions (no sockets opened):
  assert.equal(isAllowedTcp({ port: 443, host: 'api.deepseek.com', isPipe: false }), true);
  assert.equal(isAllowedTcp({ port: 443, host: 'example.com', isPipe: false }), false);
  assert.equal(isAllowedTcp({ port: 80, host: 'api.deepseek.com', isPipe: false }), false);
  assert.equal(isAllowedTcp({ port: 443, host: '140.82.114.4', isPipe: false }), false);

  net.Socket.prototype.connect = function (...args) {
    const norm = normalizeConnectArgs(args);
    if (isAllowedTcp(norm)) {
      if (!norm.isPipe) result.allowedDeepseekConnects += 1;
      return origSocketConnect.apply(this, args);
    }
    result.blockedAttempts.push({ port: norm.port, host: norm.host });
    throw new Error(`LLM_SMOKE_NETWORK_BLOCKED: attempted TCP to ${norm.host}:${norm.port}`);
  };

  const watchdog = setTimeout(() => {
    console.error(`[llm-smoke:${mode}] watchdog timeout, exiting 1`);
    process.exit(1);
  }, isLogin ? 900_000 : isDryRun ? 120_000 : 600_000);

  let ctx;
  const liveAgents = [];
  try {
    const rootRequire = createRequire(installAnchor);
    const importOfficial = (pkg) => import(pathToFileURL(rootRequire.resolve(pkg)).href);
    const bootMod = await importOfficial('@deepseek-ai/dsh-app-boot');
    const {
      boot,
      initProfile,
      loadProfile,
      createRuntimeResolution,
      readProfilePatches,
      auditStartupEntries,
      loadLayeredEnv,
      PluginPackages,
      getDshRuntimeVersion,
    } = bootMod;

    const appBootRequire = createRequire(rootRequire.resolve('@deepseek-ai/dsh-app-boot'));
    const importPeerOfAppBoot = (pkg) =>
      import(pathToFileURL(appBootRequire.resolve(pkg)).href);
    const llmNs = await importPeerOfAppBoot('@deepseek-ai/dsh-llm');
    const createUserMessage = llmNs.createUserMessage ?? llmNs.default?.createUserMessage;
    globalThis.__smokeCreateUserMessage = createUserMessage;
    const { provideCmdline } = await importOfficial('@deepseek-ai/dsh-cmdline');
    const { DSH_LAUNCH_ENVIRONMENT_KEY } = await importOfficial('@deepseek-ai/dsh-launch-environment');

    assert.match(getDshRuntimeVersion(), /^0\.4\.0(?:-|$)/u);
    const warnings = [];

    const profileName = isDryRun ? 'dreamora-llm-dry' : accountMode ? 'dreamora-llm-acct' : 'dreamora-llm-live';
    const profileDir = path.join(dshHome, 'profiles', profileName);
    if (!existsSync(path.join(profileDir, 'package.json'))) {
      initProfile(profileDir, ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']);
    }
    const scopeDir = path.join(profileDir, 'node_modules', '@dreamora');
    mkdirSync(scopeDir, { recursive: true });
    const linkPath = path.join(scopeDir, 'dsh-plugin');
    if (!existsSync(linkPath)) symlinkSync(pluginDir, linkPath, 'junction');

    writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify(
        [{ id: 'dreamora', config: { databasePath: dbFile, enableProjectScope: true } }],
        null,
        2,
      ),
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
    if (isLogin) {
      overlayRows.push({
        insert: [
          {
            id: 'webserver',
            name: '@deepseek-ai/dsh-host-webserver',
            config: { host: '127.0.0.1', port: 0 },
          },
        ],
      });
    }
    const overlayPath = path.join(smokeRoot, `overlay-${mode}.yml`);
    writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');

    const profile = loadProfile('dsh', profileName, installAnchor, dshHome, { userLayer: true });
    assert.deepEqual(profile.skippedBundles, []);
    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: profileName,
      runtimeVersion: getDshRuntimeVersion(),
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor,
      startedBundles: profile.layers.map((l) => l.packageName),
      cwd: wsDir,
      home: dshHome,
      overlayPaths: [overlayPath],
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      telemetryModeEnv: process.env.DSH_TELEMETRY_MODE,
    };
    const patches = readProfilePatches('dsh', profileContext, profile, (m) => warnings.push(String(m)));
    const envSnapshot = loadLayeredEnv('dsh', process.cwd(), (m) => warnings.push(String(m)));
    ctx = await boot(
      'dsh',
      rootConfigPath,
      patches,
      async (hostCtx) => {
        hostCtx.provide('profileContext', profileContext);
        hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, envSnapshot);
        await hostCtx.plugin(PluginPackages, { resolution });
        provideCmdline(hostCtx, {
          args: ['--profile', profileName],
          exit: () => {},
          ready: { onReady: () => () => {} },
        });
      },
    );
    await ctx.get('loader')?.await();
    await auditStartupEntries(ctx, 'dsh');

    const toolsSvc = ctx.get('tools');
    for (let i = 0; i < 50; i++) {
      const names = toolsSvc.getAll().map((t) => t.name);
      if (DREAMORA_TOOLS.every((n) => names.includes(n))) break;
      await sleep(100);
    }
    const rootToolNames = toolsSvc.getAll().map((t) => t.name);
    for (const n of DREAMORA_TOOLS) assert.ok(rootToolNames.includes(n), `missing tool ${n}`);
    record('boot ok; 5 dreamora_* tools ACTIVE; workspaceRegistry present', {
      totalTools: rootToolNames.length,
      hasWorkspaceRegistry: Boolean(ctx.get('workspaceRegistry')),
    });
    assert.ok(ctx.get('workspaceRegistry'), 'workspaceRegistry must be mounted');

    const agentsReg = ctx.get('agents');
    const wsRegistry = ctx.get('workspaceRegistry');
    const ToolCallId = llmNs.ToolCallId ?? llmNs.default?.ToolCallId;

    let callSeq = 0;
    async function directTool(agent, name, args) {
      callSeq += 1;
      const batch = await toolsSvc.execute({
        calls: [
          {
            type: 'tool-call',
            id: ToolCallId(`llm-direct-${callSeq}`),
            name,
            arguments: JSON.stringify(args),
          },
        ],
        signal: new AbortController().signal,
        agent,
      });
      return batch.results[0].result;
    }

    async function applyModelSelection(agent) {
      if (isDryRun || isLogin) return;
      const sel = accountMode
        ? JSON.parse(process.env.SMOKE_ACCOUNT_MODEL_JSON)
        : { provider: 'deepseek-official', model: 'deepseek-flash' };
      await agent.model.select({ provider: sel.provider, model: sel.model });
    }

    if (isLogin) {
      const accountSvc = ctx.get('deepseekAccount');
      assert.ok(accountSvc, 'deepseekAccount service must be mounted in dsh-base');
      const credSvc = ctx.get('credentials');
      assert.ok(credSvc, 'credentials service must be mounted');
      assert.ok(ctx.get('authorization'), 'authorization service must be mounted');

      const webServer = ctx.get('webServer');
      assert.ok(webServer, 'webServer service must be mounted via overlay for OAuth loopback callback');
      for (let i = 0; i < 100 && webServer.port === undefined; i++) {
        await sleep(100);
      }
      assert.ok(webServer.port > 0, `webServer did not bind a port: ${String(webServer.port)}`);
      const port = webServer.port;
      const callbackOrigin = `http://127.0.0.1:${port}/`;
      await accountSvc.startSignIn(
        {
          locale: 'zh-CN',
          version: getDshRuntimeVersion(),
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
        },
        callbackOrigin,
        'web',
      );
      record('startSignIn initiated on isolated DSH_HOME; waiting for browser authorization', { callbackOrigin });

      let authorizeUrl = null;
      const deadline = Date.now() + 840_000;
      const startLoopAt = Date.now();
      let finalState = null;
      while (Date.now() < deadline) {
        const st = await accountSvc.getState();
        const att = st?.attempt;
        if (!authorizeUrl && att?.authorizeUrl) {
          authorizeUrl = att.authorizeUrl;
          // Single machine-readable line consumed by the parent process.
          console.log(`AUTHORIZE_URL=${authorizeUrl}`);
        }
        if (st?.status === 'credential-stored' && (!att || ['succeeded', null].includes(att.phase ?? null) || att.phase === 'succeeded')) {
          finalState = st;
          break;
        }
        if (att && ['failed', 'expired', 'cancelled'].includes(att.phase)) {
          throw new Error(`sign-in failed: phase=${att.phase} errorCode=${att.errorCode ?? 'none'} state=${JSON.stringify(st)}`);
        }
        if (!att && st?.status !== 'credential-stored' && Date.now() - startLoopAt > 30_000) {
          throw new Error(`sign-in stalled without attempt for 30s: ${JSON.stringify(st)}`);
        }
        await sleep(1000);
      }
      if (!finalState) {
        finalState = await accountSvc.getState();
        if (finalState.status !== 'credential-stored') throw new Error(`sign-in not completed: status=${finalState.status}`);
      }
      // Verify the grant landed ONLY in the isolated temp DSH_HOME.
      const credDoc = readFileSync(path.join(dshHome, '.credentials.yaml'), 'utf8');
      assert.ok(credDoc.includes('deepseek-account-platform/default'), 'isolated .credentials.yaml must contain account grant key');
      assert.ok(
        !realpathSync(path.join(dshHome, '.credentials.yaml')).startsWith(realpathSync(path.join(os.homedir(), '.dsh'))),
        'isolated credentials path must not be under real ~/.dsh',
      );
      const credCheck = await accountSvc.resolveRequestCredential('https://api.deepseek.com/anthropic');
      assert.ok(credCheck && credCheck.credentialHeaders && credCheck.credentialHeaders['x-dsh-auth-token'], 'account token resolvable');
      record('account sign-in succeeded and token verified in isolated DSH_HOME');

      // Discover model catalog on the account route using the account credential.
      const llmSvc = ctx.get('llm');
      const models = await llmSvc.listModels('deepseek-account');
      const ids = models.map((m) => String(m.id));
      assert.ok(ids.length > 0, `no models listed for deepseek-account provider: ${JSON.stringify(models).slice(0, 300)}`);
      const model = ids.includes('deepseek-flash') ? 'deepseek-flash' : ids[0];
      writeFileSync(
        path.join(smokeRoot, 'account-model.json'),
        JSON.stringify({ provider: 'deepseek-account', model, availableIds: ids }, null, 2),
        'utf8',
      );
      record('account model catalog fetched', { selected: model, ids });
      result.selectedModel = { provider: 'deepseek-account', model, ids };
      result.ok = true;
    } else if (isDryRun) {
      mkdirSync(path.join(smokeRoot, 'dry-ws'), { recursive: true });
      const dryWsDir = realpathSync(path.join(smokeRoot, 'dry-ws'));
      const ws = await wsRegistry.create(dryWsDir, 'Dry WS');
      const h = await agentsReg.create({ meta: { cwd: dryWsDir } });
      liveAgents.push(h);
      await ws.attachSession(String(h.agent.session.id));
      const saveRes = await directTool(h.agent, 'dreamora_save', {
        body: 'dry-run 直连保存：测试代号蓝鲸417',
        tags: ['dry-run'],
      });
      assert.equal(saveRes.isError, false, JSON.stringify(saveRes));
      const searchRes = await directTool(h.agent, 'dreamora_search', { query: '蓝鲸417' });
      assert.equal(searchRes.isError, false);
      assert.ok(searchRes.value.memories.some((m) => m.body.includes('蓝鲸417')));
      // Prove guard actually blocks a non-DeepSeek TCP connect if attempted (expect throw).
      let blockedThrown = false;
      try {
        await new Promise((resolve, reject) => {
          const s = new net.Socket();
          s.once('error', reject);
          s.connect(443, 'example.com', resolve);
        });
      } catch (err) {
        blockedThrown = String(err?.message ?? err).includes('LLM_SMOKE_NETWORK_BLOCKED');
      }
      assert.ok(blockedThrown, 'network guard must actively block non-DeepSeek TCP');
      assert.equal(result.blockedAttempts.length, 1);
      result.blockedAttempts.length = 0; // intentional self-test, clear from real attempts
      result.proactive = null;
      result.ok = true;
      record('dry-run passed: direct save/search works, guard blocks non-DeepSeek TCP, zero real network');
    } else if (mode === 'phase1') {
      const ws1 = await wsRegistry.create(wsDir, 'Dreamora LLM Smoke WS');
      const hA = await agentsReg.create({ meta: { cwd: wsDir } });
      liveAgents.push(hA);
      await ws1.attachSession(String(hA.agent.session.id));
      await hA.agent.whenIdle();
      await applyModelSelection(hA.agent);

      // Clean DB baseline check via direct tool call.
      const beforeSave = await directTool(hA.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.equal(beforeSave.isError, false);
      assert.equal(beforeSave.value.memories.length, 0, 'DB must start empty for this workspace');
      record('workspace created; pre-save workspace search is empty (no prefix rule capture possible)');

      // Turn 1: ask model to remember using memory tools (NO 记住：/记一下： prefix).
      const turn1 = await runOneTurn(
        ctx,
        hA.agent,
        `我常用的测试代号是「${EXPECTED_CODE}」，请用 dreamora_save 把它保存在当前工作区作用域（scope 参数设为 "workspace"），方便我下次在这个工作区问你。`,
      );
      result.turns.push({ name: 'turn1-save', ...turn1 });
      const saveOk = okToolCalls(turn1, 'dreamora_save');
      assert.ok(saveOk.length >= 1, `model did not call dreamora_save successfully: ${JSON.stringify(turn1.toolCalls)}`);
      assert.equal(
        turn1.toolCalls.some((c) => c.name === 'dreamora_save' && c.isError === false),
        true,
      );
      const afterSave = await directTool(hA.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.equal(afterSave.isError, false);
      const found = afterSave.value.memories.find((m) => m.body.includes(EXPECTED_CODE) || m.body.includes('蓝鲸'));
      assert.ok(found, `saved memory not found in workspace scope via direct search: ${JSON.stringify(afterSave.value)}`);
      assert.ok(found.sources.length >= 1, `dreamora_save should auto-attach user message source locator: ${JSON.stringify(found)}`);
      record('turn 1 model save verified: dreamora_save succeeded, memory in workspace scope, source locator attached', {
        memoryId: found.memoryId,
        body: found.body,
        sources: found.sources,
      });

      // Turn 2: brand-new session in same workspace, ask recall + source original text.
      const hB = await agentsReg.create({ meta: { cwd: wsDir } });
      liveAgents.push(hB);
      await ws1.attachSession(String(hB.agent.session.id));
      await hB.agent.whenIdle();
      await applyModelSelection(hB.agent);
      const turn2 = await runOneTurn(
        ctx,
        hB.agent,
        `我常用的测试代号是什么？另外请用 dreamora_source 查一下这条记忆的来源原文，告诉我来源里写的原话是什么。`,
      );
      result.turns.push({ name: 'turn2-recall-and-source', ...turn2 });
      assert.ok(okToolCalls(turn2, 'dreamora_search').length >= 1, 'turn2 did not call dreamora_search');
      assert.ok(turn2.text.includes('蓝鲸') && turn2.text.includes('417'), `turn2 answer missing code: ${turn2.text}`);
      const sourceCalls = okToolCalls(turn2, 'dreamora_source');
      // Independent host verification of dreamora_source using memory source locator:
      const msgSrc = found.sources.find((s) => s.kind === 'message') ?? found.sources[0];
      const directSrc = await directTool(hB.agent, 'dreamora_source', {
        memoryId: found.memoryId,
        sourceId: msgSrc.id,
      });
      assert.equal(directSrc.isError, false, JSON.stringify(directSrc));
      assert.equal(directSrc.value.ok, true, JSON.stringify(directSrc.value));
      record('turn 2 cross-session recall verified; source tool behavior recorded', {
        modelCalledDreamoraSource: sourceCalls.length > 0,
        directSourceReadOk: true,
      });

      writeFileSync(
        path.join(smokeRoot, 'llm-handoff.json'),
        JSON.stringify(
          {
            wsId: String(ws1.id),
            memoryId: found.memoryId,
            wsDir,
          },
          null,
          2,
        ),
        'utf8',
      );
      result.usagePhase1 = result.turns.reduce((acc, t) => mergeUsage(acc, t.usage), {});
      result.ok = true;
    } else if (mode === 'phase2') {
      const handoff = JSON.parse(readFileSync(path.join(smokeRoot, 'llm-handoff.json'), 'utf8'));
      const ws1 = await wsRegistry.get(handoff.wsId);
      assert.ok(ws1, 'workspace persisted into phase 2 process');
      const hC = await agentsReg.create({ meta: { cwd: wsDir } });
      liveAgents.push(hC);
      await ws1.attachSession(String(hC.agent.session.id));
      await hC.agent.whenIdle();
      await applyModelSelection(hC.agent);

      // Pre-check DB persistence across process boundary.
      const persisted = await directTool(hC.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.ok(persisted.value.memories.some((m) => m.memoryId === handoff.memoryId), 'memory persisted across processes');
      record('cross-process DB persistence verified via direct search');

      // Turn 3a: unprompted recall in a brand-new session (no tool hint in prompt!).
      const turn3a = await runOneTurn(ctx, hC.agent, '我常用的测试代号是什么？');
      result.turns.push({ name: 'turn3a-unprompted-recall', ...turn3a });
      const unpromptedSearch = okToolCalls(turn3a, 'dreamora_search').length >= 1;
      const unpromptedCorrect =
        unpromptedSearch && turn3a.text.includes('蓝鲸') && turn3a.text.includes('417');
      result.unpromptedRecall = { searchCalled: unpromptedSearch, answerCorrect: unpromptedCorrect };
      record('turn 3a unprompted recall result (reported as metric, not hidden)', result.unpromptedRecall);

      if (!unpromptedCorrect) {
        const hC2 = await agentsReg.create({ meta: { cwd: wsDir } });
        liveAgents.push(hC2);
        await ws1.attachSession(String(hC2.agent.session.id));
        await hC2.agent.whenIdle();
        await applyModelSelection(hC2.agent);
        const turn3b = await runOneTurn(
          ctx,
          hC2.agent,
          '请先调用 dreamora_search 查一下记忆，再告诉我：我常用的测试代号是什么？',
        );
        result.turns.push({ name: 'turn3b-nudged-recall', ...turn3b });
        assert.ok(okToolCalls(turn3b, 'dreamora_search').length >= 1, 'turn3b nudged search still not called');
        assert.ok(turn3b.text.includes('蓝鲸') && turn3b.text.includes('417'), `turn3b answer wrong: ${turn3b.text}`);
      }

      // Turn 4: model forget flow.
      const turn4 = await runOneTurn(
        ctx,
        hC.agent,
        `测试结束了，请忘掉我常用的测试代号「${EXPECTED_CODE}」。请先用 dreamora_search（scope="workspace"）查到这条记忆的 memoryId 和 revision，再调用 dreamora_forget（同样 scope="workspace"）把它删除。`,
      );
      result.turns.push({ name: 'turn4-forget', ...turn4 });
      assert.ok(okToolCalls(turn4, 'dreamora_forget').length >= 1, `dreamora_forget not called cleanly: ${JSON.stringify(turn4.toolCalls)}`);
      const afterForget = await directTool(hC.agent, 'dreamora_search', { query: EXPECTED_CODE });
      assert.ok(
        !afterForget.value.memories.some((m) => m.memoryId === handoff.memoryId),
        'forgotten memory must not appear in search',
      );
      record('turn 4 model forget verified: dreamora_forget succeeded, memory gone from search');
      result.usagePhase2 = result.turns.reduce((acc, t) => mergeUsage(acc, t.usage), {});
      result.ok = true;
    }
  } finally {
    for (const h of liveAgents) {
      try {
        await h.dispose();
      } catch {}
    }
    if (ctx) {
      try {
        await Promise.race([
          (async () => {
            const rootFiber = ctx.fiber ?? ctx.root.fiber;
            await rootFiber.dispose();
          })(),
          sleep(15_000),
        ]);
      } catch {}
      ctx = null;
    }
    clearTimeout(watchdog);
  }

  assert.equal(result.blockedAttempts.length, 0, `unexpected non-DeepSeek TCP attempts: ${JSON.stringify(result.blockedAttempts)}`);
  if (!isDryRun) assert.ok(result.allowedDeepseekConnects > 0, 'expected real DeepSeek API TCP connections in live mode');
  writeFileSync(path.join(smokeRoot, `result-${mode}.json`), JSON.stringify(result, null, 2), 'utf8');
  process.exit(0);
}

function spawnLoginChild(childEnv, cwdDir, timeoutMs) {
  return new Promise((resolve) => {
    const { openSync, writeSync, closeSync } = fsSync;
    const logFd = openSync(path.join(childEnv.SMOKE_ROOT, 'login-child.log'), 'w');
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', SCRIPT_PATH, '--child', 'login'],
      {
        cwd: cwdDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdoutBuf = '';
    let opened = false;
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      writeSync(logFd, chunk);
      const s = chunk.toString('utf8');
      stdoutBuf += s;
      for (const line of stdoutBuf.split(/\r?\n/)) {
        if (line.startsWith('AUTHORIZE_URL=') && !opened) {
          opened = true;
          const url = line.slice('AUTHORIZE_URL='.length).trim();
          writeFileSync(path.join(childEnv.SMOKE_ROOT, 'authorize-url.txt'), url, 'utf8');
          try {
            const ex = process.platform === 'win32' && existsSync('C:\\Windows\\explorer.exe') ? 'C:\\Windows\\explorer.exe' : 'explorer.exe';
            const opener = spawn(ex, [url], { detached: true, stdio: 'ignore' });
            opener.on('error', () => {});
            opener.unref();
          } catch {}
        }
      }
      if (stdoutBuf.length > 65536) stdoutBuf = stdoutBuf.slice(-32768);
    });
    child.stderr.on('data', (chunk) => {
      writeSync(logFd, chunk);
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      try { closeSync(logFd); } catch {}
      resolve({ status, signal });
    });
    child.on('error', (err) => {
      try { writeSync(logFd, Buffer.from(`\nspawn error: ${err.message}\n`)); closeSync(logFd); } catch {}
    });
  });
}

async function runParent() {
  const dryRun = process.argv.includes('--dry-run');
  const accountMode = process.argv.includes('--account');
  if (!dryRun && !accountMode && !(process.env.DEEPSEEK_API_KEY || '').trim()) {
    console.error(
      'Refusing to run live model smoke without DEEPSEEK_API_KEY. Set DEEPSEEK_API_KEY in env, pass --account for browser sign-in, or pass --dry-run.',
    );
    process.exit(2);
  }
  const installAnchor = process.env.DSH_INSTALL_ANCHOR || defaultInstallAnchor();
  assert.ok(existsSync(installAnchor), `DSH install anchor missing: ${installAnchor}`);
  assert.ok(existsSync(path.join(PLUGIN_DIR, 'dist', 'index.js')), 'run `pnpm run build` first');

  const realDshHome = path.join(os.homedir(), '.dsh');
  const realAgentsHome = path.join(os.homedir(), '.agents');
  const beforeDsh = snapshotTreeMetadata(realDshHome);
  const beforeAgents = snapshotTreeMetadata(realAgentsHome);

  const smokeRoot = mkdtempSync(path.join(os.tmpdir(), dryRun ? 'dreamora-dsh-llm-dry-' : 'dreamora-dsh-llm-'));
  const dshHome = path.join(smokeRoot, 'dsh-home');
  const agentsHome = path.join(smokeRoot, 'agents-home');
  const wsDir = realpathSync(mkdtempSync(path.join(smokeRoot, 'ws-')));
  mkdirSync(dshHome, { recursive: true });
  mkdirSync(agentsHome, { recursive: true });
  mkdirSync(path.join(smokeRoot, 'db'), { recursive: true });

  const baseEnv = { ...process.env };
  delete baseEnv.OPENAI_API_KEY;
  delete baseEnv.ANTHROPIC_API_KEY;
  if (dryRun) baseEnv.DEEPSEEK_API_KEY = 'sk-dry-run-offline-placeholder-never-sent';
  if (accountMode) {
    delete baseEnv.DEEPSEEK_API_KEY;
    baseEnv.SMOKE_AUTH_MODE = 'account';
  }

  const modes = dryRun ? ['dry-run'] : ['phase1', 'phase2'];
  const commonChildEnv = {
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: agentsHome,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    SMOKE_ROOT: smokeRoot,
    SMOKE_PLUGIN_DIR: PLUGIN_DIR,
    SMOKE_WS_DIR: wsDir,
    DSH_INSTALL_ANCHOR: installAnchor,
  };
  const summary = { dryRun, accountMode, smokeRoot, phases: {}, realHomeDiffs: [] };
  let failed = null;
  try {
    if (accountMode) {
      const loginRes = await spawnLoginChild(
        { ...baseEnv, ...commonChildEnv },
        wsDir,
        900_000,
      );
      summary.login = { status: loginRes.status, signal: loginRes.signal };
      const authModelPath = path.join(smokeRoot, 'account-model.json');
      if (loginRes.status !== 0 || !existsSync(authModelPath)) {
        throw new Error(`login phase failed (status=${loginRes.status}, signal=${loginRes.signal})`);
      }
      const authModel = JSON.parse(readFileSync(authModelPath, 'utf8'));
      summary.accountModel = { provider: authModel.provider, model: authModel.model, availableIds: authModel.availableIds };
      baseEnv.SMOKE_ACCOUNT_MODEL_JSON = JSON.stringify({
        provider: authModel.provider,
        model: authModel.model,
      });
    }
    for (const mode of modes) {
      const child = spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', SCRIPT_PATH, '--child', mode],
        {
          cwd: wsDir,
          encoding: 'utf8',
          timeout: dryRun ? 150_000 : 660_000,
          maxBuffer: 32 * 1024 * 1024,
          env: {
            ...baseEnv,
            ...commonChildEnv,
          },
        },
      );
      summary.phases[mode] = {
        status: child.status,
        signal: child.signal,
        stderrTail: (child.stderr ?? '').split(/\r?\n/).slice(-25).join('\n'),
        resultFile: existsSync(path.join(smokeRoot, `result-${mode}.json`))
          ? JSON.parse(readFileSync(path.join(smokeRoot, `result-${mode}.json`), 'utf8'))
          : null,
      };
      if (child.error || child.status !== 0 || !summary.phases[mode].resultFile?.ok) {
        failed = new Error(
          `mode ${mode} failed (status=${child.status}, signal=${child.signal}): ${child.error?.message ?? ''}\nstderr tail:\n${summary.phases[mode].stderrTail}`,
        );
        break;
      }
    }
  } catch (err) {
    failed = err;
  } finally {
    const afterDsh = snapshotTreeMetadata(realDshHome);
    const afterAgents = snapshotTreeMetadata(realAgentsHome);
    summary.realHomeDiffs = [
      ...diffMetadataMaps(beforeDsh, afterDsh).map((d) => ({ home: '.dsh', ...d })),
      ...diffMetadataMaps(beforeAgents, afterAgents).map((d) => ({ home: '.agents', ...d })),
    ];
  }

  summary.ok = !failed && summary.realHomeDiffs.length === 0;
  let tempDeleted = false;
  if ((summary.ok || accountMode) && process.env.SMOKE_KEEP_TEMP !== '1') {
    try {
      rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 5 });
      tempDeleted = !existsSync(smokeRoot);
    } catch {}
  }
  summary.isolatedAuthDirDeleted = tempDeleted;
  if (process.env.SMOKE_LLM_REPORT && existsSync(path.dirname(process.env.SMOKE_LLM_REPORT))) {
    writeFileSync(process.env.SMOKE_LLM_REPORT, JSON.stringify(summary, null, 2), 'utf8');
  }
  if (summary.ok) {
    const out = summary.dryRun
      ? { ok: true, dryRun: true, smokeRoot }
      : {
          ok: true,
          accountMode,
          accountModel: summary.accountModel ?? null,
          isolatedAuthDirDeleted: tempDeleted,
          unpromptedRecall: summary.phases.phase2.resultFile.unpromptedRecall,
          phase1Usage: summary.phases.phase1.resultFile.usagePhase1,
          phase2Usage: summary.phases.phase2.resultFile.usagePhase2,
          turns: Object.values(summary.phases).flatMap((p) =>
            (p.resultFile?.turns ?? []).map((t) => ({
              name: t.name,
              text: t.text,
              tools: t.toolCalls.map((c) => ({ name: c.name, isError: c.isError, arguments: c.arguments.slice(0, 200) })),
            })),
          ),
          allowedDeepseekConnects: Object.values(summary.phases).reduce(
            (acc, p) => acc + (p.resultFile?.allowedDeepseekConnects ?? 0),
            0,
          ),
        };
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  } else {
    console.error(`LLM smoke FAILED: ${failed?.stack ?? failed}`);
    console.error(`realHomeDiffs count: ${summary.realHomeDiffs.length}`);
    if (!tempDeleted) {
      console.error(`Temp root (may contain isolated auth grant): ${smokeRoot}`);
    }
    process.exit(1);
  }
}

if (process.argv[2] === '--child') {
  runChild(process.argv[3]).catch((err) => {
    console.error(`child error: ${err?.stack ?? err}`);
    process.exit(1);
  });
} else {
  runParent().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
