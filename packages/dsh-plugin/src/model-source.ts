import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ConfigureCall, GenerateOptions, LlmCallConfig, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dreamora-extract': { readonly kind: 'dreamora-extract' }
  }
}

export interface ModelUsageSummary {
  readonly inputTokens: number
  readonly outputTokens: number
}

/** Normalized completion result: `usage === null` means provider did not report tokens (never report unknown as 0). */
export interface ModelCompletionResult {
  readonly text: string
  readonly provider: string
  readonly model: string
  readonly usage: ModelUsageSummary | null
}

export interface ModelCompletionRequest {
  readonly system: string
  readonly user: string
  readonly maxTokens: number
  readonly timeoutMs: number
  readonly signal?: AbortSignal
  /** 可选思考深度（如 low/medium/high）；空或 undefined 时不发送该参数。 */
  readonly reasoningEffort?: string
  /** 触发本次后台调用的会话 id（用于 host 回退路由优先匹配当前会话）；仅内部路由使用，不发送给模型。 */
  readonly sessionId?: string
}

export interface BackgroundModelSource {
  readonly kind: 'host' | 'openai'
  complete(request: ModelCompletionRequest): Promise<ModelCompletionResult>
}

export type ModelSourceErrorCode =
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_ROUTE_UNAVAILABLE'
  | 'MODEL_CREDENTIAL_MISSING'
  | 'MODEL_AUTH_FAILED'
  | 'MODEL_RATE_LIMITED'
  | 'MODEL_PROVIDER_ERROR'
  | 'MODEL_TIMEOUT'
  | 'MODEL_ABORTED'
  | 'MODEL_INVALID_OUTPUT'
  | 'MODEL_CONFIG_INVALID'

export class ModelSourceError extends Error {
  readonly code: ModelSourceErrorCode
  readonly retryAfterMs?: number

