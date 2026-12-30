// @ts-check
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MemoryStore } from '@dreamora/core'
import * as dreamoraPlugin from '../dist/index.js'

/**
 * @param {import('node:test').TestContext} t
 */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dreamora-httpapi-'))
  /** @type {Array<() => void | Promise<void>>} */
  const cleanups = []
  t.after(() => {
    for (const fn of cleanups.splice(0).reverse()) {
      try { fn() } catch { /* best-effort cleanup */ }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  return { dir, onCleanup: (/** @type {() => void} */ fn) => { cleanups.push(fn) } }
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ withMainSessions?: boolean }} [opts]
 */
function createFixture(t, opts = {}) {
  const { dir, onCleanup } = tempDir(t)
  const ws1Dir = join(dir, 'ws1')
  const ws2Dir = join(dir, 'ws2')
  mkdirSync(ws1Dir, { recursive: true })
  mkdirSync(ws2Dir, { recursive: true })

  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const wsBySession = new Map([
    ['caller-1', { id: 'ws-1', defaultEnvironmentId: 'env-1' }],
    ['src-1', { id: 'ws-1', defaultEnvironmentId: 'env-1' }],
    ['caller-2', { id: 'ws-2', defaultEnvironmentId: 'env-2' }],
    ['sub-1', { id: 'ws-1', defaultEnvironmentId: 'env-1' }],
  ])
  const envDirs = new Map([['env-1', ws1Dir], ['env-2', ws2Dir]])
  const workspaces = {
    resolveBySession: (/** @type {string} */ sid) => wsBySession.get(sid),
    mainDirectory: (/** @type {string} */ envId) => {
      const d = envDirs.get(envId)
      if (d === undefined) throw new Error('env missing')
      return d
    },
  }
  /** @type {Map<string, any>} */
  const windows = new Map()
  const sessionQuery = {
    /** @param {{ sessionId: string, seq: number }} req */
    readEvent: async ({ sessionId, seq }) => {
      const found = windows.get(`${sessionId}:${seq}`)
      if (found === undefined) throw new Error('not found')
      return found
    },
  }

  const store = MemoryStore.open(join(dir, 'http.sqlite'))
  const resolver = new dreamoraPlugin.ScopeResolver({
    workspaces,
    bindings: new dreamoraPlugin.ProjectBindings(join(dir, 'bindings.json')),
    enableProjectScope: true,
  })
  const dataAdmin = dreamoraPlugin.createDreamoraDataAdmin({ store, resolver })
  onCleanup(() => {
    dataAdmin.clearPending()
    store.close()
  })

  const subagentIds = new Set(['sub-1'])
  const knownIds = new Set(['caller-1', 'caller-2', 'src-1', 'sub-1'])
  const withMain = opts.withMainSessions !== false

  const deps = {
    store,
    resolver,
    workspaces,
    sessionQuery,
    dataAdmin,
    isMainSession: (/** @type {string} */ id) => knownIds.has(id) && !subagentIds.has(id),
    listMainSessionIds: () => (withMain ? ['caller-1', 'src-1', 'caller-2'] : []),
  }
  const routes = dreamoraPlugin.createDreamoraAdminRoutes(deps)
  const byName = new Map(routes.map((r) => [r.path.slice(`${dreamoraPlugin.ADMIN_HTTP_PATH_PREFIX}/`.length), r]))

  /** @param {string} endpoint @param {unknown} body @param {boolean} [rawInvalid] */
  async function call(endpoint, body, rawInvalid = false) {
    const route = byName.get(/** @type {string} */ (endpoint))
    assert.ok(route !== undefined, `route ${endpoint} exists`)
    const res = await route.fetch(
      new Request(`http://127.0.0.1${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: rawInvalid ? (typeof body === 'string' ? body : JSON.stringify(body)) : JSON.stringify(body),
      }),
    )
    const data = await res.json()
    return { status: res.status, data: /** @type {Record<string, any>} */ (data) }
  }

  /** @param {string} sessionId @param {number} seq @param {string} text */
  function putUserEvent(sessionId, seq, text) {
    windows.set(`${sessionId}:${seq}`, {
      session: { id: sessionId },
      inheritedEventCount: 0,
      target: {
        type: 'user/message',
        seq,
        time: 1700000000000 + seq,
        data: { id: `m-${sessionId}-${seq}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
      },
    })
  }

  return { dir, store, dataAdmin, resolver, workspaces, wsBySession, windows, deps, routes, call, putUserEvent }
}

