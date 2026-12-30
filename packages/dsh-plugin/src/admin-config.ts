/**
 * 记忆中心「插件设置」页的后端配置与模型目录服务。
 *
 * 设计要点：
 * - 持久化完全复用宿主官方 `configEditor.edit`（YAML AST 保真、profile 文件锁、写前 schema 校验、失败自动回滚、
 *   自动通过 Loader 协调重挂或 volatile 原地更新），插件不自行解析/覆写 cordis.patch.yml。
 * - 在 `configEditor.edit` 的临界区内做基于内容哈希的乐观锁（expectedRevision），避免两个窗口同时保存互相覆盖。
 * - `openaiApiKey` 字段永不回传浏览器：只回传 `openaiApiKeyConfigured` / `openaiApiKeyEnvSet` 布尔状态；
 *   用户在表单里新填的 Key 只在明确点击「保存」时落盘，点击「拉取模型」或「测试连接」时仅在内存中临时使用。
 * - 本模块不发任何模型请求除非用户显式触发 testModel；listModels 仅查目录（宿主 listModels 或 OpenAI GET /models）。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { ALL_CONFIG_KEYS, LIVE_CONFIG_KEYS, RELOAD_CONFIG_KEYS, resolveConfig } from './config.js'
import type { ResolvedConfig } from './config.js'
import { ModelSourceError, createHostModelSource, createOpenAiCompatibleModelSource, listOpenAiCompatibleModels } from './model-source.js'
import type { HostLlmRuntimeLike } from './model-source.js'
import { fail } from './types.js'
import type { Failure } from './types.js'

/** 与包内 `cordis.patch.yml` 声明一致的 Loader 条目 id。 */
export const DREAMORA_ENTRY_ID = 'dreamora'
const SECRET_KEY = 'openaiApiKey'

export interface ConfigEditorEntryLike {
  readonly options: {
    readonly id?: unknown
    readonly name?: unknown
    readonly config?: unknown
  }
}

