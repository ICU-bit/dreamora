import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createScope } from '@dreamora/core'
import type { MemoryStore, Scope } from '@dreamora/core'
import { readAuthorizedSource } from './source.js'
import { bodyValidationError } from './security.js'
import { memoryErrorMessage, prepareTags } from './tools.js'
import { fail } from './types.js'
import type { Failure, ScopeSelector, SessionQueryLike, WorkspaceRegistryLike } from './types.js'
import type { ScopeResolver } from './scope.js'
import type { DreamoraDataAdmin } from './exchange.js'
import type { ConfigAdminService } from './admin-config.js'

/**
 * Owner-only browser/admin HTTP surface mounted through `ctx.connection.fetch.register`.
 *
 * Security invariants:
 * - Connection itself rejects non-owner peers with HTTP 403 and enforces `/api` Host/Origin checks.
 * - `origin` is NEVER read from the request body; it is hardcoded to `undefined` after verifying that
 *   the resolved caller session is a live non-subagent main session (`header.origin === undefined`).
 * - No browser-supplied filesystem paths are read or written here. Exports return text content for the
 *   browser to download as a Blob; imports receive text read client-side from a `<input type=file>`
 *   and go through the existing preview-token -> single-use confirm flow.
 * - Manual edits go through `store.correct` (manual writer channel), tombstones via `store.remove`,
 *   and every body/tag runs the exact same `bodyValidationError` / `prepareTags` secret filters as tools.
 * - Source reads exclusively go through `readAuthorizedSource` (revocation & fork-prefix checks intact).
 * - All of these are host/UI-only: nothing here is registered as a model tool.
 */

export const ADMIN_HTTP_PATH_PREFIX = '/api/dreamora-admin'
export const ADMIN_HTTP_ENDPOINTS = [
  'overview',
  'list',
  'create',
  'correct',
  'remove',
  'source',
  'export-json',
  'export-markdown',
  'import-preview',
  'import-confirm',
  'config-get',
  'config-update',
  'model-options',
  'model-test',
] as const

export type AdminHttpEndpoint = (typeof ADMIN_HTTP_ENDPOINTS)[number]

export interface ConnectionFetchRouteLike {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered' | 'streaming'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface ConnectionFetchRegistryLike {
  register(route: ConnectionFetchRouteLike): unknown
}

export interface ConnectionLike {
  readonly fetch?: ConnectionFetchRegistryLike
}

export interface DreamoraAdminHttpDeps {
  readonly store: MemoryStore
  readonly resolver: ScopeResolver
  readonly workspaces: WorkspaceRegistryLike
  readonly sessionQuery: SessionQueryLike
  readonly dataAdmin: DreamoraDataAdmin
  /** Returns true only when `id` is an existing main session with `header.origin === undefined`. */
  readonly isMainSession: (sessionId: string) => boolean
  /** Live main session ids in workspaces (used as fallback when browser omits `sessionId`). */
  readonly listMainSessionIds: () => readonly string[]
  /** Optional hook after successful manual deletion so background auto-extraction invalidates queued work. */
  readonly onMemoryRemoved?: (scope: Scope, deletedBody: string | undefined) => void
  /** Optional hook after successful manual correction so background auto-extraction invalidates stale work. */
  readonly onMemoryCorrected?: (scope: Scope, previousBody: string | undefined) => void
  /** Optional alpha.2 automation/governor status snapshot included in `overview`. */
  readonly getAutomationStatus?: () => unknown
  /** 设置页配置读写与模型目录/连通性测试服务（仍受下方 HTTP 主会话鉴权保护，不向模型暴露）。 */
  readonly configAdmin?: ConfigAdminService
}

