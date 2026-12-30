// @ts-check
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as dreamoraPlugin from '../dist/index.js'

/**
 * 模拟官方 `configEditor.replaceConfig` 的语义：
 * - 先取 current/inherited 快照；
 * - 调用 `change` 回调（若回调抛错则直接抛出、绝不落盘提交）；
 * - 对返回的 next 跑 schema/resolveConfig 校验；
 * - 提交并模拟插件以新配置重挂后的 `getLiveConfig` 状态。
 */
/** @param {Record<string, any>} [opts] */
function createMockEditor(opts = {}) {
  const documentPath = /** @type {string} */ (opts.documentPath ?? '')
  const entry = { options: { id: 'dreamora', name: '@dreamora/dsh-plugin', config: structuredClone(opts.initial ?? {}) } }
  const otherEntry = { options: { id: 'other-plugin', name: '@other/pkg', config: { keepMe: true } } }
  const state = {
    current: structuredClone(opts.initial ?? {}),
    inherited: structuredClone(opts.inherited ?? {}),
    commits: 0,
    liveCfg: dreamoraPlugin.resolveConfig({ ...(opts.inherited ?? {}), ...(opts.initial ?? {}) }),
  }
  const editor = {
    documentPath,
    entries: () => [otherEntry, entry],
    configuration: () => [
      { entry: otherEntry, inherited: {}, override: otherEntry.options.config },
      { entry, inherited: structuredClone(state.inherited), override: structuredClone(state.current) },
    ],
    edit: async (/** @type {any} */ e, /** @type {any} */ change) => {
      assert.equal(e, entry)
      const next = change(structuredClone(state.current), structuredClone(state.inherited))
      // 与真实 fiber.resolveConfig 一致的 schema 校验（抛错则不提交）
      const parsed = await dreamoraPlugin.Config['~standard'].validate(next)
      assert.equal(parsed.issues, undefined)
      state.current = structuredClone(next)
      state.commits += 1
      state.liveCfg = dreamoraPlugin.resolveConfig({ ...state.inherited, ...state.current })
    },
  }
  return { editor, entry, state }
}

/** 构造一个临时目录并自动清理。 */
/** @param {import('node:test').TestContext} t @param {string} [prefix] */
function tempDir(t, prefix = 'dreamora-admin-cfg-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } })
  return dir
}

/** 构造不会泄露内部类型的 ConfigAdmin 测试实例。 */
/** @param {Record<string, any>} [overrides] */
function makeAdmin(overrides = {}) {
  const dir = overrides.dir ?? ''
  const fx = createMockEditor({ initial: overrides.initial ?? {}, inherited: overrides.inherited ?? {}, documentPath: overrides.documentPath ?? '' })
  const admin = dreamoraPlugin.createDreamoraConfigAdmin({
    getConfigEditor: () => overrides.noEditor ? undefined : /** @type {any} */ (fx.editor),
    getLiveConfig: () => fx.state.liveCfg,
    getAutomationStatus: () => ({ autoExtractMode: fx.state.liveCfg.autoExtract, autoRecallEnabled: fx.state.liveCfg.autoRecall }),
    getHostLlm: () => overrides.llm,
    ...(overrides.fetchImpl !== undefined ? { fetchImpl: /** @type {any} */ (overrides.fetchImpl) } : {}),
    ...(dir !== '' ? { backupDir: dir } : {}),
  })
  return { admin, ...fx, getLive: () => fx.state.liveCfg }
}