/** 仅声明我们用到的官方 ConfigEditor 方法子集（避免编译期强耦合内部包路径）。 */
export interface ConfigEditorLike {
  readonly documentPath?: string
  entries(): ConfigEditorEntryLike[]
  configuration?(): Array<{
    entry: ConfigEditorEntryLike
    inherited: Record<string, unknown>
    override: Record<string, unknown>
  }>
  edit(
    entry: ConfigEditorEntryLike,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

export interface HostLlmDirectoryLike {
  listProviders?: () => readonly { readonly id: string; readonly name?: string }[]
  listConfigurableProviders?: () => readonly { readonly provider: string; readonly name?: string }[]
  listModels?: (provider: string) => Promise<readonly { readonly id: string; readonly name?: string }[]>
}

export interface ConfigAdminDeps {
  readonly getConfigEditor: () => ConfigEditorLike | undefined
  readonly getLiveConfig: () => ResolvedConfig
  readonly getAutomationStatus?: () => unknown
  readonly getHostLlm?: () => HostLlmDirectoryLike | undefined
  /** 仅测试注入用：OpenAI 拉模型/连接测试的 fetch 实现；默认走全局 fetch。 */
  readonly fetchImpl?: typeof fetch
  /** 写入补丁前的备份目录（默认 %LOCALAPPDATA%/Dreamora/config-backups）。 */
  readonly backupDir?: string
}

export interface ModelOptionsInput {
  readonly mode?: unknown
  readonly provider?: unknown
  readonly baseUrl?: unknown
  readonly apiKey?: unknown
  readonly apiKeyEnv?: unknown
  readonly extraHeaders?: unknown
}

export interface ModelTestInput {
  readonly mode?: unknown
  readonly provider?: unknown
  readonly model?: unknown
  readonly baseUrl?: unknown
  readonly apiKey?: unknown
  readonly apiKeyEnv?: unknown
  readonly extraHeaders?: unknown
  readonly reasoningEffort?: unknown
}

export interface ConfigAdminService {
  getConfig(): Record<string, unknown> & { ok: true }
  updateConfig(input: { patch: unknown; expectedRevision?: unknown }): Promise<unknown>
  listModels(input: ModelOptionsInput): Promise<unknown>
  testModel(input: ModelTestInput): Promise<unknown>
}

class ConfigAdminError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toErrorMessage(error: unknown, secretToHide?: string): string {
  let msg = error instanceof Error && error.message !== '' ? error.message : String(error ?? '未知错误')
  if (secretToHide !== undefined && secretToHide.trim() !== '') {
    msg = msg.split(secretToHide).join('***')
  }
  // 只保留首段且限长，避免堆栈或异常附带的大块内容进入界面。
  return msg.split(/\r?\n/u)[0]!.slice(0, 300)
}

function errorOutcome(error: unknown, fallbackCode: string, secretToHide?: string): Failure {
  if (error instanceof ConfigAdminError) return fail(error.code, error.message)
  if (error instanceof ModelSourceError) return fail(error.code, error.message)
  return fail(fallbackCode, toErrorMessage(error, secretToHide))
}

/** 用稳定哈希标识当前条目配置状态（inherited + 当前 profile override + entry raw），用作乐观锁 revision。 */
function revisionOf(current: Record<string, unknown>, inherited: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (isPlainObject(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
    }
    return value
  }
  return createHash('sha256').update(JSON.stringify(canonical([inherited, current]))).digest('hex').slice(0, 24)
}

function findEntryState(editor: ConfigEditorLike): { entry: ConfigEditorEntryLike; current: Record<string, unknown>; inherited: Record<string, unknown>; revision: string } | undefined {
  const entries = editor.entries().filter(e => e.options.id === DREAMORA_ENTRY_ID)
  const entry = entries.find(e => typeof e.options.name === 'string' && e.options.name.includes('dsh-plugin')) ?? entries[0]
  if (entry === undefined) return undefined
  const row = editor.configuration?.().find(r => r.entry === entry)
  const current = row?.override !== undefined
    ? structuredClone(row.override)
    : isPlainObject(entry.options.config) ? structuredClone(entry.options.config) : {}
  const inherited = row?.inherited !== undefined ? structuredClone(row.inherited) : {}
  return { entry, current, inherited, revision: revisionOf(current, inherited) }
}

/** 从实时配置导出不含 volatile 包装的可 JSON 序列化原始字段（密钥除外，由调用方显式补上）。 */
function liveConfigToRaw(cfg: ResolvedConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of ALL_CONFIG_KEYS) {
    const v = cfg[key]
    out[key] = Array.isArray(v) ? [...v] : v
  }
  return out
}

/** 生成给前端的公开配置视图：彻底剔除 `openaiApiKey` 明文，只给是否已配置/环境变量是否存在。 */
export function publicConfigValues(cfg: ResolvedConfig): Record<string, unknown> {
  const out = liveConfigToRaw(cfg)
  delete out[SECRET_KEY]
  return out
}

function defaultBackupDir(): string {
  const localAppData = process.env.LOCALAPPDATA
  return localAppData !== undefined && localAppData !== ''
    ? join(localAppData, 'Dreamora', 'config-backups')
    : join(tmpdir(), 'dreamora-config-backups')
}

/** 只读列出自动备份目录中最近 5 份备份与累计份数（目录不存在/无权限时安静降级为空）。 */
function readBackupsSnapshot(backupDir: string): { backupDir: string; total: number; items: Array<{ name: string; mtimeMs: number }> } {
  try {
    const names = readdirSync(backupDir).filter(n => n.endsWith('.yml'))
    const items = names
      .map((name) => ({ name, mtimeMs: statSync(join(backupDir, name)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    return { backupDir, total: items.length, items: items.slice(0, 5) }
  } catch {
    return { backupDir, total: 0, items: [] }
  }
}

export function createDreamoraConfigAdmin(deps: ConfigAdminDeps): ConfigAdminService {
  const defaults = resolveConfig(undefined)

  function readView() {
    const cfg = deps.getLiveConfig()
    const editor = deps.getConfigEditor()
    const state = editor === undefined ? undefined : findEntryState(editor)
    const envName = cfg.openaiApiKeyEnv
    const envValue = process.env[envName]?.trim() ?? ''
    return {
      ok: true as const,
      values: publicConfigValues(cfg),
      defaults: publicConfigValues(defaults),
      revision: state?.revision ?? 'unmanaged',
      writable: state !== undefined,
      configFilePath: editor?.documentPath ?? '',
      openaiApiKeyConfigured: cfg.openaiApiKey.trim() !== '',
      openaiApiKeyEnvSet: envValue !== '',
      liveKeys: [...LIVE_CONFIG_KEYS],
      reloadKeys: [...RELOAD_CONFIG_KEYS],
      automation: deps.getAutomationStatus?.() ?? null,
      backups: readBackupsSnapshot(deps.backupDir ?? defaultBackupDir()),
    }
  }

  return {
    getConfig() {
      return readView()
    },

    async updateConfig({ patch, expectedRevision }) {
      if (!isPlainObject(patch)) return fail('INVALID_INPUT', 'patch 必须是对象（字段名到配置值的映射）。')
      const patchKeys = Object.keys(patch)
      if (patchKeys.length === 0) {
        return { ok: true, applied: 'live', message: '没有需要保存的配置变更。' }
      }
      for (const key of patchKeys) {
        if (!(ALL_CONFIG_KEYS as readonly string[]).includes(key)) {
          return fail('INVALID_INPUT', `未知的配置字段：${key}`)
        }
      }
      const editor = deps.getConfigEditor()
      const state = editor === undefined ? undefined : findEntryState(editor)
      if (editor === undefined || state === undefined) {
        return fail('CONFIG_EDITOR_UNAVAILABLE', '宿主配置编辑器未挂载或找不到 dreamora 条目；请手动编辑 profile 的 cordis.patch.yml。')
      }

      const liveBefore = deps.getLiveConfig()
      const expected = typeof expectedRevision === 'string' && expectedRevision !== '' && expectedRevision !== 'unmanaged'
        ? expectedRevision
        : undefined

      // 写前备份现有补丁文件（best-effort；configEditor 自身另有原子写与失败回滚）。
      let backupPath: string | undefined
      try {
        const docPath = editor.documentPath
        if (docPath !== undefined && existsSync(docPath)) {
          const dir = deps.backupDir ?? defaultBackupDir()
          mkdirSync(dir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          backupPath = join(dir, `cordis.patch.${stamp}.${randomUUID().slice(0, 8)}.yml`)
          copyFileSync(docPath, backupPath)
        }
      } catch {
        backupPath = undefined
      }

      let applied: 'live' | 'reload' = 'live'
      try {
        await editor.edit(state.entry, (current, inherited) => {
          // 在 configEditor 临界区内复核 revision，确保外部改文件/其他窗口写入不会被静默覆盖。
          if (expected !== undefined && revisionOf(current, inherited) !== expected) {
            throw new ConfigAdminError('CONFIG_CONFLICT', '配置已被其他窗口或外部文件修改，请点「重新加载配置」后再保存。')
          }
          const next: Record<string, unknown> = { ...structuredClone(current) }
          for (const key of patchKeys) {
            const value = patch[key]
            // null 表示清除覆盖、回退到下层/默认；空 API Key 也视为清除直填密钥以回退环境变量。
            if (value === null || (key === SECRET_KEY && typeof value === 'string' && value.trim() === '')) {
              delete next[key]
            } else {
              next[key] = value
            }
          }
          // 先用下层合并值跑完整业务校验（含 https/回环限制、范围、交叉依赖、密钥/请求头安全）。
          const validated = resolveConfig({ ...inherited, ...next })
          // 与 apply 一致的存储路径预检，避免非法路径触发重挂后才失败（尽管 configEditor 也会回滚）。
          if (validated.databasePath !== '' && (!isAbsolute(validated.databasePath) || !validated.databasePath.toLowerCase().endsWith('.sqlite'))) {
            throw new ConfigAdminError('INVALID_INPUT', '数据库路径必须是绝对路径且以 .sqlite 结尾（或留空使用默认路径）。')
          }
          // 对本次显式修改的非空字段写回规范化值（如前缀去重、URL 去空白）。
          for (const key of patchKeys) {
            if (!Object.hasOwn(next, key)) continue
            if (key !== SECRET_KEY) {
              const v = validated[key as keyof ResolvedConfig]
              next[key] = Array.isArray(v) ? [...v] : v
            } else {
              next[key] = validated.openaiApiKey
            }
          }

          // 判断实际是否需要 Loader 重挂：比较保存前后的非 volatile 解析值（只改同值时不重挂）。
          const nonVolatileChanged = RELOAD_CONFIG_KEYS.some(k => !deepEqualJson(validated[k], liveBefore[k]))
          applied = nonVolatileChanged ? 'reload' : 'live'
          return next
        })
      } catch (error) {
        const patchSecret = typeof patch[SECRET_KEY] === 'string' ? patch[SECRET_KEY] as string : undefined
        return errorOutcome(error, 'CONFIG_SAVE_FAILED', patchSecret)
      }

      return {
        ok: true,
        applied,
        message: applied === 'live'
          ? '配置已保存并实时生效（无需重挂插件、无需重启 Desktop）。'
          : '配置已保存，宿主已自动重载本插件使其生效（无需重启 Desktop）。',
        ...(backupPath !== undefined ? { backupPath } : {}),
      }
    },

    async listModels(input: ModelOptionsInput) {
      try {
        if (input.mode === 'openai') {
          const cfg = deps.getLiveConfig()
          const draft = buildDraftResolved(cfg, input, { requireOpenAi: false })
          if (draft.openaiBaseUrl === '') return fail('INVALID_INPUT', '请先填写 OpenAI 兼容接口地址（Base URL）。')
          const conn = {
            baseUrl: draft.openaiBaseUrl,
            model: draft.openaiModel || 'unused-for-listing',
            apiKeyEnv: draft.openaiApiKeyEnv,
            apiKey: draft.openaiApiKey,
            extraHeaders: draft.openaiExtraHeadersRecord,
          }
          const res = await listOpenAiCompatibleModels({
            ...conn,
            ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
          })
          return { ok: true, models: res.models, endpoint: res.endpoint }
        }

        // host 模式：只读查询宿主模型目录，不发起任何模型生成请求。
        const llm = deps.getHostLlm?.()
        if (llm === undefined || typeof llm.listProviders !== 'function') {
          return fail('MODEL_UNAVAILABLE', '宿主 llm 服务未挂载，无法列出宿主模型。')
        }
        const providers: Array<{ id: string; name: string }> = []
        const seen = new Set<string>()
        for (const p of llm.listProviders()) {
          if (typeof p.id === 'string' && p.id !== '' && !seen.has(p.id)) {
            seen.add(p.id)
            providers.push({ id: p.id, name: typeof p.name === 'string' && p.name !== '' ? p.name : p.id })
          }
        }
        for (const p of llm.listConfigurableProviders?.() ?? []) {
          if (typeof p.provider === 'string' && p.provider !== '' && !seen.has(p.provider)) {
            seen.add(p.provider)
            providers.push({ id: p.provider, name: typeof p.name === 'string' && p.name !== '' ? p.name : p.provider })
          }
        }
        if (typeof input.provider === 'string' && input.provider.trim() !== '') {
          const pid = input.provider.trim()
          if (!seen.has(pid)) providers.push({ id: pid, name: pid })
          const models = llm.listModels === undefined ? [] : await listModelsBounded(llm, pid)
          return { ok: true, providers, provider: pid, models: models.map(m => ({ id: m.id, name: m.name || m.id })) }
        }
        return { ok: true, providers }
      } catch (error) {
        return errorOutcome(error, 'MODEL_OPTIONS_FAILED')
      }
    },

    async testModel(input: ModelTestInput) {
      const mode = input.mode === 'openai' ? 'openai' : 'host'
      try {
        const cfg = deps.getLiveConfig()
        if (mode === 'openai') {
          const draft = buildDraftResolved(cfg, input, { requireOpenAi: true })
          const source = createOpenAiCompatibleModelSource({
            baseUrl: draft.openaiBaseUrl,
            model: draft.openaiModel,
            apiKeyEnv: draft.openaiApiKeyEnv,
            apiKey: draft.openaiApiKey,
            extraHeaders: draft.openaiExtraHeadersRecord,
            allowLoopbackNoAuth: true,
            ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
          })
          const res = await source.complete({
            system: 'You are a connectivity probe. Reply with the single word OK.',
            user: 'Ping',
            maxTokens: 32,
            timeoutMs: Math.min(Math.max(draft.extractionTimeoutMs, 5000), 30_000),
            ...(draft.reasoningEffort !== '' ? { reasoningEffort: draft.reasoningEffort } : {}),
          })
          return {
            ok: true,
            provider: res.provider,
            model: res.model,
            sample: res.text.trim().slice(0, 120),
            usage: res.usage,
            message: `连接成功：模型 ${res.model} 已正常返回。${res.usage !== null ? `（input ${res.usage.inputTokens} / output ${res.usage.outputTokens} tokens）` : '（未返回 token 用量）'}`,
          }
        }

        const llm = deps.getHostLlm?.()
        const draftProvider = typeof input.provider === 'string' ? input.provider.trim() : cfg.hostProvider
        const draftModel = typeof input.model === 'string' ? input.model.trim() : cfg.hostModel
        const draftEffortRaw = typeof input.reasoningEffort === 'string' ? input.reasoningEffort : cfg.reasoningEffort
        if (draftEffortRaw !== '' && !/^[A-Za-z0-9._-]{1,32}$/u.test(draftEffortRaw)) {
          return fail('INVALID_INPUT', '思考深度格式不正确。')
        }
        const source = createHostModelSource({
          getLlm: () => llm as unknown as HostLlmRuntimeLike | undefined,
          provider: draftProvider,
          model: draftModel,
        })
        const res = await source.complete({
          system: 'You are a connectivity probe. Reply with the single word OK.',
          user: 'Ping',
          maxTokens: 32,
          timeoutMs: Math.min(Math.max(cfg.extractionTimeoutMs, 5000), 30_000),
          ...(draftEffortRaw !== '' ? { reasoningEffort: draftEffortRaw } : {}),
        })
        return {
          ok: true,
          provider: res.provider,
          model: res.model,
          sample: res.text.trim().slice(0, 120),
          usage: res.usage,
          message: `连接成功：宿主模型 ${res.provider}/${res.model} 已正常返回。${res.usage !== null ? `（input ${res.usage.inputTokens} / output ${res.usage.outputTokens} tokens）` : '（未返回 token 用量）'}`,
        }
      } catch (error) {
        const draftSecret = typeof input.apiKey === 'string' ? input.apiKey : undefined
        return errorOutcome(error, 'MODEL_TEST_FAILED', draftSecret)
      }
    },
  }
}

async function listModelsBounded(llm: HostLlmDirectoryLike, provider: string): Promise<Array<{ id: string; name: string }>> {
  if (llm.listModels === undefined) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ConfigAdminError('MODEL_TIMEOUT', '查询宿主模型列表超时。')), 10_000)
    timer.unref?.()
  })
  try {
    const list = await Promise.race([llm.listModels(provider), timeout])
    return list.filter(m => typeof m.id === 'string' && m.id !== '').map(m => ({ id: m.id, name: typeof m.name === 'string' ? m.name : m.id }))
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 把表单草稿字段合并进当前配置并用 `resolveConfig` 校验（测试连接时不落盘、不污染运行配置）。 */
function buildDraftResolved(cfg: ResolvedConfig, input: ModelOptionsInput | ModelTestInput, opts: { requireOpenAi: boolean }): ResolvedConfig {
  const raw = liveConfigToRaw(cfg)
  const stringField = (key: string, v: unknown): void => {
    if (v !== undefined) {
      if (typeof v !== 'string') throw new ConfigAdminError('INVALID_INPUT', `字段 ${key} 必须是字符串。`)
      raw[key] = v
    }
  }
  stringField('openaiBaseUrl', input.baseUrl)
  stringField('openaiModel', 'model' in input ? input.model : undefined)
  stringField('openaiApiKey', input.apiKey)
  stringField('openaiApiKeyEnv', input.apiKeyEnv)
  stringField('reasoningEffort', 'reasoningEffort' in input ? input.reasoningEffort : undefined)
  stringField('openaiExtraHeaders', input.extraHeaders)
  if (opts.requireOpenAi) {
    raw.autoExtract = 'openai'
    if (typeof raw.openaiApiKey !== 'string' || raw.openaiApiKey.trim() === '') {
      // 草稿未重填 Key 时回退到已保存的直填 Key（cfg.openaiApiKey 在服务端内存里）。
      raw.openaiApiKey = cfg.openaiApiKey
    }
  }
  return resolveConfig(raw)
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqualJson(x, b[i]))
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqualJson(a[k], b[k]))
  }
  return a === b
}