test('HTTP route table: 14 POST-only buffered routes under /api/dreamora-admin, strict JSON object body', async (t) => {
  const fx = createFixture(t)
  assert.equal(fx.routes.length, 14)
  const paths = new Set()
  for (const r of fx.routes) {
    assert.ok(r.path.startsWith('/api/dreamora-admin/'))
    assert.deepEqual(r.methods, ['POST'])
    assert.equal(r.requestBody, 'buffered')
    paths.add(r.path)
  }
  assert.equal(paths.size, 14)

  const badJson = await fx.call('list', 'not-json{', true)
  assert.equal(badJson.status, 400)
  assert.equal(badJson.data.ok, false)
  const arrJson = await fx.call('list', [1, 2, 3], true)
  assert.equal(arrJson.status, 400)
  assert.equal(arrJson.data.ok, false)
})

test('overview: auto-selects live main session, exposes workspace/global and bound project; falls back to global-only without main session', async (t) => {
  const fx = createFixture(t)
  const ov1 = (await fx.call('overview', {})).data
  assert.equal(ov1.ok, true)
  assert.equal(ov1.sessionId, 'caller-1')
  assert.deepEqual(ov1.scopes.map((/** @type {any} */ s) => s.kind), ['workspace', 'global'])

  // Establish project binding at workspace root via resolver createProject once (explicit binding).
  const proj = fx.resolver.resolveScope('caller-1', undefined, { kind: 'project', repoDir: fx.workspaces.mainDirectory('env-1') }, { createProject: true })
  assert.equal(proj.ok, true)
  const ov2 = (await fx.call('overview', {})).data
  assert.equal(ov2.ok, true)
  assert.ok(ov2.scopes.some((/** @type {any} */ s) => s.kind === 'project'))

  const bare = createFixture(t, { withMainSessions: false })
  const ovNone = (await bare.call('overview', {})).data
  assert.equal(ovNone.ok, true)
  assert.equal(ovNone.sessionId, '')
  assert.deepEqual(ovNone.scopes.map((/** @type {any} */ s) => s.kind), ['global'])
  assert.ok(ovNone.memorySummary !== undefined)

  // 无存活会话时：全局配置读写与 global scope 读写可用；workspace scope 仍严格拒绝。
  ;(/** @type {any} */ (bare.deps)).configAdmin = {
    getConfig: () => ({ ok: true, values: { budgetUsd: 0 }, revision: 'r1', writable: true, backups: { backupDir: '', total: 0, items: [] } }),
    updateConfig: (/** @type {any} */ req) => ({ ok: true, revision: 'r2', values: { budgetUsd: req.patch.budgetUsd }, applied: 'hot' }),
    listModels: () => ({ ok: true, models: [] }),
    testModel: () => ({ ok: true, message: 'not called' }),
  }
  const cg = (await bare.call('config-get', {})).data
  assert.equal(cg.ok, true)
  const cu = (await bare.call('config-update', { patch: { budgetUsd: 2 } })).data
  assert.equal(cu.ok, true)
  assert.equal(cu.values.budgetUsd, 2)
  const gCreate = (await bare.call('create', { selector: { kind: 'global' }, body: '无会话全局记忆', tags: ['兜底'] })).data
  assert.equal(gCreate.ok, true)
  const gList = (await bare.call('list', { selector: { kind: 'global' } })).data
  assert.equal(gList.ok, true)
  assert.equal(gList.count, 1)
  const wList = (await bare.call('list', { selector: { kind: 'workspace' } })).data
  assert.equal(wList.ok, false)
  assert.equal(wList.code, 'SCOPE_UNAVAILABLE')
})

