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

export const Config = z.object({
  databasePath: z.string().default(''),
  capturePrefixes: z.array(z.string()).default(['记住：', '记一下：']),
  maxBodyChars: z.number().default(1000),
  enableProjectScope: z.boolean().default(true),
  enableAdminHttpApi: z.boolean().default(true),
  autoExtract: z.string().default('off'),
  autoRecall: z.boolean().default(false),
  hostProvider: z.string().default(''),
  hostModel: z.string().default(''),
  openaiBaseUrl: z.string().default(''),
  openaiModel: z.string().default(''),
  openaiApiKeyEnv: z.string().default('OPENAI_API_KEY'),
  localOnlyWorkspaceIds: z.array(z.string()).default([]),
  rateLimitPerMinute: z.number().default(6),
  budgetUsd: z.number().default(0),
  inputPricePerMillion: z.number().default(0),
  outputPricePerMillion: z.number().default(0),
  extractionMinChars: z.number().default(12),
  extractionDebounceMs: z.number().default(2000),
  extractionTimeoutMs: z.number().default(30000),
  extractionMaxOutputTokens: z.number().default(1500),
  autoRecallMaxItems: z.number().default(5),
  autoRecallMaxChars: z.number().default(1600),
  autoRecallTimeoutMs: z.number().default(150),
  autoRecallGlobal: z.boolean().default(false),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(rec: Record<string, unknown>, key: string, fallback: string): string {
  const raw = rec[key]
  if (raw !== undefined && typeof raw !== 'string') throw new Error(`config.${key} must be a string`)
  return typeof raw === 'string' ? raw : fallback
}

function readBoolean(rec: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = rec[key]
  if (raw !== undefined && typeof raw !== 'boolean') throw new Error(`config.${key} must be a boolean`)
  return typeof raw === 'boolean' ? raw : fallback
}

function readInt(rec: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = rec[key]
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max)) {
    throw new Error(`config.${key} must be an integer between ${min} and ${max}`)
  }
  return typeof raw === 'number' ? raw : fallback
}

function readAmount(rec: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = rec[key]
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

  const rawPrefixes = rec.capturePrefixes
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

  const rawLocalOnly = rec.localOnlyWorkspaceIds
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
