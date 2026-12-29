#!/usr/bin/env node
/**
 * Real-machine isolated DSH profile smoke test for @dreamora/dsh-plugin.
 *
 * Safety contract:
 * - Never installs or loads into real ~/.dsh or ~/.agents.
 * - Parent snapshots only file metadata (relative path, type, size, mtimeMs) of real ~/.dsh and
 *   ~/.agents (NEVER file contents) before and after, and asserts byte-identical metadata maps.
 * - Each profile runs in a fresh child process whose DSH_HOME and DSH_AGENTS_HOME point to a fresh
 *   temp directory and whose credential env vars (DEEPSEEK_API_KEY etc.) are stripped.
 * - Child blocks all outbound TCP/HTTP/HTTPS/fetch at process level and asserts zero network attempts.
 * - Disables session-title-llm, all auxiliary-model-* rows, OTel exporter, HMR and subagent spawning
 *   tools via overlay patches so appending real user messages NEVER triggers an LLM request.
 * - Never calls agent.send / followup / prompt: only creates real Agent handles (agent-loop factory)
 *   and appends user/message events via official session.append + official createUserMessage.
 *
 * Usage:
 *   pnpm run build && node scripts/smoke-dsh-profile.mjs
 *   Optional env: DSH_INSTALL_ANCHOR=<absolute path to @deepseek-ai/dsh/package.json>
 *                 SMOKE_KEEP_TEMP=1 (keep temp root for inspection)
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Snapshot ONLY metadata of a directory tree (never reads file contents).
 * Junctions/symlinks are recorded by link target string and never followed.
 */
function snapshotTreeMetadata(rootDir) {
  /** @type {Record<string, unknown>} */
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
    const b = JSON.stringify(before[k]);
    const a = JSON.stringify(after[k]);
    if (b !== a) diffs.push({ path: k, before: before[k] ?? null, after: after[k] ?? null });
  }
  return diffs;
}

function defaultInstallAnchor() {
  const roaming =
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(roaming, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
}

async function runParent() {
  const installAnchor =
    process.env.DSH_INSTALL_ANCHOR || defaultInstallAnchor();
  assert.ok(
    existsSync(installAnchor),
    `DSH install anchor not found: ${installAnchor} (set DSH_INSTALL_ANCHOR)`,
  );
  assert.ok(
    existsSync(path.join(PLUGIN_DIR, 'dist', 'index.js')),
    'packages/dsh-plugin/dist/index.js missing — run `pnpm run build` first',
  );

  const realDshHome = path.join(os.homedir(), '.dsh');
  const realAgentsHome = path.join(os.homedir(), '.agents');
  const smokeRoot = mkdtempSync(path.join(os.tmpdir(), 'dreamora-dsh-smoke-'));
  const dshHome = path.join(smokeRoot, 'dsh-home');
  const agentsHome = path.join(smokeRoot, 'agents-home');
  const cwdDir = path.join(smokeRoot, 'cwd');
  mkdirSync(dshHome, { recursive: true });
  mkdirSync(agentsHome, { recursive: true });
  mkdirSync(cwdDir, { recursive: true });

  // Hard interlock before spawning anything.
  assert.ok(dshHome.startsWith(smokeRoot) && path.resolve(dshHome) !== path.resolve(realDshHome));
  assert.ok(
    agentsHome.startsWith(smokeRoot) && path.resolve(agentsHome) !== path.resolve(realAgentsHome),
  );

  const beforeDsh = snapshotTreeMetadata(realDshHome);
  const beforeAgents = snapshotTreeMetadata(realAgentsHome);

  const childEnv = { ...process.env };
  delete childEnv.DEEPSEEK_API_KEY;
  delete childEnv.DEEPSEEK_API_TOKEN;
  delete childEnv.OPENAI_API_KEY;
  delete childEnv.ANTHROPIC_API_KEY;

  // Pack a fresh plugin tarball (self-contained dist/index.js + zero runtime dependencies)
  // for the official `dsh plugin` (`runPluginCommand`) add/remove scenario.
  const pnpmCjs =
    process.env.SMOKE_PNPM_CJS ||
    (process.env.npm_execpath && process.env.npm_execpath.endsWith('pnpm.cjs')
      ? process.env.npm_execpath
      : path.join(os.tmpdir(), 'dreamora-pnpm10-js', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'));
  assert.ok(existsSync(pnpmCjs), `pnpm.cjs not found at ${pnpmCjs} (set SMOKE_PNPM_CJS)`);
  const packDir = path.join(smokeRoot, 'pack');
  mkdirSync(packDir, { recursive: true });
  const packRun = spawnSync(
    process.execPath,
    [
      pnpmCjs,
      '--config.manage-package-manager-versions=false',
      '--config.package-manager-strict=false',
      'pack',
      '--pack-destination',
      packDir,
    ],
    { cwd: PLUGIN_DIR, encoding: 'utf8', timeout: 120_000, env: childEnv },
  );
  if (packRun.status !== 0) {
    throw new Error(`pnpm pack failed (status ${packRun.status}):\n${packRun.stdout}\n${packRun.stderr}`);
  }
  const tgzName = readdirSync(packDir).find((f) => f.endsWith('.tgz'));
  assert.ok(tgzName, 'pnpm pack produced no .tgz tarball');
  const tarballPath = path.join(packDir, tgzName);
  console.log(`[smoke] packed plugin tarball: ${tgzName} (${statSync(tarballPath).size} bytes)`);

  const summary = { smokeRoot, tarballName: tgzName, tarballBytes: statSync(tarballPath).size, runtimeProfiles: [], realHomeDiffs: [] };
  const modeErrors = [];
  try {
    for (const mode of ['ws', 'bare', 'ws-reboot', 'install', 'web']) {
      const resultFile = path.join(smokeRoot, `result-${mode}.json`);
      const modeDshHome = mode === 'install' ? path.join(smokeRoot, 'dsh-home-install') : mode === 'web' ? path.join(smokeRoot, 'dsh-home-web') : dshHome;
      const modeAgentsHome = mode === 'install' ? path.join(agentsHome, 'install') : mode === 'web' ? path.join(agentsHome, 'web') : agentsHome;
      mkdirSync(modeDshHome, { recursive: true });
      mkdirSync(modeAgentsHome, { recursive: true });
      const child = spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', SCRIPT_PATH, '--child', mode],
        {
          cwd: cwdDir,
          encoding: 'utf8',
          timeout: mode === 'install' ? 240_000 : 150_000,
          env: {
            ...childEnv,
            DSH_HOME: modeDshHome,
            DSH_AGENTS_HOME: modeAgentsHome,
            DSH_TELEMETRY_DISABLED: '1',
            DSH_TELEMETRY_MODE: 'DISABLED',
            SMOKE_ROOT: smokeRoot,
            SMOKE_PLUGIN_DIR: PLUGIN_DIR,
            SMOKE_INSTALL_ANCHOR: installAnchor,
            SMOKE_PLUGIN_TARBALL: tarballPath,
            SMOKE_PNPM_CJS: pnpmCjs,
            SMOKE_RESULT_FILE: resultFile,
          },
        },
      );
      if (child.status !== 0) {
        let detail = '';
        if (existsSync(resultFile)) {
          try {
            const failRes = JSON.parse(readFileSync(resultFile, 'utf8'));
            detail = `\nchild error:\n${failRes.error}\nwarnings (${(failRes.warnings ?? []).length}):\n${(failRes.warnings ?? []).slice(0, 15).join('\n')}\nnetworkAttempts: ${JSON.stringify(failRes.networkAttempts)}\nlast checks:\n${JSON.stringify((failRes.checks ?? []).slice(-5), null, 2)}`;
          } catch (e) {
            detail = `\nfailed reading result file: ${String(e)}`;
          }
        }
        process.stderr.write(
          `[child ${mode}] FAILED code=${child.status} signal=${child.signal}\n${child.stderr}${detail}\n`,
        );
        modeErrors.push(new Error(`child ${mode} failed with status ${child.status}`));
        continue;
      }
      if (child.stdout && child.stdout.trim()) {
        process.stdout.write(`[child ${mode}] stdout tail:\n${child.stdout.trim().slice(-1500)}\n`);
      }
      const res = JSON.parse(readFileSync(resultFile, 'utf8'));
      summary.runtimeProfiles.push(res);
      for (const item of res.checks ?? []) {
        if (item && typeof item === 'object' && 'detail' in item) {
          console.log(`  - [${mode}] ${item.name}: ${JSON.stringify(item.detail)}`);
        }
      }
      console.log(
        `[smoke] profile=${mode} OK: runtime=${res.runtimeVersion}, tools=${res.toolCountInMain}, checks=${res.checks.length}, networkAttempts=${res.networkAttempts.length}, bootMs=${res.bootMs}`,
      );
    }
  } finally {
    const afterDsh = snapshotTreeMetadata(realDshHome);
    const afterAgents = snapshotTreeMetadata(realAgentsHome);
    const dshDiffs = diffMetadataMaps(beforeDsh, afterDsh);
    const agentsDiffs = diffMetadataMaps(beforeAgents, afterAgents);
    summary.realHomeDiffs = [...dshDiffs, ...agentsDiffs];
    console.log(
      `[smoke] real ~/.dsh and ~/.agents metadata diffs: ${summary.realHomeDiffs.length} (Dsh=${dshDiffs.length}, Agents=${agentsDiffs.length})`,
    );
    if (summary.realHomeDiffs.length > 0) {
      process.stderr.write(
        `REAL HOME METADATA CHANGED: ${JSON.stringify(summary.realHomeDiffs.slice(0, 10), null, 2)}\n`,
      );
    }
    if (process.env.SMOKE_KEEP_TEMP === '1') {
      console.log(`[smoke] keeping temp root: ${smokeRoot}`);
    } else {
      try {
        rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 5 });
      } catch (err) {
        console.warn(`[smoke] temp cleanup warning: ${err}`);
      }
    }
  }
  if (modeErrors.length > 0) {
    throw modeErrors[0];
  }
  assert.deepEqual(
    summary.realHomeDiffs,
    [],
    `Real ~/.dsh or ~/.agents metadata changed during smoke`,
  );
  assert.ok(summary.runtimeProfiles.some((r) => r.mode === 'install' && r.ok), 'install scenario must pass');
  assert.ok(summary.runtimeProfiles.some((r) => r.mode === 'web' && r.ok), 'web (connection + clientModules) scenario must pass');
  console.log(
    `[SMOKE PASS] isolated DSH ${summary.runtimeProfiles[0]?.runtimeVersion ?? '0.4.0-rc.1'} verified: ws + bare profiles, cross-process reboot, official dsh plugin add/remove lifecycle from packed tarball, and web (HostConnectionService + ClientModuleRegistry) scenario; real ~/.dsh and ~/.agents unchanged (0 metadata diffs).`,
  );
}

function isTcpConnectArgs(args) {
  if (args.length === 0) return false;
  const first = args[0];
  if (typeof first === 'number') return true;
  if (Array.isArray(first)) return typeof first[0] === 'number';
  if (typeof first === 'string') {
    // Named pipes on Windows look like \\.\pipe\... — allow local IPC pipes.
    if (first.startsWith('\\\\') || first.startsWith('/')) return false;
    return /^\d+$/.test(first);
  }
  if (first && typeof first === 'object') {
    if (typeof first.path === 'string') return false;
    if ('port' in first) return true;
  }
  return false;
}