test('subagent sessionId in HTTP body is never used as caller; body origin spoof is ignored', async (t) => {
  const fx = createFixture(t)
  // Ask specifically as sub-1 (header.origin would be 'subagent'), origin field is ignored -> falls back to real main session.
  const res = (await fx.call('list', { sessionId: 'sub-1', selector: { kind: 'workspace' }, origin: undefined })).data
  assert.equal(res.ok, true)
  assert.equal(res.sessionId, 'caller-1')

  // Construct an instance where isMainSession refuses every requested & listed id (subagent-only world).
  const subOnlyDeps = {
    ...fx.deps,
    listMainSessionIds: () => ['sub-1'],
    isMainSession: () => false,
  }
  const subRoutes = dreamoraPlugin.createDreamoraAdminRoutes(subOnlyDeps)
  const subListRoute = subRoutes.find((r) => r.path.endsWith('/list'))
  assert.ok(subListRoute)
  const subRes = await subListRoute.fetch(
    new Request('http://127.0.0.1/api/dreamora-admin/list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sub-1', selector: { kind: 'workspace' } }),
    }),
  )
  const subData = /** @type {any} */ (await subRes.json())
  assert.equal(subData.ok, false)
  assert.equal(subData.code, 'SCOPE_UNAVAILABLE')
})

test('local CRUD & Chinese search without model; manual correct blocks stale automatic writes; remove writes tombstone', async (t) => {
  const fx = createFixture(t)
  const created = (await fx.call('create', { selector: { kind: 'workspace' }, body: '用户喜欢手冲咖啡与浅烘焙', tags: ['饮品', '偏好'] })).data
  assert.equal(created.ok, true)
  assert.equal(created.revision, 1)

  const created2 = (await fx.call('create', { selector: { kind: 'workspace' }, body: '项目构建命令是 pnpm build' })).data
  assert.equal(created2.ok, true)

  const all = (await fx.call('list', { selector: { kind: 'workspace' } })).data
  assert.equal(all.ok, true)
  assert.equal(all.count, 2)

  const sub = (await fx.call('list', { selector: { kind: 'workspace' }, query: '咖啡' })).data
  assert.equal(sub.count, 1)
  assert.equal(sub.memories[0].memoryId, created.memoryId)

  const words = (await fx.call('list', { selector: { kind: 'workspace' }, query: '咖啡 偏好', mode: 'words' })).data
  assert.equal(words.count, 0) // 偏好 is tag, not body word -> every query word must appear in body
  const wordsBody = (await fx.call('list', { selector: { kind: 'workspace' }, query: '手冲 咖啡', mode: 'words' })).data
  assert.equal(wordsBody.count, 1)

  const corrected = (await fx.call('correct', {
    selector: { kind: 'workspace' },
    memoryId: created.memoryId,
    revision: 1,
    body: '用户改为喜欢冰滴咖啡',
    tags: ['饮品'],
  })).data
  assert.equal(corrected.ok, true)
  assert.equal(corrected.revision, 2)

  // Stale automatic background write at revision 1 must be rejected by Core because manual writer bumped revision.
  const wsScopeRes = fx.resolver.resolveScope('caller-1', undefined, { kind: 'workspace' }, { createProject: false })
  assert.ok(wsScopeRes.ok)
  if (!wsScopeRes.ok) return
  assert.throws(
    () => fx.store.update(wsScopeRes.scope, created.memoryId, { eventId: randomUUID(), revision: 1, body: '旧后台任务写回' }),
    (err) => /** @type {any} */ (err).code === 'REVISION_CONFLICT',
  )

  // Stale HTTP correct also returns REVISION_CONFLICT rather than overwriting.
  const staleHttp = (await fx.call('correct', {
    selector: { kind: 'workspace' },
    memoryId: created.memoryId,
    revision: 1,
    body: '并发旧版本覆盖',
  })).data
  assert.equal(staleHttp.ok, false)
  assert.equal(staleHttp.code, 'REVISION_CONFLICT')

  const removed = (await fx.call('remove', { selector: { kind: 'workspace' }, memoryId: created.memoryId, revision: 2 })).data
  assert.equal(removed.ok, true)
  const after = (await fx.call('list', { selector: { kind: 'workspace' }, query: '咖啡' })).data
  assert.equal(after.count, 0)
  const revive = (await fx.call('correct', {
    selector: { kind: 'workspace' },
    memoryId: created.memoryId,
    revision: 3,
    body: '试图复活已删记忆',
  })).data
  assert.equal(revive.ok, false)
})

