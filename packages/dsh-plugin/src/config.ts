import z from '@deepseek-ai/schemastery'
import { resolveOpenAiChatCompletionsUrl } from './model-source.js'

export type AutoExtractMode = 'off' | 'host' | 'openai'

export interface ResolvedConfig {
  /** Empty string = Core platform default (`MemoryStore.openDefault()`). */
  readonly databasePath: string
  readonly capturePrefixes: readonly string[]
  readonly maxBodyChars: number
  readonly enableProjectScope: boolean
  readonly enableAdminHttpApi: boolean
  /** Default 'off': alpha.1 profiles never send background model requests unless explicitly enabled. */
  readonly autoExtract: AutoExtractMode
  /** Local-only auto recall injection into main-session turns (zero model calls by itself). Default false. */
  readonly autoRecall: boolean
  readonly hostProvider: string
  readonly hostModel: string
  readonly openaiBaseUrl: string
  readonly openaiModel: string
  readonly openaiApiKeyEnv: string
  /** 可选直填 API Key（界面以 secret 掩码处理，绝不回传明文）；为空时回退 openaiApiKeyEnv 环境变量。 */
  readonly openaiApiKey: string
  /** 思考深度（reasoning_effort / 宿主 reasoningEffort）；空字符串 = 不传该参数，沿用模型默认。 */
  readonly reasoningEffort: string
  /** 附加 OpenAI HTTP 请求头原文（每行一条 `Name: Value`；界面直接用文本框编辑）。 */
  readonly openaiExtraHeaders: string
  /** 由 `openaiExtraHeaders` 解析并校验后的请求头字典（供模型 HTTP 调用直接使用）。 */
  readonly openaiExtraHeadersRecord: Readonly<Record<string, string>>
  /** Workspaces whose conversation text may never leave local background processing for a model. */
  readonly localOnlyWorkspaceIds: readonly string[]
  readonly rateLimitPerMinute: number
  /** Optional USD budget cap for background model calls; 0 disables budget gating. */
  readonly budgetUsd: number
  /** Per-million-token prices; <= 0 means price unknown (NOT free). Required for exact budget estimation. */
  readonly inputPricePerMillion: number
  readonly outputPricePerMillion: number
  readonly extractionMinChars: number
  readonly extractionDebounceMs: number
  readonly extractionTimeoutMs: number
  readonly extractionMaxOutputTokens: number
  readonly autoRecallMaxItems: number
  readonly autoRecallMaxChars: number
  readonly autoRecallTimeoutMs: number
  readonly autoRecallGlobal: boolean
}

export const defaultCapturePrefixes: readonly string[] = ['记住：', '记一下：']

/**
 * 支持宿主 `loader/volatile-update` 原地热更新的配置键（`.volatile()`）：
 * 修改这些键只原地替换 Volatile 引用，不重挂插件 fiber、不关数据库、不断会话。
 */
export const LIVE_CONFIG_KEYS = [
  'capturePrefixes',
  'maxBodyChars',
  'hostProvider',
  'hostModel',
  'openaiBaseUrl',
  'openaiModel',
  'openaiApiKeyEnv',
  'openaiApiKey',
  'reasoningEffort',
  'openaiExtraHeaders',
  'localOnlyWorkspaceIds',
  'rateLimitPerMinute',
  'budgetUsd',
  'inputPricePerMillion',
  'outputPricePerMillion',
  'extractionMinChars',
  'extractionDebounceMs',
  'extractionTimeoutMs',
  'extractionMaxOutputTokens',
  'autoRecallMaxItems',
  'autoRecallMaxChars',
  'autoRecallTimeoutMs',
  'autoRecallGlobal',
] as const

/**
 * 结构性配置键：由宿主 Loader 在普通字段变化时自动重挂本插件 fiber 生效（无需重启 Desktop），
 * 保存接口会在完成后告知界面，界面随后重新拉取最新配置与自动化状态。
 */
export const RELOAD_CONFIG_KEYS = [
  'databasePath',
  'enableProjectScope',
  'enableAdminHttpApi',
  'autoExtract',
  'autoRecall',
] as const