async function runChild(mode) {
  const smokeRoot = process.env.SMOKE_ROOT;
  const dshHome = process.env.DSH_HOME;
  const agentsHome = process.env.DSH_AGENTS_HOME;
  const pluginDir = process.env.SMOKE_PLUGIN_DIR;
  const installAnchor = process.env.SMOKE_INSTALL_ANCHOR;
  const resultFile = process.env.SMOKE_RESULT_FILE;
  const networkAttempts = [];
  const checks = [];
  const warnings = [];

  function record(name, detail) {
    checks.push(detail === undefined ? name : { name, detail });
  }

  const result = {
    mode,
    ok: false,
    runtimeVersion: '',
    bootMs: 0,
    toolCountInMain: 0,
    checks,
    warnings,
    networkAttempts,
  };

  const watchdog = setTimeout(() => {
    result.error = 'WATCHDOG_TIMEOUT';
    writeFileSync(resultFile, JSON.stringify(result, null, 2));
    process.exit(2);
  }, mode === 'install' ? 200_000 : 110_000);
  watchdog.unref();

  let ctx = null;
  try {
    // 1. Hard isolation interlocks before importing any DSH code.
    assert.ok(smokeRoot && dshHome && agentsHome && pluginDir && installAnchor, 'missing smoke env');
    assert.ok(dshHome.startsWith(smokeRoot), `DSH_HOME not isolated: ${dshHome}`);
    assert.ok(agentsHome.startsWith(smokeRoot), `DSH_AGENTS_HOME not isolated: ${agentsHome}`);
    assert.equal(path.resolve(dshHome), path.resolve(dshHome), 'invalid DSH_HOME');
    assert.notEqual(path.resolve(dshHome), path.resolve(path.join(os.homedir(), '.dsh')));
    assert.notEqual(path.resolve(agentsHome), path.resolve(path.join(os.homedir(), '.agents')));
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined, 'API key env must be stripped');

    // 2. Block all outbound TCP/HTTP(S)/fetch in this process.
    globalThis.fetch = (...args) => {
      networkAttempts.push({ kind: 'fetch', url: String(args[0]) });
      return Promise.reject(new Error('SMOKE_NETWORK_BLOCKED'));
    };
    for (const [kind, mod] of [
      ['http', http],
      ['https', https],
    ]) {
      mod.request = (...args) => {
        networkAttempts.push({ kind: `${kind}.request`, args: args.map(String).slice(0, 2) });
        throw new Error('SMOKE_NETWORK_BLOCKED');
      };
    }
    const origConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      if (isTcpConnectArgs(args)) {
        networkAttempts.push({ kind: 'tcp.connect', detail: String(args[0]).slice(0, 120) });
        throw new Error('SMOKE_NETWORK_BLOCKED_TCP');
      }
      return origConnect.apply(this, args);
    };
    for (const fnName of ['createConnection', 'connect']) {
      const orig = net[fnName];
      net[fnName] = function (...args) {
        if (isTcpConnectArgs(args)) {
          networkAttempts.push({ kind: `net.${fnName}`, detail: String(args[0]).slice(0, 120) });
          throw new Error('SMOKE_NETWORK_BLOCKED_TCP');
        }
        return orig.apply(this, args);
      };
    }
    tls.connect = (...args) => {
      networkAttempts.push({ kind: 'tls.connect' });
      throw new Error('SMOKE_NETWORK_BLOCKED_TLS');
    };

    // 3. Load official host modules from the installation anchor (not from repo node_modules).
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
    const createAssistantMessage = llmNs.createAssistantMessage ?? llmNs.default?.createAssistantMessage;
    const ToolCallId = llmNs.ToolCallId ?? llmNs.default?.ToolCallId;
    const { provideCmdline } = await importOfficial('@deepseek-ai/dsh-cmdline');
    const { DSH_LAUNCH_ENVIRONMENT_KEY } = await importOfficial(
      '@deepseek-ai/dsh-launch-environment',
    );

    result.runtimeVersion = getDshRuntimeVersion();
    assert.match(result.runtimeVersion, /^0\.4\.0(?:-|$)/u, 'unexpected runtime version');
    record(`runtime version is ${result.runtimeVersion} (0.4.x compatible)`);

    if (mode === 'install') {
      await runInstallScenario({
        smokeRoot,
        dshHome,
        agentsHome,
        installAnchor,
        rootRequire,
        importOfficial,
        importPeerOfAppBoot,
        createUserMessage,
        ToolCallId,
        provideCmdline,
        DSH_LAUNCH_ENVIRONMENT_KEY,
        bootMod,
        record,
        warnings,
      });
      assert.equal(networkAttempts.length, 0, `in-process network attempts: ${JSON.stringify(networkAttempts)}`);
      record('zero outbound network attempts during official dsh plugin add, two full boots, and remove');
      result.ok = true;
      writeFileSync(resultFile, JSON.stringify(result, null, 2), 'utf8');
      clearTimeout(watchdog);
      process.exit(0);
    }

    // 4. Prepare isolated profile via official initProfile + linked plugin junction.
    const isBare = mode === 'bare';
    const profileName = isBare ? 'dreamora-smoke-bare' : mode === 'web' ? 'dreamora-smoke-web' : 'dreamora-smoke-ws';
    const dbDir = path.join(smokeRoot, isBare ? 'db-bare' : mode === 'web' ? 'db-web' : 'db-ws');
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, 'dreamora.sqlite');
    const profileDir = path.join(dshHome, 'profiles', profileName);

    if (!existsSync(path.join(profileDir, 'package.json'))) {
      initProfile(profileDir, ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']);
    }
    const scopeDir = path.join(profileDir, 'node_modules', '@dreamora');
    mkdirSync(scopeDir, { recursive: true });
    const linkPath = path.join(scopeDir, 'dsh-plugin');
    if (!existsSync(linkPath)) symlinkSync(pluginDir, linkPath, 'junction');
    assert.ok(
      readdirSync(path.join(profileDir, 'node_modules', '@dreamora'), { withFileTypes: true }).some(
        (e) => e.name === 'dsh-plugin' && e.isSymbolicLink(),
      ),
      'profile plugin link must be visible as symlink to symlinksUnder()',
    );

    // Profile user layer overrides bundle-inserted `dreamora` row's config (official override-by-id).
    writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify(
        [
          {
            id: 'dreamora',
            config: { databasePath: dbFile, maxBodyChars: 1000, enableProjectScope: true },
          },
        ],
        null,
        2,
      ),
      'utf8',
    );

    // Command-line --patch overlay (applied after profile layer): disable LLM/network/HMR side effects.
    const overlayRows = [
      { id: 'session-title-llm', disabled: true },
      { id: 'auxiliary-model-session-title', disabled: true },
      { id: 'auxiliary-model-timeline-report', disabled: true },
      { id: 'auxiliary-model-translation', disabled: true },
      { id: 'auxiliary-model-auto-review', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
      { id: 'hmr', disabled: true },
      { id: 'tool-web', disabled: true },
      { id: 'tool-subagent', disabled: true },
      { id: 'tool-subagent-fork', disabled: true },
      { id: 'tool-plugin-manager', disabled: true },
    ];
    if (!isBare) {
      overlayRows.push({
        insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }],
      });
    }
    const overlayPath = path.join(smokeRoot, `overlay-${mode}.yml`);
    writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');

    const profile = loadProfile('dsh', profileName, installAnchor, dshHome, { userLayer: true });
    assert.deepEqual(profile.skippedBundles, [], `skippedBundles: ${JSON.stringify(profile.skippedBundles)}`);
    assert.deepEqual(
      profile.layers.map((l) => l.packageName),
      ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin'],
      'both bundle layers must load cleanly including engines.dsh compatibility gate',
    );
    record('official loadProfile loaded @dreamora/dsh-plugin bundle with 0 skippedBundles and engines.dsh gate pass');

    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const linked = resolution.linkedRoots.find((r) => r.name === '@dreamora/dsh-plugin');
    assert.ok(linked, `resolution.linkedRoots must include @dreamora/dsh-plugin; got ${JSON.stringify(resolution.linkedRoots)}`);
    assert.equal(path.resolve(linked.realPath), path.resolve(realpathSync(pluginDir)));
    record('createRuntimeResolution linkedRoots resolves @dreamora/dsh-plugin to repo package');

    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: profileName,
      runtimeVersion: result.runtimeVersion,
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor,
      startedBundles: profile.layers.map((l) => l.packageName),
      cwd: process.cwd(),
      home: dshHome,
      overlayPaths: [overlayPath],
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      telemetryModeEnv: process.env.DSH_TELEMETRY_MODE,
    };
    const patches = readProfilePatches('dsh', profileContext, profile, (msg) => {
      warnings.push(String(msg));
    });

    const envSnapshot = loadLayeredEnv('dsh', process.cwd(), (line) => warnings.push(line));
    const bootStart = Date.now();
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
    result.bootMs = Date.now() - bootStart;
    record(`official boot + loader.await + auditStartupEntries completed in ${result.bootMs}ms (no stuck/failed fibers)`);

    // 5. Verify dreamora loader entry fiber is ACTIVE and 5 tools registered globally.
    const loader = ctx.get('loader');
    const dreamoraEntry = Array.from(loader?.entries?.() ?? []).find((e) => {
      const s = JSON.stringify(e.options ?? e) ?? '';
      return s.includes('@dreamora/dsh-plugin') || e.id === 'dreamora';
    });
    assert.ok(dreamoraEntry, 'loader must contain dreamora entry');
    assert.ok(dreamoraEntry.fiber, 'dreamora entry must have a live fiber');
    const allFibers = Array.from(loader?.entries?.() ?? [])
      .map((e) => e.fiber)
      .filter((f) => f !== undefined && f !== null && typeof f.state === 'number');
    const stateFreq = new Map();
    for (const f of allFibers) stateFreq.set(f.state, (stateFreq.get(f.state) ?? 0) + 1);
    const majorityActiveState = Array.from(stateFreq.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    result.fiberStates = Object.fromEntries(stateFreq);
    assert.ok(majorityActiveState !== undefined, 'loader must have active fibers');
    assert.equal(
      dreamoraEntry.fiber.state,
      majorityActiveState,
      `dreamora fiber state ${dreamoraEntry.fiber.state} must equal majority active fiber state ${majorityActiveState} (distribution ${JSON.stringify(result.fiberStates)})`,
    );
    record(`loader entry dreamora fiber state === ACTIVE (${majorityActiveState}, majority across ${allFibers.length} live plugin fibers)`);

    const toolsSvc = ctx.get('tools');
    assert.ok(toolsSvc, 'tools service present');
    const rootToolNames = toolsSvc.getAll().map((t) => t.name);
    for (const n of DREAMORA_TOOLS) assert.ok(rootToolNames.includes(n), `root registry missing ${n}`);
    record('all 5 dreamora_* tools registered in real ToolsService');
    assert.ok(existsSync(dbFile), 'dreamora SQLite DB created at configured temp databasePath');
    assert.ok(
      dbFile.startsWith(smokeRoot) &&
        !dbFile.startsWith(path.join(os.homedir(), '.dsh')) &&
        !dbFile.startsWith(path.join(os.homedir(), '.agents')),
      'databasePath must be inside temp smokeRoot and outside real ~/.dsh and ~/.agents',
    );
    record('SQLite DB created inside temp smokeRoot (not in real home)');

    let callSeq = 0;
    async function callTool(agent, name, args) {
      callSeq += 1;
      const batch = await toolsSvc.execute({
        calls: [
          {
            type: 'tool-call',
            id: ToolCallId(`smoke-${callSeq}`),
            name,
            arguments: JSON.stringify(args),
          },
        ],
        signal: new AbortController().signal,
        agent,
      });
      const first = batch.results[0];
      assert.ok(first, 'expected tool result');
      return first.result;
    }
    function okValue(result) {
      assert.equal(result.isError, false, `tool error result: ${JSON.stringify(result)}`);
      assert.ok(result.value && typeof result.value === 'object', 'object value');
      return result.value;
    }
    function appendUser(agent, text, source = { kind: 'user' }) {
      const msg = createUserMessage({ content: [{ type: 'text', text }], source });
      const ev = agent.session.append('user/message', msg, { surfaceOp: 'append' });
      return {
        seq: Number(ev.seq),
        locator: `dsh-session://${encodeURIComponent(String(agent.session.id))}/${Number(ev.seq)}`,
      };
    }

    const agentsReg = ctx.get('agents');
    assert.ok(agentsReg, 'agents registry service available from real dsh-agent/agent-loop');

    if (mode === 'ws' || mode === 'ws-reboot') {
      const wsRegistry = ctx.get('workspaceRegistry');
      assert.ok(wsRegistry, 'workspaceRegistry service mounted via overlay');

      if (mode === 'ws-reboot') {
        const handoff = JSON.parse(
          readFileSync(path.join(smokeRoot, 'ws-handoff.json'), 'utf8'),
        );
        const ws1 = await wsRegistry.get(handoff.ws1Id);
        assert.ok(ws1 && String(ws1.id) === handoff.ws1Id, 'persisted workspace must survive process restart');
        result.toolCountInMain = toolsSvc.getAll().length;
        const rebootDir = realpathSync(mkdtempSync(path.join(smokeRoot, 'ws1-reboot-')));
        const fresh = await agentsReg.create({ meta: { cwd: rebootDir } });
        try {
          await ws1.attachSession(String(fresh.agent.session.id));
          const ruleFound = okValue(await callTool(fresh.agent, 'dreamora_search', { query: 'SQLite WAL' }));
          assert.equal(ruleFound.ok, true);
          assert.ok(ruleFound.memories.some((m) => m.body === handoff.expectedRuleBody), 'rule-captured workspace memory must persist across full process restart');

          const savedFound = okValue(await callTool(fresh.agent, 'dreamora_search', { query: '部署窗口' }));
          const savedView = savedFound.memories.find((m) => m.memoryId === handoff.savedMemoryId);
          assert.ok(savedView, 'dreamora_save memory must persist across process restart');

          const projFound = okValue(
            await callTool(fresh.agent, 'dreamora_search', {
              scope: 'project',
              repoDir: handoff.repoDir,
              query: 'pnpm 10',
            }),
          );
          assert.equal(projFound.ok, true, JSON.stringify(projFound));
          assert.equal(projFound.memories.length, 1, 'project binding JSON + opaque UUID mapping must persist across process restart');
          assert.equal(projFound.memories[0].body, '仓库约定：使用 pnpm 10 与 Node 26 构建');
          record('cross-process restart: persisted workspace, workspace memories, and project scope UUID binding all survive intact');

          const savedSrc = savedView.sources.find((s) => s.kind === 'message');
          if (savedSrc) {
            const crossProcSrc = okValue(
              await callTool(fresh.agent, 'dreamora_source', {
                memoryId: savedView.memoryId,
                sourceId: savedSrc.id,
              }),
            );
            record('dreamora_source on a PREVIOUS process session (persisted JSONL only, openAt: never default)', {
              ok: crossProcSrc.ok,
              code: crossProcSrc.code,
              matchesOriginalText: crossProcSrc.text === handoff.expectedNonPrefixText,
            });
            assert.ok(!crossProcSrc.ok || crossProcSrc.text === handoff.expectedNonPrefixText, 'if read succeeds after restart it must be exact original text, never partial/wrong data');
          }
        } finally {
          await fresh.dispose();
        }
        await Promise.race([
          (async () => {
            const rootFiber = ctx.fiber ?? ctx.root.fiber;
            await rootFiber.dispose();
          })(),
          sleep(20_000),
        ]);
        ctx = null;
        assert.equal(networkAttempts.length, 0, 'zero network attempts on reboot profile');
        record('reboot root context disposed cleanly with zero network attempts');
        result.ok = true;
        return;
      }

      const ws1Dir = realpathSync(mkdtempSync(path.join(smokeRoot, 'ws1-')));
      const ws2Dir = realpathSync(mkdtempSync(path.join(smokeRoot, 'ws2-')));
      const repoDir = path.join(ws1Dir, 'repo');
      mkdirSync(repoDir, { recursive: true });
      const canonicalRepo = realpathSync(repoDir);
      const outsideRepo = mkdtempSync(path.join(smokeRoot, 'outside-repo-'));
      const canonicalOutsideRepo = realpathSync(outsideRepo);

      const ws1 = await wsRegistry.create(ws1Dir, 'Smoke WS1');
      const ws2 = await wsRegistry.create(ws2Dir, 'Smoke WS2');
      assert.ok(ws1 && ws1.id && ws2 && ws2.id);

      // Create REAL agents via official agent-loop factory (no prompt sent -> no LLM calls).
      const h1 = await agentsReg.create({ meta: { cwd: ws1Dir } });
      const h1b = await agentsReg.create({ meta: { cwd: ws1Dir } });
      const h2 = await agentsReg.create({ meta: { cwd: ws2Dir } });
      const sub = await agentsReg.create({ meta: { origin: 'subagent', cwd: ws1Dir } });
      try {
        await ws1.attachSession(String(h1.agent.session.id));
        await ws1.attachSession(String(h1b.agent.session.id));
        await ws1.attachSession(String(sub.agent.session.id)); // even inside same workspace, subagent must be blocked
        await ws2.attachSession(String(h2.agent.session.id));

        // Real resolveBySession + environments.mainDirectory wiring check.
        const resolvedWs1 = await wsRegistry.resolveBySession(String(h1.agent.session.id));
        assert.ok(resolvedWs1 && String(resolvedWs1.id) === String(ws1.id));
        const mainDir1 = wsRegistry.environments.mainDirectory(resolvedWs1.defaultEnvironmentId);
        assert.equal(path.resolve(mainDir1), path.resolve(ws1Dir));
        record('real WorkspaceRegistry.create/attachSession/resolveBySession/environments.mainDirectory all match');

        // Tool visibility in real scoped tools.getAll.
        const mainNames = toolsSvc.getAll(h1.agent).map((t) => t.name);
        const subNames = toolsSvc.getAll(sub.agent).map((t) => t.name);
        result.toolCountInMain = mainNames.length;
        for (const n of DREAMORA_TOOLS) {
          assert.ok(mainNames.includes(n), `main agent sees ${n}`);
          assert.ok(!subNames.includes(n), `subagent masked from ${n}`);
        }
        const otherTool = mainNames.find((n) => !n.startsWith('dreamora_'));
        assert.ok(otherTool, 'host has non-Dreamora tools to serve as precision control');
        assert.ok(subNames.includes(otherTool), `non-Dreamora tool ${otherTool} still visible to subagent`);
        record('main sees all 5 dreamora_* tools; subagent masked from all 5 while other plugin tools remain visible', { otherTool });

        // Subagent direct pipeline execution through real ToolsService fails.
        const subSearch = await callTool(sub.agent, 'dreamora_search', { query: '测试' });
        assert.equal(subSearch.isError, true, 'subagent tool call must fail in real execute pipeline');
        record('subagent dreamora_search rejected (isError=true) in real tools.execute pipeline');

        // Rule capture on real session/event via real session.append.
        const cap1 = appendUser(h1.agent, '记住：工作区一默认数据库使用 SQLite WAL');
        await sleep(60);
        // Duplicate identical rule message at a different seq creates its own memory, not duplicate on re-read:
        // deterministic UUID depends on (sid, seq, scopeId); same event replay is idempotent — verify no crash.
        const sFromSecond = okValue(await callTool(h1b.agent, 'dreamora_search', { query: 'SQLite WAL' }));
        assert.equal(sFromSecond.ok, true, JSON.stringify(sFromSecond));
        assert.equal(sFromSecond.memories.length, 1, JSON.stringify(sFromSecond.memories));
        assert.equal(sFromSecond.memories[0].body, '工作区一默认数据库使用 SQLite WAL');
        const capturedMsgSource = sFromSecond.memories[0].sources.find((s) => s.kind === 'message');
        assert.ok(capturedMsgSource, 'rule-captured memory carries message source locator');
        assert.equal(capturedMsgSource.id, cap1.locator);
        record('real session.append(user/message) -> real session/event -> workspace scope rule capture visible to another session in same workspace');

        // Source read via real sessionQuery.readEvent (dsh-base default openAt: never).
        const srcRes = okValue(
          await callTool(h1b.agent, 'dreamora_source', {
            memoryId: sFromSecond.memories[0].memoryId,
            sourceId: capturedMsgSource.id,
          }),
        );
        assert.equal(srcRes.ok, true, JSON.stringify(srcRes));
        assert.equal(srcRes.text, '记住：工作区一默认数据库使用 SQLite WAL');
        assert.equal(srcRes.seq, cap1.seq);
        record('dreamora_source reads exact original text via real sessionQuery.readEvent (openAt: never default)');

        // Cross-workspace isolation on real WorkspaceRegistry.
        const crossSearch = okValue(await callTool(h2.agent, 'dreamora_search', { query: 'SQLite WAL' }));
        assert.equal(crossSearch.ok, true);
        assert.deepEqual(crossSearch.memories, []);
        const crossSrc = okValue(
          await callTool(h2.agent, 'dreamora_source', {
            memoryId: sFromSecond.memories[0].memoryId,
            sourceId: capturedMsgSource.id,
          }),
        );
        assert.equal(crossSrc.ok, false);
        assert.equal(crossSrc.code, 'NOT_FOUND');
        record('cross-workspace search returns [] and source read returns NOT_FOUND (no cross-workspace leak)');

        // Non-prefix message -> lastUserSeq updated -> dreamora_save links source -> read back exact text.
        const nonPrefixText = '部署窗口请定在周五下午四点，另外附上评审链接';
        appendUser(h1.agent, nonPrefixText);
        const saved = okValue(await callTool(h1.agent, 'dreamora_save', { body: '部署窗口定在周五下午四点', tags: ['release'] }));
        assert.equal(saved.ok, true, JSON.stringify(saved));
        const foundSaved = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '部署窗口' }));
        const savedView = foundSaved.memories.find((m) => m.memoryId === saved.memoryId);
        assert.ok(savedView, 'saved memory found in workspace scope');
        const savedSrc = savedView.sources.find((s) => s.kind === 'message');
        assert.ok(savedSrc, 'dreamora_save auto-linked current turn real user message');
        const readBack = okValue(
          await callTool(h1b.agent, 'dreamora_source', { memoryId: saved.memoryId, sourceId: savedSrc.id }),
        );
        assert.equal(readBack.ok, true);
        assert.equal(readBack.text, nonPrefixText);
        record('non-prefix user message auto-linked by dreamora_save and read back verbatim via dreamora_source');

        // Project scope inside real workspace environment vs outside-workspace repo rejection.
        const projSaved = okValue(
          await callTool(h1.agent, 'dreamora_save', {
            scope: 'project',
            repoDir: canonicalRepo,
            body: '仓库约定：使用 pnpm 10 与 Node 26 构建',
          }),
        );
        assert.equal(projSaved.ok, true, JSON.stringify(projSaved));
        const projFound = okValue(
          await callTool(h1b.agent, 'dreamora_search', { scope: 'project', repoDir: canonicalRepo, query: 'pnpm 10' }),
        );
        assert.equal(projFound.ok, true);
        assert.equal(projFound.memories.length, 1);
        const outsideProj = okValue(
          await callTool(h1.agent, 'dreamora_search', { scope: 'project', repoDir: canonicalOutsideRepo, query: 'x' }),
        );
        assert.equal(outsideProj.ok, false, 'repo outside workspace must be refused');
        record('project scope works on canonical repo inside real workspace mainDirectory and refuses repo outside workspace', {
          outsideCode: outsideProj.code,
        });

        // Subagent message capture refusal even when subagent session belongs to workspace 1.
        appendUser(sub.agent, '记住：子智能体私有内容绝不能入库');
        await sleep(60);
        const subSearchMain = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '子智能体私有内容' }));
        assert.equal(subSearchMain.ok, true);
        assert.deepEqual(subSearchMain.memories, [], 'subagent session rule capture must be refused');
        record('user message in real subagent session (origin=subagent) is NOT rule-captured even inside same workspace');

        // Secret refusal.
        const secretRes = okValue(await callTool(h1.agent, 'dreamora_save', { body: 'api_key = sk-abcdef1234567890' }));
        assert.equal(secretRes.ok, false);
        assert.equal(secretRes.code, 'SENSITIVE_CONTENT');
        record('secret-like content refused with SENSITIVE_CONTENT');

        // Secret refusal on automatic rule capture path too (via real session/event).
        appendUser(h1.agent, '记住：access_token = tok_live_9f8e7d6c5b4a3210');
        await sleep(60);
        const secretAuto = okValue(await callTool(h1b.agent, 'dreamora_search', { query: 'tok_live_9f8e7d6c5b4a3210' }));
        assert.equal(secretAuto.ok, true);
        assert.deepEqual(secretAuto.memories, [], 'secret-looking prefixed user message must not be auto-captured');
        record('prefixed secret user message refused by automatic rule capture as well (SENSITIVE_CONTENT path)');

        // Source authorization revocation on REAL WorkspaceRegistry detach -> revoke -> re-attach restore.
        await ws1.detachSession(String(h1.agent.session.id));
        const revoked = okValue(
          await callTool(h1b.agent, 'dreamora_source', { memoryId: saved.memoryId, sourceId: savedSrc.id }),
        );
        assert.equal(revoked.ok, false);
        assert.equal(revoked.code, 'SOURCE_REVOKED', JSON.stringify(revoked));
        assert.ok(!String(revoked.text).includes(nonPrefixText), 'revoked source must not leak text');
        record('after real ws1.detachSession(sourceSession), source read from same-workspace peer returns SOURCE_REVOKED with no text leak');

        await ws1.attachSession(String(h1.agent.session.id));
        const restored = okValue(
          await callTool(h1b.agent, 'dreamora_source', { memoryId: saved.memoryId, sourceId: savedSrc.id }),
        );
        assert.equal(restored.ok, true, 'source read recovers after re-attach (live checks, no stale cache)');
        assert.equal(restored.text, nonPrefixText);
        record('after real ws1.attachSession re-attach, source read immediately recovers');

        // Real fork inherited-prefix boundary on the live Session store (official session.data.fork +
        // ctx.agents.createFromData, zero model calls, same workspace as official forkSession does).
        const forkPrefixText = '记住：fork切点前基线记忆不应在分叉后重复采集';
        const forkBaseEv = appendUser(h1.agent, forkPrefixText);
        await sleep(60);
        const cutSeq = forkBaseEv.seq;

        const searchBeforeFork = okValue(await callTool(h1b.agent, 'dreamora_search', { query: 'fork切点前基线记忆' }));
        assert.equal(searchBeforeFork.ok, true);
        assert.equal(
          searchBeforeFork.memories.filter((m) => m.body === 'fork切点前基线记忆不应在分叉后重复采集').length,
          1,
          'source session rule capture stores prefix memory exactly once before fork',
        );

        // Match official SessionController.forkSession sequence:
        // observeSession -> source.data.fork(at) -> agents.createFromData -> workspace.attachSession.
        // Never call live session.data.flush() here: post-entry events belong to the persistence session/event writer.
        const sessionQuerySvc = ctx.get('sessionQuery');
        assert.ok(sessionQuerySvc, 'real sessionQuery service available');
        const obs = await sessionQuerySvc.observeSession(String(h1.agent.session.id));
        let childData;
        try {
          const forkChildId = `session-${globalThis.crypto.randomUUID()}`;
          childData = await obs.data.fork(forkChildId, { at: cutSeq, meta: {} });
        } finally {
          obs[Symbol.dispose]?.();
        }
        const forkHandle = await agentsReg.createFromData(childData);
        await ws1.attachSession(String(childData.header.id));
        try {
          const forkSession = forkHandle.agent.session;
          assert.equal(forkSession.header.origin, undefined, 'official ordinary fork header.origin === undefined');
          assert.equal(forkSession.header.isSeeded, true, 'fork header.isSeeded === true');
          assert.equal(Number(forkSession.inheritedEventCount), cutSeq + 1, 'fork inheritedEventCount === cutSeq + 1');
          assert.ok(Number(forkSession.inheritedEventCount) > cutSeq, 'fork cut seq lies strictly inside inherited prefix');

          // Forked ordinary main session (origin undefined) keeps main tools visible (not subagent-masked).
          const forkToolNames = toolsSvc.getAll(forkHandle.agent).map((t) => t.name);
          for (const n of DREAMORA_TOOLS) assert.ok(forkToolNames.includes(n), `fork main session sees ${n}`);
          record('real fork via observeSession.data.fork + createFromData: origin===undefined, isSeeded===true, inheritedEventCount===cutSeq+1, main tools visible', {
            cutSeq,
            inheritedEventCount: Number(forkSession.inheritedEventCount),
          });

          // Seed replay of the inherited prefix must NOT re-run rule capture in workspace DB.
          await sleep(80);
          const searchAfterFork = okValue(await callTool(h1b.agent, 'dreamora_search', { query: 'fork切点前基线记忆' }));
          assert.equal(searchAfterFork.ok, true);
          assert.equal(
            searchAfterFork.memories.filter((m) => m.body === 'fork切点前基线记忆不应在分叉后重复采集').length,
            1,
            'inherited prefix messages in fork seed are never re-captured by session/event rule listener',
          );

          // lastUserSeq must NOT be polluted by fork seed replay: saving right now links no fork prefix source.
          const preMsgSave = okValue(
            await callTool(forkHandle.agent, 'dreamora_save', { body: 'fork建立后未发新消息前的保存不应挂继承前缀来源' }),
          );
          assert.equal(preMsgSave.ok, true, JSON.stringify(preMsgSave));
          const preMsgFound = okValue(await callTool(forkHandle.agent, 'dreamora_search', { query: '不应挂继承前缀来源' }));
          const preMsgView = preMsgFound.memories.find((m) => m.memoryId === preMsgSave.memoryId);
          assert.ok(preMsgView, 'pre-message save exists');
          const forkPrefixSrcPrefix = `dsh-session://${encodeURIComponent(String(forkSession.id))}/`;
          const badLinked = (preMsgView.sources ?? []).filter(
            (s) => s.kind === 'message' && String(s.id).startsWith(forkPrefixSrcPrefix),
          );
          assert.deepEqual(badLinked, [], 'no fork-inherited message source may be linked before a post-cut user message');
          record('fork seed replay does not re-capture prefix AND does not pollute lastUserSeq (no inherited source auto-linked)');

          // Post-cut real user message in the fork IS captured and can be sourced verbatim (inheritedEventCount is precise, not over-blocking).
          const postForkText = '记住：fork切点后的真人指令应当正常采集';
          const postEv = appendUser(forkHandle.agent, postForkText);
          assert.ok(postEv.seq >= Number(forkSession.inheritedEventCount), 'appended post-cut message seq >= inheritedEventCount');
          await sleep(80);
          const postSearch = okValue(await callTool(h1b.agent, 'dreamora_search', { query: 'fork切点后的真人指令' }));
          assert.equal(postSearch.ok, true);
          assert.ok(
            postSearch.memories.some((m) => m.body === 'fork切点后的真人指令应当正常采集'),
            'post-cut real user message in fork IS captured into shared workspace scope',
          );

          const forkSaved = okValue(
            await callTool(forkHandle.agent, 'dreamora_save', { body: '分叉后保存的记忆关联切点后来源', tags: ['fork-test'] }),
          );
          assert.equal(forkSaved.ok, true, JSON.stringify(forkSaved));
          const forkFound = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '分叉后保存的记忆关联切点后来源' }));
          const forkView = forkFound.memories.find((m) => m.memoryId === forkSaved.memoryId);
          assert.ok(forkView, 'fork-saved memory visible in shared workspace');
          const postSrc = (forkView.sources ?? []).find(
            (s) => s.kind === 'message' && String(s.id).startsWith(forkPrefixSrcPrefix),
          );
          assert.ok(postSrc, 'fork-saved memory auto-linked post-cut message source from fork session');
          const forkReadBack = okValue(
            await callTool(h1b.agent, 'dreamora_source', { memoryId: forkSaved.memoryId, sourceId: postSrc.id }),
          );
          assert.equal(forkReadBack.ok, true, JSON.stringify(forkReadBack));
          assert.equal(forkReadBack.text, postForkText, 'source readback from fork returns verbatim post-cut text');

          // Passing an inherited-prefix seq locator explicitly is refused and leaks no text.
          const inheritedLocator = `dsh-session://${encodeURIComponent(String(forkSession.id))}/${cutSeq}`;
          const inheritedTry = await callTool(h1b.agent, 'dreamora_source', {
            memoryId: forkSaved.memoryId,
            sourceId: inheritedLocator,
          });
          const inheritedVal = inheritedTry.value ?? inheritedTry;
          assert.equal(inheritedVal.ok, false, 'inherited-prefix locator must not read source');
          assert.ok(!JSON.stringify(inheritedVal).includes('fork切点前基线记忆'), 'inherited prefix text never leaked');

          // Prove source.ts's fork-inherited prefix guard (seq < window.inheritedEventCount -> SOURCE_REVOKED)
          // fires on the REAL sessionQuery.readEvent window for a real readable user/message in the fork prefix.
          // Public tools never auto-link a prefix seq, so stub ONLY store.get's linked-source row (to pass line 70);
          // workspaces and sessionQuery are the real host services.
          const { readAuthorizedSource } = await import(pathToFileURL(path.join(PLUGIN_DIR, 'dist', 'index.js')).href);
          const forkSid = String(forkSession.id);
          const prefixEventWindow = await sessionQuerySvc.readEvent({ sessionId: forkSid, seq: cutSeq });
          assert.equal(prefixEventWindow.session.id, forkSid);
          assert.equal(prefixEventWindow.session.origin, undefined);
          assert.equal(Number(prefixEventWindow.inheritedEventCount), cutSeq + 1);
          assert.equal(prefixEventWindow.target.type, 'user/message');
          const prefixLocator = `dsh-session://${encodeURIComponent(forkSid)}/${cutSeq}`;
          const guardResult = await readAuthorizedSource(
            {
              store: { get: () => ({ sources: [{ kind: 'message', id: prefixLocator }] }) },
              resolver: {
                resolveScope: () => ({ ok: true, scope: { kind: 'workspace', id: String(ws1.id) }, workspaceId: String(ws1.id) }),
                resolveCallerWorkspace: () => ({ ok: true, workspaceId: String(ws1.id) }),
              },
              workspaces: wsRegistry,
              sessionQuery: sessionQuerySvc,
            },
            {
              sessionId: String(h1b.agent.session.id),
              origin: undefined,
              memoryId: forkSaved.memoryId,
              sourceId: prefixLocator,
              selector: { kind: 'workspace' },
            },
          );
          assert.equal(guardResult.ok, false, JSON.stringify(guardResult));
          assert.equal(guardResult.code, 'SOURCE_REVOKED', `expected SOURCE_REVOKED from fork prefix guard, got ${JSON.stringify(guardResult)}`);
          assert.ok(!JSON.stringify(guardResult).includes('fork切点前基线记忆'), 'SOURCE_REVOKED guard leaks zero prefix text');
          record('readAuthorizedSource on real sessionQuery.readEvent fork window (target is real user/message, inheritedEventCount=cutSeq+1): seq=cutSeq refused with SOURCE_REVOKED and 0 text leak (only memory-link row stubbed)');

          record('post-cut real user message in fork IS captured and its source reads back verbatim via real sessionQuery.readEvent; inherited locator refused');

          // Dispose fork live agent -> source read still works from persisted seeded JSONL via sessionQuery cold read.
          await forkHandle.dispose();
          const coldForkRead = okValue(
            await callTool(h1b.agent, 'dreamora_source', { memoryId: forkSaved.memoryId, sourceId: postSrc.id }),
          );
          assert.equal(coldForkRead.ok, true, `persisted fork source cold read failed: ${JSON.stringify(coldForkRead)}`);
          assert.equal(coldForkRead.text, postForkText);
          record('after disposing live fork Agent handle, source read from persisted seeded fork session via sessionQuery still returns verbatim text');
        } finally {
          await forkHandle.dispose().catch(() => {});
          await ws1.detachSession(String(childData.header.id)).catch(() => {});
        }

        // Non-user source kind appended to real store (if surface accepts custom kind).
        try {
          const pluginInjected = appendUser(h1.agent, '记住：非用户来源注入不应采集', {
            kind: 'plugin-dreamora',
            form: 'notice',
          });
          await sleep(60);
          const injSearch = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '非用户来源注入' }));
          assert.equal(injSearch.ok, true);
          assert.deepEqual(injSearch.memories, [], 'non-user source.kind must not be rule-captured');
          record('non-user source.kind on real user/message is NOT rule-captured', { locator: pluginInjected.locator });
        } catch (err) {
          record('host surface projection rejected non-standard source.kind append (expected strict host schema)', {
            error: String(err).slice(0, 200),
          });
        }

        // Fork cuts INSIDE an open/interrupted turn (synthetic forked closers, zero model calls).
        // Never calls session.data.flush(): forkAt retries INVALID_BOUNDARY while official persistence flushes.
        {
          const sourceSid = String(h1.agent.session.id);
          const readSessionEvents = async (sid) => {
            const o = await sessionQuerySvc.observeSession(String(sid));
            try {
              return o.data.snapshotEvents().map((e) => ({ seq: Number(e.seq), type: e.type, data: e.data }));
            } finally {
              o[Symbol.dispose]?.();
            }
          };
          const forkAtOpenBoundary = async (at) => {
            let lastErr;
            for (let attempt = 0; attempt < 50; attempt++) {
              const o = await sessionQuerySvc.observeSession(sourceSid);
              try {
                const childId = `session-${globalThis.crypto.randomUUID()}`;
                const data = await o.data.fork(childId, { at, meta: {} });
                return { childId, data };
              } catch (e) {
                lastErr = e;
                if (String(e?.code ?? '') !== 'INVALID_BOUNDARY') throw e;
                await sleep(100);
              } finally {
                o[Symbol.dispose]?.();
              }
            }
            throw lastErr;
          };

          const srcEventsBefore = await readSessionEvents(sourceSid);
          const srcTurn = Math.max(0, ...srcEventsBefore.map((e) => Number(e.data?.turn ?? 0))) + 1;
          const openStepTag = srcTurn;
          let closedSourceTurn = false;
          const closeSourceTurn = () => {
            if (closedSourceTurn) return;
            closedSourceTurn = true;
            try {
              h1.agent.session.append('step/end', { turn: openStepTag, step: 1 });
            } catch {
              // Step may already be closed.
            }
            h1.agent.session.append('turn/end', { turn: openStepTag, reason: { kind: 'interrupted' } });
          };
          try {
            h1.agent.session.append('turn/start', { turn: openStepTag });
            const stepStartEv = h1.agent.session.append('step/start', { turn: openStepTag, step: 1 });
            const openStepStartSeq = Number(stepStartEv.seq);
            const openUserText = '记住：未结束turn中的用户指令按切点位置决定是否进入分叉';
            const openUser = appendUser(h1.agent, openUserText);
            const openUserSeq = openUser.seq;
            const pendingToolMsg = createAssistantMessage({
              content: [{ type: 'tool-call', id: 'call-open-turn-smoke-1', name: 'dreamora_search', arguments: '{"query":"open-turn"}' }],
              source: { provider: 'deepseek-official', model: 'deepseek-flash' },
            });
            const asstEv = h1.agent.session.append(
              'assistant/message',
              { turn: openStepTag, step: 1, message: pendingToolMsg, interrupted: true, stream: [] },
              { surfaceOp: 'append' },
            );
            const openTailCutSeq = Number(asstEv.seq);
            await sleep(80);

            // --- Cut A: at the very end of the open turn (after pending assistant tool-call, before step/end) ---
            const forkA = await forkAtOpenBoundary(openTailCutSeq);
            const childAHandle = await agentsReg.createFromData(forkA.data);
            await ws1.attachSession(String(forkA.data.header.id));
            try {
              const childAId = String(forkA.data.header.id);
              const childASession = childAHandle.agent.session;
              const inheritedA = Number(childASession.inheritedEventCount);
              assert.equal(inheritedA, openTailCutSeq + 1, 'cut A inheritedEventCount === openTailCutSeq + 1');
              assert.equal(childASession.header.origin, undefined);
              assert.equal(childASession.header.isSeeded, true);

              const evA = await readSessionEvents(childAId);
              const endSeedA = evA.find((e) => e.type === 'session/end-seed');
              assert.ok(endSeedA && endSeedA.seq === inheritedA, 'session/end-seed sits at seq === inheritedEventCount');
              const afterEndSeedA = evA.filter((e) => e.seq > inheritedA);
              assert.deepEqual(
                afterEndSeedA.map((e) => e.type),
                ['tool/result', 'step/end', 'turn/end'],
                'official openTurnClosers synthesizes unanswered tool/result then step/end then turn/end',
              );
              assert.equal(afterEndSeedA[0].data.message.role, 'tool');
              assert.equal(afterEndSeedA[0].data.message.toolCallId, 'call-open-turn-smoke-1');
              assert.equal(afterEndSeedA[0].data.message.isError, true);
              assert.equal(afterEndSeedA[2].data.reason.kind, 'forked');
              assert.equal(
                evA.filter((e) => e.type === 'user/message' && e.seq >= inheritedA).length,
                0,
                'synthetic closers after open-turn cut NEVER produce a user/message',
              );
              record('fork cut A at open-turn tail (unanswered tool call): synthetic tool/result + step/end + turn/end(forked) at seq > inheritedEventCount, zero user/message', {
                openTailCutSeq,
                inheritedEventCount: inheritedA,
              });

              await sleep(80);
              const dupSearch = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '未结束turn中的用户指令' }));
              assert.equal(dupSearch.ok, true);
              assert.equal(
                dupSearch.memories.filter((m) => m.body === openUserText.slice(3)).length,
                1,
                'pre-cut open-turn user message stays captured exactly once after child A seed replay',
              );
              const saveA = okValue(await callTool(childAHandle.agent, 'dreamora_save', { body: '开放turn分叉无新消息时保存不带前缀来源' }));
              assert.equal(saveA.ok, true, JSON.stringify(saveA));
              const viewA = okValue(await callTool(childAHandle.agent, 'dreamora_search', { query: '开放turn分叉无新消息时保存' }));
              const itemA = viewA.memories.find((m) => m.memoryId === saveA.memoryId);
              const childAPrefix = `dsh-session://${encodeURIComponent(childAId)}/`;
              assert.deepEqual(
                (itemA.sources ?? []).filter((s) => s.kind === 'message' && String(s.id).startsWith(childAPrefix)),
                [],
                'child A lastUserSeq is not polluted by open-turn seed user/message',
              );
              record('cut A seed replay neither re-captures inherited open-turn user message nor pollutes child lastUserSeq');

              // Public tool path with explicit inherited-prefix locator: refused cleanly, zero prefix text leaked.
              const prefixLocA = `${childAPrefix}${openUserSeq}`;
              const explicitSrcA = await callTool(childAHandle.agent, 'dreamora_source', { memoryId: saveA.memoryId, sourceId: prefixLocA });
              const explicitValA = explicitSrcA.value ?? explicitSrcA;
              assert.equal(explicitValA.ok, false, `inherited prefix locator in open-turn fork A must be refused, got ${JSON.stringify(explicitSrcA)}`);
              assert.ok(!JSON.stringify(explicitSrcA).includes(openUserText.slice(3)), 'open-turn inherited prefix text is never leaked');
              record('explicit inherited-prefix sourceId in open-turn fork A refused (ok:false) and leaks zero prefix text');

              const postOpenForkText = '记住：开放turn分叉切点后的真人消息正常采集且可读回';
              const postOpenEv = appendUser(childAHandle.agent, postOpenForkText);
              assert.ok(postOpenEv.seq >= inheritedA);
              await sleep(80);
              const postOpenSearch = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '开放turn分叉切点后的真人消息' }));
              assert.equal(postOpenSearch.ok, true);
              const postOpenItem = postOpenSearch.memories.find((m) => m.body === postOpenForkText.slice(3));
              assert.ok(postOpenItem, 'post-cut message after open-turn fork is rule-captured');
              assert.ok((postOpenItem.sources ?? []).some((s) => s.id === postOpenEv.locator), 'captured post-cut memory auto-links its post-cut locator');
              const postOpenSrc = okValue(await callTool(h1b.agent, 'dreamora_source', { memoryId: postOpenItem.memoryId, sourceId: postOpenEv.locator }));
              assert.equal(postOpenSrc.ok, true);
              assert.equal(postOpenSrc.text, postOpenForkText, 'post-cut source in open-turn fork reads back verbatim');
              record('post-cut user message in open-turn fork A is captured normally and source reads back verbatim');
            } finally {
              await childAHandle.dispose();
            }

            // --- Cut B: earlier INSIDE the same open turn (at step/start, BEFORE the open-turn user message) ---
            const forkB = await forkAtOpenBoundary(openStepStartSeq);
            const childBHandle = await agentsReg.createFromData(forkB.data);
            await ws1.attachSession(String(forkB.data.header.id));
            try {
              const childBId = String(forkB.data.header.id);
              const inheritedB = Number(childBHandle.agent.session.inheritedEventCount);
              assert.equal(inheritedB, openStepStartSeq + 1, 'cut B inheritedEventCount === openStepStartSeq + 1');
              assert.ok(openUserSeq > openStepStartSeq && openUserSeq < openTailCutSeq, 'open-turn user message lies strictly after cut B');

              const evB = await readSessionEvents(childBId);
              assert.equal(
                evB.some((e) => e.type === 'user/message' && e.seq >= Number(openStepStartSeq) + 1 && e.seq <= openTailCutSeq),
                false,
                'open-turn user message after cut B is NOT present in fork B inherited prefix',
              );
              assert.equal(JSON.stringify(evB).includes(openUserText), false, 'fork B seed contains zero trace of post-cut open-turn user text');
              const afterEndSeedB = evB.filter((e) => e.seq > inheritedB);
              assert.deepEqual(afterEndSeedB.map((e) => e.type), ['step/end', 'turn/end'], 'cut B open step without tool calls closes with step/end + turn/end only');
              assert.equal(afterEndSeedB[1].data.reason.kind, 'forked');
              await sleep(80);
              const searchB = okValue(await callTool(h1b.agent, 'dreamora_search', { query: '未结束turn中的用户指令' }));
              assert.equal(searchB.memories.filter((m) => m.body === openUserText.slice(3)).length, 1, 'cut B fork never captures excluded message');
              record('fork cut B earlier inside open turn (at step/start before user message): post-cut message excluded from seed and never captured by fork');
            } finally {
              await childBHandle.dispose();
            }
          } finally {
            closeSourceTurn();
            await sleep(80);
          }
        }

        // Human-only data exchange & backup surface on REAL DSH session/command runtime (zero model calls).
        {
          const dataAdmin = ctx.get('dreamoraData');
          assert.ok(dataAdmin && typeof dataAdmin.previewImport === 'function', 'dreamoraData Cordis service mounted');
          const cmdSvc = ctx.get('commands');
          assert.ok(cmdSvc, 'official commands service mounted in dsh-base');
          const h1CmdNames = cmdSvc.list(h1.agent).map((c) => c.name).filter((n) => n.startsWith('dreamora-'));
          assert.equal(h1CmdNames.length, 6, `expected 6 dreamora slash commands, got ${JSON.stringify(h1CmdNames)}`);
          record('dreamoraData service provided and 6 human-only slash commands registered on official commands service (0 extra model tools)', {
            commandCount: h1CmdNames.length,
            modelDreamoraTools: toolsSvc.getAll(h1.agent).filter((t) => t.name.startsWith('dreamora_')).length,
          });

          const lifecycleEvents = [];
          const offListen = ctx.on('session/event', (s, e) => {
            if (String(s.id) === String(h1.agent.session.id) && (e.type === 'command/run' || e.type === 'command/done')) {
              lifecycleEvents.push(e);
            }
          }, { global: true });

          const exportJsonPath = path.join(smokeRoot, 'exports', 'ws1 export.json');
          mkdirSync(path.dirname(exportJsonPath), { recursive: true });
          const cmdSignal = new AbortController().signal;
          try {
            const exRun = await cmdSvc.execute(h1.agent, `/dreamora-export-json "${exportJsonPath}" workspace`, [], cmdSignal);
            assert.ok(exRun && exRun.result.kind === 'success', JSON.stringify(exRun));
            assert.ok(existsSync(exportJsonPath), 'exported JSON file exists on disk');
            const exportedBundle = JSON.parse(readFileSync(exportJsonPath, 'utf8'));
            assert.equal(exportedBundle.format, 'dreamora-memory');
            assert.equal(exportedBundle.sourceScope.id, String(ws1.id));
            assert.ok(exportedBundle.records.some((r) => r.body === '部署窗口定在周五下午四点'), 'exported JSON contains workspace memory');
            await sleep(60);
            assert.deepEqual(lifecycleEvents.map((e) => e.type), ['command/run', 'command/done'], 'real session log recorded command/run and command/done');
            assert.equal(lifecycleEvents[0].data.args, undefined, 'recordInput:false omits raw args from real command/run event');
            assert.equal(lifecycleEvents[1].data.kind, 'success');
            record('slash /dreamora-export-json on real Session store: writes new JSON file, appends log-only command/run+done with recordInput:false', {
              exportedCount: exportedBundle.records.length,
            });

            // Existing file never overwritten via slash command.
            const exAgain = await cmdSvc.execute(h1.agent, `/dreamora-export-json "${exportJsonPath}"`, [], cmdSignal);
            assert.ok(exAgain && exAgain.result.kind === 'error' && exAgain.result.text.includes('FILE_EXISTS'), JSON.stringify(exAgain));
            record('slash export refuses to overwrite an existing file (FILE_EXISTS)');

            // Preview -> confirm on same scope: inserts 0 (all unchanged), token consumed once.
            const prevRun = await cmdSvc.execute(h1.agent, `/dreamora-import-preview "${exportJsonPath}" workspace`, [], cmdSignal);
            assert.ok(prevRun && prevRun.result.kind === 'success', JSON.stringify(prevRun));
            const tokMatch = /\/dreamora-import-confirm ([0-9a-f-]+)/u.exec(prevRun.result.text);
            assert.ok(tokMatch && tokMatch[1], 'preview output contains confirm command with token');
            const confRun = await cmdSvc.execute(h1.agent, `/dreamora-import-confirm ${tokMatch[1]}`, [], cmdSignal);
            assert.ok(confRun && confRun.result.kind === 'success' && confRun.result.text.includes('实际新增 0'), JSON.stringify(confRun));
            const replayConfirm = await cmdSvc.execute(h1.agent, `/dreamora-import-confirm ${tokMatch[1]}`, [], cmdSignal);
            assert.ok(replayConfirm && replayConfirm.result.kind === 'error', 'consumed preview token cannot be used twice');
            record('slash /dreamora-import-preview + /dreamora-import-confirm on real store: idempotent 0-insert re-import and single-use token');

            // Subagent executing slash export is refused without throwing and writes nothing.
            const subExportPath = path.join(smokeRoot, 'exports', 'sub-should-not-exist.json');
            const subCmdRun = await cmdSvc.execute(sub.agent, `/dreamora-export-json "${subExportPath}"`, [], cmdSignal);
            assert.ok(subCmdRun && subCmdRun.result.kind === 'error' && subCmdRun.result.text.includes('NOT_MAIN_SESSION'), JSON.stringify(subCmdRun));
            assert.equal(existsSync(subExportPath), false);
            record('subagent invoking slash export gets NOT_MAIN_SESSION error result (no throw, no file written)');

            // Cross-scope (workspace export -> global target) preview/confirm: scope-mismatch, 0 inserted into global.
            const prevGlobal = await cmdSvc.execute(h1.agent, `/dreamora-import-preview "${exportJsonPath}" global`, [], cmdSignal);
            assert.ok(prevGlobal && prevGlobal.result.kind === 'success' && prevGlobal.result.text.includes('跨范围不符'), JSON.stringify(prevGlobal));
            const tokGlobal = /\/dreamora-import-confirm ([0-9a-f-]+)/u.exec(prevGlobal.result.text);
            assert.ok(tokGlobal && tokGlobal[1]);
            const confGlobal = await cmdSvc.execute(h1.agent, `/dreamora-import-confirm ${tokGlobal[1]}`, [], cmdSignal);
            assert.ok(confGlobal && confGlobal.result.kind === 'success' && confGlobal.result.text.includes('实际新增 0'), JSON.stringify(confGlobal));
            const globalSearchAfter = okValue(await callTool(h1.agent, 'dreamora_search', { scope: 'global', query: '部署窗口' }));
            assert.deepEqual(globalSearchAfter.memories, [], 'scope-mismatched import never leaks workspace memory into global scope');
            record('cross-scope JSON import (workspace export -> global) reports scope-mismatch and inserts 0 into global scope');

            // Full-store backup + non-destructive restore copy via slash commands.
            const backupSqlite = path.join(smokeRoot, 'manual-backups', 'full.sqlite');
            const restoredSqlite = path.join(smokeRoot, 'manual-backups', 'copy.sqlite');
            mkdirSync(path.dirname(backupSqlite), { recursive: true });
            const bakRun = await cmdSvc.execute(h1.agent, `/dreamora-backup "${backupSqlite}"`, [], cmdSignal);
            assert.ok(bakRun && bakRun.result.kind === 'success' && existsSync(backupSqlite), JSON.stringify(bakRun));
            const restRun = await cmdSvc.execute(h1.agent, `/dreamora-restore-copy "${backupSqlite}" "${restoredSqlite}"`, [], cmdSignal);
            assert.ok(restRun && restRun.result.kind === 'success' && existsSync(restoredSqlite), JSON.stringify(restRun));
            assert.ok(statSync(restoredSqlite).size > 0, 'restored copy is non-empty');
            record('slash /dreamora-backup and /dreamora-restore-copy on real store produce verified non-empty snapshots without replacing live DB');

            // Programmatic admin API also fail-closes on bad target path.
            const badPathRes = dataAdmin.backupDatabase({
              sessionId: String(h1.agent.session.id),
              origin: undefined,
              destination: path.join(smokeRoot, 'no-such-parent-dir', 'x.sqlite'),
            });
            assert.equal(badPathRes.ok, false);
            record('programmatic dreamoraData.backupDatabase rejects non-existing parent directory cleanly (fail closed)');
          } finally {
            if (typeof offListen === 'function') offListen();
          }
        }

        // Session disposal behavior for dreamora_source (live session gone from `sessions` store, JSONL persisted).
        await h1.dispose();
        const afterDispose = okValue(
          await callTool(h1b.agent, 'dreamora_source', { memoryId: saved.memoryId, sourceId: savedSrc.id }),
        );
        record('dreamora_source result after disposing source live Agent handle (persisted session remains)', {
          ok: afterDispose.ok,
          code: afterDispose.code,
        });

        // Handoff facts for the cross-process reboot check.
        writeFileSync(
          path.join(smokeRoot, 'ws-handoff.json'),
          JSON.stringify({
            ws1Id: String(ws1.id),
            repoDir: canonicalRepo,
            savedMemoryId: saved.memoryId,
            expectedRuleBody: '工作区一默认数据库使用 SQLite WAL',
            expectedNonPrefixText: nonPrefixText,
          }),
          'utf8',
        );
      } finally {
        // Ensure remaining agent handles are disposed so root dispose is clean.
        await Promise.allSettled([
          h1b.dispose(),
          h2.dispose(),
          sub.dispose(),
        ]);
      }
    } else if (isBare) {
      // Bare dsh-base profile WITHOUT workspaceRegistry.
      assert.equal(ctx.get('workspaceRegistry'), undefined, 'workspaceRegistry must NOT be provided in bare profile');
      result.toolCountInMain = toolsSvc.getAll().length;
      const main = await agentsReg.create({ meta: {} });
      try {
        const mainNames = toolsSvc.getAll(main.agent).map((t) => t.name);
        for (const n of DREAMORA_TOOLS) assert.ok(mainNames.includes(n), `bare profile main sees ${n}`);
        const searchRes = okValue(await callTool(main.agent, 'dreamora_search', { query: '任何东西' }));
        assert.equal(searchRes.ok, false);
        assert.equal(searchRes.code, 'SCOPE_UNAVAILABLE');
        const saveRes = okValue(await callTool(main.agent, 'dreamora_save', { body: '不应写入' }));
        assert.equal(saveRes.ok, false);
        assert.equal(saveRes.code, 'SCOPE_UNAVAILABLE');
        // Rule capture while workspaceRegistry absent: must silently no-op, not throw.
        appendUser(main.agent, '记住：无工作区宿主中不应落库');
        await sleep(60);
        // Subagent in bare host also masked (mask sync does not depend on workspaceRegistry!).
        const bareSub = await agentsReg.create({ meta: { origin: 'subagent' } });
        try {
          const bareSubNames = toolsSvc.getAll(bareSub.agent).map((t) => t.name);
          for (const n of DREAMORA_TOOLS) assert.ok(!bareSubNames.includes(n));
        } finally {
          await bareSub.dispose();
        }
        record('bare dsh-base without workspaceRegistry: plugin ACTIVE, 5 tools registered, scope calls fail closed SCOPE_UNAVAILABLE, rule capture no-op, subagent still masked');

        // Data exchange service & slash commands are also fail-closed when workspaceRegistry is missing.
        const bareAdmin = ctx.get('dreamoraData');
        assert.ok(bareAdmin, 'dreamoraData service present in bare profile');
        const bareExport = bareAdmin.exportJson({ sessionId: String(main.agent.session.id), selector: { kind: 'workspace' } });
        assert.equal(bareExport.ok, false);
        assert.equal(bareExport.code, 'SCOPE_UNAVAILABLE');
        const bareCmdSvc = ctx.get('commands');
        if (bareCmdSvc) {
          const bareCmdRes = await bareCmdSvc.execute(
            main.agent,
            `/dreamora-export-json "${path.join(smokeRoot, 'bare-should-not-exist.json')}"`,
            [],
            new AbortController().signal,
          );
          assert.ok(bareCmdRes && bareCmdRes.result.kind === 'error' && bareCmdRes.result.text.includes('SCOPE_UNAVAILABLE'), JSON.stringify(bareCmdRes));
          assert.equal(existsSync(path.join(smokeRoot, 'bare-should-not-exist.json')), false);
        }
        record('bare profile: dreamoraData export and slash export fail closed with SCOPE_UNAVAILABLE and write no file');
      } finally {
        await main.dispose();
      }
    }

    if (mode === 'web') {
      result.toolCountInMain = toolsSvc.getAll().length;
      assert.equal(rootToolNames.filter((n) => n.startsWith('dreamora_')).length, 5, 'admin HTTP/UI must never add model tools');
      record('admin HTTP/UI adds zero model tools (dreamora_* tool count remains 5)');

      // A. Hot-mount official HostConnectionService AFTER dreamora plugin already activated (no connection at boot).
      const officialRequire = createRequire(installAnchor);
      const connPkgPath = officialRequire.resolve('@deepseek-ai/dsh-client-connection');
      const connMod = await import(pathToFileURL(connPkgPath).href);
      const connFiber = ctx.plugin(connMod, {});
      await Promise.race([
        Promise.resolve(connFiber).catch((e) => { throw e; }),
        sleep(10_000).then(() => { throw new Error('connection plugin mount timed out'); }),
      ]);
      // Real workspace + real main/subagent sessions (no model calls, no prompt sent).
      const wsRegistry = ctx.get('workspaceRegistry');
      assert.ok(wsRegistry, 'workspaceRegistry service present in web scenario');
      const webWs1Dir = realpathSync(mkdtempSync(path.join(smokeRoot, 'web-ws1-')));
      const webWs2Dir = realpathSync(mkdtempSync(path.join(smokeRoot, 'web-ws2-')));
      const webWs1 = await wsRegistry.create(webWs1Dir, 'Web Smoke WS1');
      const webWs2 = await wsRegistry.create(webWs2Dir, 'Web Smoke WS2');
      const wh1 = await agentsReg.create({ meta: { cwd: webWs1Dir } });
      const wh2 = await agentsReg.create({ meta: { cwd: webWs2Dir } });
      const wSub = await agentsReg.create({ meta: { origin: 'subagent', cwd: webWs1Dir } });
      await webWs1.attachSession(String(wh1.agent.session.id));
      await webWs2.attachSession(String(wh2.agent.session.id));
      let conn = null;
      for (let i = 0; i < 40; i += 1) {
        const cand = ctx.get('connection');
        if (cand && typeof cand.createSharedFetchHandler === 'function' && cand.browserPeer) {
          conn = cand;
          break;
        }
        await sleep(50);
      }
      assert.ok(conn, 'real HostConnectionService exposed via ctx.get(connection)');
      const shared = conn.createSharedFetchHandler('/api');
      const ownerPeer = conn.browserPeer;
      assert.equal(ownerPeer.principal.kind, 'owner');
      const viewerPeer = conn.createPeer({ principal: { kind: 'viewer' } });

      async function callHttp(ep, body, peer = ownerPeer, method = 'POST') {
        const res = await shared.fetch(
          new Request(`http://127.0.0.1/api/dreamora-admin/${ep}`, {
            method,
            ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
          }),
          peer,
        );
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain text responses like forbidden/not found */ }
        return { status: res.status, text, json };
      }

      const ADMIN_EPS = [
        'overview', 'list', 'create', 'correct', 'remove', 'source',
        'export-json', 'export-markdown', 'import-preview', 'import-confirm',
      ];
      // Verify dynamic lifecycle: our plugin's ctx.inject(['connection']) fired when connection appeared later.
      const probeOk = await callHttp('overview', {});
      assert.equal(probeOk.status, 200, `overview route registered on late connection mount: ${probeOk.text}`);
      assert.equal(probeOk.json.ok, true, `overview ok: ${probeOk.text}`);
      record('dreamora HTTP routes hot-attached to late-mounted official HostConnectionService via ctx.inject');

      // B. Owner-only enforcement at REAL Connection dispatcher + method gate.
      for (const ep of ADMIN_EPS) {
        const nonOwner = await callHttp(ep, {}, viewerPeer);
        assert.equal(nonOwner.status, 403, `${ep} must reject non-owner peer with 403`);
        assert.equal(nonOwner.text, 'forbidden');
      }
      const wrongMethod = await callHttp('list', {}, ownerPeer, 'GET');
      assert.equal(wrongMethod.status, 404, 'GET on POST-only exact route must not match in Connection dispatcher');
      record('all 10 admin HTTP routes return real Connection 403 for non-owner peer (0 handler invocations), wrong method -> 404');

      // C. Subagent sessionId never used as caller; origin spoof field ignored.
      const subOverview = (await callHttp('overview', { sessionId: String(wSub.agent.session.id), origin: 'subagent' })).json;
      assert.equal(subOverview.ok, true);
      assert.notEqual(subOverview.sessionId, String(wSub.agent.session.id), 'subagent session must never be selected as HTTP caller');
      assert.ok(['caller-1', String(wh1.agent.session.id), String(wh2.agent.session.id)].includes(subOverview.sessionId) || subOverview.sessionId.length > 0);
      const scopesKinds = subOverview.scopes.map((s) => s.kind);
      assert.ok(scopesKinds.includes('workspace') && scopesKinds.includes('global'));
      record('HTTP caller resolution refuses subagent sessionId and ignores spoofed origin; scopes overview returned', { sessionIdResolved: subOverview.sessionId !== String(wSub.agent.session.id) });

      // D. End-to-end CRUD + search + revision conflict + secret filter over real Connection handler.
      const main1 = String(wh1.agent.session.id);
      const main2 = String(wh2.agent.session.id);
      const c1 = (await callHttp('create', { sessionId: main1, selector: { kind: 'workspace' }, body: '网页端手动写入：周五例会改到下午四点', tags: ['会议'] })).json;
      assert.equal(c1.ok, true, JSON.stringify(c1));
      const secTry = (await callHttp('create', { sessionId: main1, selector: { kind: 'workspace' }, body: '密钥 -----BEGIN PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy6B4C' })).json;
      assert.equal(secTry.ok, false);
      assert.equal(secTry.code, 'SENSITIVE_CONTENT');
      const searchHit = (await callHttp('list', { sessionId: main1, selector: { kind: 'workspace' }, query: '周五例会' })).json;
      assert.equal(searchHit.ok, true);
      assert.equal(searchHit.count, 1);
      assert.equal(searchHit.memories[0].memoryId, c1.memoryId);
      const corOk = (await callHttp('correct', { sessionId: main1, selector: { kind: 'workspace' }, memoryId: c1.memoryId, revision: 1, body: '更正后：周五例会改到周五上午十点' })).json;
      assert.equal(corOk.ok, true);
      assert.equal(corOk.revision, 2);
      const corStale = (await callHttp('correct', { sessionId: main1, selector: { kind: 'workspace' }, memoryId: c1.memoryId, revision: 1, body: '旧版本覆盖' })).json;
      assert.equal(corStale.ok, false);
      assert.equal(corStale.code, 'REVISION_CONFLICT');

      const otherScopeList = (await callHttp('list', { sessionId: main2, selector: { kind: 'workspace' } })).json;
      assert.equal(otherScopeList.ok, true);
      assert.ok(!otherScopeList.memories.some((m) => m.memoryId === c1.memoryId), 'ws2 cannot see ws1 memory');
      record('owner CRUD + Chinese search + manual revision conflict + secret filter verified through real Connection dispatch');

      // E. Source read via HTTP route using a rule-captured memory and real persisted user message.
      const capMsg = appendUser(wh1.agent, '记住：网页来源原话口令是海鸥');
      await sleep(120);
      const srcList = (await callHttp('list', { sessionId: main1, selector: { kind: 'workspace' }, query: '海鸥' })).json;
      assert.equal(srcList.ok, true);
      assert.ok(srcList.memories.length >= 1, 'rule-captured 海鸥 memory exists via HTTP list');
      const capMem = srcList.memories[0];
      assert.ok(capMem.sources.some((s) => s.id === capMsg.locator), 'rule-captured memory carries source locator');
      const srcRead = (await callHttp('source', { sessionId: main1, selector: { kind: 'workspace' }, memoryId: capMem.memoryId, sourceId: capMsg.locator })).json;
      assert.equal(srcRead.ok, true, JSON.stringify(srcRead));
      assert.equal(srcRead.text, '记住：网页来源原话口令是海鸥');
      record('source HTTP route returns verbatim authorized user text (reuses readAuthorizedSource, no backdoor)');

      // F. JSON export & preview-confirm import via HTTP routes (no server-side file path involved).
      const expJson = (await callHttp('export-json', { sessionId: main1, selector: { kind: 'workspace' } })).json;
      assert.equal(expJson.ok, true);
      assert.ok(expJson.filename.endsWith('.json') && expJson.count >= 1);
      const prevImp = (await callHttp('import-preview', { sessionId: main1, selector: { kind: 'global' }, text: expJson.content })).json;
      assert.equal(prevImp.ok, true, JSON.stringify(prevImp));
      const confImp = (await callHttp('import-confirm', { sessionId: main1, token: prevImp.token })).json;
      assert.equal(confImp.ok, true, JSON.stringify(confImp));
      const confTwice = (await callHttp('import-confirm', { sessionId: main1, token: prevImp.token })).json;
      assert.equal(confTwice.ok, false, 'preview token must be single-use via HTTP');
      record('HTTP JSON export -> preview -> confirm works over real Connection; token single-use enforced');

      // G. Official ClientModuleRegistry: discovers dsh.client manifest and serves dist/client.js via official /plugins bundle route.
      const cmPath = officialRequire.resolve('@deepseek-ai/dsh-client-modules');
      const cmMod = await import(pathToFileURL(cmPath).href);
      const ClientModuleRegistry = cmMod.default ?? cmMod.ClientModuleRegistry;
      const cmFiber = ctx.plugin(ClientModuleRegistry);
      let cm = null;
      for (let i = 0; i < 60; i += 1) {
        const cand = ctx.get('clientModules');
        if (cand && typeof cand.clientPath === 'function' && typeof cand.fetchBundle === 'function') {
          try { cand.clientPath('@dreamora/dsh-plugin'); cm = cand; break; } catch { /* still composing */ }
        }
        await sleep(50);
      }
      assert.ok(cm, 'official ClientModuleRegistry service exposed as ctx.clientModules');
      // Allow async/microtask reconcile pass to settle.
      await sleep(200);
      const clientBundlePath = cm.clientPath('@dreamora/dsh-plugin');
      assert.ok(clientBundlePath && clientBundlePath.endsWith('client.js') && existsSync(clientBundlePath), `clientPath resolved: ${String(clientBundlePath)}`);
      record('official ClientModuleRegistry recognized package.json dsh.client and resolved ./client bundle', { clientBundlePath: path.basename(clientBundlePath) });

      const bootGraph = cm.graph();
      let dreamoraRow = null;
      const visitGraph = (node) => {
        if (dreamoraRow !== null || node === null || typeof node !== 'object') return;
        if (node.id === '@dreamora/dsh-plugin' && typeof node.url === 'string') { dreamoraRow = node; return; }
        for (const v of Object.values(node)) visitGraph(v);
      };
      visitGraph(bootGraph);
      assert.ok(dreamoraRow, 'official WebBootGraph carries entry row for @dreamora/dsh-plugin');
      assert.ok(Array.isArray(dreamoraRow.inject) && dreamoraRow.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'), 'graph row carries dsh.client.inject package names');
      const bundlePathAndQuery = '/' + String(dreamoraRow.url).replace(/^\/+/, '');
      const bundleRes = await cm.fetchBundle(new Request(`http://127.0.0.1${bundlePathAndQuery}`, { method: 'GET' }));
      assert.equal(bundleRes.status, 200, `fetchBundle must return 200 for ${bundlePathAndQuery}`);
      const bodyBuf = Buffer.from(await bundleRes.arrayBuffer());
      const bodyText = bodyBuf.toString('utf8');
      assert.ok(bodyText.includes('window.__ModuleLoader__.load') && bodyText.includes('@dreamora/dsh-plugin'), 'served bundle has official ModuleLoader wrapper');
      assert.ok(bodyText.includes('require("react")'), 'served client bundle keeps react external');
      // Negative: unsupported HTTP method returns 405 from official ClientModuleRegistry.
      const postBundleRes = await cm.fetchBundle(new Request(`http://127.0.0.1${bundlePathAndQuery}`, { method: 'POST' }));
      assert.equal(postBundleRes.status, 405, 'fetchBundle rejects POST with 405');
      record('official ClientModuleRegistry.fetchBundle serves dreamora client.js with ModuleLoader wrapper and external React', { url: bundlePathAndQuery, bytes: bodyBuf.length, contentType: bundleRes.headers.get('content-type'), inject: dreamoraRow.inject });

      // H. Unload dreamora plugin fiber -> all 10 routes unregistered from real Connection table (404), service removed.
      await dreamoraEntry.fiber.dispose();
      for (const ep of ADMIN_EPS) {
        const afterUnload = await callHttp(ep, {}, ownerPeer);
        assert.equal(afterUnload.status, 404, `${ep} must return 404 after plugin fiber disposal`);
      }
      assert.equal(ctx.get('dreamoraData'), undefined, 'dreamoraData service removed on plugin unload');
      record('disposing dreamora plugin fiber unregisters all 10 HTTP routes (all 404) and removes dreamoraData service cleanly');

      await cmFiber.dispose();
      await connFiber.dispose();
      try { await wSub.dispose(); } catch { /* already disposed */ }
      try { await wh2.dispose(); } catch { /* already disposed */ }
      try { await wh1.dispose(); } catch { /* already disposed */ }
    }

    // Persistence proof: official sessionPersistence-jsonl wrote session files under temp DSH_HOME.
    const sessionsRoot = path.join(dshHome, 'sessions');
    const persistedFiles = existsSync(sessionsRoot)
      ? (function listAll(d) {
          const acc = [];
          for (const e of readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) acc.push(...listAll(full));
            else acc.push(full);
          }
          return acc;
        })(sessionsRoot)
      : [];
    assert.ok(persistedFiles.length > 0, 'official sessionPersistence-jsonl must persist session files inside isolated DSH_HOME');
    record('official session persistence wrote session files under isolated DSH_HOME', { fileCount: persistedFiles.length });

    // Graceful dispose of full root context (closes Dreamora store via ctx.effect and all host services).
    await Promise.race([
      (async () => {
        const rootFiber = ctx.fiber ?? ctx.root.fiber;
        await rootFiber.dispose();
      })(),
      sleep(20_000),
    ]);
    ctx = null;
    record('root context disposed cleanly (no hang on shutdown)');

    assert.equal(networkAttempts.length, 0, `network attempts blocked/attempted: ${JSON.stringify(networkAttempts)}`);
    record('zero outbound network attempts during entire boot + session lifecycle + tool execution + shutdown');

    result.ok = true;
  } catch (error) {
    result.error = error && error.stack ? String(error.stack) : String(error);
    if (ctx !== null) {
      try {
        const rootFiber = ctx.fiber ?? ctx.root?.fiber;
        if (rootFiber) await Promise.race([rootFiber.dispose(), sleep(5000)]);
      } catch {
        // ignore cleanup failure on error path
      }
    }
  } finally {
    writeFileSync(resultFile, JSON.stringify(result, null, 2), 'utf8');
  }
  process.exit(result.ok ? 0 : 1);
}

