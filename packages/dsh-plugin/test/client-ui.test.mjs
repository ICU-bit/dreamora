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
const pkgJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/**
 * Loads dist/client.js exactly like DSH `ClientModuleRegistry` does in a browser:
 * executes the script so window.__ModuleLoader__.load({ id, factory }) is called,
 * then runs factory(require) with real React modules from the module table.
 */
function loadClientModule() {
  const code = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
  /** @type {Array<{ id: string, factory: (req: (id: string) => unknown) => Record<string, any> }>} */
  const calls = []
  const fakeWindow = {
    __ModuleLoader__: {
      load: (/** @type {{ id: string, factory: (req: (id: string) => unknown) => Record<string, any> }} */ entry) => {
        calls.push(entry)
      },
    },
  }
  vm.runInNewContext(code, { window: fakeWindow, URL, Response, Blob, setTimeout, clearTimeout }, { filename: 'client.js' })
  assert.equal(calls.length, 1, 'bundle registers exactly one ModuleLoader entry')
  const first = calls[0]
  assert.ok(first !== undefined)
  const requiredIds = /** @type {string[]} */ ([])
  const modExports = first.factory((spec) => {
    requiredIds.push(spec)
    if (spec === 'react') return React
    if (spec === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected external module: ${spec}`)
  })
  const firstEntry = calls[0]
  assert.ok(firstEntry !== undefined)
  return { entry: firstEntry, exports: modExports, requiredIds }
}

test('client package.json contract: web platform, package-name dsh.client.inject, no runtime dependencies', () => {
  assert.equal(pkgJson.exports['./client'], './dist/client.js')
  assert.equal(pkgJson.dsh.client.platform, 'web')
  assert.ok(Array.isArray(pkgJson.dsh.client.inject) && pkgJson.dsh.client.inject.length >= 1)
  for (const dep of pkgJson.dsh.client.inject) {
    assert.ok(dep.startsWith('@deepseek-ai/'), `inject entry is npm package name: ${dep}`)
  }
  assert.equal(pkgJson.dsh.client.external, undefined)
  assert.equal(pkgJson.dependencies, undefined)
})

test('dist/client.js ModuleLoader wrapper shape, external React imports, inject & slot lifecycle', () => {
  const { entry, exports: mod, requiredIds } = loadClientModule()
  assert.equal(entry.id, '@dreamora/dsh-plugin')
  assert.deepEqual([...mod.inject], ['slots'])
  assert.equal(typeof mod.apply, 'function')
  assert.ok(requiredIds.includes('react'))
  assert.ok(requiredIds.includes('react/jsx-runtime'))
  assert.ok(requiredIds.every((id) => id === 'react' || id === 'react/jsx-runtime'))

  /** @type {Array<{ name: string, opts: Record<string, any>, comp: unknown }>} */
  const registrations = []
  let cleanup = /** @type {undefined | (() => void)} */ (undefined)
  /** @type {string[]} */
  const disposed = []
  const mockSlots = {
    inject: (/** @type {string} */ slotName, /** @type {() => () => void} */ cb) => {
      const d = cb()
      return () => {
        disposed.push(slotName)
        d()
      }
    },
    register: (/** @type {Record<string, any>} */ opts, /** @type {unknown} */ comp) => {
      registrations.push({ name: opts.name, opts, comp })
      return () => {}
    },
  }
  const mockCtx = {
    effect: (/** @type {() => () => void} */ fn, /** @type {string} */ _label) => {
      cleanup = fn()
      return () => cleanup?.()
    },
    slots: mockSlots,
  }
  mod.apply(mockCtx)
  assert.equal(registrations.length, 2)
  const mainReg = registrations.find((r) => r.name === 'main')
  const navReg = registrations.find((r) => r.name === 'sidebar.panellist')
  assert.ok(mainReg && navReg)
  assert.equal(mainReg.opts.key, 'dreamora')
  assert.equal(navReg.opts.id, 'dreamora')
  assert.equal(navReg.opts.label, '记忆中心')
  assert.equal(typeof mod.MemoryCenter, 'function')

  assert.equal(typeof cleanup, 'function')
  cleanup?.()
  assert.deepEqual(disposed, ['sidebar.panellist', 'main'])
})

test('client pure helpers: parseTagText splits Chinese/English commas and dedups', () => {
  const { exports: mod } = loadClientModule()
  assert.deepEqual([...mod.parseTagText('偏好, 饮品，工具,,偏好  ')].map(String), ['偏好', '饮品', '工具'])
  assert.equal(mod.formatTagText(['a', 'b']), 'a, b')
})

test('createApiClient sends POST JSON to expected endpoints, handles markdown export path and network errors', async () => {
  const { exports: mod } = loadClientModule()
  /** @type {Array<{ url: string, init: RequestInit }>} */
  const seen = []
  /** @type {(input: any, init: any) => Promise<Response>} */
  const fakeFetch = async (input, init) => {
    seen.push({ url: String(input), init })
    return Response.json({ ok: true, count: 0, memories: [], scopes: [], sessionId: 's1', workspaceDir: '', result: { inserted: 1, unchanged: 0, conflicts: [] }, content: 'x', filename: 'y.md', token: 't', preview: { total: 1, wouldInsert: 1, unchanged: 0, conflicts: [] }, breakdown: {} })
  }
  const api = mod.createApiClient({ fetchImpl: fakeFetch, baseUrl: 'http://127.0.0.1:3080/index.html' })
  await api.overview()
  await api.list({ selector: { kind: 'workspace' }, query: '咖啡', mode: 'words' })
  await api.exportData({ selector: { kind: 'workspace' }, format: 'json' })
  await api.exportData({ selector: { kind: 'workspace' }, format: 'markdown' })
  await api.previewImport({ selector: { kind: 'global' }, text: '{}' })
  await api.confirmImport({ token: 'tok-1' })

  const urls = seen.map((s) => new URL(s.url).pathname)
  assert.deepEqual(urls, [
    '/api/dreamora-admin/overview',
    '/api/dreamora-admin/list',
    '/api/dreamora-admin/export-json',
    '/api/dreamora-admin/export-markdown',
    '/api/dreamora-admin/import-preview',
    '/api/dreamora-admin/import-confirm',
  ])
  for (const s of seen) {
    assert.equal(s.init.method, 'POST')
    assert.equal(/** @type {Record<string, string>} */ (s.init.headers)['content-type'], 'application/json')
  }
  const listCall = seen[1]
  assert.ok(listCall !== undefined)
  const listBody = JSON.parse(String(listCall.init.body))
  assert.equal(listBody.query, '咖啡')
  assert.equal(listBody.mode, 'words')

  const failingApi = mod.createApiClient({
    fetchImpl: async () => { throw new Error('connection refused') },
    baseUrl: 'http://127.0.0.1:3080/',
  })
  const failRes = await failingApi.overview()
  assert.equal(failRes.ok, false)
  assert.equal(failRes.code, 'HTTP_ERROR')
})

test('MemoryCenterView SSR: renders list/tags/sources/edit/delete/preview/sensitive warning and escapes XSS bodies', () => {
  const { exports: mod } = loadClientModule()
  const noop = () => {}
  /** @type {Record<string, unknown>} */
  const baseProps = {
    loading: false,
    scopes: [
      { kind: 'workspace', label: '当前工作区', selector: { kind: 'workspace' } },
      { kind: 'global', label: '全局 (跨项目)', selector: { kind: 'global' } },
    ],
    activeScopeKey: 'workspace',
    workspaceDir: 'F:\\demo-workspace',
    query: '',
    searchMode: 'substring',
    newBody: '',
    newTags: '',
    editingId: null,
    editBody: '',
    editTags: '',
    confirmingDeleteId: null,
    expandedSourcesId: null,
    sourceTexts: {},
    sourceErrors: {},
    banner: null,
    importPreview: null,
    busy: false,
    onSelectScope: noop, onQueryChange: noop, onSearchModeChange: noop, onSearch: noop, onClearQuery: noop, onRefresh: noop,
    onNewBodyChange: noop, onNewTagsChange: noop, onCreate: noop, onStartEdit: noop, onCancelEdit: noop, onEditBodyChange: noop,
    onEditTagsChange: noop, onSaveEdit: noop, onAskDelete: noop, onConfirmDelete: noop, onToggleSources: noop, onReadSource: noop,
    onExport: noop, onPreviewImportText: noop, onConfirmImport: noop, onDismissImport: noop,
  }
  const m1 = {
    memoryId: 'm-1',
    revision: 3,
    body: '用户喜欢手冲咖啡 <script>alert(1)</script>',
    tags: ['饮品', '日常'],
    sources: [{ kind: 'message', id: 'sess#3' }, { kind: 'message', id: 'sess#4' }],
  }
  const m2 = {
    memoryId: 'm-2',
    revision: 1,
    body: '第二条记忆：使用 pnpm 构建',
    tags: [],
    sources: [{ kind: 'message', id: 'sess#5' }],
  }

  // Rich combined state: m-1 editing + source expanded with text & error, m-2 confirm-delete, preview open, banner info.
  const richHtml = renderToStaticMarkup(React.createElement(mod.MemoryCenterView, {
    ...baseProps,
    memories: [m1, m2],
    editingId: 'm-1',
    editBody: m1.body,
    editTags: '饮品, 日常',
    confirmingDeleteId: 'm-2',
    expandedSourcesId: 'm-1',
    sourceTexts: { 'm-1::sess#3': '原话：我只喝手冲，不加糖' },
    sourceErrors: { 'm-1::sess#4': 'SOURCE_REVOKED: 来源不可读' },
    banner: { kind: 'info', text: '版本冲突后已刷新列表' },
    importPreview: {
      ok: true,
      token: 'tok',
      expiresAt: 12345,
      preview: {
        total: 8,
        wouldInsert: 4,
        unchanged: 2,
        conflicts: [
          { memoryId: 'c-1', reason: 'scope-mismatch' },
          { memoryId: 'c-2', reason: 'different-record' },
        ],
      },
      breakdown: { scopeMismatch: 1, differentRecord: 1, eventIdConflict: 0 },
      sensitiveRecords: 2,
    },
  }))

  assert.ok(richHtml.includes('记忆中心'))
  assert.ok(richHtml.includes('当前工作区'))
  assert.ok(richHtml.includes('饮品'))
  assert.ok(!richHtml.includes('<script>alert(1)</script>'), 'script tag from memory body must be HTML-escaped')
  assert.ok(richHtml.includes('&lt;script&gt;'))
  assert.ok(richHtml.includes('原话：我只喝手冲，不加糖'))
  assert.ok(richHtml.includes('来源不可读'))
  assert.ok(richHtml.includes('确认删除'))
  assert.ok(richHtml.includes('确认导入'))
  assert.ok(richHtml.includes('疑似包含密钥'))
  assert.ok(richHtml.includes('可插入 4 条'), `preview must render Core wouldInsert: ${richHtml}`)
  assert.ok(richHtml.includes('未变更跳过 2 条'), 'preview must render Core unchanged')
  assert.ok(richHtml.includes('冲突跳过 2 条'), 'preview must render Core conflicts.length')

  // Empty state + SVG icon.
  const emptyHtml = renderToStaticMarkup(React.createElement(mod.MemoryCenterView, { ...baseProps, memories: [] }))
  assert.ok(emptyHtml.includes('当前范围和筛选条件下暂无记忆'))
  const iconHtml = renderToStaticMarkup(React.createElement(mod.DreamoraIcon, { size: 20 }))
  assert.ok(iconHtml.startsWith('<svg') && iconHtml.includes('width="20"'))
})

test('client workspace follow: readHostSelectedSessionId and Panel bridge to MemoryCenter props', () => {
  const { exports: mod } = loadClientModule()
  assert.equal(typeof mod.readHostSelectedSessionId, 'function')
  assert.equal(typeof mod.createPanelComponent, 'function')

  const okCtx = { get: (/** @type {string} */ name) => (name === 'uiWorkspace' ? { selection: { getSnapshot: () => ({ sessionId: 's-current-1' }) } } : undefined) }
  assert.equal(mod.readHostSelectedSessionId(okCtx), 's-current-1')
  const emptyCtx = { get: () => ({ selection: { getSnapshot: () => ({}) } }) }
  assert.equal(mod.readHostSelectedSessionId(emptyCtx), '')
  const throwCtx = { get: () => { throw new Error('service not ready') } }
  assert.equal(mod.readHostSelectedSessionId(throwCtx), '')

  const api = {
    overview: async () => ({ ok: false, code: 'OFFLINE', message: 'not called in SSR' }),
    list: async () => ({ ok: false, code: 'OFFLINE', message: 'not called in SSR' }),
  }
  const Panel = mod.createPanelComponent(okCtx, api)
  assert.equal(typeof Panel, 'function')
  const html = renderToStaticMarkup(React.createElement(Panel))
  assert.ok(html.includes('dm-root'))
})