export const ALL_CONFIG_KEYS = [...RELOAD_CONFIG_KEYS, ...LIVE_CONFIG_KEYS] as const
export type DreamoraConfigKey = (typeof ALL_CONFIG_KEYS)[number]

export const Config = z.object({
  databasePath: z.string().default('').description('SQLite 数据库绝对路径，需位于进程工作目录与插件安装目录之外（留空用默认路径）'),
  capturePrefixes: z.array(z.string()).default(['记住：', '记一下：']).description('规则采集前缀（前缀后正文写入当前工作区）').volatile(),
  maxBodyChars: z.number().default(1000).description('前缀采集正文最大字符数').volatile(),
  enableProjectScope: z.boolean().default(true).description('启用项目级记忆范围（重挂生效）'),
  enableAdminHttpApi: z.boolean().default(true).description('启用记忆中心管理 HTTP 接口（关闭后记忆中心网页不可用）'),
  autoExtract: z.string().default('off').description('后台自然语言自动抽取模式：off / host / openai（重挂生效）'),
  autoRecall: z.boolean().default(false).description('启用本地自动召回注入（零模型调用，重挂生效）'),
  hostProvider: z.string().default('').description('宿主模型 provider id（与 hostModel 成对填写；留空用当前会话模型路由）').volatile(),
  hostModel: z.string().default('').description('宿主模型 model id（与 hostProvider 成对填写）').volatile(),
  openaiBaseUrl: z.string().default('').description('OpenAI 兼容接口 Base URL（https，或本机回环 http）').volatile(),
  openaiModel: z.string().default('').description('OpenAI 兼容接口模型 ID').volatile(),
  openaiApiKeyEnv: z.string().default('OPENAI_API_KEY').description('API Key 环境变量名').volatile(),
  openaiApiKey: z.string().role('secret').default('').description('直填 API Key（掩码保存，留空则用环境变量）').volatile(),
  reasoningEffort: z.string().default('').description('思考深度（留空不发送；常用 low/medium/high/xhigh/max/none）').volatile(),
  openaiExtraHeaders: z.string().default('').description('附加 OpenAI 请求头（每行一条 Name: Value，不能覆盖鉴权头）').volatile(),
  localOnlyWorkspaceIds: z.array(z.string()).default([]).description('本地隔离工作区 ID（这些工作区正文绝不发给后台模型）').volatile(),
  rateLimitPerMinute: z.number().default(6).description('后台模型每分钟最大调用次数').volatile(),
  budgetUsd: z.number().default(0).description('后台模型美元预算上限（0 表示不限预算）').volatile(),
  inputPricePerMillion: z.number().default(0).description('输入每百万 token 美元单价（0 表示未知单价）').volatile(),
  outputPricePerMillion: z.number().default(0).description('输出每百万 token 美元单价（0 表示未知单价）').volatile(),
  extractionMinChars: z.number().default(12).description('触发后台抽取的最少用户消息字符数').volatile(),
  extractionDebounceMs: z.number().default(2000).description('后台抽取防抖等待毫秒数').volatile(),
  extractionTimeoutMs: z.number().default(30000).description('单次后台抽取超时毫秒数').volatile(),
  extractionMaxOutputTokens: z.number().default(1500).description('后台抽取最大输出 token 数').volatile(),
  autoRecallMaxItems: z.number().default(5).description('每次自动召回最多注入条数').volatile(),
  autoRecallMaxChars: z.number().default(1600).description('自动召回注入总字符预算').volatile(),
  autoRecallTimeoutMs: z.number().default(150).description('自动召回本地检索超时毫秒数').volatile(),
  autoRecallGlobal: z.boolean().default(false).description('自动召回是否同时搜索全局范围记忆').volatile(),
})

/** Loader / schemastery 会把 `.volatile()` 字段包装成带 `.get()` 的引用对象；这里做无依赖结构化解包。 */
export function isVolatileRef(value: unknown): value is { get(): unknown } {
  return typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function'
}