const CORE_WRITE_CODES = new Set([
  'INVALID_INPUT',
  'REVISION_CONFLICT',
  'MEMORY_DELETED',
  'NOT_FOUND',
  'EVENT_CONFLICT',
  'INVALID_SCOPE',
  'CLOSED',
  'DATABASE_BUSY',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function coreFailureFromThrown(error: unknown, fallbackMessage: string): Failure {
  const code =
    isRecord(error) && typeof error.code === 'string' && CORE_WRITE_CODES.has(error.code)
      ? error.code
      : 'INTERNAL_ERROR'
  if (code === 'INTERNAL_ERROR') return fail(code, fallbackMessage)
  return fail(code, memoryErrorMessage(code))
}

function parseSelector(raw: unknown): ScopeSelector | Failure {
  if (raw === undefined) return { kind: 'workspace' }
  if (!isRecord(raw)) return fail('INVALID_INPUT', 'selector must be an object.')
  const kind = raw.kind
  if (kind === 'workspace' || kind === 'global') return { kind }
  if (kind === 'project') {
    if (typeof raw.repoDir !== 'string' || raw.repoDir.trim() === '' || raw.repoDir.includes('\0')) {
      return fail('INVALID_INPUT', 'project selector requires a non-empty repoDir string.')
    }
    return { kind: 'project', repoDir: raw.repoDir }
  }
  return fail('INVALID_INPUT', 'selector.kind must be workspace, project, or global.')
}

function isFailure(value: ScopeSelector | Failure): value is Failure {
  return 'ok' in value && value.ok === false
}

function parseTagsArg(raw: unknown): { ok: true; tags: readonly string[] | undefined } | Failure {
  if (raw === undefined) return { ok: true, tags: undefined }
  if (!Array.isArray(raw) || raw.some((t) => typeof t !== 'string')) {
    return fail('INVALID_INPUT', 'tags must be an array of strings.')
  }
  return { ok: true, tags: raw as string[] }
}

function parseMemoryId(raw: unknown): string | Failure {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 128 || raw.includes('\0')) {
    return fail('INVALID_INPUT', 'memoryId must be a non-empty string (max 128 chars).')
  }
  return raw
}

function parseRevision(raw: unknown): number | Failure {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    return fail('INVALID_INPUT', 'revision must be a positive integer.')
  }
  return raw
}

function memoryView(m: {
  readonly memoryId: string
  readonly revision: number
  readonly body: string
  readonly tags: readonly string[]
  readonly sources: readonly { readonly kind: string; readonly id: string }[]
}) {
  return {
    memoryId: m.memoryId,
    revision: m.revision,
    body: m.body,
    tags: [...m.tags],
    sources: m.sources.map((s) => ({ kind: s.kind, id: s.id })),
  }
}

export function resolveHttpCallerSession(
  deps: DreamoraAdminHttpDeps,
  rawPreferred: unknown,
): { ok: true; sessionId: string } | Failure {
  const candidates: string[] = []
  if (typeof rawPreferred === 'string' && rawPreferred.length > 0 && rawPreferred.length <= 128) {
    candidates.push(rawPreferred)
  }
  for (const id of deps.listMainSessionIds()) {
    if (typeof id === 'string' && id !== '' && !candidates.includes(id)) candidates.push(id)
  }
  for (const id of candidates) {
    try {
      if (deps.isMainSession(id)) return { ok: true, sessionId: id }
    } catch {
      // Ignore malformed session ids and try the next candidate.
    }
  }
  return fail('SCOPE_UNAVAILABLE', 'No live main session is available to resolve memory scope.')
}

function resolveScoped(
  deps: DreamoraAdminHttpDeps,
  body: Record<string, unknown>,
  options: { readonly createProject: boolean },
):
  | { ok: true; sessionId: string; scope: Scope; workspaceId: string; workspaceDir: string; selector: ScopeSelector }
  | Failure {
  const selector = parseSelector(body.selector)
  if (isFailure(selector)) return selector
  const caller = resolveHttpCallerSession(deps, body.sessionId)
  if (!caller.ok) {
    // 插件管理面板在宿主尚无存活会话时（如刚启动未开聊天）仍需读写全局记忆与全局配置；
    // global scope id 固定为 user:$local，不依赖会话工作区，不会泄露任何工作区私有记忆。
    if (selector.kind !== 'global') return caller
    return {
      ok: true,
      sessionId: '',
      scope: createScope('global', 'user:$local'),
      workspaceId: '',
      workspaceDir: '',
      selector,
    }
  }
  const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, selector, options)
  if (!resolved.ok) return resolved
  return {
    ok: true,
    sessionId: caller.sessionId,
    scope: resolved.scope,
    workspaceId: resolved.workspaceId,
    workspaceDir: resolved.workspaceDir,
    selector,
  }
}

