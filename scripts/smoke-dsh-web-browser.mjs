#!/usr/bin/env node
/**
 * Real `dsh-web-app` (0.4.0-rc.1) + headless Microsoft Edge browser end-to-end check for Dreamora Memory Center.
 *
 * Verifies, with isolated temporary DSH_HOME / DSH_AGENTS_HOME / SQLite DB and `--no-open`:
 *  1. Official full web profile (`dsh-base` + `dsh-web-app` + `@dreamora/dsh-plugin`) boots cleanly with a real
 *     `webServer` socket and the 10 `/api/dreamora-admin/*` POST routes registered on real HTTP transport.
 *  2. Unauthenticated socket requests are rejected (401/403), foreign Origin is rejected (403), and the official
 *     launch-token URL exchange grants an owner cookie that reaches all routes over real HTTP.
 *  3. `/plugins/...` client bundle is served over HTTP; headless Edge loads it without uncaught exceptions.
 *  4. With NO model/API key configured, official onboarding modals block `#root` (inert), and the user can
 *     skip model setup via official buttons to enter the Memory Center without any model configuration.
 *  5. Real browser interactions: sidebar -> main slot, scope switch, Chinese search, create, correct,
 *     revision-conflict banner, authorized source read, JSON/Markdown Blob download to disk, real `<input type=file>`
 *     import preview (exact Core fields) and confirm, and two-step delete confirmation.
 *
 * Hard safety:
 *  - Never touches real ~/.dsh, ~/.agents, or daily profiles; metadata snapshot diff asserted 0 before/after.
 *  - Never spawns a visible browser window (Edge runs `--headless=new` with a temp `--user-data-dir`).
 *  - Blocks and records non-loopback outbound connections from the host child process; Edge gets strict
 *    host-resolver rules + background networking disabled. Zero paid model calls are made or possible.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  lstatSync,
  readlinkSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function snapshotTreeMetadata(rootDir) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (!existsSync(rootDir)) return { __absent__: true };
  function walk(absDir, relDir) {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const abs = path.join(absDir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) out[rel] = ['link', readlinkSync(abs)];
      else if (st.isDirectory()) {
        out[rel] = ['dir', st.mtimeMs];
        walk(abs, rel);
      } else out[rel] = ['file', st.size, st.mtimeMs];
    }
  }
  walk(rootDir, '');
  return out;
}

function diffMetadataMaps(before, after) {
  const diffs = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    const b = JSON.stringify(before[k]);
    const a = JSON.stringify(after[k]);
    if (b !== a) diffs.push({ path: k, before: before[k] ?? null, after: after[k] ?? null });
  }
  return diffs;
}

function defaultInstallAnchor() {
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(roaming, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
}

function findEdgeExecutable() {
  const candidates = [
    process.env.EDGE_BIN,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`Headless-capable Edge executable not found among: ${candidates.join(', ')}`);
}

function backupDir() {
  return path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Doubao',
    'User Data',
    'Default',
    '.doubao',
    'agent_mode',
    'workspace',
    'dreamora-autonomous-backup',
  );
}

async function runParent() {
  const installAnchor = process.env.DSH_INSTALL_ANCHOR || defaultInstallAnchor();
  assert.ok(existsSync(installAnchor), `DSH install anchor missing: ${installAnchor}`);
  assert.ok(existsSync(path.join(PLUGIN_DIR, 'dist', 'index.js')), 'dist/index.js missing — run build first');
  assert.ok(existsSync(path.join(PLUGIN_DIR, 'dist', 'client.js')), 'dist/client.js missing — run build first');
  const edgeExe = findEdgeExecutable();

  const realDshHome = path.join(os.homedir(), '.dsh');
  const realAgentsHome = path.join(os.homedir(), '.agents');
  const e2eRoot = mkdtempSync(path.join(os.tmpdir(), 'dreamora-web-e2e-'));
  const dshHome = path.join(e2eRoot, 'dsh-home');
  const agentsHome = path.join(e2eRoot, 'agents-home');
  const cwdDir = path.join(e2eRoot, 'cwd');
  mkdirSync(dshHome, { recursive: true });
  mkdirSync(agentsHome, { recursive: true });
  mkdirSync(cwdDir, { recursive: true });
  assert.ok(dshHome.startsWith(e2eRoot) && path.resolve(dshHome) !== path.resolve(realDshHome));
  assert.ok(agentsHome.startsWith(e2eRoot) && path.resolve(agentsHome) !== path.resolve(realAgentsHome));

  const beforeDsh = snapshotTreeMetadata(realDshHome);
  const beforeAgents = snapshotTreeMetadata(realAgentsHome);

  const resultFile = path.join(e2eRoot, 'result.json');
  const screenshotFile = path.join(backupDir(), 'memory-center-e2e.png');
  mkdirSync(backupDir(), { recursive: true });

  const childEnv = { ...process.env };
  for (const k of ['DEEPSEEK_API_KEY', 'DEEPSEEK_API_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) delete childEnv[k];

  let child;
  try {
    child = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', SCRIPT_PATH, '--child'],
      {
        cwd: cwdDir,
        encoding: 'utf8',
        timeout: 260_000,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...childEnv,
          DSH_HOME: dshHome,
          DSH_AGENTS_HOME: agentsHome,
          DSH_TELEMETRY_DISABLED: '1',
          DSH_TELEMETRY_MODE: 'DISABLED',
          E2E_ROOT: e2eRoot,
          E2E_PLUGIN_DIR: PLUGIN_DIR,
          E2E_INSTALL_ANCHOR: installAnchor,
          E2E_EDGE_EXE: edgeExe,
          E2E_RESULT_FILE: resultFile,
          E2E_SCREENSHOT_FILE: screenshotFile,
        },
      },
    );
  } finally {
    // Real-home protection check happens before deleting any diagnostics.
  }

  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) {
    // Child progress lines go to stderr via writeSync(2) to survive DSH console patching.
    process.stderr.write(child.stderr.split('\n').filter((line) => line.includes('[e2e]') || !line.includes('punycode')).slice(0, 120).join('\n') + '\n');
  }

  const realHomeDiffs = [
    ...diffMetadataMaps(beforeDsh, snapshotTreeMetadata(realDshHome)),
    ...diffMetadataMaps(beforeAgents, snapshotTreeMetadata(realAgentsHome)),
  ];

  let res = null;
  if (existsSync(resultFile)) {
    try {
      res = JSON.parse(readFileSync(resultFile, 'utf8'));
    } catch (e) {
      res = { ok: false, error: `result parse failed: ${String(e)}` };
    }
  }

  // Persist full JSON report for audit (outside the repo, in C: backup folder).
  if (res) {
    const reportPath = path.join(backupDir(), 'memory-center-browser-e2e-report.json');
    writeFileSync(reportPath, JSON.stringify({ ...res, realHomeDiffs }, null, 2), 'utf8');
  }

  // Clean temp profile/DB/Edge profile root.
  try {
    rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (e) {
    process.stderr.write(`[e2e-parent] warning: temp cleanup warning: ${String(e)}\n`);
  }

  if (!res || !res.ok || child.status !== 0 || realHomeDiffs.length > 0) {
    throw new Error(
      `Browser E2E failed (child status=${child.status}, signal=${child.signal}, realHomeDiffs=${realHomeDiffs.length})\n` +
        `child error: ${res?.error ?? 'none'}\n` +
        `stack: ${res?.stack ?? 'none'}\n` +
        `failed check: ${res?.failedStep ?? 'unknown'}\n` +
        `checks passed (${(res?.checks ?? []).length}): ${JSON.stringify((res?.checks ?? []).slice(-12), null, 2)}\n` +
        `networkAttempts: ${JSON.stringify(res?.networkAttempts ?? null)}\n` +
        `browserProbe: ${JSON.stringify(res?.browserProbe ?? null)}\n` +
        `wsEvents: ${JSON.stringify(res?.wsEvents ?? null)}\n` +
        `networkFailures: ${JSON.stringify(res?.networkFailures ?? null)}\n` +
        `edgeStderr tail: ${String(res?.edgeStderrTail ?? '').slice(-600)}`,
    );
  }
  assert.equal(realHomeDiffs.length, 0, 'Real ~/.dsh or ~/.agents metadata changed during browser E2E');
  console.log(
    `[WEB-BROWSER E2E PASS] checks=${res.checks.length}, origin=${res.origin}, onboardingClicks=${JSON.stringify(res.onboardingClicks)}, ` +
      `adminHttpResponses=${res.adminHttpResponses}, downloads=${res.downloads.length}, networkAttempts=${res.networkAttempts.length}, ` +
      `exceptions=${res.exceptions.length}, realHomeDiffs=0, screenshot=${screenshotFile}`,
  );
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP ${p.method} error: ${JSON.stringify(msg.error)}`));
          else p.resolve(msg.result ?? {});
        }
        return;
      }
      if (msg.method) {
        for (const fn of this.listeners) {
          try { fn(msg.method, msg.params ?? {}, msg.sessionId); } catch { /* listener isolation */ }
        }
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
      setTimeout(() => reject(new Error('CDP websocket open timeout')), 15_000).unref();
    });
    return new CdpClient(ws);
  }

  on(fn) {
    this.listeners.push(fn);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function runChild() {
  const e2eRoot = process.env.E2E_ROOT;
  const dshHome = process.env.DSH_HOME;
  const agentsHome = process.env.DSH_AGENTS_HOME;
  const pluginDir = process.env.E2E_PLUGIN_DIR;
  const installAnchor = process.env.E2E_INSTALL_ANCHOR;
  const edgeExe = process.env.E2E_EDGE_EXE;
  const resultFile = process.env.E2E_RESULT_FILE;
  const screenshotFile = process.env.E2E_SCREENSHOT_FILE;

  const networkAttempts = [];
  const checks = [];
  const warnings = [];
  const exceptions = [];
  const externalPageRequests = [];
  const mapResponses = [];
  const adminHttpResponses = [];
  const networkFailures = [];
  const wsEvents = [];
  const apiResponses = [];
  const onboardingClicks = [];
  const result = {
    ok: false,
    checks,
    warnings,
    networkAttempts,
    exceptions,
    onboardingClicks,
    origin: '',
    downloads: [],
    adminHttpResponses: 0,
    failedStep: '',
    bootMs: 0,
    edgeStderrTail: '',
  };
  let currentStep = 'init';
  const setStep = (name) => {
    currentStep = name;
    result.failedStep = name;
    process.stderr.write(`[e2e] STEP ${name}\n`);
  };
  const record = (name, detail) => {
    checks.push(detail === undefined ? name : { name, detail });
    process.stderr.write(`[e2e] PASS ${name}\n`);
  };

  const watchdog = setTimeout(() => {
    result.error = 'WATCHDOG_TIMEOUT';
    result.failedStep = currentStep;
    try { writeFileSync(resultFile, JSON.stringify(result, null, 2)); } catch { /* ignore */ }
    process.exit(2);
  }, 215_000);
  watchdog.unref();

  function isLoopbackHost(h) {
    if (!h) return true;
    const s = String(h).replace(/^\[|\]$/g, '').toLowerCase();
    return s === 'localhost' || s === '127.0.0.1' || s === '::1' || s.startsWith('127.') || s.startsWith('::ffff:127.');
  }

  let edgeProc = null;
  const killEdgeTree = () => {
    if (!edgeProc || edgeProc.exitCode !== null || edgeProc.pid === undefined) return;
    try {
      spawnSync('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(edgeProc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 15_000 });
    } catch { /* ignore */ }
  };
  process.on('exit', killEdgeTree);

  let ctx = null;
  let cdp = null;
  let edgeStderr = '';
  let edgeExitPromise = null;
  let mainAgentHandle = null;

  try {
    // 0. Hard isolation interlocks before importing DSH code.
    assert.ok(e2eRoot && dshHome && agentsHome && pluginDir && installAnchor && edgeExe, 'missing E2E env');
    assert.ok(path.resolve(dshHome).startsWith(path.resolve(e2eRoot)), 'DSH_HOME must be inside temp e2eRoot');
    assert.ok(path.resolve(agentsHome).startsWith(path.resolve(e2eRoot)), 'DSH_AGENTS_HOME must be inside temp e2eRoot');
    assert.notEqual(path.resolve(dshHome), path.resolve(path.join(os.homedir(), '.dsh')));
    assert.notEqual(path.resolve(agentsHome), path.resolve(path.join(os.homedir(), '.agents')));
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined);

    // 1. Outbound network guard: allow loopback TCP/fetch only; record & block external.
    const origConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      const first = args[0];
      let isPipe = false;
      let host = undefined;
      if (typeof first === 'string') {
        if (first.startsWith('\\\\') || first.startsWith('/')) isPipe = true;
        else if (/^\d+$/.test(first) && typeof args[1] === 'string') host = args[1];
      } else if (Array.isArray(first) && typeof first[0] === 'number' && typeof first[1] === 'string') {
        host = first[1];
      } else if (first && typeof first === 'object') {
        if (typeof first.path === 'string') isPipe = true;
        else if ('port' in first) host = typeof first.host === 'string' ? first.host : 'localhost';
      }
      if (isPipe) return origConnect.apply(this, args);
      if (!isLoopbackHost(host)) {
        networkAttempts.push({ kind: 'tcp.connect', host: String(host ?? '(default)').slice(0, 120) });
        throw new Error('E2E_NETWORK_BLOCKED_TCP');
      }
      return origConnect.apply(this, args);
    };
    const origFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
      const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      const u = new URL(raw);
      if (!isLoopbackHost(u.hostname)) {
        networkAttempts.push({ kind: 'fetch', url: raw.slice(0, 200) });
        return Promise.reject(new Error('E2E_NETWORK_BLOCKED_FETCH'));
      }
      return origFetch(input, init);
    };
    for (const [kind, mod] of [['http', http], ['https', https]]) {
      const origReq = mod.request.bind(mod);
      mod.request = function (...args) {
        let urlStr = null;
        if (typeof args[0] === 'string' || args[0] instanceof URL) urlStr = String(args[0]);
        else if (args[0] && typeof args[0] === 'object' && args[0].hostname) urlStr = `http://${args[0].hostname}`;
        if (urlStr) {
          const h = new URL(urlStr).hostname;
          if (!isLoopbackHost(h)) {
            networkAttempts.push({ kind: `${kind}.request`, url: urlStr.slice(0, 200) });
            throw new Error('E2E_NETWORK_BLOCKED_HTTP');
          }
        }
        return origReq(...args);
      };
    }

    // 2. Build isolated official web profile: dsh-base + dsh-web-app + @dreamora/dsh-plugin.
    setStep('init-profile');
    const { boot, initProfile, loadProfile, createRuntimeResolution, readProfilePatches, auditStartupEntries, loadLayeredEnv, PluginPackages, getDshRuntimeVersion } =
      await import(pathToFileURL(createRequire(installAnchor).resolve('@deepseek-ai/dsh-app-boot')).href);
    const { provideCmdline } = await import(pathToFileURL(createRequire(installAnchor).resolve('@deepseek-ai/dsh-cmdline')).href);
    const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(pathToFileURL(createRequire(installAnchor).resolve('@deepseek-ai/dsh-launch-environment')).href);
    const llmNs = await import(pathToFileURL(createRequire(installAnchor).resolve('@deepseek-ai/dsh-llm')).href);
    const createUserMessage = llmNs.createUserMessage ?? llmNs.default?.createUserMessage;

    const profileName = 'dreamora-e2e-web';
    const profileDir = path.join(dshHome, 'profiles', profileName);
    const dbFile = path.join(e2eRoot, 'db', 'dreamora.sqlite');
    mkdirSync(path.dirname(dbFile), { recursive: true });
    initProfile(profileDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dreamora/dsh-plugin']);
    const scopeDir = path.join(profileDir, 'node_modules', '@dreamora');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(pluginDir, path.join(scopeDir, 'dsh-plugin'), 'junction');

    writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify([{ id: 'dreamora', config: { databasePath: dbFile, maxBodyChars: 1000, enableProjectScope: true } }], null, 2),
      'utf8',
    );
    const overlayRows = [
      { id: 'session-title-llm', disabled: true },
      { id: 'auxiliary-model-session-title', disabled: true },
      { id: 'auxiliary-model-timeline-report', disabled: true },
      { id: 'auxiliary-model-translation', disabled: true },
      { id: 'auxiliary-model-auto-review', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
      { id: 'tool-web', disabled: true },
      { id: 'tool-subagent', disabled: true },
      { id: 'tool-subagent-fork', disabled: true },
      { id: 'tool-plugin-manager', disabled: true },
      { id: 'desktop-product-telemetry', disabled: true },
      { id: 'product-analytics', disabled: true },
    ];
    const overlayPath = path.join(e2eRoot, 'overlay-web-e2e.yml');
    writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');

    const profile = loadProfile('dsh', profileName, installAnchor, dshHome, { userLayer: true });
    assert.deepEqual(profile.skippedBundles, [], `skippedBundles: ${JSON.stringify(profile.skippedBundles)}`);
    const layerNames = profile.layers.map((l) => l.packageName);
    assert.ok(layerNames.includes('@deepseek-ai/dsh-base') && layerNames.includes('@deepseek-ai/dsh-web-app') && layerNames.includes('@dreamora/dsh-plugin'), `layers: ${JSON.stringify(layerNames)}`);
    record('official loadProfile loaded dsh-base + dsh-web-app + @dreamora/dsh-plugin with 0 skippedBundles', { layerNames });

    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: profileName,
      runtimeVersion: getDshRuntimeVersion(),
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor,
      startedBundles: layerNames,
      cwd: e2eRoot,
      home: dshHome,
      overlayPaths: [overlayPath],
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      telemetryModeEnv: process.env.DSH_TELEMETRY_MODE,
    };
    const patches = readProfilePatches('dsh', profileContext, profile, (msg) => warnings.push(String(msg)));

    setStep('boot-web-server');
    const bootStart = Date.now();
    let appCommitted = false;
    const appReadyListeners = new Set();
    const appReady = {
      onReady(listener) {
        if (appCommitted) { queueMicrotask(listener); return () => {}; }
        appReadyListeners.add(listener);
        return () => { appReadyListeners.delete(listener); };
      },
    };
    ctx = await boot(
      'dsh',
      rootConfigPath,
      patches,
      async (hostCtx) => {
        hostCtx.provide('profileContext', profileContext);
        hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, loadLayeredEnv('dsh', e2eRoot, (line) => warnings.push(line)));
        await hostCtx.plugin(PluginPackages, { resolution });
        provideCmdline(hostCtx, {
          args: ['--host', '127.0.0.1', '--port', '0', '--no-open'],
          exit: () => {},
          ready: appReady,
        });
      },
    );
    await ctx.get('loader')?.await();
    await auditStartupEntries(ctx, 'dsh');
    // Commit application readiness exactly like the official launcher after controller audit:
    // this releases api-gateway's /api/remote.mux WebSocket upgrade route and web-app URL announcement.
    appCommitted = true;
    for (const fn of appReadyListeners) { try { fn(); } catch (e) { warnings.push(`appReady listener threw: ${String(e)}`); } }
    appReadyListeners.clear();
    await ctx.get('loader')?.await();
    result.bootMs = Date.now() - bootStart;

    const wsrv = ctx.get('webServer');
    assert.ok(wsrv && typeof wsrv.getOrigin === 'function', 'real webServer service must be active');
    const origin = wsrv.getOrigin();
    result.origin = origin;
    assert.ok(origin.startsWith('http://127.0.0.1:') && Number(new URL(origin).port) > 0, `origin: ${origin}`);
    assert.equal(ctx.get('webStartup')?.openBrowser, false, 'webStartup.openBrowser must be false (--no-open)');
    assert.ok(existsSync(dbFile), 'dreamora SQLite DB created inside isolated temp root');

    // Check plugin fiber active and 5 tools mounted.
    const loader = ctx.get('loader');
    const dreamoraEntry = Array.from(loader?.entries?.() ?? []).find((e) => JSON.stringify(e.options ?? e ?? {}).includes('@dreamora/dsh-plugin') || e.id === 'dreamora');
    assert.ok(dreamoraEntry?.fiber && dreamoraEntry.fiber.state !== 0, 'dreamora plugin fiber active');
    assert.equal(ctx.get('tools')?.getAll?.().filter((t) => t.name.startsWith('dreamora_')).length, 5, '5 dreamora tools registered');
    record('full dsh-web-app booted cleanly on OS-assigned loopback port; webServer listening, dreamora ACTIVE with 5 tools', { origin, bootMs: result.bootMs });

    // 3. Seed a real workspace + main session + rule-captured sourced memory (NO LLM calls).
    setStep('seed-workspace');
    const wsRegistry = ctx.get('workspaceRegistry');
    const agentsReg = ctx.get('agents');
    assert.ok(wsRegistry && agentsReg, 'workspaceRegistry and agents available in full web profile');
    const ws1Dir = realpathSync(mkdtempSync(path.join(e2eRoot, 'ws1-')));
    const ws1 = await wsRegistry.create(ws1Dir, 'Browser E2E WS1');
    mainAgentHandle = await agentsReg.create({ meta: { cwd: ws1Dir } });
    const mainSessionId = String(mainAgentHandle.agent.session.id);
    await ws1.attachSession(mainSessionId);

    const sourceOriginal = '记住：浏览器验收工作区一默认数据库使用 SQLite WAL';
    const srcEv = mainAgentHandle.agent.session.append(
      'user/message',
      createUserMessage({ content: [{ type: 'text', text: sourceOriginal }], source: { kind: 'user' } }),
      { surfaceOp: 'append' },
    );
    assert.ok(Number(srcEv.seq) >= 0);
    const toolsSvc = ctx.get('tools');
    let seqN = 0;
    async function callTool(agent, name, args) {
      seqN += 1;
      const mod = await import(pathToFileURL(createRequire(installAnchor).resolve('@deepseek-ai/dsh-llm')).href);
      const ToolCallId = mod.ToolCallId ?? mod.default?.ToolCallId;
      const batch = await toolsSvc.execute({
        calls: [{ type: 'tool-call', id: ToolCallId(`e2e-${seqN}`), name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent,
      });
      return batch.results[0].result;
    }
    const found = (await callTool(mainAgentHandle.agent, 'dreamora_search', { query: '浏览器验收工作区' })).value;
    assert.ok(found?.ok && found.memories.length >= 1, `rule capture seed failed: ${JSON.stringify(found)}`);
    const seedMemory = found.memories[0];
    const seedMsgSource = seedMemory.sources.find((s) => s.kind === 'message');
    assert.ok(seedMsgSource, `seed memory must carry message source: ${JSON.stringify(seedMemory)}`);
    record('seeded real workspace + attached main session + rule-captured memory with message source (no LLM call)', { seedMemoryId: seedMemory.memoryId, workspaceDir: ws1Dir });

    // 4. Official entry login URL + real socket HTTP auth checks.
    setStep('http-socket-auth');
    const entries = [];
    ctx.emit(wsrv, 'webserver/entry-url', origin, entries);
    const loginUrl = entries.find((e) => e.open)?.url ?? origin;
    assert.ok(new URL(loginUrl).searchParams.has('token'), `login URL must carry token: ${loginUrl.replace(/token=[^&]+/, 'token=REDACTED')}`);

    const adminUrl = (ep) => `${origin}/api/dreamora-admin/${ep}`;
    const rawPost = (ep, body, headers = {}) =>
      fetch(adminUrl(ep), {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, ...headers },
        body: JSON.stringify(body ?? {}),
        redirect: 'manual',
      });

    const unauth = await rawPost('overview', {});
    assert.ok(unauth.status === 401 || unauth.status === 403, `unauthenticated overview must be 401/403, got ${unauth.status}`);

    const loginRes = await fetch(loginUrl, { redirect: 'manual' });
    const setCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
    if (loginRes.body) await loginRes.arrayBuffer().catch(() => {});
    assert.ok(setCookies.length > 0, `token exchange must set owner session cookie (status=${loginRes.status})`);
    const cookieHeader = setCookies.map((sc) => sc.split(';')[0]).join('; ');

    const evilOriginRes = await rawPost('overview', {}, { cookie: cookieHeader, origin: 'https://evil.example.com' });
    assert.equal(evilOriginRes.status, 403, `foreign Origin with valid cookie must be rejected 403, got ${evilOriginRes.status}`);
    const wrongMethodRes = await fetch(adminUrl('overview'), { method: 'GET', headers: { cookie: cookieHeader, origin } });
    assert.ok(wrongMethodRes.status === 404 || wrongMethodRes.status === 405, `GET on POST-only route must be 404/405, got ${wrongMethodRes.status}`);
    if (wrongMethodRes.body) await wrongMethodRes.arrayBuffer();

    const ovRes = await rawPost('overview', {}, { cookie: cookieHeader });
    const ovJson = await ovRes.json();
    assert.equal(ovRes.status, 200);
    assert.equal(ovJson.ok, true, JSON.stringify(ovJson));
    assert.ok(ovJson.scopes.some((s) => s.kind === 'workspace') && ovJson.scopes.some((s) => s.kind === 'global'), 'overview returns workspace & global scopes');

    for (const ep of ['list', 'export-json', 'export-markdown']) {
      const r = await rawPost(ep, { sessionId: ovJson.sessionId, selector: { kind: 'workspace' } }, { cookie: cookieHeader });
      const j = await r.json();
      assert.equal(r.status, 200, `${ep} status ${r.status}`);
      assert.equal(j.ok, true, `${ep} body ${JSON.stringify(j)}`);
    }

    const cm = ctx.get('clientModules');
    assert.ok(cm && typeof cm.graph === 'function' && typeof cm.fetchBundle === 'function', 'clientModules registry active in full web profile');
    let dreamoraRow = null;
    const visit = (node) => {
      if (dreamoraRow || node === null || typeof node !== 'object') return;
      if (node.id === '@dreamora/dsh-plugin' && typeof node.url === 'string') { dreamoraRow = node; return; }
      if (Array.isArray(node)) for (const v of node) visit(v);
      else for (const v of Object.values(node)) visit(v);
    };
    visit(cm.graph());
    assert.ok(dreamoraRow, 'dreamora entry present in real clientModules graph');
    const bundlePathQ = dreamoraRow.url.startsWith('/') ? dreamoraRow.url : `/${dreamoraRow.url}`;
    const bundleHttpRes = await fetch(`${origin}${bundlePathQ}`);
    const bundleText = await bundleHttpRes.text();
    assert.equal(bundleHttpRes.status, 200, 'client bundle must be served over real HTTP socket');
    assert.ok(bundleText.includes('window.__ModuleLoader__.load'), 'served bundle carries ModuleLoader wrapper');
    const mapUrlQ = bundlePathQ.replace('.js&rev=', '.js.map&rev=');
    const mapHttpRes = await fetch(`${origin}${mapUrlQ}`);
    const mapBodyHead = (await mapHttpRes.text()).slice(0, 160);
    assert.ok(mapHttpRes.status < 500, `sourcemap endpoint must not 5xx on real socket, got ${mapHttpRes.status}`);
    result.sourcemapHttp = { url: mapUrlQ, status: mapHttpRes.status, bodyHead: mapBodyHead };
    record('real socket HTTP auth verified: unauth 401/403, foreign Origin 403, GET 404/405, owner cookie 200 on admin routes; /plugins bundle 200', {
      unauthStatus: unauth.status,
      evilOriginStatus: evilOriginRes.status,
      wrongMethodStatus: wrongMethodRes.status,
      bundleUrl: bundlePathQ,
      bundleBytes: Buffer.byteLength(bundleText),
      sourcemapStatus: mapHttpRes.status,
    });

    // 5. Launch headless Edge with isolated user-data-dir and strict offline rules.
    setStep('launch-headless-edge');
    const edgeProfileDir = path.join(e2eRoot, 'edge-user-data');
    const downloadsDir = path.join(e2eRoot, 'downloads');
    mkdirSync(edgeProfileDir, { recursive: true });
    mkdirSync(downloadsDir, { recursive: true });

    edgeProc = spawn(
      edgeExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--no-proxy-server',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        '--metrics-recording-only',
        '--disable-features=OptimizationHints,Translate,MediaRouter,msEdgeHub',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
        `--user-data-dir=${edgeProfileDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    edgeExitPromise = new Promise((resolve) => edgeProc.once('exit', (code) => resolve(code)));

    const browserWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Edge DevTools ws URL timeout; stderr tail: ${edgeStderr.slice(-800)}`)), 45_000);
      const onData = (chunk) => {
        edgeStderr += String(chunk);
        if (edgeStderr.length > 200_000) edgeStderr = edgeStderr.slice(-100_000);
        const m = edgeStderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      };
      edgeProc.stderr.on('data', onData);
      edgeProc.stdout.on('data', (chunk) => { edgeStderr += String(chunk); });
      edgeProc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Edge exited early with code ${code}; stderr: ${edgeStderr.slice(-800)}`)); });
    });
    result.edgeStderrTail = '';
    const edgeHttpOrigin = `http://${new URL(browserWsUrl).host}`;
    record('headless Edge launched with temp user-data-dir and isolated host-resolver rules', { edgeHttpOrigin, browserPid: edgeProc.pid });

    cdp = await CdpClient.connect(browserWsUrl);
    const targets = await cdp.send('Target.getTargets');
    let pageTarget = targets.targetInfos.find((t) => t.type === 'page');
    if (!pageTarget) {
      const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
      pageTarget = { targetId: created.targetId };
    }
    const attached = await cdp.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
    const sid = attached.sessionId;

    const reqUrls = new Map();
    cdp.on((method, params, msgSid) => {
      if (msgSid !== sid) return;
      if (method === 'Runtime.exceptionThrown') {
        exceptions.push(String(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'unknown').slice(0, 500));
      } else if (method === 'Network.requestWillBeSent') {
        const url = params.request?.url ?? '';
        reqUrls.set(params.requestId, url);
        try {
          const u = new URL(url);
          if (u.protocol.startsWith('http') && !isLoopbackHost(u.hostname)) externalPageRequests.push(url.slice(0, 200));
        } catch { /* non-url */ }
      } else if (method === 'Network.webSocketWillSendHandshakeRequest') {
        wsEvents.push({ type: 'ws-handshake-req', url: params.request?.url, requestId: params.requestId });
      } else if (method === 'Network.webSocketHandshakeResponseReceived') {
        wsEvents.push({ type: 'ws-handshake-res', status: params.response?.status, headers: params.response?.headers, requestId: params.requestId });
      } else if (method === 'Network.webSocketClosed') {
        wsEvents.push({ type: 'ws-closed', status: params.responseStatusCode, requestId: params.requestId });
      } else if (method === 'Network.webSocketFrameError') {
        wsEvents.push({ type: 'ws-frame-error', error: params.errorMessage, requestId: params.requestId });
      } else if (method === 'Network.loadingFailed') {
        networkFailures.push({ url: (reqUrls.get(params.requestId) || '').slice(0, 200), errorText: params.errorText, type: params.type, canceled: params.canceled });
      } else if (method === 'Network.responseReceived') {
        const url = reqUrls.get(params.requestId) ?? params.response?.url ?? '';
        const status = params.response?.status;
        try {
          const u = new URL(url);
          if (u.pathname.startsWith('/api/dreamora-admin/')) {
            adminHttpResponses.push({ path: u.pathname, status, method: 'response' });
          } else if (u.pathname.startsWith('/api')) {
            apiResponses.push({ path: u.pathname, status });
          }
          if (url.includes('.map') || url.includes('sourceMappingURL')) mapResponses.push({ url: url.slice(0, 160), status });
        } catch { /* ignore */ }
      }
    });

    await cdp.send('Page.enable', {}, sid);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sid);
    await cdp.send('Runtime.enable', {}, sid);
    await cdp.send('Network.enable', {}, sid);
    await cdp.send('Log.enable', {}, sid);
    await cdp.send('DOM.enable', {}, sid);
    try {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true }, sid);
    } catch {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true });
    }

    async function evalPage(fn, ...args) {
      const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 25_000 }, sid);
      if (r.exceptionDetails) {
        throw new Error(`page eval threw: ${JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)}`);
      }
      return r.result?.value;
    }

    async function pollPage(fn, args = [], timeoutMs = 25_000, label = 'condition') {
      const argList = Array.isArray(args) ? args : [args];
      const deadline = Date.now() + timeoutMs;
      let lastValue;
      while (Date.now() < deadline) {
        lastValue = await evalPage(fn, ...argList);
        if (lastValue) return lastValue;
        await sleep(200);
      }
      const snapshot = await evalPage(() => ({
        title: document.title,
        url: location.href.replace(/token=[^&]+/, 'token=REDACTED'),
        rootInert: Boolean(document.getElementById('root')?.inert),
        text: (document.body?.innerText ?? '').slice(0, 900),
        buttons: [...document.querySelectorAll('button')].slice(0, 40).map((b) => (b.textContent || b.getAttribute('aria-label') || '').trim()).filter(Boolean),
      })).catch(() => ({}));
      throw new Error(`pollPage timeout (${timeoutMs}ms) waiting for ${label}; last=${JSON.stringify(lastValue)?.slice(0, 300)}; snapshot=${JSON.stringify(snapshot)}`);
    }

    async function mouseClickElement(findFn, ...args) {
      const innerExpr = `(${findFn.toString()})(...${JSON.stringify(args)})`;
      const expression = `(() => {
        const el = ${innerExpr};
        if (!el) throw new Error('mouseClickElement: target element not found');
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const reachable = Boolean(hit && (el === hit || el.contains(hit)));
        return { x: cx, y: cy, reachable, hitTag: hit ? hit.tagName + '.' + String(hit.className).slice(0, 40) : 'none' };
      })()`;
      const rr = await cdp.send('Runtime.evaluate', { expression, returnByValue: true }, sid);
      if (rr.exceptionDetails) throw new Error(`mouseClickElement eval error: ${JSON.stringify(rr.exceptionDetails.exception?.description ?? rr.exceptionDetails.text)}`);
      const rect = rr.result?.value;
      if (!rect.reachable) throw new Error(`mouseClickElement: center point (${rect.x},${rect.y}) intercepted by overlay ${rect.hitTag}`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y }, sid);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sid);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sid);
      return { x: rect.x, y: rect.y };
    }

    setStep('browser-login-and-boot');
    await cdp.send('Page.navigate', { url: loginUrl }, sid);
    await pollPage(() => Boolean(window.__ModuleLoader__ && document.getElementById('root') && document.getElementById('root').children.length > 0), [], 60_000, 'DSH frontend ModuleLoader + root mount');
    await sleep(3000);
    result.browserProbe = await evalPage(async () => {
      const r = await fetch('/api/dreamora-admin/overview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch((e) => ({ err: String(e) }));
      const j = typeof r.json === 'function' ? await r.json().catch(() => null) : r;
      return {
        fetchStatus: r.status ?? null,
        fetchOk: j?.ok ?? null,
        cookiePresent: document.cookie.length > 0,
        rootInert: Boolean(document.getElementById('root')?.inert),
        reconnectBtn: [...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('重新连接中') || (b.getAttribute('aria-label') || '').includes('连接中断')),
      };
    });
    process.stderr.write(`[e2e] page probe status=${result.browserProbe.fetchStatus} ok=${result.browserProbe.fetchOk} reconnectBtn=${result.browserProbe.reconnectBtn}\n`);

    // 6. Onboarding: two official steps exist (welcome notice -> 开始使用 sign-in/API-key modal).
    // Modal primitive returns null when closed and sets role="dialog" aria-modal="true" while open;
    // OnboardingModal also sets #root.inert. Track BOTH so no residual overlay is mistaken for dismissed UI.
    setStep('onboarding-skip');
    await pollPage(() => Boolean(document.getElementById('root')?.inert) || Boolean(document.querySelector('div[role="dialog"][aria-modal="true"]')), [], 40_000, 'onboarding modal to appear when no model configured');
    const initialObState = await evalPage(() => ({
      rootInert: Boolean(document.getElementById('root')?.inert),
      modalCount: document.querySelectorAll('div[role="dialog"][aria-modal="true"]').length,
      modalLabels: [...document.querySelectorAll('div[role="dialog"][aria-modal="true"]')].map((d) => d.getAttribute('aria-label')),
      memoryNavPresent: [...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('记忆中心')),
    }));
    record('fresh profile without model config shows blocking onboarding modal and already renders 记忆中心 sidebar entry behind overlay/inert root', initialObState);

    for (let i = 0; i < 8; i += 1) {
      const stepResult = await evalPage(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const hasModal = () => Boolean(document.getElementById('root')?.inert || document.querySelector('div[role="dialog"][aria-modal="true"]'));
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (!hasModal()) return { done: true };
          const dialogs = [...document.querySelectorAll('div[role="dialog"][aria-modal="true"]')].filter((d) => d.getClientRects().length > 0);
          const scopeBtns = dialogs.length > 0
            ? dialogs.flatMap((d) => [...d.querySelectorAll('button')])
            : [...document.querySelectorAll('button')].filter((b) => !b.closest('[inert]'));
          const byText = (list) => scopeBtns.find((b) => list.includes((b.textContent || '').trim()) && !b.disabled);
          // Close icon button in Modal header: button with aria-label and empty textContent (e.g. closeLabel "关闭").
          const closeIcon = scopeBtns.find((b) => !b.disabled && b.getAttribute('aria-label') && (b.textContent || '').trim() === '');
          const b = byText(['继续', 'Continue'])
            || byText(['稍后配置', 'Configure later'])
            || closeIcon
            || byText(['跳过', 'Skip']);
          if (b) {
            const label = (b.textContent || '').trim() || `aria:${b.getAttribute('aria-label')}`;
            const clickedDialog = b.closest('div[role="dialog"][aria-modal="true"]');
            b.click();
            // Wait until this specific modal unmounts or transitions to next modal step.
            const innerDeadline = Date.now() + 10000;
            while (Date.now() < innerDeadline) {
              if (!clickedDialog || !clickedDialog.isConnected) break;
              await sleep(150);
            }
            return { clicked: label };
          }
          await sleep(200);
        }
        return { timeout: true, stillModal: hasModal() };
      });
      if (stepResult.done) break;
      if (!stepResult.clicked) throw new Error(`onboarding step timed out without safe skip/close button: ${JSON.stringify(stepResult)}`);
      onboardingClicks.push(stepResult.clicked);
      await sleep(250);
    }
    await pollPage(
      () => !document.getElementById('root')?.inert && !document.querySelector('div[role="dialog"][aria-modal="true"]'),
      [],
      20_000,
      'all onboarding modals unmounted and #root no longer inert',
    );
    await sleep(400);
    const afterOb = await evalPage(() => ({
      rootInert: Boolean(document.getElementById('root')?.inert),
      ariaModalDialogsLeft: document.querySelectorAll('div[role="dialog"][aria-modal="true"]').length,
      search: location.search,
      hasTokenInUrl: location.search.includes('token='),
    }));
    assert.equal(afterOb.rootInert, false);
    assert.equal(afterOb.ariaModalDialogsLeft, 0, `aria-modal dialogs still open after onboarding skip: ${JSON.stringify(afterOb)}`);
    assert.equal(afterOb.hasTokenInUrl, false, 'launch token stripped from browser URL after exchange');
    record('skipped model setup via official buttons (welcome 继续 + 开始使用 close X) without entering API key or model config; zero modal overlays left and token stripped from URL', { onboardingClicks });

    // 7. Enter Memory Center via REAL mouse click on sidebar -> keyed main panel.
    setStep('enter-memory-center');
    await mouseClickElement(() => {
      const buttons = [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0);
      return buttons.find((b) => (b.getAttribute('aria-label') || '') === '记忆中心') || buttons.find((b) => (b.textContent || '').trim() === '记忆中心');
    });
    await pollPage(
      () => {
        const el = document.querySelector('[data-testid="dreamora-memory-center"]');
        return Boolean(el && el.getClientRects().length > 0 && document.querySelector('[data-global-panel]'));
      },
      [],
      30_000,
      'Memory Center visible inside global main panel',
    );
    record('sidebar click switches keyed main slot to 记忆中心 (global main panel active, MemoryCenter mounted)');

    // Helpers for card queries and React input mutation.
    const cardQuery = (el) => ({ id: el.getAttribute('data-memory-id'), rev: el.getAttribute('data-revision'), text: el.textContent || '' });
    await pollPage(
      () => [...document.querySelectorAll('[data-memory-id]')].some((el) => (el.textContent || '').includes('浏览器验收工作区一默认数据库使用 SQLite WAL')),
      [],
      25_000,
      'seeded workspace memory loaded in default workspace scope',
    );
    const scopeKeys = await evalPage(() => [...document.querySelectorAll('[data-scope-key]')].map((b) => b.getAttribute('data-scope-key')));
    assert.ok(scopeKeys.includes('workspace') && scopeKeys.includes('global'), `scope keys: ${JSON.stringify(scopeKeys)}`);
    record('default workspace scope list loaded over real HTTP from seeded SQLite store', { scopeKeys });

    // 8. Scope switching: global scope must not show workspace memory; switch back restores it.
    setStep('scope-switch');
    await mouseClickElement(() => document.querySelector('[data-scope-key="global"]'));
    await pollPage(
      () => {
        const cards = [...document.querySelectorAll('[data-memory-id]')].map((el) => el.textContent || '');
        return cards.every((t) => !t.includes('浏览器验收工作区一默认数据库使用 SQLite WAL'));
      },
      [],
      20_000,
      'global scope excludes workspace-only seed memory',
    );
    await mouseClickElement(() => document.querySelector('[data-scope-key="workspace"]'));
    await pollPage(
      () => [...document.querySelectorAll('[data-memory-id]')].some((el) => (el.textContent || '').includes('浏览器验收工作区一默认数据库使用 SQLite WAL')),
      [],
      20_000,
      'switching back to workspace scope restores workspace memory',
    );
    record('scope buttons 当前工作区 / 全局 switch selectors and isolate memories correctly');

    // 9. Create via UI.
    setStep('ui-create');
    const createdBody = '中文检索锚点：赤焰龙骑与磁星记忆测试';
    await evalPage(
      (body) => {
        const root = document.querySelector('[data-testid="dreamora-memory-center"]');
        const ta = [...root.querySelectorAll('textarea')].find((t) => (t.placeholder || '').startsWith('正文'));
        const tagInput = [...root.querySelectorAll('input[type="text"]')].find((i) => (i.placeholder || '').startsWith('标签'));
        const setVal = (el, v) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(ta, body);
        setVal(tagInput, '赤焰, 浏览器验收');
      },
      createdBody,
    );
    await sleep(200);
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '新增记忆'));
    const createdInfo = await pollPage(
      (expectedText) => {
        const el = [...document.querySelectorAll('[data-memory-id]')].find((c) => (c.textContent || '').includes(expectedText));
        return el ? { id: el.getAttribute('data-memory-id'), rev: el.getAttribute('data-revision') } : null;
      },
      [createdBody],
      20_000,
      'created memory card visible',
    );
    assert.equal(createdInfo.rev, '1');
    const createCardCountOk = await pollPage(
      (id) => {
        const el = document.querySelector(`[data-memory-id="${id}"]`);
        const ta = document.querySelector('textarea[placeholder^="正文"]');
        return Boolean(el && ta && ta.value === '' && (el.textContent || '').includes('浏览器验收'));
      },
      [createdInfo.id],
      15_000,
      'tags rendered and create form cleared',
    );
    assert.ok(createCardCountOk);
    record('UI 手动新增记忆 persists through HTTP socket with tags and revision 1', createdInfo);

    // 10. Chinese search (substring), non-matching query, clear.
    setStep('ui-search');
    await evalPage(
      (q) => {
        const input = document.querySelector('[data-testid="dreamora-memory-center"] input[type="search"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, q);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      '赤焰龙骑',
    );
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '搜索'));
    await pollPage(
      (expectedId) => {
        const cards = [...document.querySelectorAll('[data-memory-id]')];
        return cards.length === 1 && cards[0].getAttribute('data-memory-id') === expectedId;
      },
      [createdInfo.id],
      15_000,
      'Chinese substring search filters to exact match',
    );
    await evalPage(
      (q) => {
        const input = document.querySelector('[data-testid="dreamora-memory-center"] input[type="search"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, q);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      '不存在的词条XYZ',
    );
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '搜索'));
    await pollPage(
      () => document.querySelectorAll('[data-memory-id]').length === 0 && (document.body.innerText || '').includes('当前范围和筛选条件下暂无记忆'),
      [],
      15_000,
      'non-matching Chinese search shows empty state',
    );
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '显示全部'));
    await pollPage(
      () => document.querySelectorAll('[data-memory-id]').length >= 2 && document.querySelector('input[type="search"]').value === '',
      [],
      15_000,
      '显示全部 restores unfiltered list',
    );
    record('中文搜索（子串命中 1 条、无命中空态、显示全部恢复）全部真实浏览器验证通过');

    // 11. Correct (edit) with version bump 1 -> 2.
    setStep('ui-correct');
    await evalPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '更正内容')?.click();
      },
      createdInfo.id,
    );
    await pollPage((id) => Boolean(document.querySelector(`[data-edit-panel="${id}"]`)), [createdInfo.id], 10_000, 'edit panel open');
    await evalPage(
      (args) => {
        const panel = document.querySelector(`[data-edit-panel="${args.id}"]`);
        const ta = panel.querySelector('textarea');
        const input = panel.querySelector('input[type="text"]');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, args.body);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, args.tags);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      { id: createdInfo.id, body: `${createdBody}（已更正）`, tags: '赤焰,已更正' },
    );
    await sleep(150);
    await mouseClickElement((id) => {
      const panel = document.querySelector(`[data-edit-panel="${id}"]`);
      return [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('保存更正'));
    }, createdInfo.id);
    await pollPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        return card && card.getAttribute('data-revision') === '2' && (card.textContent || '').includes('（已更正）') && !document.querySelector(`[data-edit-panel="${id}"]`);
      },
      [createdInfo.id],
      15_000,
      'correct saved and card shows revision 2 and updated body',
    );
    record('UI 更正内容保存后版本号 v1→v2 且正文/标签更新');

    // 12. Optimistic-lock conflict via stale UI edit after external HTTP correct (2 -> 3).
    setStep('ui-revision-conflict');
    await evalPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '更正内容')?.click();
      },
      createdInfo.id,
    );
    await pollPage((id) => Boolean(document.querySelector(`[data-edit-panel="${id}"]`)), [createdInfo.id], 10_000, 'second edit panel open');
    const extCorrect = await rawPost(
      'correct',
      { sessionId: ovJson.sessionId, selector: { kind: 'workspace' }, memoryId: createdInfo.id, revision: 2, body: `${createdBody}（外部并发修改v3）` },
      { cookie: cookieHeader },
    );
    const extJson = await extCorrect.json();
    assert.equal(extJson.ok, true, `external concurrent correct failed: ${JSON.stringify(extJson)}`);
    await evalPage(
      (args) => {
        const panel = document.querySelector(`[data-edit-panel="${args.id}"]`);
        const ta = panel.querySelector('textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, args.body);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      },
      { id: createdInfo.id, body: `${createdBody}（过期页面尝试覆盖）` },
    );
    await sleep(150);
    await mouseClickElement((id) => {
      const panel = document.querySelector(`[data-edit-panel="${id}"]`);
      return [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('保存更正'));
    }, createdInfo.id);
    await pollPage(
      (id) => {
        const banner = document.querySelector('[data-banner-kind="error"]');
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        return Boolean(banner && (banner.textContent || '').includes('版本冲突') && card && card.getAttribute('data-revision') === '3' && (card.textContent || '').includes('外部并发修改v3'));
      },
      [createdInfo.id],
      15_000,
      'REVISION_CONFLICT Chinese banner shown and stale overwrite rejected',
    );
    record('版本冲突乐观锁端到端验证：外部并发 v3 胜，过期 UI v2 保存被拒并显示中文版本冲突横幅');

    // 13. Source view on rule-captured memory.
    setStep('ui-source');
    await evalPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('来源'))?.click();
      },
      seedMemory.memoryId,
    );
    await pollPage((id) => Boolean(document.querySelector(`[data-sources-panel="${id}"]`)), [seedMemory.memoryId], 10_000, 'sources panel expanded');
    await mouseClickElement((id) => {
      const panel = document.querySelector(`[data-sources-panel="${id}"]`);
      return [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '读取授权原话');
    }, seedMemory.memoryId);
    await pollPage(
      (args) => {
        const panel = document.querySelector(`[data-sources-panel="${args.id}"]`);
        return panel && (panel.textContent || '').includes(args.expected);
      },
      { id: seedMemory.memoryId, expected: sourceOriginal },
      15_000,
      'authorized source original text rendered in panel',
    );
    record('来源面板展开并读取授权原话成功（显示完整原始用户消息）');

    // 14. Export JSON & Markdown via real Blob downloads to temp disk.
    setStep('ui-export');
    await evalPage(() => {
      const d = document.querySelector('details[data-exchange-section="true"]');
      if (d && !d.open) d.open = true;
    });
    await sleep(150);
    const filesBefore = new Set(readdirSync(downloadsDir));
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '导出 JSON（浏览器下载）'));
    let exportedJsonPath = null;
    {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const candidates = readdirSync(downloadsDir).filter((f) => !filesBefore.has(f) && f.endsWith('.json') && !f.endsWith('.crdownload'));
        for (const f of candidates) {
          const p = path.join(downloadsDir, f);
          const s1 = statSync(p).size;
          await sleep(200);
          const s2 = statSync(p).size;
          if (s1 > 0 && s1 === s2) { exportedJsonPath = p; break; }
        }
        if (exportedJsonPath) break;
        await sleep(200);
      }
    }
    assert.ok(exportedJsonPath, 'JSON export file must be downloaded to disk');
    const exportedContent = readFileSync(exportedJsonPath, 'utf8');
    const exportedBundle = JSON.parse(exportedContent);
    assert.equal(exportedBundle.format, 'dreamora-memory');
    assert.equal(exportedBundle.version, 1);
    assert.ok(exportedBundle.records.some((r) => (r.body || '').includes('外部并发修改v3')));
    result.downloads.push({ file: path.basename(exportedJsonPath), bytes: Buffer.byteLength(exportedContent), kind: 'json' });

    const filesBeforeMd = new Set(readdirSync(downloadsDir));
    await mouseClickElement(() => [...document.querySelectorAll('[data-testid="dreamora-memory-center"] button')].find((b) => (b.textContent || '').trim() === '导出 Markdown（仅阅读）'));
    let exportedMdPath = null;
    {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const candidates = readdirSync(downloadsDir).filter((f) => !filesBeforeMd.has(f) && f.endsWith('.md') && !f.endsWith('.crdownload'));
        for (const f of candidates) {
          const p = path.join(downloadsDir, f);
          const s1 = statSync(p).size;
          await sleep(200);
          const s2 = statSync(p).size;
          if (s1 > 0 && s1 === s2) { exportedMdPath = p; break; }
        }
        if (exportedMdPath) break;
        await sleep(200);
      }
    }
    assert.ok(exportedMdPath, 'Markdown export file must be downloaded to disk');
    const mdContent = readFileSync(exportedMdPath, 'utf8');
    assert.ok(mdContent.includes('外部并发修改v3'));
    result.downloads.push({ file: path.basename(exportedMdPath), bytes: Buffer.byteLength(mdContent), kind: 'markdown' });
    record('导出 JSON 与 Markdown 触发真实浏览器 Blob 下载并落盘到临时目录，内容含中文记忆正文', { files: result.downloads });

    // 15. Import preview & confirm via real <input type=file> (CDP DOM.setFileInputFiles).
    setStep('ui-import');
    const baseRec = exportedBundle.records.find((r) => r.action !== 'delete' && typeof r.body === 'string');
    assert.ok(baseRec, 'need at least one live record in exported bundle to build import fixture');
    const importNewBody = '导入预览新增：澜沧江星港备份锚点';
    const importBundle = {
      ...exportedBundle,
      records: [{ ...baseRec, memoryId: crypto.randomUUID(), eventId: crypto.randomUUID(), body: importNewBody, sources: [] }],
    };
    const importFilePath = path.join(e2eRoot, 'import-new.json');
    writeFileSync(importFilePath, JSON.stringify(importBundle), 'utf8');

    const docNode = await cdp.send('DOM.getDocument', { depth: -1 }, sid);
    const qInput = await cdp.send('DOM.querySelector', { nodeId: docNode.root.nodeId, selector: '[data-import-input="true"]' }, sid);
    assert.ok(qInput.nodeId > 0, 'import file input node found via CDP DOM');
    await cdp.send('DOM.setFileInputFiles', { nodeId: qInput.nodeId, files: [importFilePath] }, sid);

    await pollPage(
      () => {
        const p = document.querySelector('[data-import-preview="true"]');
        return p && (p.textContent || '').includes('可插入 1 条');
      },
      [],
      20_000,
      'import preview renders exact Core wouldInsert=1',
    );
    const notYetWritten = await evalPage(() => ![...document.querySelectorAll('[data-memory-id]')].some((el) => (el.textContent || '').includes('澜沧江星港备份锚点')));
    assert.ok(notYetWritten, 'preview step must not write imported memory before confirmation');
    await mouseClickElement(() => [...document.querySelectorAll('[data-import-preview="true"] button')].find((b) => (b.textContent || '').trim().startsWith('确认导入')));
    const importedCard = await pollPage(
      (bodyText) => {
        const el = [...document.querySelectorAll('[data-memory-id]')].find((c) => (c.textContent || '').includes(bodyText));
        return el ? { id: el.getAttribute('data-memory-id'), rev: el.getAttribute('data-revision') } : null;
      },
      [importNewBody],
      20_000,
      'confirmed imported memory appears in list',
    );
    assert.equal(importedCard.rev, String(baseRec.revision), 'import preserves exported revision provenance');
    record('真实文件输入 -> 导入预览（精确显示可插入 1 条且预览阶段零写入）-> 确认导入写入成功', importedCard);

    // 16. Two-step delete confirmation writes tombstone.
    setStep('ui-delete');
    await evalPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '删除')?.click();
      },
      importedCard.id,
    );
    await pollPage(
      (id) => {
        const card = document.querySelector(`[data-memory-id="${id}"]`);
        return Boolean(card && [...card.querySelectorAll('button')].some((b) => (b.textContent || '').trim().startsWith('确认删除')));
      },
      [importedCard.id],
      10_000,
      'delete confirmation button appears before actual deletion',
    );
    const stillThereBeforeConfirm = await evalPage((id) => Boolean(document.querySelector(`[data-memory-id="${id}"]`)), importedCard.id);
    assert.ok(stillThereBeforeConfirm, 'first click on 删除 must only arm confirmation, not delete');
    await mouseClickElement((id) => {
      const card = document.querySelector(`[data-memory-id="${id}"]`);
      return [...card.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('确认删除'));
    }, importedCard.id);
    await pollPage((id) => !document.querySelector(`[data-memory-id="${id}"]`), [importedCard.id], 15_000, 'confirmed delete removes card from list');
    const serverListCheck = await (await rawPost('list', { sessionId: ovJson.sessionId, selector: { kind: 'workspace' }, query: '澜沧江星港' }, { cookie: cookieHeader })).json();
    assert.equal(serverListCheck.count, 0, 'server search must not return tombstoned imported memory');
    record('删除二次确认两步行为正确，确认后卡片移除且服务器端搜索墓碑不可见');

    // Screenshot evidence (saved to C: backup directory) — must be free of any residual modal overlay.
    await sleep(500);
    const finalOverlayState = await evalPage(() => ({
      ariaModalDialogs: document.querySelectorAll('div[role="dialog"][aria-modal="true"]').length,
      rootInert: Boolean(document.getElementById('root')?.inert),
    }));
    assert.deepEqual(finalOverlayState, { ariaModalDialogs: 0, rootInert: false }, 'no modal overlay may cover Memory Center at screenshot/final check');
    await evalPage(() => {
      const root = document.querySelector('[data-testid="dreamora-memory-center"]');
      if (root) root.scrollTop = 0;
      return true;
    });
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sid);
    writeFileSync(screenshotFile, Buffer.from(shot.data, 'base64'));

    // Final hygiene checks.
    const wsHandshakeStatus = wsEvents.find((e) => e.type === 'ws-handshake-res')?.status ?? null;
    result.wsHandshakeStatus = wsHandshakeStatus;
    assert.equal(wsHandshakeStatus, 101, `browser WebSocket /api/remote.mux handshake must return HTTP 101, got ${wsHandshakeStatus}`);
    result.adminHttpResponses = adminHttpResponses.length;
    const failedAdmin = adminHttpResponses.filter((r) => r.status !== 200);
    assert.ok(adminHttpResponses.length >= 20, `expected >=20 browser HTTP admin requests, saw ${adminHttpResponses.length}`);
    assert.deepEqual(failedAdmin, [], `browser admin HTTP non-200 responses: ${JSON.stringify(failedAdmin.slice(0, 5))}`);
    assert.deepEqual(externalPageRequests, [], `page attempted external HTTP requests: ${JSON.stringify(externalPageRequests)}`);
    assert.deepEqual(exceptions, [], `page uncaught exceptions: ${JSON.stringify(exceptions.slice(0, 5))}`);
    assert.deepEqual(networkAttempts, [], `host child attempted external network: ${JSON.stringify(networkAttempts.slice(0, 10))}`);
    result.mapResponses = mapResponses.slice(0, 10);
    record('WS /api/remote.mux handshake 101, zero uncaught page exceptions, zero non-200 admin responses, zero external page/host network attempts', {
      wsHandshakeStatus,
      adminHttpResponses: adminHttpResponses.length,
      mapResponsesSample: result.mapResponses,
    });

    result.edgeStderrTail = edgeStderr.slice(-2000);
    result.ok = true;
  } catch (error) {
    result.error = String(error?.message ?? error);
    result.stack = String(error?.stack ?? '').slice(0, 4000);
    result.wsEvents = wsEvents.slice(0, 40);
    result.networkFailures = networkFailures.slice(0, 30);
    result.apiResponsesSample = apiResponses.slice(0, 60);
    if (edgeStderr) result.edgeStderrTail = edgeStderr.slice(-2000);
    try { writeFileSync(resultFile, JSON.stringify(result, null, 2)); } catch { /* ignore */ }
  } finally {
    clearTimeout(watchdog);
    if (cdp) {
      try { await cdp.send('Browser.close').catch(() => {}); } catch { /* ignore */ }
      cdp.close();
    }
    killEdgeTree();
    if (edgeProc && edgeProc.exitCode === null) {
      await Promise.race([edgeExitPromise, sleep(5000)]);
      killEdgeTree();
    }
    if (mainAgentHandle) {
      await Promise.race([mainAgentHandle.dispose().catch(() => {}), sleep(5000)]);
    }
    if (ctx) {
      await Promise.race([
        (async () => {
          const rootFiber = ctx.fiber ?? ctx.root.fiber;
          await rootFiber.dispose();
        })().catch(() => {}),
        sleep(15_000),
      ]);
    }
    try {
      const cur = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : null;
      const merged = cur ? { ...result, ...cur } : result;
      writeFileSync(resultFile, JSON.stringify(merged, null, 2));
    } catch { /* ignore */ }
  }

  process.exit(result.ok ? 0 : 1);
}

if (process.argv.includes('--child')) {
  await runChild();
} else {
  await runParent();
}