export function unwrapVolatile(value: unknown): unknown {
  return isVolatileRef(value) ? value.get() : value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const RESERVED_EXTRA_HEADER_NAMES: ReadonlySet<string> = new Set(['authorization', 'content-type', 'host', 'content-length'])

/** 解析「每行一条 Name: Value」的附加请求头文本；空行忽略，拒绝控制字符与保留鉴权头覆盖。 */
export function parseExtraHeadersText(text: string): Record<string, string> {
  if (text.length > 8192) throw new Error('config.openaiExtraHeaders text is too long (max 8192 chars)')
  const out: Record<string, string> = {}
  const lines = text.split(/\r?\n/u)
  if (lines.length > 32) throw new Error('config.openaiExtraHeaders supports at most 32 lines')
  let count = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const colon = trimmed.indexOf(':')
    if (colon <= 0) throw new Error(`config.openaiExtraHeaders line must look like "Header-Name: value": ${trimmed.slice(0, 40)}`)
    const name = trimmed.slice(0, colon).trim()
    const value = trimmed.slice(colon + 1).trim()
    if (!/^[A-Za-z][A-Za-z0-9-]{0,63}$/u.test(name) || RESERVED_EXTRA_HEADER_NAMES.has(name.toLowerCase())) {
      throw new Error(`config.openaiExtraHeaders header name is invalid or reserved: ${name}`)
    }
    if (value === '' || value.length > 512 || /[\x00-\x1f\x7f]/u.test(value)) {
      throw new Error(`config.openaiExtraHeaders value for ${name} must be 1..512 printable characters`)
    }
    out[name] = value
    count += 1
  }
  if (count > 16) throw new Error('config.openaiExtraHeaders supports at most 16 non-empty headers')
  return out
}

function readString(rec: Record<string, unknown>, key: string, fallback: string): string {
  const raw = unwrapVolatile(rec[key])
  if (raw !== undefined && typeof raw !== 'string') throw new Error(`config.${key} must be a string`)
  return typeof raw === 'string' ? raw : fallback
}

function readBoolean(rec: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = unwrapVolatile(rec[key])
  if (raw !== undefined && typeof raw !== 'boolean') throw new Error(`config.${key} must be a boolean`)
  return typeof raw === 'boolean' ? raw : fallback
}

function readInt(rec: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = unwrapVolatile(rec[key])
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max)) {
    throw new Error(`config.${key} must be an integer between ${min} and ${max}`)
  }
  return typeof raw === 'number' ? raw : fallback
}

function readAmount(rec: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = unwrapVolatile(rec[key])
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max)) {
    throw new Error(`config.${key} must be a finite number between ${min} and ${max}`)
  }
  return typeof raw === 'number' ? raw : fallback
}