async function handleEndpoint(
  deps: DreamoraAdminHttpDeps,
  endpoint: AdminHttpEndpoint,
  body: Record<string, unknown>,
): Promise<unknown> {
  switch (endpoint) {
    case 'overview': {
      const caller = resolveHttpCallerSession(deps, body.sessionId)
      const scopes: Array<{ kind: 'workspace' | 'global' | 'project'; label: string; selector: ScopeSelector }> = []
      let workspaceDir = ''
      if (caller.ok) {
        const wsRes = deps.resolver.resolveScope(
          caller.sessionId,
          undefined,
          { kind: 'workspace' },
          { createProject: false },
        )
        if (wsRes.ok) {
          workspaceDir = wsRes.workspaceDir
          scopes.push({ kind: 'workspace', label: '当前工作区', selector: { kind: 'workspace' } })
          const projRes = deps.resolver.resolveScope(
            caller.sessionId,
            undefined,
            { kind: 'project', repoDir: workspaceDir },
            { createProject: false },
          )
          if (projRes.ok && projRes.scope.kind === 'project') {
            scopes.push({
              kind: 'project',
              label: `项目范围 (${projRes.scope.id})`,
              selector: { kind: 'project', repoDir: workspaceDir },
            })
          }
        }
      }
      scopes.push({ kind: 'global', label: '全局 (跨项目)', selector: { kind: 'global' } })
      const tagCounts = new Map<string, number>()
      const byKind = { workspace: 0, project: 0, global: 0 }
      let memoryTotal = 0
      for (const sc of scopes) {
        const scope = sc.kind === 'global' && !caller.ok
          ? createScope('global', 'user:$local')
          : (caller.ok ? (() => {
              const rs = deps.resolver.resolveScope(caller.sessionId, undefined, sc.selector, { createProject: false })
              return rs.ok ? rs.scope : null
            })() : null)
        if (scope === null) continue
        try {
          const items = deps.store.list(scope)
          if (sc.kind === 'workspace') byKind.workspace += items.length
          else if (sc.kind === 'project') byKind.project += items.length
          else byKind.global += items.length
          for (const m of items) for (const t of m.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
        } catch {
          // 单个 scope 读取失败不影响其他范围统计
        }
      }
      memoryTotal = byKind.workspace + byKind.project + byKind.global
      const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
      return {
        ok: true,
        sessionId: caller.ok ? caller.sessionId : '',
        workspaceDir,
        scopes,
        memorySummary: { total: memoryTotal, byKind, tags: topTags },
        ...deps.getAutomationStatus === undefined ? {} : { automation: deps.getAutomationStatus() },
      }
    }

    case 'list': {
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      const rawQuery = body.query === undefined ? '' : body.query
      if (typeof rawQuery !== 'string' || rawQuery.length > 1000) {
        return fail('INVALID_INPUT', 'query must be a string of at most 1000 characters.')
      }
      const query = rawQuery.trim()
      const rawLimit = body.limit === undefined ? 50 : body.limit
      if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        return fail('INVALID_INPUT', 'limit must be an integer between 1 and 100 (Core search limit).')
      }
      const mode = body.mode === 'words' ? 'words' : body.mode === undefined || body.mode === 'substring' ? 'substring' : ''
      if (mode === '') return fail('INVALID_INPUT', 'mode must be substring or words.')

      try {
        const rows =
          query === ''
            ? deps.store.list(r.scope).slice(0, rawLimit)
            : mode === 'words'
              ? deps.store.searchWords(r.scope, { query, limit: rawLimit })
              : deps.store.search(r.scope, { query, limit: rawLimit })
        return {
          ok: true,
          sessionId: r.sessionId,
          scope: r.scope,
          count: rows.length,
          memories: rows.map(memoryView),
        }
      } catch (error) {
        return coreFailureFromThrown(error, 'Failed to query memories.')
      }
    }

    case 'create': {
      if (typeof body.body !== 'string') return fail('INVALID_INPUT', 'body is required when creating a memory.')
      const bodyErr = bodyValidationError(body.body)
      if (bodyErr === 'SENSITIVE_CONTENT') {
        return fail('SENSITIVE_CONTENT', 'Refused: content looks like a credential or secret.')
      }
      if (bodyErr !== undefined) return fail('INVALID_INPUT', memoryErrorMessage('INVALID_INPUT'))
      const tagRes = parseTagsArg(body.tags)
      if (!tagRes.ok) return tagRes
      const preparedTags = prepareTags(tagRes.tags)
      if (!preparedTags.ok) return fail(preparedTags.code, preparedTags.message)
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      try {
        const memoryId = randomUUID()
        const receipt = deps.store.create(r.scope, {
          memoryId,
          eventId: randomUUID(),
          body: body.body,
          ...(preparedTags.value !== undefined ? { tags: preparedTags.value } : {}),
        })
        return { ok: true, memoryId, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        return coreFailureFromThrown(error, 'Failed to create memory.')
      }
    }

    case 'correct': {
      const memoryId = parseMemoryId(body.memoryId)
      if (typeof memoryId !== 'string') return memoryId
      const revision = parseRevision(body.revision)
      if (typeof revision !== 'number') return revision
      if (body.body === undefined && body.tags === undefined) {
        return fail('INVALID_INPUT', 'Provide body and/or tags to correct.')
      }
      if (body.body !== undefined) {
        if (typeof body.body !== 'string') return fail('INVALID_INPUT', 'body must be a string.')
        const bodyErr = bodyValidationError(body.body)
        if (bodyErr === 'SENSITIVE_CONTENT') {
          return fail('SENSITIVE_CONTENT', 'Refused: content looks like a credential or secret.')
        }
        if (bodyErr !== undefined) return fail('INVALID_INPUT', memoryErrorMessage('INVALID_INPUT'))
      }
      const tagRes = parseTagsArg(body.tags)
      if (!tagRes.ok) return tagRes
      const preparedTags = prepareTags(tagRes.tags)
      if (!preparedTags.ok) return fail(preparedTags.code, preparedTags.message)
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      try {
        const previousBody = (() => { try { return deps.store.get(r.scope, memoryId)?.body } catch { return undefined } })()
        const receipt = deps.store.correct(r.scope, memoryId, {
          eventId: randomUUID(),
          revision,
          ...(typeof body.body === 'string' ? { body: body.body } : {}),
          ...(preparedTags.value !== undefined ? { tags: preparedTags.value } : {}),
        })
        if (receipt.outcome !== 'replayed') deps.onMemoryCorrected?.(r.scope, previousBody)
        return { ok: true, memoryId, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        return coreFailureFromThrown(error, 'Failed to correct memory.')
      }
    }

    case 'remove': {
      const memoryId = parseMemoryId(body.memoryId)
      if (typeof memoryId !== 'string') return memoryId
      const revision = parseRevision(body.revision)
      if (typeof revision !== 'number') return revision
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      try {
        const removedBody = (() => { try { return deps.store.get(r.scope, memoryId)?.body } catch { return undefined } })()
        const receipt = deps.store.remove(r.scope, memoryId, { eventId: randomUUID(), revision })
        if (receipt.outcome !== 'replayed') deps.onMemoryRemoved?.(r.scope, removedBody)
        return { ok: true, memoryId, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        return coreFailureFromThrown(error, 'Failed to remove memory.')
      }
    }

    case 'source': {
      const memoryId = parseMemoryId(body.memoryId)
      if (typeof memoryId !== 'string') return memoryId
      if (typeof body.sourceId !== 'string' || body.sourceId.trim() === '') {
        return fail('INVALID_INPUT', 'sourceId must be a non-empty string.')
      }
      const caller = resolveHttpCallerSession(deps, body.sessionId)
      if (!caller.ok) return caller
      const selector = parseSelector(body.selector)
      if (isFailure(selector)) return selector
      return readAuthorizedSource(
        { store: deps.store, resolver: deps.resolver, workspaces: deps.workspaces, sessionQuery: deps.sessionQuery },
        {
          sessionId: caller.sessionId,
          origin: undefined,
          selector,
          memoryId,
          sourceId: body.sourceId,
        },
      )
    }

    case 'export-json':
    case 'export-markdown': {
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      const req = { sessionId: r.sessionId, origin: undefined, selector: r.selector }
      if (endpoint === 'export-json') {
        const res = deps.dataAdmin.exportJson(req)
        return res.ok ? { ...res, filename: `dreamora-export-${res.scope.kind}.json` } : res
      }
      const res = deps.dataAdmin.exportMarkdown(req)
      return res.ok ? { ...res, filename: `dreamora-export-${res.scope.kind}.md` } : res
    }

    case 'import-preview': {
      if (typeof body.text !== 'string' || body.text.length === 0 || body.text.length > 20_000_000) {
        return fail('INVALID_INPUT', 'text must be a non-empty string within the import size limit.')
      }
      const r = resolveScoped(deps, body, { createProject: false })
      if (!r.ok) return r
      return deps.dataAdmin.previewImport({
        sessionId: r.sessionId,
        origin: undefined,
        selector: r.selector,
        text: body.text,
      })
    }

    case 'import-confirm': {
      if (typeof body.token !== 'string' || body.token.length === 0 || body.token.length > 128) {
        return fail('INVALID_INPUT', 'token must be a non-empty preview token.')
      }
      const caller = resolveHttpCallerSession(deps, body.sessionId)
      if (!caller.ok) return caller
      return deps.dataAdmin.confirmImport({
        sessionId: caller.sessionId,
        origin: undefined,
        token: body.token,
      })
    }

    case 'config-get': {
      // 插件配置为 profile 级全局配置，不绑定具体会话；无存活主会话时面板同样要能读取与保存。
      if (deps.configAdmin === undefined) return fail('CONFIG_ADMIN_UNAVAILABLE', '当前环境未挂载配置管理服务。')
      return deps.configAdmin.getConfig()
    }

    case 'config-update': {
      if (deps.configAdmin === undefined) return fail('CONFIG_ADMIN_UNAVAILABLE', '当前环境未挂载配置管理服务。')
      return deps.configAdmin.updateConfig({
        patch: body.patch,
        ...(typeof body.revision === 'string' ? { expectedRevision: body.revision } : {}),
      })
    }

    case 'model-options': {
      if (deps.configAdmin === undefined) return fail('CONFIG_ADMIN_UNAVAILABLE', '当前环境未挂载配置管理服务。')
      return deps.configAdmin.listModels(body)
    }

    case 'model-test': {
      if (deps.configAdmin === undefined) return fail('CONFIG_ADMIN_UNAVAILABLE', '当前环境未挂载配置管理服务。')
      return deps.configAdmin.testModel(body)
    }
  }
}

export function createDreamoraAdminRoutes(deps: DreamoraAdminHttpDeps): ConnectionFetchRouteLike[] {
  return ADMIN_HTTP_ENDPOINTS.map((endpoint) => ({
    path: `${ADMIN_HTTP_PATH_PREFIX}/${endpoint}`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request: Request): Promise<Response> {
      let parsed: unknown
      try {
        parsed = await request.json()
      } catch {
        return Response.json(fail('INVALID_INPUT', 'Request body must be valid JSON.'), { status: 400 })
      }
      if (!isRecord(parsed)) {
        return Response.json(fail('INVALID_INPUT', 'Request body must be a JSON object.'), { status: 400 })
      }
      try {
        const result = await handleEndpoint(deps, endpoint, parsed)
        return Response.json(result)
      } catch {
        return Response.json(fail('INTERNAL_ERROR', 'Memory admin request failed safely.'))
      }
    },
  }))
}

/** Registers routes via ctx.inject(['connection'], ...), so hosts without Connection never block activation. */
export function registerAdminHttpLifecycle(ctx: Context, deps: DreamoraAdminHttpDeps): void {
  const injectable = ctx as unknown as {
    inject?: (names: readonly string[], callback: (cctx: unknown) => void) => unknown
  }
  if (typeof injectable.inject !== 'function') return
  injectable.inject.call(ctx, ['connection'], (cctx: unknown) => {
    try {
      const get = (cctx as { get?: (name: string) => unknown } | null)?.get
      if (typeof get !== 'function') return
      const conn = get.call(cctx, 'connection') as ConnectionLike | undefined
      if (conn?.fetch === undefined || typeof conn.fetch.register !== 'function') return
      for (const route of createDreamoraAdminRoutes(deps)) {
        conn.fetch.register(route)
      }
    } catch {
      // Route registration failure must never take down core tools, capture, or commands.
    }
  })
}