test('Config schema: 23 volatile + 5 reload keys = 28 keys, secret role on openaiApiKey', () => {
  const root = /** @type {any} */ (dreamoraPlugin.Config.toJSON())
  const doc = { dict: root.refs[String(root.uid)].dict, refs: root.refs }
  assert.equal(dreamoraPlugin.ALL_CONFIG_KEYS.length, 28)
  assert.equal(dreamoraPlugin.LIVE_CONFIG_KEYS.length, 23)
  assert.equal(dreamoraPlugin.RELOAD_CONFIG_KEYS.length, 5)
  assert.deepEqual([...new Set([...dreamoraPlugin.LIVE_CONFIG_KEYS, ...dreamoraPlugin.RELOAD_CONFIG_KEYS])].sort(), [...dreamoraPlugin.ALL_CONFIG_KEYS].sort())
  for (const key of dreamoraPlugin.LIVE_CONFIG_KEYS) {
    const refUid = doc.dict[key]
    assert.equal(doc.refs[String(refUid)].meta.volatile, true, `${key} should be volatile`)
  }
  for (const key of dreamoraPlugin.RELOAD_CONFIG_KEYS) {
    const refUid = doc.dict[key]
    assert.notEqual(doc.refs[String(refUid)].meta.volatile, true, `${key} should not be volatile`)
  }
  const keyMeta = doc.refs[String(doc.dict.openaiApiKey)].meta
  assert.equal(keyMeta.role, 'secret')
  assert.equal(keyMeta.volatile, true)
})

test('createLiveConfig unwraps real Cordis/schemastery volatile refs dynamically', async () => {
  const ctx = new Context()
  let rawSeen
  await new Promise(resolve => {
    ctx.plugin({
      name: 'dreamora-live-check',
      Config: dreamoraPlugin.Config,
      apply(/** @type {any} */ c, /** @type {any} */ cfg) {
        rawSeen = cfg
        resolve(undefined)
      },
    }, { capturePrefixes: ['记住：'], reasoningEffort: 'high' })
  })
  try {
    const cfg = dreamoraPlugin.createLiveConfig(rawSeen)
    assert.deepEqual(cfg.capturePrefixes, ['记住：'])
    assert.equal(cfg.reasoningEffort, 'high')
    assert.equal(cfg.autoExtract, 'off')
    assert.equal(typeof cfg.openaiExtraHeaders, 'string')
    assert.deepEqual(cfg.openaiExtraHeadersRecord, {})
  } finally {
    await ctx.fiber.dispose()
  }
})

test('resolveConfig validates reasoningEffort, openaiApiKey and multiline openaiExtraHeaders', () => {
  const ok = dreamoraPlugin.resolveConfig({
    openaiApiKey: '  sk-test-123  ',
    reasoningEffort: 'xhigh',
    openaiExtraHeaders: 'HTTP-Referer: https://example.com\n\nX-Title: Dreamora Memory\n',
  })
  assert.equal(ok.openaiApiKey, 'sk-test-123')
  assert.equal(ok.reasoningEffort, 'xhigh')
  assert.deepEqual(ok.openaiExtraHeadersRecord, { 'HTTP-Referer': 'https://example.com', 'X-Title': 'Dreamora Memory' })
  assert.deepEqual(dreamoraPlugin.resolveConfig({ openaiExtraHeaders: 'x-custom: a:b:c' }).openaiExtraHeadersRecord, { 'x-custom': 'a:b:c' })

  assert.throws(() => dreamoraPlugin.resolveConfig({ reasoningEffort: 'bad effort!' }), /reasoningEffort/)
  assert.throws(() => dreamoraPlugin.resolveConfig({ openaiApiKey: 'sk-a\nsk-b' }), /openaiApiKey/)
  assert.throws(() => dreamoraPlugin.resolveConfig({ openaiExtraHeaders: 'Authorization: Bearer hack' }), /reserved/)
  assert.throws(() => dreamoraPlugin.resolveConfig({ openaiExtraHeaders: 'Content-Type: text/plain' }), /reserved/)
  assert.throws(() => dreamoraPlugin.resolveConfig({ openaiExtraHeaders: 'NoColonHere' }), /Header-Name: value/)
})