/** Validates raw or schema-defaulted config identically; safe to call directly from tests. */
export function resolveConfig(raw?: unknown): ResolvedConfig {
  if (raw !== undefined && raw !== null && !isRecord(raw)) {
    throw new Error('Dreamora plugin config must be an object')
  }
  const rec: Record<string, unknown> = isRecord(raw) ? raw : {}

  const rawDb = readString(rec, 'databasePath', '')
  if (rawDb !== '' && (rawDb.trim() !== rawDb || rawDb.includes('\0'))) {
    throw new Error('config.databasePath must not have surrounding whitespace or NUL')
  }

  const rawPrefixes = unwrapVolatile(rec.capturePrefixes)
  if (rawPrefixes !== undefined && !Array.isArray(rawPrefixes)) {
    throw new Error('config.capturePrefixes must be an array of strings')
  }
  const prefixesInput: readonly unknown[] = Array.isArray(rawPrefixes) ? rawPrefixes : defaultCapturePrefixes
  if (prefixesInput.length > 32) throw new Error('config.capturePrefixes supports at most 32 prefixes')
  const capturePrefixes: string[] = []
  for (const item of prefixesInput) {
    if (typeof item !== 'string') throw new Error('config.capturePrefixes entries must be strings')
    const trimmed = item.trim()
    if (trimmed.length === 0 || trimmed.length > 32) {
      throw new Error('config.capturePrefixes entries must be 1..32 characters after trim')
    }
    if (!capturePrefixes.includes(trimmed)) capturePrefixes.push(trimmed)
  }

  const maxBodyChars = readInt(rec, 'maxBodyChars', 1000, 1, 2000)
  const enableProjectScope = readBoolean(rec, 'enableProjectScope', true)
  const enableAdminHttpApi = readBoolean(rec, 'enableAdminHttpApi', true)

  const autoExtractRaw = readString(rec, 'autoExtract', 'off')
  if (autoExtractRaw !== 'off' && autoExtractRaw !== 'host' && autoExtractRaw !== 'openai') {
    throw new Error('config.autoExtract must be "off", "host", or "openai"')
  }
  const autoExtract: AutoExtractMode = autoExtractRaw
  const autoRecall = readBoolean(rec, 'autoRecall', false)

  const hostProvider = readString(rec, 'hostProvider', '').trim()
  const hostModel = readString(rec, 'hostModel', '').trim()
  if (hostProvider.length > 64 || !/^[A-Za-z0-9._-]*$/.test(hostProvider)) {
    throw new Error('config.hostProvider must be empty or a provider id (letters/digits/._-) up to 64 chars')
  }
  if (hostModel.length > 128) throw new Error('config.hostModel must be at most 128 chars')
  if ((hostProvider === '') !== (hostModel === '')) {
    throw new Error('config.hostProvider and config.hostModel must be provided together (or both empty for session route fallback)')
  }

  const openaiBaseUrl = readString(rec, 'openaiBaseUrl', '').trim()
  const openaiModel = readString(rec, 'openaiModel', '').trim()
  if (openaiModel.length > 128) throw new Error('config.openaiModel must be at most 128 chars')
  if (openaiBaseUrl !== '') {
    // Fail closed at validation time on non-https remote URL, embedded credentials, or malformed URL.
    resolveOpenAiChatCompletionsUrl(openaiBaseUrl)
  }
  if (autoExtract === 'openai') {
    if (openaiBaseUrl === '') throw new Error('config.openaiBaseUrl is required when config.autoExtract is "openai"')
    if (openaiModel === '') throw new Error('config.openaiModel is required when config.autoExtract is "openai"')
  }

  const openaiApiKeyEnv = readString(rec, 'openaiApiKeyEnv', 'OPENAI_API_KEY').trim() || 'OPENAI_API_KEY'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(openaiApiKeyEnv)) {
    throw new Error('config.openaiApiKeyEnv must be a valid environment variable name')
  }

  const openaiApiKey = readString(rec, 'openaiApiKey', '').trim()
  if (openaiApiKey.length > 512 || /[\x00-\x1f\x7f]/u.test(openaiApiKey)) {
    throw new Error('config.openaiApiKey must be at most 512 characters without control characters')
  }

  const reasoningEffort = readString(rec, 'reasoningEffort', '').trim()
  if (reasoningEffort !== '' && !/^[A-Za-z0-9._-]{1,32}$/u.test(reasoningEffort)) {
    throw new Error('config.reasoningEffort must be empty or a 1..32 char effort id (letters/digits/._-)')
  }

  const openaiExtraHeaders = readString(rec, 'openaiExtraHeaders', '')
  const openaiExtraHeadersRecord = parseExtraHeadersText(openaiExtraHeaders)

  const rawLocalOnly = unwrapVolatile(rec.localOnlyWorkspaceIds)
  if (rawLocalOnly !== undefined && !Array.isArray(rawLocalOnly)) {
    throw new Error('config.localOnlyWorkspaceIds must be an array of strings')
  }
  const localOnlyInput: readonly unknown[] = Array.isArray(rawLocalOnly) ? rawLocalOnly : []
  if (localOnlyInput.length > 64) throw new Error('config.localOnlyWorkspaceIds supports at most 64 ids')
  const localOnlyWorkspaceIds: string[] = []
  for (const item of localOnlyInput) {
    if (typeof item !== 'string') throw new Error('config.localOnlyWorkspaceIds entries must be strings')
    const id = item.trim()
    if (id.length === 0 || id.length > 128) throw new Error('config.localOnlyWorkspaceIds entries must be 1..128 characters')
    if (!localOnlyWorkspaceIds.includes(id)) localOnlyWorkspaceIds.push(id)
  }

  const rateLimitPerMinute = readInt(rec, 'rateLimitPerMinute', 6, 1, 120)
  const budgetUsd = readAmount(rec, 'budgetUsd', 0, 0, 1_000_000)
  const inputPricePerMillion = readAmount(rec, 'inputPricePerMillion', 0, 0, 100_000)
  const outputPricePerMillion = readAmount(rec, 'outputPricePerMillion', 0, 0, 100_000)
  const extractionMinChars = readInt(rec, 'extractionMinChars', 12, 1, 500)
  const extractionDebounceMs = readInt(rec, 'extractionDebounceMs', 2000, 0, 60_000)
  const extractionTimeoutMs = readInt(rec, 'extractionTimeoutMs', 30_000, 1_000, 300_000)
  const extractionMaxOutputTokens = readInt(rec, 'extractionMaxOutputTokens', 1500, 64, 8000)
  const autoRecallMaxItems = readInt(rec, 'autoRecallMaxItems', 5, 1, 20)
  const autoRecallMaxChars = readInt(rec, 'autoRecallMaxChars', 1600, 100, 8000)
  const autoRecallTimeoutMs = readInt(rec, 'autoRecallTimeoutMs', 150, 20, 5000)
  const autoRecallGlobal = readBoolean(rec, 'autoRecallGlobal', false)

  return {
    databasePath: rawDb,
    capturePrefixes,
    maxBodyChars,
    enableProjectScope,
    enableAdminHttpApi,
    autoExtract,
    autoRecall,
    hostProvider,
    hostModel,
    openaiBaseUrl,
    openaiModel,
    openaiApiKeyEnv,
    openaiApiKey,
    reasoningEffort,
    openaiExtraHeaders,
    openaiExtraHeadersRecord,
    localOnlyWorkspaceIds,
    rateLimitPerMinute,
    budgetUsd,
    inputPricePerMillion,
    outputPricePerMillion,
    extractionMinChars,
    extractionDebounceMs,
    extractionTimeoutMs,
    extractionMaxOutputTokens,
    autoRecallMaxItems,
    autoRecallMaxChars,
    autoRecallTimeoutMs,
    autoRecallGlobal,
  }
}