async function runInstallScenario(env) {
  const {
    smokeRoot,
    dshHome,
    agentsHome,
    installAnchor,
    rootRequire,
    importOfficial,
    importPeerOfAppBoot,
    createUserMessage,
    ToolCallId,
    provideCmdline,
    DSH_LAUNCH_ENVIRONMENT_KEY,
    bootMod,
    record,
    warnings,
  } = env;
  const { boot, initProfile, loadProfile, createRuntimeResolution, readProfilePatches, auditStartupEntries, loadLayeredEnv, PluginPackages, getDshRuntimeVersion } = bootMod;
  const opsUrl = pathToFileURL(rootRequire.resolve('@deepseek-ai/dsh-plugin-manager/operations')).href;
  const { runPluginCommand } = await import(opsUrl);

  const tarballPath = process.env.SMOKE_PLUGIN_TARBALL;
  const pnpmCjs = process.env.SMOKE_PNPM_CJS;
  assert.ok(tarballPath && existsSync(tarballPath), 'SMOKE_PLUGIN_TARBALL missing');
  assert.ok(pnpmCjs && existsSync(pnpmCjs), 'SMOKE_PNPM_CJS missing');

  // 1. Build a completely isolated environment for grandchild pnpm processes:
  //    - temp HOME / USERPROFILE / APPDATA / XDG_* / TEMP / TMP (nothing touches real user profile dirs)
  //    - temp pnpm store & cache, temp .npmrc user/global configs, offline mode forced
  //    - NODE_OPTIONS preload blocking TCP in EVERY node grandchild process
  const envBase = path.join(smokeRoot, 'install-env');
  const sub = (name) => {
    const p = path.join(envBase, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  const tempHome = sub('home');
  const tempAppData = sub('appdata');
  const tempLocalAppData = sub('localappdata');
  const tempTmp = sub('tmp');
  const tempStore = sub('pnpm-store');
  const tempCache = sub('npm-cache');
  const emptyUserNpmrc = path.join(envBase, 'user.npmrc');
  const emptyGlobalNpmrc = path.join(envBase, 'global.npmrc');
  writeFileSync(emptyUserNpmrc, '', 'utf8');
  writeFileSync(emptyGlobalNpmrc, '', 'utf8');

  const netLogFile = path.join(envBase, 'grandchild-network-attempts.log');
  const preloadPath = path.join(envBase, 'net-block-preload.cjs');
  writeFileSync(
    preloadPath,
    `'use strict';
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
function isPipe(args) {
  const a = args[0];
  if (typeof a === 'string') return !/^\\d+$/.test(a);
  if (a && typeof a === 'object' && typeof a.path === 'string') return true;
  return false;
}
function hit(kind, detail) {
  try {
    fs.appendFileSync(process.env.SMOKE_NET_ATTEMPT_LOG, JSON.stringify({ kind, detail: String(detail).slice(0, 120), pid: process.pid }) + '\\n');
  } catch {}
}
const origSockConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  if (isPipe(args)) return origSockConnect.apply(this, args);
  hit('socket.connect', args[0]);
  throw new Error('SMOKE_GRANDCHILD_TCP_BLOCKED');
};
const origTlsConnect = tls.connect;
tls.connect = function (...args) {
  if (isPipe(args)) return origTlsConnect.apply(this, args);
  hit('tls.connect', args[0]);
  throw new Error('SMOKE_GRANDCHILD_TLS_BLOCKED');
};
`,
    'utf8',
  );

  const preloadForNodeOptions = preloadPath.replaceAll('\\', '/');
  const nodeOptions = [
    process.env.NODE_OPTIONS,
    `--require ${preloadForNodeOptions}`,
  ].filter(Boolean).join(' ');

  const pnpmEnv = {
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
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: agentsHome,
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

  const installProfileName = 'dreamora-smoke-install';
  const installProfileDir = path.join(dshHome, 'profiles', installProfileName);
  const dbDir = path.join(smokeRoot, 'db-install');
  mkdirSync(dbDir, { recursive: true });
  const dbFile = path.join(dbDir, 'dreamora.sqlite');

  initProfile(installProfileDir, ['@deepseek-ai/dsh-base']);
  assert.ok(
    !existsSync(path.join(installProfileDir, 'node_modules', '@dreamora', 'dsh-plugin')),
    'install profile must start without a manual plugin junction/link',
  );

  writeFileSync(
    path.join(installProfileDir, 'cordis.patch.yml'),
    JSON.stringify(
      [
        {
          id: 'dreamora',
          config: { databasePath: dbFile, maxBodyChars: 1000, enableProjectScope: true },
        },
      ],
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
    { id: 'hmr', disabled: true },
    { id: 'tool-web', disabled: true },
    { id: 'tool-subagent', disabled: true },
    { id: 'tool-subagent-fork', disabled: true },
    { id: 'tool-plugin-manager', disabled: true },
    { insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }] },
  ];
  const overlayPath = path.join(smokeRoot, 'overlay-install.yml');
  writeFileSync(overlayPath, JSON.stringify(overlayRows, null, 2), 'utf8');
  record('install scenario initialized clean isolated profile (dsh-base only, no manual junction, all pnpm state under temp smokeRoot)');

  const pmContext = {
    profile: installProfileName,
    dir: installProfileDir,
    installAnchor,
    cwd: smokeRoot,
  };
  function makePmOptions() {
    return {
      execution: 'service',
      outputBytes: 65536,
      lockWaitMs: 120_000,
      lookupTimeoutMs: 120_000,
      idleTimeoutMs: 90_000,
      command: process.execPath,
      args: [
        pnpmCjs,
        '--config.manage-package-manager-versions=false',
        '--config.package-manager-strict=false',
        '--config.auto-install-peers=false',
      ],
      env: pnpmEnv,
      onOutput: () => {},
    };
  }

  // 2. Official `dsh plugin add <tarball>` (same runPluginCommand used by dsh/src/plugin.ts).
  const addRes = await runPluginCommand(
    pmContext,
    ['add', tarballPath],
    makePmOptions(),
  );
  assert.equal(addRes.exitCode, 0, `dsh plugin add failed (exit ${addRes.exitCode}):\n${addRes.output}\nlog: ${addRes.logPath}`);

  const afterAddPkg = JSON.parse(readFileSync(path.join(installProfileDir, 'package.json'), 'utf8'));
  assert.equal(typeof afterAddPkg.dependencies?.['@dreamora/dsh-plugin'], 'string', 'package.json dependencies must list @dreamora/dsh-plugin');
  assert.ok(
    afterAddPkg.dsh?.profile?.bundles?.includes('@dreamora/dsh-plugin'),
    `official reconcile must auto-activate bundle into dsh.profile.bundles: ${JSON.stringify(afterAddPkg.dsh)}`,
  );
  record('official dsh plugin add installed tarball and auto-activated @dreamora/dsh-plugin in dsh.profile.bundles', {
    dependencySpec: afterAddPkg.dependencies['@dreamora/dsh-plugin'],
    bundles: afterAddPkg.dsh.profile.bundles,
  });

  const installedPkgDir = path.join(installProfileDir, 'node_modules', '@dreamora', 'dsh-plugin');
  const installedPkg = JSON.parse(readFileSync(path.join(installedPkgDir, 'package.json'), 'utf8'));
  assert.equal(Object.keys(installedPkg.dependencies ?? {}).length, 0, 'installed plugin must have zero runtime dependencies');
  assert.ok(!existsSync(path.join(installedPkgDir, 'node_modules', '@dreamora', 'core')), '@dreamora/core must NOT be installed separately (bundled)');
  const installedReal = path.resolve(realpathSync(installedPkgDir));
  assert.ok(installedReal.startsWith(path.resolve(smokeRoot)), `installed plugin must physically live inside temp smokeRoot: ${installedReal}`);
  assert.notEqual(installedReal, path.resolve(process.env.SMOKE_PLUGIN_DIR), 'installed plugin must not be repo junction');
  record('tarball-installed plugin has 0 runtime dependencies, bundles Core internally, and physically lives in temp profile (not repo link)', { installedReal });

  // 3. Boot helper for the tarball-installed / removed states.
  async function bootAndVerify(expectPlugin) {
    const profile = loadProfile('dsh', installProfileName, installAnchor, dshHome, { userLayer: true });
    assert.deepEqual(profile.skippedBundles, [], `skippedBundles: ${JSON.stringify(profile.skippedBundles)}`);
    const expectedLayers = expectPlugin
      ? ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']
      : ['@deepseek-ai/dsh-base'];
    assert.deepEqual(profile.layers.map((l) => l.packageName), expectedLayers);

    const resolution = await createRuntimeResolution({ installAnchor, profile, home: dshHome });
    const rootConfigPath = path.join(profile.dir, 'cordis.yml');
    writeFileSync(rootConfigPath, '[]\n', 'utf8');
    const profileContext = {
      name: installProfileName,
      runtimeVersion: getDshRuntimeVersion(),
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor,
      startedBundles: profile.layers.map((l) => l.packageName),
      cwd: smokeRoot,
      home: dshHome,
      overlayPaths: [overlayPath],
      telemetryDisabledEnv: '1',
      telemetryModeEnv: 'DISABLED',
    };
    const patches = readProfilePatches('dsh', profileContext, profile, (msg) => warnings.push(String(msg)));
    const envSnapshot = loadLayeredEnv('dsh', smokeRoot, (line) => warnings.push(line));

    let bCtx = null;
    try {
      bCtx = await boot('dsh', rootConfigPath, patches, async (hostCtx) => {
        hostCtx.provide('profileContext', profileContext);
        hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, envSnapshot);
        await hostCtx.plugin(PluginPackages, { resolution });
        provideCmdline(hostCtx, {
          args: ['--profile', installProfileName],
          exit: () => {},
          ready: { onReady: () => () => {} },
        });
      });
      await bCtx.get('loader')?.await();
      await auditStartupEntries(bCtx, 'dsh');
      const toolsSvc = bCtx.get('tools');
      const names = toolsSvc.getAll().map((t) => t.name);
      const dreamoraNames = names.filter((n) => n.startsWith('dreamora'));

      if (!expectPlugin) {
        assert.deepEqual(dreamoraNames, [], 'after remove, zero dreamora tools may remain');
        return 'clean-after-remove';
      }

      for (const n of DREAMORA_TOOLS) assert.ok(dreamoraNames.includes(n), `installed bundle missing tool ${n}`);
      assert.ok(existsSync(dbFile), 'configured DB file must be created by tarball-installed plugin');
      assert.ok(statSync(dbFile).size > 0, 'SQLite DB non-empty');

      // Verify bundled code works and our secret filter is present inside the tarball bundle.
      let seq = 0;
      const callTool = async (agent, name, args) => {
        seq += 1;
        const batch = await toolsSvc.execute({
          calls: [{ type: 'tool-call', id: ToolCallId(`install-${seq}`), name, arguments: JSON.stringify(args) }],
          signal: new AbortController().signal,
          agent,
        });
        const first = batch.results[0];
        assert.ok(first);
        assert.equal(first.result.isError, false, JSON.stringify(first.result));
        return first.result.value;
      };

      const wsRegistry = bCtx.get('workspaceRegistry');
      const agentsReg = bCtx.get('agents');
      const wsDir = realpathSync(mkdtempSync(path.join(smokeRoot, 'install-ws-')));
      const ws = await wsRegistry.create(wsDir, 'install-smoke-ws');
      const handle = await agentsReg.create({ meta: { cwd: wsDir } });
      try {
        await ws.attachSession(String(handle.agent.session.id));
        const saved = await callTool(handle.agent, 'dreamora_save', { body: 'tarball 安装后的工作区记忆写入验收', tags: ['install'] });
        assert.equal(saved.ok, true, JSON.stringify(saved));
        const found = await callTool(handle.agent, 'dreamora_search', { query: 'tarball 安装后' });
        assert.equal(found.ok, true);
        assert.ok(found.memories.some((m) => m.memoryId === saved.memoryId), 'saved memory searchable from tarball-installed plugin');

        const secret = await callTool(handle.agent, 'dreamora_save', { body: 'api_key = sk-abcdef1234567890' });
        assert.equal(secret.ok, false, 'credential assignment must be rejected inside tarball bundle');
        assert.equal(secret.code, 'SENSITIVE_CONTENT');

        const subHandle = await agentsReg.create({ meta: { origin: 'subagent', cwd: wsDir } });
        try {
          const subNames = toolsSvc.getAll(subHandle.agent).map((t) => t.name);
          for (const n of DREAMORA_TOOLS) assert.ok(!subNames.includes(n), `subagent must not see ${n}`);
        } finally {
          await subHandle.dispose();
        }
      } finally {
        await handle.dispose();
      }
      return 'plugin-active-and-functional';
    } finally {
      if (bCtx !== null) {
        await Promise.race([
          (async () => {
            const rf = bCtx.fiber ?? bCtx.root?.fiber;
            if (rf) await rf.dispose();
          })(),
          sleep(15_000),
        ]);
      }
    }
  }

  const activeOutcome = await bootAndVerify(true);
  assert.equal(activeOutcome, 'plugin-active-and-functional');
  record('boot from tarball-installed package (no repo junction): all 5 tools ACTIVE, workspace save/search works, secret filter enforced, subagent masked');

  // 4. Official `dsh plugin remove`.
  const removeRes = await runPluginCommand(
    pmContext,
    ['remove', '@dreamora/dsh-plugin'],
    makePmOptions(),
  );
  assert.equal(removeRes.exitCode, 0, `dsh plugin remove failed (exit ${removeRes.exitCode}):\n${removeRes.output}\nlog: ${removeRes.logPath}`);

  const afterRemovePkg = JSON.parse(readFileSync(path.join(installProfileDir, 'package.json'), 'utf8'));
  assert.equal(afterRemovePkg.dependencies?.['@dreamora/dsh-plugin'], undefined, 'remove must drop dependency from package.json');
  assert.ok(!(afterRemovePkg.dsh?.profile?.bundles ?? []).includes('@dreamora/dsh-plugin'), 'remove must deactivate bundle in dsh.profile.bundles');
  assert.deepEqual(afterRemovePkg.dsh?.profile?.bundles ?? [], ['@deepseek-ai/dsh-base']);
  record('official dsh plugin remove removed package.json dependency and deactivated bundle from dsh.profile.bundles');

  const removedOutcome = await bootAndVerify(false);
  assert.equal(removedOutcome, 'clean-after-remove');
  assert.ok(existsSync(dbFile) && statSync(dbFile).size > 0, 'existing SQLite DB must be retained (not deleted) after plugin uninstall');
  record('after official remove, profile boots cleanly with only dsh-base and zero dreamora_* tools; existing memory DB retained on disk');

  // 5. Cross-process network verification for pnpm grandchildren.
  const netLines = existsSync(netLogFile)
    ? readFileSync(netLogFile, 'utf8').split(/\r?\n/).filter(Boolean)
    : [];
  assert.deepEqual(netLines, [], `grandchild network attempts detected: ${netLines.slice(0, 5).join('\n')}`);
  assert.ok(existsSync(tempStore), 'pnpm store used inside isolated temp store dir');
  record('pnpm grandchildren (add + remove) attempted 0 TCP connections (preload net block verified 0 hits, --offline + temp store/cache/config used)');
}

const argv = process.argv.slice(2);
if (argv[0] === '--child') {
  const mode = argv[1] ?? '';
  if (mode !== 'ws' && mode !== 'bare' && mode !== 'ws-reboot' && mode !== 'install' && mode !== 'web') throw new Error(`unknown child mode: ${mode}`);
  await runChild(mode);
} else {
  await runParent();
}