test('ModelGovernor.updateLimits updates rate/budget/price limits live', () => {
  const governor = new dreamoraPlugin.ModelGovernor({
    source: { kind: 'host', complete: async () => { throw new Error('should not be called') } },
    rateLimitPerMinute: 6,
    budgetUsd: 0,
    inputPricePerMillion: 0,
    outputPricePerMillion: 0,
  })
  assert.equal(governor.snapshot().rateLimitPerMinute, 6)
  governor.updateLimits({ rateLimitPerMinute: 15, budgetUsd: 2.5, inputPricePerMillion: 1.2, outputPricePerMillion: 3.4 })
  const snap = governor.snapshot()
  assert.equal(snap.rateLimitPerMinute, 15)
  assert.equal(snap.budgetUsd, 2.5)
  assert.equal(snap.budgetUsd, 2.5)
})

test('host model source reads live getRoute and passes reasoningEffort to prepareCall and stream', async () => {
  let currentRoute = { provider: 'prov-a', model: 'model-a' }
  const seen = /** @type {any[]} */ ([]);
  const fakeLlm = {
    prepareCall: async (/** @type {any} */ config) => {
      seen.push({ kind: 'prepare', config })
      return {
        config: { provider: config.provider, model: config.model, maxTokens: config.maxTokens },
        stream(/** @type {any} */ options) {
          seen.push({ kind: 'stream', reasoningEffort: options.reasoningEffort, model: options.model })
          return (async function* () {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: 'OK' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
  const src = dreamoraPlugin.createHostModelSource({
    getLlm: () => /** @type {any} */ (fakeLlm),
    provider: 'stale',
    model: 'stale',
    getRoute: () => currentRoute,
  })
  const r1 = await src.complete({ system: 's', user: 'u', maxTokens: 32, timeoutMs: 5000, reasoningEffort: 'high' })
  assert.equal(r1.text, 'OK')
  currentRoute = { provider: 'prov-b', model: 'model-b' }
  await src.complete({ system: 's', user: 'u', maxTokens: 32, timeoutMs: 5000 })
  assert.equal(seen[0].config.provider, 'prov-a')
  assert.equal(seen[0].config.reasoningEffort, 'high')
  assert.equal(seen[1].reasoningEffort, 'high')
  assert.equal(seen[2].config.provider, 'prov-b')
  assert.equal(seen[2].config.model, 'model-b')
  assert.equal('reasoningEffort' in seen[2].config, false)
})

test('OpenAI source uses live getConnection, direct key precedence, extra headers and reasoning_effort', async (t) => {
  const prevEnv = process.env.DREAMORA_TEST_OPENAI_KEY
  process.env.DREAMORA_TEST_OPENAI_KEY = 'env-secret-key'
  t.after(() => {
    if (prevEnv === undefined) delete process.env.DREAMORA_TEST_OPENAI_KEY
    else process.env.DREAMORA_TEST_OPENAI_KEY = prevEnv
  })
  let conn = /** @type {any} */ ({
    baseUrl: 'https://api-one.example.com/v1',
    model: 'model-1',
    apiKeyEnv: 'DREAMORA_TEST_OPENAI_KEY',
    apiKey: 'direct-secret-key',
    extraHeaders: { 'x-title': 'Dreamora' },
  })
  const calls = /** @type {any[]} */ ([]);
  const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const src = dreamoraPlugin.createOpenAiCompatibleModelSource({
    baseUrl: 'https://initial.example.com/v1',
    model: 'initial-model',
    apiKeyEnv: 'DREAMORA_TEST_OPENAI_KEY',
    getConnection: () => conn,
    fetchImpl: /** @type {any} */ (fakeFetch),
  })
  const r1 = await src.complete({ system: 's', user: 'u', maxTokens: 50, timeoutMs: 5000, reasoningEffort: 'high' })
  assert.equal(r1.text, 'OK')
  assert.equal(calls[0].url, 'https://api-one.example.com/v1/chat/completions')
  assert.equal(calls[0].headers.authorization, 'Bearer direct-secret-key')
  assert.equal(calls[0].headers['x-title'], 'Dreamora')
  assert.equal(calls[0].body.model, 'model-1')
  assert.equal(calls[0].body.reasoning_effort, 'high')

  conn = { baseUrl: 'https://api-two.example.com/v1/', model: 'model-2', apiKeyEnv: 'DREAMORA_TEST_OPENAI_KEY', apiKey: '', extraHeaders: {} }
  await src.complete({ system: 's', user: 'u', maxTokens: 50, timeoutMs: 5000, reasoningEffort: '' })
  assert.equal(calls[1].url, 'https://api-two.example.com/v1/chat/completions')
  assert.equal(calls[1].headers.authorization, 'Bearer env-secret-key')
  assert.equal(calls[1].body.model, 'model-2')
  assert.equal('reasoning_effort' in calls[1].body, false)
})

test('listOpenAiCompatibleModels derives /models URL, sorts/dedupes ids and protects credentials', async () => {
  const seen = /** @type {any[]} */ ([]);
  const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    seen.push({ url: String(url), headers: init.headers })
    return new Response(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }, { id: 'a-model' }, { bad: 1 }] }), { status: 200 })
  }
  const listed = await dreamoraPlugin.listOpenAiCompatibleModels({
    baseUrl: 'https://api.example.com/v1/chat/completions',
    model: 'unused-model',
    apiKey: 'list-key',
    fetchImpl: /** @type {any} */ (fakeFetch),
  })
  assert.deepEqual(listed.models, ['a-model', 'z-model'])
  assert.equal(seen[0].url, 'https://api.example.com/v1/models')
  assert.equal(seen[0].headers.authorization, 'Bearer list-key')

  let called = false
  const neverFetch = async () => { called = true; throw new Error('must not fetch without key on remote host') }
  await assert.rejects(
    () => dreamoraPlugin.listOpenAiCompatibleModels({ baseUrl: 'https://api.example.com/v1', model: 'unused-model', apiKey: '', apiKeyEnv: 'DREAMORA_NONEXISTENT_ENV_VAR_999', fetchImpl: /** @type {any} */ (neverFetch) }),
    /API key is not set/,
  )
  assert.equal(called, false)
})

test('configAdmin.getConfig never leaks secret value; live patch, reload patch, secret set/clear work', () => {
  const SECRET = 'sk-super-private-12345'
  const x = makeAdmin({ initial: { capturePrefixes: ['记住：'], openaiApiKey: SECRET, rateLimitPerMinute: 6 } })
  const view = x.admin.getConfig()
  assert.equal(view.openaiApiKeyConfigured, true)
  assert.equal(Object.hasOwn(/** @type {Record<string, unknown>} */ (view.values), 'openaiApiKey'), false)
  assert.equal(JSON.stringify(view).includes(SECRET), false)

  const origRevision = view.revision
  return (async () => {
    // 1) 纯 volatile 修改：live 生效，规范化前缀数组，密钥不动
    const r1 = /** @type {any} */ (await x.admin.updateConfig({
      patch: { capturePrefixes: [' 记住： ', '存一下：', '存一下：'], reasoningEffort: 'low', rateLimitPerMinute: 11 },
      expectedRevision: origRevision,
    }))
    assert.equal(r1.ok, true)
    assert.equal(r1.applied, 'live')
    assert.deepEqual(x.state.current.capturePrefixes, ['记住：', '存一下：'])
    assert.equal(x.state.current.openaiApiKey, SECRET)
    assert.equal(x.getLive().rateLimitPerMinute, 11)

    // 2) 结构性非 volatile 值变化：标记 reload
    const r2 = /** @type {any} */ (await x.admin.updateConfig({ patch: { autoRecall: true } }))
    assert.equal(r2.ok, true)
    assert.equal(r2.applied, 'reload')
    assert.equal(x.state.current.autoRecall, true)

    // 3) 结构字段写同值：不需要重挂
    const r3 = /** @type {any} */ (await x.admin.updateConfig({ patch: { autoRecall: true } }))
    assert.equal(r3.applied, 'live')

    // 4) 清除直填密钥回退环境变量（传 '' 或 null 均清除 override）
    const r4 = /** @type {any} */ (await x.admin.updateConfig({ patch: { openaiApiKey: '' } }))
    assert.equal(r4.ok, true)
    assert.equal('openaiApiKey' in x.state.current, false)
    assert.equal(x.admin.getConfig().openaiApiKeyConfigured, false)

    // 5) null 清除普通字段 override 以回退默认
    await x.admin.updateConfig({ patch: { maxBodyChars: 500 } })
    assert.equal(x.state.current.maxBodyChars, 500)
    await x.admin.updateConfig({ patch: { maxBodyChars: null } })
    assert.equal('maxBodyChars' in x.state.current, false)
    assert.equal(x.getLive().maxBodyChars, 1000)
  })()
})

test('configAdmin.updateConfig rejects stale revision, unknown keys and invalid cross-field values without committing', async () => {
  const x = makeAdmin({ initial: { capturePrefixes: ['记住：'] } })
  const snapBefore = structuredClone(x.state.current)

  const conflict = /** @type {any} */ (await x.admin.updateConfig({ patch: { maxBodyChars: 700 }, expectedRevision: 'stale-hash-0000' }))
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'CONFIG_CONFLICT')
  assert.deepEqual(x.state.current, snapBefore)
  assert.equal(x.state.commits, 0)

  const unknownKey = /** @type {any} */ (await x.admin.updateConfig({ patch: { nonexistentField: 1 } }))
  assert.equal(unknownKey.code, 'INVALID_INPUT')

  const badOpenAi = /** @type {any} */ (await x.admin.updateConfig({ patch: { autoExtract: 'openai', openaiBaseUrl: 'http://remote-not-loopback.example.com/v1', openaiModel: 'm' } }))
  assert.equal(badOpenAi.ok, false)

  const missingModel = /** @type {any} */ (await x.admin.updateConfig({ patch: { autoExtract: 'openai', openaiBaseUrl: 'https://api.ok.example.com/v1', openaiModel: '' } }))
  assert.equal(missingModel.ok, false)

  const badDb = /** @type {any} */ (await x.admin.updateConfig({ patch: { databasePath: 'relative/memory.db' } }))
  assert.equal(badDb.ok, false)

  const badHeader = /** @type {any} */ (await x.admin.updateConfig({ patch: { openaiExtraHeaders: 'Authorization: Bearer injected' } }))
  assert.equal(badHeader.ok, false)
  assert.deepEqual(x.state.current, snapBefore)
  assert.equal(x.state.commits, 0)

  const noEditor = makeAdmin({ noEditor: true })
  const r = /** @type {any} */ (await noEditor.admin.updateConfig({ patch: { maxBodyChars: 500 } }))
  assert.equal(r.code, 'CONFIG_EDITOR_UNAVAILABLE')
  assert.equal(noEditor.admin.getConfig().writable, false)
})