test('secret/body/tag filters on HTTP match model-tool filtering (no backdoor via browser)', async (t) => {
  const fx = createFixture(t)
  // Find a secret sample that Dreamora security layer recognizes.
  const secretBody = '私钥 -----BEGIN PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy6B4C'
  assert.notEqual(dreamoraPlugin.findSensitiveReason(secretBody), undefined, 'fixture secret recognized by filter')
  // Single-line <=64-char secret sample for tag filter (tags reject control chars before secret scan).
  const tagCandidate = ['sk-' + 'a'.repeat(40), 'ghp_' + 'b'.repeat(36)].find((c) => dreamoraPlugin.findSensitiveReason(c) !== undefined)
  assert.ok(tagCandidate !== undefined, 'single-line tag secret sample recognized by filter')

  const badBody = (await fx.call('create', { selector: { kind: 'workspace' }, body: secretBody })).data
  assert.equal(badBody.ok, false)
  assert.equal(badBody.code, 'SENSITIVE_CONTENT')

  const badTag = (await fx.call('create', { selector: { kind: 'workspace' }, body: '正常内容', tags: [tagCandidate] })).data
  assert.equal(badTag.ok, false)
  assert.equal(badTag.code, 'SENSITIVE_CONTENT')

  const tooLong = (await fx.call('create', { selector: { kind: 'workspace' }, body: 'a'.repeat(2001) })).data
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.code, 'INVALID_INPUT')

  const badLimit = (await fx.call('list', { selector: { kind: 'workspace' }, limit: 9999 })).data
  assert.equal(badLimit.ok, false)
  assert.equal(badLimit.code, 'INVALID_INPUT')
})

test('workspace scope isolation: cross-workspace memoryId cannot be corrected or read via another caller', async (t) => {
  const fx = createFixture(t)
  const m1 = (await fx.call('create', { sessionId: 'caller-1', selector: { kind: 'workspace' }, body: 'ws1 专属偏好' })).data
  const m2 = (await fx.call('create', { sessionId: 'caller-2', selector: { kind: 'workspace' }, body: 'ws2 专属偏好' })).data
  assert.ok(m1.ok && m2.ok)

  const l1 = (await fx.call('list', { sessionId: 'caller-1', selector: { kind: 'workspace' } })).data
  assert.equal(l1.count, 1)
  assert.equal(l1.memories[0].body, 'ws1 专属偏好')

  const cross = (await fx.call('correct', {
    sessionId: 'caller-1',
    selector: { kind: 'workspace' },
    memoryId: m2.memoryId,
    revision: 1,
    body: '越权写入',
  })).data
  assert.equal(cross.ok, false)
  assert.ok(cross.code === 'NOT_FOUND')
})

test('source endpoint delegates to readAuthorizedSource: verbatim read and live revocation on workspace move', async (t) => {
  const fx = createFixture(t)
  const locator = dreamoraPlugin.formatMessageLocator('src-1', 3)
  fx.putUserEvent('src-1', 3, '原始决定：数据库端口用 5432')
  const resolved = fx.resolver.resolveScope('caller-1', undefined, { kind: 'workspace' }, { createProject: false })
  assert.ok(resolved.ok)
  if (!resolved.ok) return
  const mid = randomUUID()
  fx.store.create(resolved.scope, {
    memoryId: mid,
    eventId: randomUUID(),
    body: '数据库端口用 5432',
    sources: [{ kind: 'message', id: locator }],
  })

  const okRes = (await fx.call('source', { selector: { kind: 'workspace' }, memoryId: mid, sourceId: locator })).data
  assert.equal(okRes.ok, true)
  assert.equal(okRes.text, '原始决定：数据库端口用 5432')

  // Unlinked source locator never triggers readEvent.
  const otherLocator = dreamoraPlugin.formatMessageLocator('src-1', 99)
  fx.putUserEvent('src-1', 99, '未关联消息正文')
  const unlinked = (await fx.call('source', { selector: { kind: 'workspace' }, memoryId: mid, sourceId: otherLocator })).data
  assert.equal(unlinked.ok, false)

  // Move source session to another workspace -> authorization revoked.
  fx.wsBySession.set('src-1', { id: 'ws-2', defaultEnvironmentId: 'env-2' })
  const revoked = (await fx.call('source', { selector: { kind: 'workspace' }, memoryId: mid, sourceId: locator })).data
  assert.equal(revoked.ok, false)
  assert.equal(revoked.code, 'SOURCE_REVOKED')
})

