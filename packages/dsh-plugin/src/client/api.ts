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
  readonly automation?: AutomationStatusView | null
  readonly memorySummary?: {
    readonly total: number
    readonly byKind: { readonly workspace: number; readonly project: number; readonly global: number }
    readonly tags: readonly (readonly [string, number])[]
  }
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
    readonly total: number
    readonly wouldInsert: number
    readonly unchanged: number
    readonly conflicts: readonly unknown[]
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

export interface AutomationStatusView {
  readonly autoExtractMode: string
  readonly autoRecallEnabled: boolean
  readonly localOnlyWorkspaceIds?: readonly string[]
  readonly extract: Record<string, unknown> | null
  readonly governor: Record<string, unknown> | null
  readonly recall: Record<string, unknown> | null
  readonly monitor?: {
    readonly currentRoute?: { readonly provider: string; readonly model: string } | null
    readonly recentRoutes?: readonly { readonly sessionShort: string; readonly provider: string; readonly model: string; readonly ageMs: number }[]
    readonly prefixCaptures?: number
    readonly dbSizeBytes?: number | null
    readonly dbFilePath?: string | null
    readonly tools?: readonly { readonly name: string; readonly calls: number; readonly succeeded: number; readonly failed: number; readonly lastAt: number | null }[]
    readonly recentToolLogs?: readonly { readonly at: number; readonly tool: string; readonly ok: boolean; readonly code: string; readonly summary: string }[]
  }
}

export interface ConfigSnapshotView {
  readonly ok: true
  readonly values: Record<string, unknown>
  readonly defaults: Record<string, unknown>
  readonly revision: string
  readonly writable: boolean
  readonly configFilePath: string
  readonly openaiApiKeyConfigured: boolean
  readonly openaiApiKeyEnvSet: boolean
  readonly liveKeys: readonly string[]
  readonly reloadKeys: readonly string[]
  readonly automation: AutomationStatusView | null
  readonly backups?: {
    readonly backupDir: string
    readonly total: number
    readonly items: readonly { readonly name: string; readonly mtimeMs: number }[]
  }
}

export interface ConfigUpdateResultView {
  readonly ok: true
  readonly applied: 'live' | 'reload' | string
  readonly message: string
  readonly backupPath?: string
}

export interface HostProviderOptionView {
  readonly id: string
  readonly name: string
}

export interface HostModelOptionView {
  readonly id: string
  readonly name: string
}

export interface ModelOptionsResultView {
  readonly ok: true
  readonly providers?: readonly HostProviderOptionView[]
  readonly provider?: string
  readonly models?: readonly HostModelOptionView[] | readonly string[]
  readonly endpoint?: string
}

export interface ModelTestResultView {
  readonly ok: true
  readonly provider: string
  readonly model: string
  readonly sample: string
  readonly message: string
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null
}

export interface ModelOptionsInputView {
  readonly sessionId?: string
  readonly mode: 'host' | 'openai'
  readonly provider?: string
  readonly baseUrl?: string
  readonly apiKey?: string
  readonly apiKeyEnv?: string
  readonly extraHeaders?: string
}

export interface ModelTestInputView {
  readonly sessionId?: string
  readonly mode: 'host' | 'openai'
  readonly provider?: string
  readonly model?: string
  readonly baseUrl?: string
  readonly apiKey?: string
  readonly apiKeyEnv?: string
  readonly extraHeaders?: string
  readonly reasoningEffort?: string
}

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
  confirmImport(input: { sessionId?: string; token: string }): Promise<ApiOutcome<{ ok: true; result: { inserted: number; unchanged: number; conflicts: readonly unknown[] } }>>
  // 以下四个设置接口为可选：旧的第三方/mock ApiClient 不带它们也能正常编译和运行记忆管理功能。
  getConfig?(input: { sessionId?: string }): Promise<ApiOutcome<ConfigSnapshotView>>
  updateConfig?(input: { sessionId?: string; patch: Record<string, unknown>; revision?: string }): Promise<ApiOutcome<ConfigUpdateResultView>>
  listModels?(input: ModelOptionsInputView): Promise<ApiOutcome<ModelOptionsResultView>>
  testModel?(input: ModelTestInputView): Promise<ApiOutcome<ModelTestResultView>>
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
    getConfig: (input) => {
      const body: Record<string, unknown> = {}
      if (input.sessionId !== undefined && input.sessionId !== '') body.sessionId = input.sessionId
      return call<ConfigSnapshotView>('config-get', body)
    },
    updateConfig: (input) => {
      const body: Record<string, unknown> = { patch: input.patch }
      if (input.sessionId !== undefined && input.sessionId !== '') body.sessionId = input.sessionId
      if (input.revision !== undefined && input.revision !== '') body.revision = input.revision
      return call<ConfigUpdateResultView>('config-update', body)
    },
    listModels: (input) => call<ModelOptionsResultView>('model-options', { ...input }),
    testModel: (input) => call<ModelTestResultView>('model-test', { ...input }),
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