test('configAdmin.updateConfig writes pre-save backup copy of profile patch when document exists', async (t) => {
  const dir = tempDir(t)
  const doc = join(dir, 'cordis.patch.yml')
  writeFileSync(doc, '# original yaml with !!js expr\n- id: keep\n  value: !!js process.env.HOME\n', 'utf8')
  const backupDir = join(dir, 'backups')
  const x = makeAdmin({ documentPath: doc, dir: backupDir })
  const r = /** @type {any} */ (await x.admin.updateConfig({ patch: { reasoningEffort: 'medium' } }))
  assert.equal(r.ok, true)
  assert.equal(typeof r.backupPath, 'string')
  assert.equal(existsSync(r.backupPath), true)
  assert.match(readFileSync(r.backupPath, 'utf8'), /!!js process\.env\.HOME/)
})

test('configAdmin.listModels host & openai paths never leak draft API key and never run generation for listings', async () => {
  let listModelsCalls = 0
  const fakeLlm = {
    listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }, { id: 'custom-p', name: 'Custom P' }],
    listConfigurableProviders: () => [{ provider: 'custom-p', name: 'Duplicate Custom P' }, { provider: 'dormant-p', name: 'Dormant' }],
    listModels: async (/** @type {string} */ pid) => {
      listModelsCalls += 1
      return [{ id: `${pid}-m1`, name: 'Model One' }, { id: `${pid}-m2`, name: 'Model Two' }]
    },
  }
  const x = makeAdmin({ initial: {}, llm: fakeLlm })
  const all = /** @type {any} */ (await x.admin.listModels({ mode: 'host' }))
  assert.equal(all.ok, true)
  assert.deepEqual(all.providers.map((/** @type {any} */ p) => p.id), ['deepseek-official', 'custom-p', 'dormant-p'])
  assert.equal(listModelsCalls, 0, 'provider listing alone must not fan out listModels')

  const one = /** @type {any} */ (await x.admin.listModels({ mode: 'host', provider: 'deepseek-official' }))
  assert.equal(one.ok, true)
  assert.equal(one.models.length, 2)
  assert.equal(listModelsCalls, 1)

  const DRAFT_KEY = 'draft-only-key-9999'
  let seenAuth = ''
  const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    seenAuth = init.headers.authorization
    assert.equal(String(url), 'https://gateway.example.com/v1/models')
    return new Response(JSON.stringify({ data: [{ id: 'gpt-test' }] }), { status: 200 })
  }
  const y = makeAdmin({ initial: { openaiBaseUrl: 'https://gateway.example.com/v1', openaiModel: 'gpt-test' }, fetchImpl: fakeFetch })
  const listed = /** @type {any} */ (await y.admin.listModels({ mode: 'openai', baseUrl: 'https://gateway.example.com/v1', apiKey: DRAFT_KEY }))
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.models, ['gpt-test'])
  assert.equal(seenAuth, `Bearer ${DRAFT_KEY}`)
  assert.equal(JSON.stringify(listed).includes(DRAFT_KEY), false)
  assert.equal(y.state.current.openaiApiKey, undefined, 'draft key from listModels must never be persisted')
})