  constructor(code: ModelSourceErrorCode, message: string, options?: { retryAfterMs?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ModelSourceError'
    this.code = code
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

/** Narrow structural view of official LlmRuntime used by Dreamora one-shot calls. */
export interface HostLlmRuntimeLike {
  prepareCall(
    config: LlmCallConfig,
    signal?: AbortSignal,
    configure?: ConfigureCall,
  ): Promise<{
    config: LlmCallConfig
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  }>
}

export interface HostRoute {
  readonly provider: string
  readonly model: string
}

function combineSignal(caller: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  // AbortSignal.timeout in Node 26 does not keep the process alive; combine with caller cancellation.
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return {
    signal: caller === undefined ? timeoutSignal : AbortSignal.any([caller, timeoutSignal]),
    cleanup: () => {},
  }
}

function isValidTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizeUsage(usage: TokenUsage | undefined): ModelUsageSummary | null {
  if (usage === undefined) return null
  if (!isValidTokenCount(usage.inputTokens) || !isValidTokenCount(usage.outputTokens)) return null
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
}

/**
 * Reuse the DSH host's configured compatible model via official `ctx.llm.prepareCall` one-shot API.
 * Never changes the chat model selection and never installs a loop (plain user text in, text out, no tools).
 * If no explicit route is configured, resolves through `resolveFallbackRoute` (session's observed primary model).
 */
export function createHostModelSource(deps: {
  getLlm: () => HostLlmRuntimeLike | undefined
  provider: string
  model: string
  /** 实时路由读取器（配置热更新时返回最新 hostProvider/hostModel）。 */
  getRoute?: () => { readonly provider: string; readonly model: string }
  resolveFallbackRoute?: (sessionId?: string) => HostRoute | undefined
}): BackgroundModelSource {
  return {
    kind: 'host',
    async complete(request: ModelCompletionRequest): Promise<ModelCompletionResult> {
      const llm = deps.getLlm()
      if (llm === undefined) {
        throw new ModelSourceError('MODEL_UNAVAILABLE', 'Host llm service is not mounted in this profile.')
      }
      const liveRoute = deps.getRoute?.()
      const explicitProvider = (liveRoute?.provider ?? deps.provider).trim()
      const explicitModel = (liveRoute?.model ?? deps.model).trim()
      const fallback = explicitProvider === '' || explicitModel === '' ? deps.resolveFallbackRoute?.(request.sessionId) : undefined
      const provider = explicitProvider !== '' ? explicitProvider : fallback?.provider
      const model = explicitModel !== '' ? explicitModel : fallback?.model
      if (provider === undefined || model === undefined || provider.length === 0 || model.length === 0) {
        throw new ModelSourceError('MODEL_ROUTE_UNAVAILABLE', 'No host provider/model route configured and no active session model available.')
      }
      const effort = (request.reasoningEffort ?? '').trim()
      type EffortId = NonNullable<LlmCallConfig['reasoningEffort']>
      const effortField: { reasoningEffort?: EffortId } = effort !== '' ? { reasoningEffort: effort as EffortId } : {}

      const { signal, cleanup } = combineSignal(request.signal, request.timeoutMs)
      try {
        signal.throwIfAborted()
        let call: { config: LlmCallConfig; stream(options: GenerateOptions): AsyncIterable<StreamChunk> }
        try {
          call = await llm.prepareCall({ provider, model, maxTokens: request.maxTokens, ...effortField }, signal)
        } catch (error) {
          if (signal.aborted) throw error
          throw new ModelSourceError('MODEL_PROVIDER_ERROR', `Host model call preparation failed for ${provider}/${model}.`, { cause: error })
        }
        signal.throwIfAborted()

        const messages = [
          createUserMessage({
            content: [{ type: 'text', text: request.user }],
            source: { kind: 'dreamora-extract' },
          }),
        ]
        const options: GenerateOptions = {
          ...call.config,
          ...effortField,
          provider,
          model,
          messages,
          system: request.system,
          signal,
        }
        const assembler = new BlockAssembler()
        try {
          for await (const chunk of call.stream(options)) {
            signal.throwIfAborted()
            assembler.push(chunk)
          }
        } catch (error) {
          if (signal.aborted) throw error
          throw new ModelSourceError('MODEL_PROVIDER_ERROR', `Host model stream failed for ${provider}/${model}.`, { cause: error })
        }

        const finish = assembler.finish
        if (finish.kind === 'error' || finish.kind === 'aborted') {
          const detail = 'failure' in finish ? finish.failure : undefined
          const code = detail?.code ?? ''
          const isAuth = /AUTH|401|403|UNAUTHORIZED|FORBIDDEN/i.test(code)
          const isRate = /RATE|429/i.test(code)
          const mapped: ModelSourceErrorCode =
            finish.kind === 'aborted' || code === 'ABORTED'
              ? 'MODEL_ABORTED'
              : isAuth
                ? 'MODEL_AUTH_FAILED'
                : isRate
                  ? 'MODEL_RATE_LIMITED'
                  : 'MODEL_PROVIDER_ERROR'
          throw new ModelSourceError(mapped, `Host model finished with ${finish.kind} (${code || 'unknown'}).`)
        }

        const text = assembler
          .blocks()
          .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
          .map(block => block.text)
          .join('')
        return { text, provider, model, usage: normalizeUsage(assembler.usage) }
      } catch (error) {
        if (error instanceof ModelSourceError) throw error
        if (signal.aborted) {
          const isTimeout = signal.reason instanceof Error && signal.reason.name === 'TimeoutError'
          throw new ModelSourceError(isTimeout ? 'MODEL_TIMEOUT' : 'MODEL_ABORTED', isTimeout ? 'Host model call timed out.' : 'Host model call aborted.', { cause: error })
        }
        throw new ModelSourceError('MODEL_PROVIDER_ERROR', 'Host model call failed.', { cause: error })
      } finally {
        cleanup()
      }
    },
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** Resolve OpenAI-compatible chat completions URL; non-loopback endpoints must use https and never embed credentials. */
export function resolveOpenAiChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (trimmed === '') throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiBaseUrl must be configured for the openai model source.')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiBaseUrl is not a valid URL.')
  }
  if (url.username !== '' || url.password !== '') {
    throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiBaseUrl must not embed credentials; use openaiApiKeyEnv.')
  }
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      throw new ModelSourceError('MODEL_CONFIG_INVALID', 'Plain http openaiBaseUrl is only allowed on loopback (127.0.0.1/localhost/::1); use https for remote endpoints.')
    }
  } else if (url.protocol !== 'https:') {
    throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiBaseUrl must use https (or http on loopback only).')
  }
  const basePath = url.pathname.replace(/\/+$/, '')
  const suffix = basePath.endsWith('/chat/completions') ? '' : '/chat/completions'
  return `${url.origin}${basePath}${suffix}${url.search}`
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (headerValue === null || headerValue.trim() === '') return undefined
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 300_000)
  const when = Date.parse(headerValue)
  if (Number.isFinite(when)) return Math.max(0, Math.min(when - Date.now(), 300_000))
  return undefined
}

function classifyHttpStatus(status: number): ModelSourceErrorCode {
  if (status === 401 || status === 403) return 'MODEL_AUTH_FAILED'
  if (status === 429) return 'MODEL_RATE_LIMITED'
  return 'MODEL_PROVIDER_ERROR'
}

