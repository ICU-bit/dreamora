/** Browser-side client for the owner-only Dreamora admin HTTP routes. No React or Node imports. */

export const ADMIN_API_BASE_PATH = '/api/dreamora-admin'

export interface ScopeSelectorView {
  readonly kind: 'workspace' | 'project' | 'global'
  readonly repoDir?: string
}

export interface ScopeOptionView {
  readonly kind: 'workspace' | 'project' | 'global'
  readonly label: string
  readonly selector: ScopeSelectorView
}

export interface ScopeOverview {
  readonly ok: true
  readonly sessionId: string
  readonly workspaceDir: string
  readonly scopes: readonly ScopeOptionView[]
}

export interface MemorySourceView {
  readonly kind: string
  readonly id: string
}

export interface MemoryItemView {
  readonly memoryId: string
  readonly revision: number
  readonly body: string
  readonly tags: readonly string[]
  readonly sources: readonly MemorySourceView[]
}

export interface MemoryListResult {
  readonly ok: true
  readonly scope: { readonly kind: string; readonly id: string }
  readonly count: number
  readonly memories: readonly MemoryItemView[]
}

export interface ImportPreviewResultView {
  readonly ok: true
  readonly token: string
  readonly expiresAt: number
  readonly preview: {
    readonly total?: number
    readonly insert?: number
    readonly skip?: number
    readonly conflict?: number
    readonly [key: string]: unknown
  }
  readonly breakdown: {
    readonly scopeMismatch: number
    readonly differentRecord: number
    readonly eventIdConflict: number
  }
  readonly sensitiveRecords: number
}

export interface ApiFailureView {
  readonly ok: false
  readonly code: string
  readonly message: string
}

export type ApiOutcome<T> = T | ApiFailureView

export interface ApiClient {
  overview(preferredSessionId?: string): Promise<ApiOutcome<ScopeOverview>>
  list(input: {
    sessionId?: string
    selector: ScopeSelectorView
    query?: string
    mode?: 'substring' | 'words'
    limit?: number
  }): Promise<ApiOutcome<MemoryListResult>>
  create(input: { sessionId?: string; selector: ScopeSelectorView; body: string; tags?: readonly string[] }): Promise<ApiOutcome<{ ok: true; memoryId: string; revision: number }>>
  correct(input: {
    sessionId?: string
    selector: ScopeSelectorView
    memoryId: string
    revision: number
    body?: string
    tags?: readonly string[]
  }): Promise<ApiOutcome<{ ok: true; memoryId: string; revision: number; outcome: string }>>
  remove(input: {
    sessionId?: string
    selector: ScopeSelectorView
    memoryId: string
    revision: number
  }): Promise<ApiOutcome<{ ok: true; memoryId: string; revision: number }>>
  readSource(input: {
    sessionId?: string
    selector: ScopeSelectorView
    memoryId: string
    sourceId: string
  }): Promise<ApiOutcome<{ ok: true; text: string; sessionId: string; seq: number }>>
  exportData(input: { sessionId?: string; selector: ScopeSelectorView; format: 'json' | 'markdown' }): Promise<ApiOutcome<{ ok: true; count: number; content: string; filename: string }>>
  previewImport(input: { sessionId?: string; selector: ScopeSelectorView; text: string }): Promise<ApiOutcome<ImportPreviewResultView>>
  confirmImport(input: { sessionId?: string; token: string }): Promise<ApiOutcome<{ ok: true; result: { inserted: number; skipped: number; conflicts: number } }>>
}

export interface ApiClientOptions {
  readonly fetchImpl?: typeof fetch
  readonly baseUrl?: string
}

function asFailure(err: unknown): ApiFailureView {
  const message = err instanceof Error && err.message !== '' ? err.message : 'Network request failed'
  return { ok: false, code: 'HTTP_ERROR', message }
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const doFetch: typeof fetch = options.fetchImpl
    ?? ((input: RequestInfo | URL, init?: RequestInit) => {
      const bridge = (globalThis as { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }).__DSH_TRANSPORT__?.fetch
      return bridge !== undefined ? bridge(input, init) : fetch(input, init)
    })
  const base = options.baseUrl ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/')

  async function call<T extends { ok: boolean }>(endpoint: string, body: Record<string, unknown>): Promise<ApiOutcome<T>> {
    try {
      const res = await doFetch(new URL(`${ADMIN_API_BASE_PATH}/${endpoint}`, base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = (await res.json()) as T
      if (typeof data !== 'object' || data === null || typeof (data as unknown as ApiFailureView).ok !== 'boolean') {
        return { ok: false, code: 'HTTP_ERROR', message: `Unexpected response (HTTP ${res.status}).` }
      }
      return data as T
    } catch (err) {
      return asFailure(err)
    }
  }

  return {
    overview: (preferredSessionId) => call<ScopeOverview>('overview', preferredSessionId !== undefined ? { sessionId: preferredSessionId } : {}),
    list: (input) => call<MemoryListResult>('list', { ...input }),
    create: (input) => call('create', { ...input }),
    correct: (input) => call('correct', { ...input }),
    remove: (input) => call('remove', { ...input }),
    readSource: (input) => call('source', { ...input }),
    exportData: (input) => {
      const endpoint = input.format === 'markdown' ? 'export-markdown' : 'export-json'
      const body: Record<string, unknown> = { selector: input.selector }
      if (input.sessionId !== undefined) body.sessionId = input.sessionId
      return call(endpoint, body)
    },
    previewImport: (input) => {
      const body: Record<string, unknown> = { selector: input.selector, text: input.text }
      if (input.sessionId !== undefined) body.sessionId = input.sessionId
      return call<ImportPreviewResultView>('import-preview', body)
    },
    confirmImport: (input) => {
      const body: Record<string, unknown> = { token: input.token }
      if (input.sessionId !== undefined) body.sessionId = input.sessionId
      return call('import-confirm', body)
    },
  }
}

export function parseTagText(text: string): string[] {
  const seen = new Set<string>()
  for (const part of text.split(/[,，]/u)) {
    const tag = part.trim()
    if (tag !== '') seen.add(tag)
  }
  return [...seen]
}

export function formatTagText(tags: readonly string[]): string {
  return tags.join(', ')
}

export function formatBytesForLabel(length: number): string {
  return length >= 1024 ? `${(length / 1024).toFixed(1)} KB` : `${String(length)} B`
}