test('HTTP export-json / export-markdown / preview-confirm import: browser blob content flow, no server path, single-use token', async (t) => {
  const fx = createFixture(t)
  await fx.call('create', { sessionId: 'caller-1', selector: { kind: 'workspace' }, body: '导出测试条目甲' })
  await fx.call('create', { sessionId: 'caller-1', selector: { kind: 'workspace' }, body: '导出测试条目乙' })

  const jsonExp = (await fx.call('export-json', { sessionId: 'caller-1', selector: { kind: 'workspace' } })).data
  assert.equal(jsonExp.ok, true)
  assert.equal(jsonExp.count, 2)
  assert.equal(jsonExp.filename, 'dreamora-export-workspace.json')
  assert.ok(jsonExp.content.includes('dreamora-memory'))

  const mdExp = (await fx.call('export-markdown', { sessionId: 'caller-1', selector: { kind: 'workspace' } })).data
  assert.equal(mdExp.ok, true)
  assert.ok(mdExp.filename.endsWith('.md'))

  // Preview import into global scope (different scope from workspace source inside payload -> conflict breakdown reported).
  const prev = (await fx.call('import-preview', { sessionId: 'caller-1', selector: { kind: 'global' }, text: jsonExp.content })).data
  assert.equal(prev.ok, true)
  assert.equal(typeof prev.token, 'string')
  assert.equal(typeof prev.breakdown.scopeMismatch, 'number')

  const prevBefore = fx.dataAdmin.pendingCount()
  assert.equal(prevBefore, 1)
  const confirmed = (await fx.call('import-confirm', { sessionId: 'caller-1', token: prev.token })).data
  assert.equal(confirmed.ok, true)

  // Token is single-use: second confirm fails cleanly.
  const again = (await fx.call('import-confirm', { sessionId: 'caller-1', token: prev.token })).data
  assert.equal(again.ok, false)
})

test('registerAdminHttpLifecycle: registers on connection service when available, tolerates missing connection/inject', (t) => {
  void t
  /** @type {dreamoraPlugin.ConnectionFetchRouteLike[]} */
  const registered = []
  /** @type {string[]} */
  const injectedNames = []
  const fakeCtx = /** @type {any} */ ({
    inject: (/** @type {string[]} */ names, /** @type {(c: any) => void} */ cb) => {
      injectedNames.push(...names)
      cb({ get: (/** @type {string} */ name) => (name === 'connection' ? { fetch: { register: (/** @type {any} */ r) => registered.push(r) } } : undefined) })
    },
  })
  const fx = createFixture(t)
  dreamoraPlugin.registerAdminHttpLifecycle(fakeCtx, fx.deps)
  assert.deepEqual(injectedNames, ['connection'])
  assert.equal(registered.length, 14)

  // Missing get / missing connection / broken fetch object: never throws.
  dreamoraPlugin.registerAdminHttpLifecycle(/** @type {any} */ ({
    inject: (/** @type {string[]} */ _n, /** @type {(c: any) => void} */ cb) => cb({}),
  }), fx.deps)
  dreamoraPlugin.registerAdminHttpLifecycle(/** @type {any} */ ({
    inject: (/** @type {string[]} */ _n, /** @type {(c: any) => void} */ cb) => cb({ get: () => ({ fetch: {} }) }),
  }), fx.deps)
  assert.doesNotThrow(() => dreamoraPlugin.registerAdminHttpLifecycle(/** @type {any} */ ({}), fx.deps))
})

test('overview memorySummary: 跨 scope 精确计数与 Top 8 标签聚合，不改变 14 条路由契约', async (t) => {
  const fx = createFixture(t)
  assert.equal(fx.routes.length, 14)
  for (let i = 0; i < 3; i += 1) {
    const r = (await fx.call('create', { selector: { kind: 'workspace' }, body: `偏好测试 ${i}`, tags: ['饮品', `标签${i}`] })).data
    assert.equal(r.ok, true)
  }
  const g = (await fx.call('create', { selector: { kind: 'global' }, body: '全局偏好手冲咖啡', tags: ['饮品'] })).data
  assert.equal(g.ok, true)
  const ov = (await fx.call('overview', {})).data
  assert.equal(ov.ok, true)
  assert.equal(ov.memorySummary.byKind.workspace, 3)
  assert.equal(ov.memorySummary.byKind.global, 1)
  assert.equal(ov.memorySummary.total, ov.memorySummary.byKind.workspace + ov.memorySummary.byKind.project + ov.memorySummary.byKind.global)
  const tagMap = Object.fromEntries(/** @type {Array<[string, number]>} */ (ov.memorySummary.tags))
  assert.equal(tagMap['饮品'], 4)
  assert.ok(ov.memorySummary.tags.length <= 8)
})