/** Pure OpenAI SSE text parser exported for unit tests: returns text and optional reported usage (null if absent). */
export function parseOpenAiChatResponseBody(bodyText: string, contentType: string): { text: string; usage: ModelUsageSummary | null } {
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    try {
      const json = JSON.parse(bodyText) as {
        choices?: Array<{ message?: { content?: unknown }; delta?: { content?: unknown } }>
        usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }
      }
      const content = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.delta?.content
      const text = typeof content === 'string' ? content : ''
      const u = json.usage
      const usage =
        u !== undefined && isValidTokenCount(u.prompt_tokens) && isValidTokenCount(u.completion_tokens)
          ? { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens }
          : null
      return { text, usage }
    } catch {
      throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'OpenAI-compatible endpoint returned malformed JSON.')
    }
  }

  let text = ''
  let usage: ModelUsageSummary | null = null
  for (const rawLine of bodyText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('data:')) continue
    const data = line.slice('data:'.length).trim()
    if (data === '' || data === '[DONE]') continue
    let parsed: {
      choices?: Array<{ delta?: { content?: unknown } }>
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null
    }
    try {
      parsed = JSON.parse(data)
    } catch {
      // Ignore non-JSON keepalive/comment lines inside event stream; never fail on them.
      continue
    }
    const delta = parsed.choices?.[0]?.delta?.content
    if (typeof delta === 'string') text += delta
    if (parsed.usage != null) {
      const p = parsed.usage.prompt_tokens
      const c = parsed.usage.completion_tokens
      usage = isValidTokenCount(p) && isValidTokenCount(c) ? { inputTokens: p, outputTokens: c } : null
    }
  }
  return { text, usage }
}

/** OpenAI 兼容接口的实时连接参数（设置页修改后下一帧后台请求即可读取）。 */
export interface OpenAiConnectionOptions {
  readonly baseUrl: string
  readonly model: string
  readonly apiKeyEnv?: string
  readonly apiKey?: string
  readonly extraHeaders?: Readonly<Record<string, string>>
}

/** 根据 chat completions URL 推导对应的 `/models` 目录查询 URL（保持相同 origin 与基础路径）。 */
export function resolveOpenAiModelsUrl(baseUrl: string): string {
  const chatUrl = resolveOpenAiChatCompletionsUrl(baseUrl)
  const url = new URL(chatUrl)
  url.pathname = url.pathname.replace(/\/chat\/completions$/u, '/models')
  return url.toString()
}

function buildAuthHeaders(opts: { apiKey?: string; apiKeyEnv?: string; extraHeaders?: Readonly<Record<string, string>> }, chatUrl: string, allowLoopbackNoAuth?: boolean): Record<string, string> {
  const headers: Record<string, string> = { ...opts.extraHeaders, 'content-type': 'application/json' }
  const apiKeyEnv = (opts.apiKeyEnv ?? 'OPENAI_API_KEY').trim() || 'OPENAI_API_KEY'
  const directKey = (opts.apiKey ?? '').trim()
  const key = directKey !== '' ? directKey : (process.env[apiKeyEnv]?.trim() ?? '')
  const isLoopback = LOOPBACK_HOSTS.has(new URL(chatUrl).hostname)
  if (key !== '') {
    headers.authorization = `Bearer ${key}`
  } else if (!(isLoopback && allowLoopbackNoAuth === true)) {
    throw new ModelSourceError('MODEL_CREDENTIAL_MISSING', `API key is not set (fill API Key in settings or set environment variable ${apiKeyEnv}).`)
  }
  return headers
}