test('configAdmin.testModel runs one tiny completion with reasoningEffort and never leaks secrets on HTTP errors', async () => {
  const SECRET = 'sk-test-probe-secret'
  const calls = /** @type {any[]} */ ([]);
  let respondWithError = false
  const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    const body = JSON.parse(init.body)
    calls.push({ url: String(url), body, auth: init.headers.authorization })
    if (respondWithError) {
      return new Response(`invalid api key ${SECRET}`, { status: 401, headers: { 'content-type': 'text/plain' } })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 8, completion_tokens: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const y = makeAdmin({
    initial: { openaiBaseUrl: 'https://api.example.com/v1', openaiModel: 'saved-model', openaiApiKey: 'saved-key' },
    fetchImpl: fakeFetch,
  })
  const ok = /** @type {any} */ (await y.admin.testModel({
    mode: 'openai', baseUrl: 'https://api.example.com/v1', model: 'draft-model', apiKey: SECRET, reasoningEffort: 'medium',
  }))
  assert.equal(ok.ok, true)
  assert.equal(ok.sample, 'OK')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.model, 'draft-model')
  assert.equal(calls[0].body.max_tokens, 32)
  assert.equal(calls[0].body.reasoning_effort, 'medium')
  assert.equal(calls[0].auth, `Bearer ${SECRET}`)
  assert.equal(JSON.stringify(ok).includes(SECRET), false)

  respondWithError = true
  const failRes = /** @type {any} */ (await y.admin.testModel({ mode: 'openai', apiKey: SECRET }))
  assert.equal(failRes.ok, false)
  assert.equal(failRes.code, 'MODEL_AUTH_FAILED')
  assert.equal(JSON.stringify(failRes).includes(SECRET), false)

  // host 测试：走宿主 prepareCall 一次
  let hostCalls = 0
  const fakeLlm = {
    prepareCall: async (/** @type {any} */ cfg) => {
      hostCalls += 1
      assert.equal(cfg.provider, 'p1')
      assert.equal(cfg.model, 'm1')
      assert.equal(cfg.reasoningEffort, 'low')
      return {
        config: cfg,
        stream() {
          return (async function* () {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: 'OK' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
  const h = makeAdmin({ llm: fakeLlm })
  const hRes = /** @type {any} */ (await h.admin.testModel({ mode: 'host', provider: 'p1', model: 'm1', reasoningEffort: 'low' }))
  assert.equal(hRes.ok, true)
  assert.equal(hRes.sample, 'OK')
  assert.equal(hostCalls, 1)
})

test('HTTP config endpoints are profile-global (configurable even before any main session starts; memory scopes still session-bound)', async () => {
  let serviceCalls = 0
  const stubService = {
    getConfig: () => { serviceCalls += 1; return { ok: true, marker: true } },
    updateConfig: async () => { serviceCalls += 1; return { ok: true } },
    listModels: async () => { serviceCalls += 1; return { ok: true } },
    testModel: async () => { serviceCalls += 1; return { ok: true } },
  }
  const routes = dreamoraPlugin.createDreamoraAdminRoutes(/** @type {any} */ ({
    isMainSession: (/** @type {string} */ id) => id === 'main-1',
    listMainSessionIds: () => ['main-1'],
    configAdmin: stubService,
  }))
  assert.equal(routes.length, 14)

  const invoke = async (/** @type {string} */ ep, /** @type {unknown} */ body) => {
    const r = routes.find(x => x.path.endsWith(`/${ep}`))
    assert.ok(r)
    const res = await r.fetch(new Request(`http://127.0.0.1${r.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    return res.json()
  }

  assert.equal((await invoke('config-get', { sessionId: 'main-1' })).ok, true)
  assert.equal((await invoke('config-update', { sessionId: 'main-1', patch: { maxBodyChars: 600 } })).ok, true)
  assert.equal((await invoke('model-options', { sessionId: 'main-1', mode: 'host' })).ok, true)
  assert.equal((await invoke('model-test', { sessionId: 'main-1', mode: 'host' })).ok, true)
  assert.equal(serviceCalls, 4)

  // 插件配置是 profile 级全局设置：宿主刚启动尚无存活主会话时也应能读写配置与读取模型列表
  //（安全边界由 ctx.connection.fetch 的 owner-only 鉴权与 Host/Origin 校验保证，不依赖会话是否存在）。
  const noSessionRoutes = dreamoraPlugin.createDreamoraAdminRoutes(/** @type {any} */ ({
    isMainSession: () => false,
    listMainSessionIds: () => [],
    configAdmin: stubService,
  }))
  for (const ep of ['config-get', 'config-update', 'model-options', 'model-test']) {
    const r = noSessionRoutes.find(x => x.path.endsWith(`/${ep}`))
    assert.ok(r !== undefined)
    const res = await r.fetch(new Request(`http://127.0.0.1${r.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'subagent-1', patch: {} }) }))
    assert.equal((await res.json()).ok, true)
  }
  assert.equal(serviceCalls, 8)
})

test('ConfigAdmin.getConfig: backups 只读列最近 5 份 .yml 按 mtime 倒序，目录不存在容错', async (t) => {
  const { utimesSync } = await import('node:fs')
  const dir = tempDir(t, 'dreamora-backups-')
  assert.deepEqual(/** @type {any} */ (makeAdmin({ dir: join(dir, 'missing') }).admin.getConfig()).backups.items, [])
  for (let i = 0; i < 7; i += 1) {
    const p = join(dir, `config-${i}.yml`)
    writeFileSync(p, `autoRecall: false\n# backup ${i}\n`, 'utf8')
    const tms = Math.floor((Date.now() - (10 - i) * 60000) / 1000)
    utimesSync(p, tms, tms)
  }
  writeFileSync(join(dir, 'ignore.txt'), 'not yaml', 'utf8')
  const bk = /** @type {any} */ (makeAdmin({ dir }).admin.getConfig()).backups
  assert.equal(bk.backupDir, dir)
  assert.equal(bk.total, 7)
  assert.equal(bk.items.length, 5)
  assert.equal(bk.items[0].name, 'config-6.yml')
  assert.equal(bk.items[4].name, 'config-2.yml')
  assert.ok(typeof bk.items[0].mtimeMs === 'number')
})