/**
 * 基于 Loader/schemastery 传入的原始（或含 Volatile 引用的）输入构造实时配置视图：
 * - volatile 字段每次读取都调用 `ref.get()`，拿到最近一次 `loader/volatile-update` 提交的新值；
 * - 非 volatile 字段返回本次激活时的解析快照（这些字段改动会由宿主自动重挂本插件）。
 * 数组与字典字段每次返回浅拷贝，调用方修改返回值不会污染引用内部快照。
 */
export function createLiveConfig(input: unknown, base?: ResolvedConfig): ResolvedConfig {
  const resolved = base ?? resolveConfig(input)
  const rec: Record<string, unknown> = isRecord(input) ? input : {}
  const live = {} as Record<string, unknown>
  for (const key of ALL_CONFIG_KEYS) {
    const rawField = rec[key]
    if (isVolatileRef(rawField)) {
      Object.defineProperty(live, key, {
        enumerable: true,
        get(): unknown {
          const v = rawField.get()
          if (Array.isArray(v)) return [...v]
          if (isRecord(v)) return { ...v }
          return v
        },
      })
    } else {
      live[key] = resolved[key]
    }
  }
  // 由实时文本动态解析出请求头字典（不放进 ALL_CONFIG_KEYS，避免重复序列化或误写入 YAML）。
  Object.defineProperty(live, 'openaiExtraHeadersRecord', {
    enumerable: false,
    get(): Record<string, string> {
      return parseExtraHeadersText(String(live.openaiExtraHeaders))
    },
  })
  return live as unknown as ResolvedConfig
}
