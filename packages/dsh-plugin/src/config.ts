import z from '@deepseek-ai/schemastery'

export interface ResolvedConfig {
  /** Empty string = Core platform default (`MemoryStore.openDefault()`). */
  readonly databasePath: string
  readonly capturePrefixes: readonly string[]
  readonly maxBodyChars: number
  readonly enableProjectScope: boolean
  readonly enableAdminHttpApi: boolean
}

export const defaultCapturePrefixes: readonly string[] = ['记住：', '记一下：']

export const Config = z.object({
  databasePath: z.string().default(''),
  capturePrefixes: z.array(z.string()).default(['记住：', '记一下：']),
  maxBodyChars: z.number().default(1000),
  enableProjectScope: z.boolean().default(true),
  enableAdminHttpApi: z.boolean().default(true),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates raw or schema-defaulted config identically; safe to call directly from tests. */
export function resolveConfig(raw?: unknown): ResolvedConfig {
  if (raw !== undefined && raw !== null && !isRecord(raw)) {
    throw new Error('Dreamora plugin config must be an object')
  }
  const rec: Record<string, unknown> = isRecord(raw) ? raw : {}

  const rawDb = rec.databasePath
  if (rawDb !== undefined && typeof rawDb !== 'string') throw new Error('config.databasePath must be a string')
  const databasePath = typeof rawDb === 'string' ? rawDb : ''
  if (databasePath !== '' && (databasePath.trim() !== databasePath || databasePath.includes('\0'))) {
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

  const rawMax = rec.maxBodyChars
  if (rawMax !== undefined && (typeof rawMax !== 'number' || !Number.isInteger(rawMax) || rawMax < 1 || rawMax > 2000)) {
    throw new Error('config.maxBodyChars must be an integer between 1 and 2000 (Core body limit is 2000)')
  }
  const maxBodyChars = typeof rawMax === 'number' ? rawMax : 1000

  const rawEnableProject = rec.enableProjectScope
  if (rawEnableProject !== undefined && typeof rawEnableProject !== 'boolean') {
    throw new Error('config.enableProjectScope must be a boolean')
  }
  const enableProjectScope = typeof rawEnableProject === 'boolean' ? rawEnableProject : true

  const rawAdminHttp = rec.enableAdminHttpApi
  if (rawAdminHttp !== undefined && typeof rawAdminHttp !== 'boolean') {
    throw new Error('config.enableAdminHttpApi must be a boolean')
  }
  const enableAdminHttpApi = typeof rawAdminHttp === 'boolean' ? rawAdminHttp : true

  return { databasePath, capturePrefixes, maxBodyChars, enableProjectScope, enableAdminHttpApi }
}
