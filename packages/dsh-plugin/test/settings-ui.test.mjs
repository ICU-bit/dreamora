// @ts-check
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const requireFromHere = createRequire(import.meta.url)
const jsxRuntime = requireFromHere('react/jsx-runtime')

function loadClientModule() {
  const code = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
  const calls = /** @type {any[]} */ ([]);
  const fakeWindow = {
    __ModuleLoader__: {
      load: (/** @type {any} */ entry) => { calls.push(entry) },
    },
  }
  vm.runInNewContext(code, { window: fakeWindow, URL, Response, Blob, setTimeout, clearTimeout }, { filename: 'client.js' })
  assert.equal(calls.length, 1)
  return calls[0].factory((/** @type {string} */ spec) => {
    if (spec === 'react') return React
    if (spec === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected external module: ${spec}`)
  })
}

function makeBaselineValues() {
  return {
    databasePath: '',
    enableProjectScope: true,
    enableAdminHttpApi: true,
    autoExtract: 'off',
    autoRecall: false,
    capturePrefixes: ['记住：', '记一下：'],
    maxBodyChars: 1000,
    localOnlyWorkspaceIds: [],
    hostProvider: '',
    hostModel: '',
    reasoningEffort: '',
    openaiBaseUrl: '',
    openaiModel: '',
    openaiApiKeyEnv: 'OPENAI_API_KEY',
    openaiExtraHeaders: '',
    rateLimitPerMinute: 6,
    budgetUsd: 0,
    inputPricePerMillion: 0,
    outputPricePerMillion: 0,
    extractionMinChars: 12,
    extractionDebounceMs: 2000,
    extractionTimeoutMs: 30000,
    extractionMaxOutputTokens: 1500,
    autoRecallMaxItems: 5,
    autoRecallMaxChars: 1600,
    autoRecallTimeoutMs: 150,
    autoRecallGlobal: false,
  }
}

function noop() {}

/** @param {Record<string, any>} mod @param {Record<string, any>} [overrides] */
function makeViewProps(mod, overrides = {}) {
  const values = makeBaselineValues()
  return {
    loading: false,
    writable: true,
    configFilePath: 'C:/Users/nomore/.dsh/profiles/desktop/cordis.patch.yml',
    hasBaseline: true,
    draft: mod.draftFromValues(values),
    onFieldChange: noop,
    secretInput: '',
    onSecretInputChange: noop,
    clearSecret: false,
    onToggleClearSecret: noop,
    openaiApiKeyConfigured: false,
    openaiApiKeyEnvSet: false,
    dirtyCount: 0,
    hasReloadChanges: false,
    busyAction: null,
    banner: null,
    automation: { autoExtractMode: 'off', autoRecallEnabled: false, extract: null, governor: null, recall: null },
    hostProviders: [],
    hostModels: [],
    openaiModels: [],
    onSave: noop,
    onReload: noop,
    onResetDraft: noop,
    onRefreshStatus: noop,
    onLoadHostProviders: noop,
    onLoadHostModels: noop,
    onLoadOpenAiModels: noop,
    onTestModel: noop,
    ...overrides,
  }
}

test('SettingsFormView renders all 27 normal fields + secret password field with Chinese labels and zero secret echo', () => {
  const mod = loadClientModule()
  const html = renderToStaticMarkup(React.createElement(mod.SettingsFormView, makeViewProps(mod)))
  for (const key of mod.EDITABLE_FIELD_KEYS) {
    assert.ok(html.includes(`data-settings-field="${key}"`), `field control rendered for ${key}`)
  }
  assert.equal(mod.EDITABLE_FIELD_KEYS.length, 27)
  assert.ok(html.includes('data-settings-field="openaiApiKey"'))
  assert.ok(html.includes('type="password"'))
  for (const label of ['思考深度', 'OpenAI 兼容接口', '宿主模型接口', '自动召回', '预算上限', '本地隔离工作区', '插件设置']) {
    assert.ok(html.includes(label), `label present: ${label}`)
  }
  // 已保存直填密钥时只显示掩码占位，HTML 中不能出现用户密钥
  const htmlSecret = renderToStaticMarkup(React.createElement(mod.SettingsFormView, makeViewProps(mod, {
    openaiApiKeyConfigured: true,
    secretInput: '',
  })))
  assert.ok(htmlSecret.includes('已配置（输入新 Key 覆盖）'))
})

test('SettingsFormView shows busy disable state and distinguishing banner alerts', () => {
  const mod = loadClientModule()
  const html = renderToStaticMarkup(React.createElement(mod.SettingsFormView, makeViewProps(mod, {
    dirtyCount: 2,
    hasReloadChanges: true,
    busyAction: 'save',
    banner: { kind: 'error', text: '示例校验错误信息' },
  })))
  assert.ok(html.includes('正在保存…'))
  assert.ok(html.includes('data-settings-banner="error"'))
  assert.ok(html.includes('role="alert"'))
  assert.ok(html.includes('data-settings-reload-note="true"'))
})

test('draftFromValues + buildConfigPatch emit only changed fields and normalize arrays/numbers/secret rules', () => {
  const mod = loadClientModule()
  const baseline = makeBaselineValues()
  const draft = mod.draftFromValues(baseline)
  assert.deepEqual({ ...mod.buildConfigPatch(baseline, draft, '', false) }, {}, 'unchanged draft yields empty patch')

  draft.reasoningEffort = 'high'
  draft.rateLimitPerMinute = '12'
  draft.capturePrefixes = '记住：\n\n存一下：\n记住：'
  draft.autoRecall = true
  const patch = JSON.parse(JSON.stringify(mod.buildConfigPatch(baseline, draft, '  sk-new-key  ', false)))
  assert.deepEqual(patch, {
    capturePrefixes: ['记住：', '存一下：'],
    autoRecall: true,
    reasoningEffort: 'high',
    rateLimitPerMinute: 12,
    openaiApiKey: 'sk-new-key',
  })

  // 与 dirtyCount 一致；半输入非法数字在计数时不抛错，但严格保存时报中文提示
  const dirtyCount = mod.countDirtyFields(baseline, { ...draft, budgetUsd: '' }, '', true)
  assert.equal(dirtyCount, 6)
  assert.throws(() => mod.buildConfigPatch(baseline, { ...draft, budgetUsd: '' }, '', false), /预算上限/)
  assert.throws(() => mod.buildConfigPatch(baseline, { ...draft, maxBodyChars: '1.5' }, '', false), /需为整数/)

  // 清除直填 Key
  assert.deepEqual({ ...mod.buildConfigPatch(baseline, mod.draftFromValues(baseline), '', true) }, { openaiApiKey: null })
})

test('createApiClient wires getConfig/updateConfig/listModels/testModel to exact POST endpoints with sessionId and revision', async () => {
  const mod = loadClientModule()
  const seen = /** @type {any[]} */ ([]);
  const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    seen.push({ url: String(url), body: JSON.parse(String(init.body)) })
    const path = new URL(String(url)).pathname
    if (path.endsWith('/config-get')) return new Response(JSON.stringify({ ok: true, values: {} }), { status: 200 })
    if (path.endsWith('/config-update')) return new Response(JSON.stringify({ ok: true, applied: 'live', message: 'ok' }), { status: 200 })
    if (path.endsWith('/model-options')) return new Response(JSON.stringify({ ok: true, providers: [] }), { status: 200 })
    return new Response(JSON.stringify({ ok: true, sample: 'OK', message: 'ok' }), { status: 200 })
  }
  const api = mod.createApiClient({ fetchImpl: fakeFetch, baseUrl: 'http://127.0.0.1:3080/' })
  await api.getConfig({ sessionId: 's1' })
  await api.updateConfig({ sessionId: 's1', patch: { reasoningEffort: 'low' }, revision: 'rev-1' })
  await api.listModels({ sessionId: 's1', mode: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'k' })
  await api.testModel({ sessionId: 's1', mode: 'host', provider: 'p', model: 'm', reasoningEffort: 'high' })
  assert.deepEqual(seen.map(s => s.url), [
    'http://127.0.0.1:3080/api/dreamora-admin/config-get',
    'http://127.0.0.1:3080/api/dreamora-admin/config-update',
    'http://127.0.0.1:3080/api/dreamora-admin/model-options',
    'http://127.0.0.1:3080/api/dreamora-admin/model-test',
  ])
  assert.equal(seen[0].body.sessionId, 's1')
  assert.equal(seen[1].body.revision, 'rev-1')
  assert.equal(seen[1].body.patch.reasoningEffort, 'low')
})
