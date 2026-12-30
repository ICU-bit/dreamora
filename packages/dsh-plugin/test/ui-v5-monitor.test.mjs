// @ts-check
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as dreamoraPlugin from '../dist/index.js'

const requireFromHere = createRequire(import.meta.url)
const jsxRuntime = requireFromHere('react/jsx-runtime')

function loadClientModule() {
  const code = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
  const calls = /** @type {Array<{ factory: (req: (id: string) => unknown) => Record<string, any> }>} */ ([])
  const fakeWindow = {
    __ModuleLoader__: {
      load: (/** @type {any} */ entry) => { calls.push(entry) },
    },
  }
  vm.runInNewContext(code, { window: fakeWindow, URL, Response, Blob, setTimeout, clearTimeout }, { filename: 'client.js' })
  assert.equal(calls.length, 1)
  const entry0 = calls[0]
  assert.ok(entry0 !== undefined)
  return entry0.factory((/** @type {string} */ spec) => {
    if (spec === 'react') return React
    if (spec === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected external module: ${spec}`)
  })
}

test('runtimeMonitor: 会话路由只暴露尾号后 4 位、最近 3 条倒序、上限 32 个会话', () => {
  const monitor = dreamoraPlugin.createRuntimeMonitor({ getDbFilePath: () => null })
  assert.equal(monitor.snapshot().currentRoute, null)
  assert.equal(monitor.snapshot().dbSizeBytes, null)
  for (let i = 0; i < 40; i += 1) {
    monitor.recordRoute(`session-00000000-${String(i).padStart(4, '0')}`, 'deepseek', `model-${i}`)
  }
  const snap = monitor.snapshot()
  assert.equal(snap.currentRoute?.model, 'model-39')
  assert.equal(snap.recentRoutes.length, 3)
  assert.equal(snap.recentRoutes[0]?.sessionShort, '…0039')
  assert.ok(!JSON.stringify(snap).includes('session-00000000-0000'))
  assert.equal(snap.tools.length, 5)
  assert.ok(snap.tools.every(t => t.calls === 0))
})

test('runtimeMonitor + wrapToolForMonitor: 工具统计与结果码流水绝不泄漏 body/query 正文', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dreamora-mon-'))
  try {
    const dbPath = join(dir, 'memory.sqlite')
    writeFileSync(dbPath, Buffer.alloc(4096, 1))
    const monitor = dreamoraPlugin.createRuntimeMonitor({ getDbFilePath: () => dbPath })
    /** @type {any} */
    const fakeSave = {
      name: 'dreamora_save',
      execute: async (/** @type {any} */ _args) => ({ ok: true, content: [{ type: 'text', text: 'Memory written' }], memories: [] }),
    }
    dreamoraPlugin.wrapToolForMonitor(fakeSave, monitor)
    await fakeSave.execute({ scope: 'workspace', body: '机密正文绝不能泄露-8888' }, {})

    /** @type {any} */
    const fakeSearch = {
      name: 'dreamora_search',
      execute: async (/** @type {any} */ args) => {
        if (String(args.query).includes('fail')) return { ok: false, code: 'FORBIDDEN', content: [] }
        return { ok: true, memories: [{ memoryId: 'm1' }, { memoryId: 'm2' }], content: [] }
      },
    }
    dreamoraPlugin.wrapToolForMonitor(fakeSearch, monitor)
    await fakeSearch.execute({ scope: 'project', query: '秘密搜索词绝不能泄露-9999' }, {})
    const failRes = await fakeSearch.execute({ scope: 'workspace', query: 'fail 暗号关键词' }, {})
    assert.equal(failRes.ok, false)
    assert.throws // keep linter quiet
    await assert.rejects(async () => {
      /** @type {any} */
      const badTool = { name: 'dreamora_forget', execute: async () => { throw new Error('boom') } }
      dreamoraPlugin.wrapToolForMonitor(badTool, monitor)
      await badTool.execute({}, {})
    })
    monitor.recordPrefixCapture()
    monitor.recordPrefixCapture()

    const snap = monitor.snapshot()
    const raw = JSON.stringify(snap)
    assert.ok(!raw.includes('机密正文绝不能泄露'), '工具正文不得进入监控快照')
    assert.ok(!raw.includes('秘密搜索词绝不能泄露'), '搜索词不得进入监控快照')
    assert.ok(!raw.includes('暗号关键词'), '失败搜索词也不得进入监控快照')
    assert.equal(snap.dbSizeBytes, 4096)
    assert.equal(snap.dbFilePath, dbPath)
    assert.equal(snap.prefixCaptures, 2)
    const byName = /** @type {Record<string, any>} */ (Object.fromEntries(snap.tools.map(t => [t.name, t])))
    assert.equal(byName['dreamora_save'].calls, 1)
    assert.equal(byName['dreamora_save'].succeeded, 1)
    assert.equal(byName['dreamora_search'].calls, 2)
    assert.equal(byName['dreamora_search'].succeeded, 1)
    assert.equal(byName['dreamora_search'].failed, 1)
    assert.equal(byName['dreamora_forget'].failed, 1)
    assert.ok(snap.recentToolLogs.length >= 4)
    assert.ok(snap.recentToolLogs.some(l => l.code === 'FORBIDDEN' && l.ok === false))
    assert.ok(snap.recentToolLogs.some(l => l.summary.includes('返回 2 条命中')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v5 SettingsFormView: 真 CSS 开关轨道过渡、分段器滑块、? 气泡、手风琴常驻 DOM、手动/自动双模式', () => {
  const mod = loadClientModule()
  const css = mod.DREAMORA_CSS
  assert.ok(typeof css === 'string')
  assert.ok(css.includes('input.dm-switch:checked::after'), '开关滑块位移规则存在')
  assert.ok(css.includes('translateX(') && css.includes('transition:'), '开关有 CSS transition 而非 innerHTML 重建')
  assert.ok(css.includes('backdrop-filter: blur(') && css.includes('grid-template-rows: 0fr'), '毛玻璃与高斯模糊/手风琴过渡规则存在')
  assert.ok(!css.includes('window.document'), '样式字符串不包含脚本行为')

  const values = {
    databasePath: '', enableProjectScope: true, enableAdminHttpApi: true, autoExtract: 'host', autoRecall: true,
    capturePrefixes: ['记住：'], maxBodyChars: 1000, localOnlyWorkspaceIds: [],
    hostProvider: '', hostModel: '', reasoningEffort: 'high', openaiBaseUrl: '', openaiModel: '', openaiApiKeyEnv: 'OPENAI_API_KEY',
    openaiExtraHeaders: '', rateLimitPerMinute: 6, budgetUsd: 0, inputPricePerMillion: 0, outputPricePerMillion: 0,
    extractionMinChars: 12, extractionDebounceMs: 2000, extractionTimeoutMs: 30000, extractionMaxOutputTokens: 1500,
    autoRecallMaxItems: 5, autoRecallMaxChars: 1600, autoRecallTimeoutMs: 150, autoRecallGlobal: false,
  }
  const html = renderToStaticMarkup(React.createElement(mod.SettingsFormView, {
    values,
    loading: false,
    writable: true,
    configFilePath: 'C:\\mock\\cordis.patch.yml',
    hasBaseline: true,
    revision: 'rev-1',
    draft: mod.draftFromValues(values),
    onFieldChange: () => {},
    secretInput: '',
    onSecretInputChange: () => {},
    clearSecret: false,
    onToggleClearSecret: () => {},
    openaiApiKeyConfigured: true,
    openaiApiKeyEnvSet: false,
    dirtyCount: 0,
    hasReloadChanges: false,
    busyAction: null,
    banner: null,
    automation: null,
    hostProviders: [],
    hostModels: [],
    openaiModels: [],
    liveKeys: ['autoRecall'],
    reloadKeys: ['databasePath'],
    onSave: () => {},
    onReload: () => {},
    onResetDraft: () => {},
    onRefreshStatus: () => {},
    onLoadHostProviders: () => {},
    onLoadHostModels: () => {},
    onLoadOpenAiModels: () => {},
    onTestModel: () => {},
    onSaveModeChange: () => {},
  }))

  for (const k of [...mod.EDITABLE_FIELD_KEYS, 'openaiApiKey']) {
    assert.ok(html.includes(`data-settings-field="${k}"`), `字段 ${k} 在 DOM 中（含折叠手风琴内）`)
  }
  assert.ok(html.includes('type="checkbox"') && html.includes('role="switch"'), '开关使用原生 checkbox role=switch')
  assert.ok(html.includes('seg-glider'), '分段器包含滑动指示块')
  assert.ok(html.includes('data-seg-val="instant"') && html.includes('data-seg-val="manual"'), '保存模式双档分段器存在')
  assert.ok(html.includes('即改即生效') && html.includes('手动保存'))
  assert.ok(html.includes('role="tooltip"'), '说明收进 ? tooltip 气泡')
  assert.ok(html.includes('已配置（输入新 Key 覆盖）'), '保留 key 已配置测试锚点')
  assert.ok(html.includes('宿主模型接口') && html.includes('OpenAI 兼容接口') && html.includes('思考深度'))
})

test('v5 OverviewPanel 与三标签容器 SSR: 真实监控字段、精细化展开态与折叠态、默认激活运行状态', () => {
  const mod = loadClientModule()
  const now = Date.now()
  const mockAuto = {
    autoExtractMode: 'host',
    autoRecallEnabled: true,
    extract: {
      candidatesCreated: 12, duplicatesSkipped: 4, modelCallsSucceeded: 9, modelErrors: 1,
      inFlightCount: 1, oldestQueuedMs: 1200, debounceRemainingMs: 0, lastSuccessAt: now - 5000, queuedMessages: 2, queuedSessions: 1,
    },
    recall: { publishedMessages: 20, injectedItems: 35, zeroHit: 5, timeouts: 1, errors: 0, timeoutMs: 150, recentDurationsMs: [42, 55, 60, 130, 180] },
    governor: { modelKind: 'host', callsInWindow: 2, rateLimitPerMinute: 6, totalCallsStarted: 11, totalCallsSucceeded: 10, knownInputTokens: 5000, knownOutputTokens: 1200, knownEstimatedCostUsd: 0.0031, estimatedCostUsd: 0.0031, pausedReason: '' },
    monitor: {
      currentRoute: { provider: 'deepseek', model: 'deepseek-flash' },
      recentRoutes: [{ sessionShort: '…abcd', provider: 'deepseek', model: 'deepseek-flash', ageMs: 2000 }],
      prefixCaptures: 3,
      dbSizeBytes: 8192,
      dbFilePath: 'C:\\mock\\memory.sqlite',
      tools: [
        { name: 'dreamora_search', calls: 6, succeeded: 5, failed: 1, lastAt: now - 1000 },
        { name: 'dreamora_save', calls: 2, succeeded: 2, failed: 0, lastAt: now - 60000 },
      ],
      recentToolLogs: [{ at: now - 1000, tool: 'dreamora_search', ok: true, code: 'OK', summary: 'scope=workspace · 返回 1 条命中' }],
    },
  }
  /** @type {any} */
  const initialCfg = {
    ok: true,
    configFilePath: 'C:\\mock\\cordis.patch.yml',
    revision: 'r1',
    values: { autoExtract: 'host', autoRecall: true, localOnlyWorkspaceIds: ['session-x'], budgetUsd: 0, extractionTimeoutMs: 30000, autoRecallTimeoutMs: 150 },
    openaiApiKeyConfigured: false,
    liveKeys: new Array(23).fill('k'),
    reloadKeys: new Array(5).fill('k'),
    automation: mockAuto,
    backups: { backupDir: 'C:\\mock\\backups', total: 3, items: [{ name: 'cordis-1.yml', mtimeMs: now - 60000 }] },
  }
  /** @type {any} */
  const initialOv = {
    ok: true,
    sessionId: 's1',
    workspaceDir: 'F:\\test-ws',
    scopes: [{ kind: 'workspace', label: '当前工作区', selector: { kind: 'workspace' } }],
    memorySummary: { total: 42, byKind: { workspace: 20, project: 7, global: 15 }, tags: [['咖啡', 8], ['偏好', 5]] },
    automation: mockAuto,
  }
  /** @type {any} */
  const stubApi = {}

  const openHtml = renderToStaticMarkup(React.createElement(mod.OverviewPanel, {
    api: stubApi, sessionId: 's1', active: true, onJumpSettings: () => {}, onJumpTag: () => {},
    initialCfg, initialOv, initialFineMode: true,
  }))
  assert.ok(openHtml.includes('插件运行正常'))
  assert.ok(openHtml.includes('acc-collapse fine-box open'), '勾选精细化监控后容器带 open 类平滑展开')
  assert.ok(openHtml.includes('data-fine-switch="1"') && openHtml.includes('checked'))
  assert.ok(openHtml.includes('deepseek-flash'), '显示真实当前模型路由')
  assert.ok(openHtml.includes('hist-bar over'), '超过超时线的样本柱显示红色 over')
  assert.ok(openHtml.includes('返回 1 条命中'), '显示工具流水结果摘要')
  assert.ok(openHtml.includes('data-tag-jump="咖啡"'), '标签热榜可点击跳转锚点')
  assert.ok(openHtml.includes('cordis-1.yml'), '配置自动备份文件名显示')
  assert.ok(openHtml.includes('P95 低于阈值') || openHtml.includes('样本含 1 次超时'), '召回健康 chip 根据真实阈值计算')

  const closedHtml = renderToStaticMarkup(React.createElement(mod.OverviewPanel, {
    api: stubApi, sessionId: 's1', active: true, onJumpSettings: () => {}, onJumpTag: () => {},
    initialCfg, initialOv, initialFineMode: false,
  }))
  assert.ok(closedHtml.includes('class="acc-collapse fine-box"'), '未勾选精细化监控时折叠')

  const centerHtml = renderToStaticMarkup(React.createElement(mod.MemoryCenter, { api: stubApi }))
  assert.ok(centerHtml.includes('data-dreamora-style="1"'), '主题 CSS 以内联 <style> 注入（不访问 document）')
  assert.ok(centerHtml.includes('role="tab"') && centerHtml.includes('data-memory-tab="overview"'))
  assert.match(centerHtml, /data-memory-tab="overview"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-memory-tab="overview"/)
})