/** 拉取 OpenAI 兼容接口的模型目录（GET /models，不发起任何模型生成请求、不计 token）。 */
export async function listOpenAiCompatibleModels(opts: OpenAiConnectionOptions & {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ models: string[]; endpoint: string }> {
  const modelsUrl = resolveOpenAiModelsUrl(opts.baseUrl)
  const headers = buildAuthHeaders(opts, modelsUrl, true)
  headers.accept = 'application/json'
  const timeoutMs = Math.max(2000, Math.min(opts.timeoutMs ?? 10000, 30_000))
  try {
    const res = await (opts.fetchImpl ?? globalThis.fetch)(modelsUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status < 200 || res.status >= 300) {
      try { await res.body?.cancel() } catch { /* ignore */ }
      throw new ModelSourceError(classifyHttpStatus(res.status), `Models endpoint returned HTTP ${res.status}.`)
    }
    const json = (await res.json()) as unknown
    const rawList: unknown[] = Array.isArray(json)
      ? json
      : json !== null && typeof json === 'object' && Array.isArray((json as { data?: unknown }).data)
        ? (json as { data: unknown[] }).data
        : json !== null && typeof json === 'object' && Array.isArray((json as { models?: unknown }).models)
          ? (json as { models: unknown[] }).models
          : []
    const ids = new Set<string>()
    for (const item of rawList.slice(0, 2000)) {
      if (typeof item === 'string' && item.trim() !== '') ids.add(item.trim())
      else if (item !== null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && (item as { id: string }).id.trim() !== '') {
        ids.add((item as { id: string }).id.trim())
      }
    }
    return { models: [...ids].sort((a, b) => a.localeCompare(b)), endpoint: modelsUrl }
  } catch (error) {
    if (error instanceof ModelSourceError) throw error
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    throw new ModelSourceError(timedOut ? 'MODEL_TIMEOUT' : 'MODEL_PROVIDER_ERROR', timedOut ? 'Models request timed out.' : 'Models network request failed.', { cause: error })
  }
}

/** Independently configured OpenAI-compatible HTTP endpoint (e.g. local Ollama/LM Studio or any https provider). */
export function createOpenAiCompatibleModelSource(deps: {
  baseUrl: string
  model: string
  apiKeyEnv?: string
  apiKey?: string
  extraHeaders?: Readonly<Record<string, string>>
  allowLoopbackNoAuth?: boolean
  /** 实时读取连接参数（热更新接口地址/模型/Key/附加请求头）。 */
  getConnection?: () => OpenAiConnectionOptions
  /** Injected fetch for hermetic tests; defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch
}): BackgroundModelSource {
  // 启动时先做一次 URL 合法性校验（fail closed）；运行期 getConnection 可能每次返回新地址，complete 内也会复核。
  resolveOpenAiChatCompletionsUrl(deps.baseUrl)
  if (deps.getConnection === undefined && deps.model.trim() === '') {
    throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiModel must be non-empty for the openai model source.')
  }
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch

  return {
    kind: 'openai',
    async complete(request: ModelCompletionRequest): Promise<ModelCompletionResult> {
      const conn: OpenAiConnectionOptions = deps.getConnection?.() ?? deps
      const chatUrl = resolveOpenAiChatCompletionsUrl(conn.baseUrl)
      const model = conn.model.trim()
      if (model === '') throw new ModelSourceError('MODEL_CONFIG_INVALID', 'openaiModel must be non-empty for the openai model source.')
      const headers = buildAuthHeaders(conn, chatUrl, deps.allowLoopbackNoAuth)
      const effort = (request.reasoningEffort ?? '').trim()

      const { signal, cleanup } = combineSignal(request.signal, request.timeoutMs)
      try {
        signal.throwIfAborted()
        const response = await fetchImpl(chatUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: request.system },
              { role: 'user', content: request.user },
            ],
            max_tokens: request.maxTokens,
            temperature: 0,
            ...(effort !== '' ? { reasoning_effort: effort } : {}),
            stream: true,
            stream_options: { include_usage: true },
          }),
          signal,
        })

        if (response.status < 200 || response.status >= 300) {
          // Drain/cancel body without exposing raw error text (may echo sensitive info) into logs.
          try { await response.body?.cancel() } catch { /* ignore */ }
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
          throw new ModelSourceError(classifyHttpStatus(response.status), `OpenAI-compatible endpoint returned HTTP ${response.status}.`, {
            ...retryAfterMs === undefined ? {} : { retryAfterMs },
          })
        }

        const contentType = response.headers.get('content-type') ?? ''
        const bodyText = await response.text()
        signal.throwIfAborted()
        const parsed = parseOpenAiChatResponseBody(bodyText, contentType)
        if (parsed.text.trim() === '') {
          throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'OpenAI-compatible endpoint returned an empty completion.')
        }
        return { text: parsed.text, provider: `openai:${new URL(chatUrl).host}`, model, usage: parsed.usage }
      } catch (error) {
        if (error instanceof ModelSourceError) throw error
        if (signal.aborted) {
          const isTimeout = signal.reason instanceof Error && signal.reason.name === 'TimeoutError'
          throw new ModelSourceError(isTimeout ? 'MODEL_TIMEOUT' : 'MODEL_ABORTED', isTimeout ? 'OpenAI-compatible request timed out.' : 'OpenAI-compatible request aborted.', { cause: error })
        }
        throw new ModelSourceError('MODEL_PROVIDER_ERROR', 'OpenAI-compatible network request failed.', { cause: error })
      } finally {
        cleanup()
      }
    },
  }
}
