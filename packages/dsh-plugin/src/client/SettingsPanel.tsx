import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { ApiClient, AutomationStatusView, HostModelOptionView, HostProviderOptionView } from './api.js'
import { ChipBox, RowState, SegControl, SwitchControl, Tip } from './dm-controls.js'

/**
 * 「记忆中心 → 插件设置」页（v5 玻璃极简版）。
 *
 * - 覆盖全部 28 个配置键（27 个常规键 + `openaiApiKey` secret 直填密钥）；
 * - 支持「即改即生效」（默认，200ms 防抖自动保存、批次合并、并发输入不覆盖）与「手动保存」两种模式；
 * - `enableAdminHttpApi` 在即时模式下关闭前弹出毛玻璃确认框，避免误关导致管理界面失联；
 * - `.volatile()` 字段实时生效，5 个结构字段由 Loader 自动重挂插件（约 1–3 秒）；
 * - 所有写入带乐观锁 revision，冲突时自动拉取新 revision 重试且不丢失用户草稿。
 */

export const RELOAD_FIELD_KEY_SET: ReadonlySet<string> = new Set(['databasePath', 'enableProjectScope', 'enableAdminHttpApi', 'autoExtract', 'autoRecall'])
const BOOLEAN_FIELD_KEYS: ReadonlySet<string> = new Set(['enableProjectScope', 'enableAdminHttpApi', 'autoRecall', 'autoRecallGlobal'])
const ARRAY_FIELD_KEYS: ReadonlySet<string> = new Set(['capturePrefixes', 'localOnlyWorkspaceIds'])
const FLOAT_FIELD_KEYS: ReadonlySet<string> = new Set(['budgetUsd', 'inputPricePerMillion', 'outputPricePerMillion'])
const NUMBER_FIELD_KEYS: ReadonlySet<string> = new Set([
  'maxBodyChars', 'rateLimitPerMinute', 'budgetUsd', 'inputPricePerMillion', 'outputPricePerMillion',
  'extractionMinChars', 'extractionDebounceMs', 'extractionTimeoutMs', 'extractionMaxOutputTokens',
  'autoRecallMaxItems', 'autoRecallMaxChars', 'autoRecallTimeoutMs',
])

/** 与后端 `src/config.ts` readInt/readAmount 完全一致的上下限。 */
const NUMERIC_LIMITS: Readonly<Record<string, { readonly min: number; readonly max: number; readonly int: boolean; readonly unit: string }>> = {
  maxBodyChars: { min: 1, max: 2000, int: true, unit: '字' },
  rateLimitPerMinute: { min: 1, max: 120, int: true, unit: '次/分' },
  budgetUsd: { min: 0, max: 1000000, int: false, unit: '美元' },
  inputPricePerMillion: { min: 0, max: 100000, int: false, unit: '$/M' },
  outputPricePerMillion: { min: 0, max: 100000, int: false, unit: '$/M' },
  extractionMinChars: { min: 1, max: 500, int: true, unit: '字' },
  extractionDebounceMs: { min: 0, max: 60000, int: true, unit: 'ms' },
  extractionTimeoutMs: { min: 1000, max: 300000, int: true, unit: 'ms' },
  extractionMaxOutputTokens: { min: 64, max: 8000, int: true, unit: 'tok' },
  autoRecallMaxItems: { min: 1, max: 20, int: true, unit: '条' },
  autoRecallMaxChars: { min: 100, max: 8000, int: true, unit: '字' },
  autoRecallTimeoutMs: { min: 20, max: 5000, int: true, unit: 'ms' },
}

export const EDITABLE_FIELD_KEYS: readonly string[] = [
  'databasePath', 'enableProjectScope', 'enableAdminHttpApi', 'autoExtract', 'autoRecall',
  'capturePrefixes', 'maxBodyChars', 'localOnlyWorkspaceIds',
  'hostProvider', 'hostModel', 'reasoningEffort',
  'openaiBaseUrl', 'openaiModel', 'openaiApiKeyEnv', 'openaiExtraHeaders',
  'rateLimitPerMinute', 'budgetUsd', 'inputPricePerMillion', 'outputPricePerMillion',
  'extractionMinChars', 'extractionDebounceMs', 'extractionTimeoutMs', 'extractionMaxOutputTokens',
  'autoRecallMaxItems', 'autoRecallMaxChars', 'autoRecallTimeoutMs', 'autoRecallGlobal',
]

export const FIELD_LABELS: Readonly<Record<string, string>> = {
  databasePath: '数据库路径',
  enableProjectScope: '启用项目范围',
  enableAdminHttpApi: '管理 HTTP 接口',
  autoExtract: '自动抽取模式',
  autoRecall: '自动召回',
  capturePrefixes: '采集前缀',
  maxBodyChars: '前缀正文上限',
  localOnlyWorkspaceIds: '本地隔离工作区',
  hostProvider: '宿主 Provider',
  hostModel: '宿主 Model',
  reasoningEffort: '思考深度',
  openaiBaseUrl: 'OpenAI Base URL',
  openaiModel: 'OpenAI 模型',
  openaiApiKeyEnv: 'API Key 环境变量名',
  openaiExtraHeaders: '附加请求头',
  rateLimitPerMinute: '每分钟限流',
  budgetUsd: '预算上限 (USD)',
  inputPricePerMillion: '输入单价 (每百万 token)',
  outputPricePerMillion: '输出单价 (每百万 token)',
  extractionMinChars: '最少消息字符数',
  extractionDebounceMs: '防抖毫秒',
  extractionTimeoutMs: '抽取超时毫秒',
  extractionMaxOutputTokens: '抽取最大输出 token',
  autoRecallMaxItems: '召回最大条数',
  autoRecallMaxChars: '召回字符预算',
  autoRecallTimeoutMs: '召回超时毫秒',
  autoRecallGlobal: '召回包含全局范围',
}

export type ConfigDraft = Record<string, string | boolean>

export function parseLines(text: string): string[] {
  const seen = new Set<string>()
  for (const raw of text.split(/\r?\n/u)) {
    const s = raw.trim()
    if (s !== '') seen.add(s)
  }
  return [...seen]
}

function arrEquals(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export function draftFromValues(values: Record<string, unknown>): ConfigDraft {
  const draft: ConfigDraft = {}
  for (const key of EDITABLE_FIELD_KEYS) {
    const v = values[key]
    if (BOOLEAN_FIELD_KEYS.has(key)) draft[key] = v === true
    else if (ARRAY_FIELD_KEYS.has(key)) draft[key] = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').join('\n') : ''
    else if (typeof v === 'string') draft[key] = v
    else if (typeof v === 'number') draft[key] = String(v)
    else draft[key] = ''
  }
  return draft
}

function validateFieldValue(key: string, raw: unknown): string {
  const lim = NUMERIC_LIMITS[key]
  if (lim === undefined) return ''
  const text = String(raw ?? '').trim()
  const n = Number(text)
  if (text === '' || !Number.isFinite(n) || (lim.int && !Number.isInteger(n)) || n < lim.min || n > lim.max) {
    return `需为 ${lim.min}–${lim.max} 的${lim.int ? '整数' : '数字'}`
  }
  return ''
}

function buildPatchInternal(
  baseline: Record<string, unknown>,
  draft: ConfigDraft,
  secretInput: string,
  clearSecret: boolean,
  strict: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const key of EDITABLE_FIELD_KEYS) {
    const raw = draft[key]
    let canonical: unknown
    if (BOOLEAN_FIELD_KEYS.has(key)) {
      canonical = raw === true
    } else if (ARRAY_FIELD_KEYS.has(key)) {
      canonical = parseLines(String(raw ?? ''))
    } else if (NUMBER_FIELD_KEYS.has(key)) {
      const text = String(raw ?? '').trim()
      const n = Number(text)
      const validNum = text !== '' && Number.isFinite(n) && (FLOAT_FIELD_KEYS.has(key) || Number.isInteger(n))
      if (!validNum) {
        if (strict) throw new Error(`「${FIELD_LABELS[key] ?? key}」数值无效：${text === '' ? '不能为空' : text}${FLOAT_FIELD_KEYS.has(key) ? '' : '（需为整数）'}`)
        canonical = `__invalid__:${text}`
      } else {
        canonical = n
      }
    } else {
      canonical = String(raw ?? '').trim()
    }
    const baseVal = baseline[key]
    const same = Array.isArray(canonical) && Array.isArray(baseVal)
      ? arrEquals(canonical, baseVal.filter((x): x is string => typeof x === 'string'))
      : canonical === baseVal
    if (!same) patch[key] = canonical
  }
  const keyTrimmed = secretInput.trim()
  if (keyTrimmed !== '') patch.openaiApiKey = keyTrimmed
  else if (clearSecret) patch.openaiApiKey = null
  return patch
}

export function buildConfigPatch(baseline: Record<string, unknown>, draft: ConfigDraft, secretInput: string, clearSecret: boolean): Record<string, unknown> {
  return buildPatchInternal(baseline, draft, secretInput, clearSecret, true)
}

export function countDirtyFields(baseline: Record<string, unknown>, draft: ConfigDraft, secretInput: string, clearSecret: boolean): number {
  return Object.keys(buildPatchInternal(baseline, draft, secretInput, clearSecret, false)).length
}

function deepHasReloadChange(patch: Record<string, unknown>): boolean {
  return Object.keys(patch).some(k => RELOAD_FIELD_KEY_SET.has(k))
}

/** 只针对本批变更键构造补丁（其余正在输入的字段即使半截非法也不阻塞本批保存）。 */
function buildPatchForKeys(
  baseline: Record<string, unknown>,
  draft: ConfigDraft,
  keys: readonly string[],
  secretInput: string,
  clearSecret: boolean,
  includeSecret: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const key of keys) {
    if (!EDITABLE_FIELD_KEYS.includes(key)) continue
    const raw = draft[key]
    let canonical: unknown
    if (BOOLEAN_FIELD_KEYS.has(key)) canonical = raw === true
    else if (ARRAY_FIELD_KEYS.has(key)) canonical = parseLines(String(raw ?? ''))
    else if (NUMBER_FIELD_KEYS.has(key)) {
      const err = validateFieldValue(key, raw)
      if (err !== '') throw new Error(`${FIELD_LABELS[key]}：${err}`)
      canonical = Number(String(raw).trim())
    } else canonical = String(raw ?? '').trim()
    const baseVal = baseline[key]
    const same = Array.isArray(canonical) && Array.isArray(baseVal)
      ? arrEquals(canonical, baseVal.filter((x): x is string => typeof x === 'string'))
      : canonical === baseVal
    if (!same) patch[key] = canonical
  }
  if (includeSecret) {
    const trimmed = secretInput.trim()
    if (trimmed !== '') patch.openaiApiKey = trimmed
    else if (clearSecret) patch.openaiApiKey = null
  }
  return patch
}

function fieldString(draft: ConfigDraft, key: string): string {
  return String(draft[key] ?? '')
}

function fieldBool(draft: ConfigDraft, key: string): boolean {
  return draft[key] === true
}

export type SettingsBanner = { readonly kind: 'success' | 'error' | 'info'; readonly text: string }
export type SettingsActionKind = 'load' | 'save' | 'host-providers' | 'host-models' | 'openai-models' | 'model-test' | 'refresh-status' | null
export type SaveMode = 'instant' | 'manual'
export interface InstantPillState {
  readonly phase: 'saving' | 'ok' | 'err' | 'info'
  readonly text: string
}

export interface SettingsFormViewProps {
  readonly loading: boolean
  readonly writable: boolean
  readonly configFilePath: string
  readonly hasBaseline: boolean
  readonly draft: ConfigDraft
  readonly onFieldChange: (key: string, value: string | boolean) => void
  readonly secretInput: string
  readonly onSecretInputChange: (v: string) => void
  readonly clearSecret: boolean
  readonly onToggleClearSecret: (v: boolean) => void
  readonly openaiApiKeyConfigured: boolean
  readonly openaiApiKeyEnvSet: boolean
  readonly dirtyCount: number
  readonly hasReloadChanges: boolean
  readonly busyAction: SettingsActionKind
  readonly banner: SettingsBanner | null
  readonly automation: AutomationStatusView | null
  readonly hostProviders: readonly HostProviderOptionView[]
  readonly hostModels: readonly HostModelOptionView[]
  readonly openaiModels: readonly string[]
  readonly onSave: () => void
  readonly onReload: () => void
  readonly onResetDraft: () => void
  readonly onRefreshStatus: () => void
  readonly onLoadHostProviders: () => void
  readonly onLoadHostModels: () => void
  readonly onLoadOpenAiModels: () => void
  readonly onTestModel: (mode: 'host' | 'openai') => void
  // 以下为 v5 可选扩展 props：旧单测不传时仍能完整渲染并兼容原断言。
  readonly saveMode?: SaveMode
  readonly onSaveModeChange?: (mode: SaveMode) => void
  readonly fieldErrors?: Readonly<Record<string, string>>
  readonly savedKeys?: readonly string[]
  readonly dirtyKeys?: readonly string[]
  readonly instantPill?: InstantPillState | null
  readonly externalSearch?: string
  readonly httpConfirmOpen?: boolean
  readonly onHttpConfirm?: (confirm: boolean) => void
  readonly onSecretSaveNow?: () => void
  readonly onClearSecretNow?: () => void
}

const NAV_ITEMS = [
  ['core', '核心开关'], ['general', '常规'], ['model', '模型接口'], ['capture', '采集隔离'], ['limits', '限流预算'], ['advanced', '高级参数'],
] as const

function scrollToSectionId(id: string): void {
  if (typeof document === 'undefined') return
  const el = document.getElementById(id)
  if (el !== null) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** Pure view for the settings tab (renderable to static markup in tests). */
export function SettingsFormView(p: SettingsFormViewProps): ReactElement {
  const d = p.draft
  const busy = p.busyAction !== null
  const saveMode: SaveMode = p.saveMode ?? 'instant'
  const [accOpen, setAccOpen] = useState(false)
  const [activeNav, setActiveNav] = useState<string>('core')
  const [keyEditing, setKeyEditing] = useState(false)
  const [showSecret, setShowSecret] = useState(false)

  const fieldErrors = p.fieldErrors ?? {}
  const dirtyKeys = p.dirtyKeys ?? []
  const savedKeys = p.savedKeys ?? []
  const isRowDirty = (k: string): boolean => dirtyKeys.includes(k)
  const rowFlash = (k: string): boolean => savedKeys.includes(k) && !isRowDirty(k)

  // 搜索过滤：纯显隐 class（不重建节点、不丢 input 焦点），命中分区自动展开手风琴
  const q = (p.externalSearch ?? '').trim().toLowerCase()
  const terms = q.split(/\s+/).filter(Boolean)
  const matchText = (...texts: readonly string[]): boolean => {
    if (terms.length === 0) return true
    const hay = texts.join(' ').toLowerCase()
    return terms.every(w => hay.includes(w))
  }

  const isOpenAcc = accOpen || q !== ''

  const rowShell = (
    key: string,
    label: string,
    tipText: string,
    control: ReactElement,
    searchKw = '',
  ): ReactElement => {
    const visible = matchText(label, key, searchKw, tipText)
    return (
      <div
        key={key}
        className={`set-row${visible ? '' : ' hidden-by-search'}${isRowDirty(key) ? ' unsaved' : ''}`}
        data-row={key}
        data-search={`${label} ${key} ${searchKw}`}
      >
        <div className="row-info">
          <div className="row-label">{label} <Tip text={tipText} /> {RELOAD_FIELD_KEY_SET.has(key) ? <span className="status-chip gray" style={{ fontSize: '10px', padding: '1px 6px' }}>重载</span> : null}</div>
          <div className={`row-err${fieldErrors[key] ? ' show' : ''}`}>{fieldErrors[key] ?? ''}</div>
        </div>
        <div className="row-control">
          <RowState dirty={isRowDirty(key)} savedFlash={rowFlash(key)} />
          {control}
        </div>
      </div>
    )
  }

  const numControl = (key: string): ReactElement => {
    const lim = NUMERIC_LIMITS[key]!
    return (
      <div className="input-row" style={{ flex: 'none', width: 'auto' }}>
        <input
          id={`ds-field-${key}`}
          type="number"
          step={lim.int ? '1' : '0.01'}
          min={lim.min}
          max={lim.max}
          className={`inp inp-num mono${fieldErrors[key] ? ' err' : ''}`}
          value={fieldString(d, key)}
          data-settings-field={key}
          onChange={(e) => p.onFieldChange(key, e.currentTarget.value)}
        />
        <span style={{ fontSize: '12px', color: 'var(--label-3)', whiteSpace: 'nowrap' }}>{lim.unit}</span>
      </div>
    )
  }

  const switchControl = (key: string, label: string, large = false): ReactElement => (
    <SwitchControl checked={fieldBool(d, key)} onChange={(v) => p.onFieldChange(key, v)} fieldKey={key} label={label} large={large} />
  )

  const effortOpts: readonly (readonly [string, string])[] = [
    ['', '默认'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'],
  ]
  const curEffort = fieldString(d, 'reasoningEffort')

  const coreRecallVisible = matchText('自动召回', 'autoRecall', '发消息时自动附上相关记忆')
  const coreExtractVisible = matchText('自动抽取模式', 'autoExtract', '后台模型提炼记忆 关闭 host openai')
  const coreSectionVisible = coreRecallVisible || coreExtractVisible

  const generalRows: ReadonlyArray<readonly [string, string]> = [
    ['enableProjectScope', '启用项目范围'], ['enableAdminHttpApi', '管理 HTTP 接口'], ['databasePath', '数据库路径'],
  ]
  const generalVisibleCount = generalRows.filter(([k, l]) => matchText(l, k)).length

  const captureKeys: ReadonlyArray<readonly [string, string, string]> = [
    ['capturePrefixes', '采集前缀', '前缀 记住 记一下'],
    ['maxBodyChars', '前缀正文上限', '字数'],
    ['localOnlyWorkspaceIds', '本地隔离工作区', '隔离 隐私 localOnly'],
    ['autoRecallGlobal', '召回包含全局范围', '全局 global'],
  ]
  const captureVisibleCount = captureKeys.filter(([k, l, kw]) => matchText(l, k, kw)).length
  const limitKeys: ReadonlyArray<readonly [string, string, string]> = [
    ['rateLimitPerMinute', '每分钟限流', '限流 rate'],
    ['budgetUsd', '预算上限 (USD)', '预算 美元 budget'],
    ['inputPricePerMillion', '输入单价', '单价 token'],
    ['outputPricePerMillion', '输出单价', '单价 token'],
  ]
  const limitVisibleCount = limitKeys.filter(([k, l, kw]) => matchText(l, k, kw)).length

  const advKeys = ['openaiExtraHeaders', 'extractionMinChars', 'extractionDebounceMs', 'extractionTimeoutMs', 'extractionMaxOutputTokens', 'autoRecallMaxItems', 'autoRecallMaxChars', 'autoRecallTimeoutMs']
  const advVisibleCount = advKeys.filter(k => matchText(FIELD_LABELS[k] ?? k, k)).length

  const modelSecMatch = matchText('模型接口与思考深度 host provider model OpenAI Base URL API Key 思考深度', '')
  const modelAnyItemVisible = modelSecMatch || matchText('思考深度', 'reasoningEffort') || matchText('Provider 模型', 'hostProvider', 'hostModel') || matchText('Base URL 模型 API Key 密钥 环境变量', 'openaiBaseUrl', 'openaiModel', 'openaiApiKey')

  const navCounts: Record<string, number> = {
    core: (coreRecallVisible ? 1 : 0) + (coreExtractVisible ? 1 : 0),
    general: generalVisibleCount,
    model: q === '' ? 1 : (modelSecMatch || modelAnyItemVisible ? 1 : 0),
    capture: captureVisibleCount,
    limits: limitVisibleCount,
    advanced: advVisibleCount,
  }
  const anyVisible = Object.values(navCounts).some(n => n > 0)

  return (
    <div className="page-wrap" data-settings-root="true" style={{ position: 'relative' }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">插件设置 <span className="status-chip green" style={{ fontWeight: 550 }}>{p.writable ? '已连接' : '只读'}</span></h1>
          <p className="page-sub">{saveMode === 'instant' ? '改动自动保存并生效' : '手动保存模式 · 改动需统一提交'}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <SegControl<SaveMode>
            groupKey="saveMode"
            options={[['instant', '即改即生效'], ['manual', '手动保存']]}
            value={saveMode}
            onChange={(m) => p.onSaveModeChange?.(m)}
          />
          <button type="button" className="btn btn-ghost btn-sm" title="重新读取配置文件最新值" onClick={p.onReload} disabled={busy} data-settings-action="reload">↻</button>
        </div>
      </div>

      {!p.writable && p.hasBaseline && (
        <div className="glass" style={{ borderRadius: '12px', padding: '9px 14px', marginBottom: '14px', fontSize: '12px', color: 'var(--amber)' }}>
          当前环境未挂载官方 configEditor，仅可查看不可保存。
        </div>
      )}

      {p.hasReloadChanges && p.dirtyCount > 0 && (
        <div className="glass" style={{ borderRadius: '12px', padding: '9px 14px', marginBottom: '14px', fontSize: '12px', borderColor: 'color-mix(in srgb, var(--amber) 35%, transparent)', color: 'var(--amber)' }} role="note" data-settings-reload-note="true">
          含自动重载项：保存后宿主会自动重挂本插件（约 1–3 秒），无需重启 Desktop。
        </div>
      )}
      {p.banner !== null && (
        <div
          className="glass"
          style={{
            borderRadius: '12px', padding: '9px 14px', marginBottom: '14px', fontSize: '12px',
            borderColor: p.banner.kind === 'error' ? 'color-mix(in srgb, var(--red) 40%, transparent)' : undefined,
            color: p.banner.kind === 'error' ? 'var(--red)' : p.banner.kind === 'success' ? 'var(--green)' : 'var(--label-1)',
          }}
          role={p.banner.kind === 'error' ? 'alert' : 'status'}
          data-settings-banner={p.banner.kind}
        >
          {p.banner.text}
        </div>
      )}
      {p.loading && <div className="glass" style={{ borderRadius: '12px', padding: '9px 14px', marginBottom: '14px', fontSize: '12px' }} role="status">正在读取插件配置…</div>}

      <div className="settings-layout">
        <nav className="anchor-nav glass" aria-label="设置分区导航">
          {NAV_ITEMS.map(([id, label]) => {
            const c = navCounts[id] ?? 0
            return (
              <button
                key={id}
                type="button"
                className={`anchor-item${activeNav === id ? ' active' : ''}`}
                onClick={() => {
                  setActiveNav(id)
                  if (id === 'advanced') setAccOpen(true)
                  scrollToSectionId(`sec-${id}`)
                }}
              >
                <span>{label}</span>
                {q !== '' && c > 0 ? <span className="cnt">{c}</span> : null}
              </button>
            )
          })}
        </nav>

        <div className="sections-col">
          {/* 核心双卡 */}
          <div className={`sec-anchor${coreSectionVisible ? '' : ' hidden-by-search'}`} id="sec-core" data-sec="core">
            <div className="core-grid">
              <div className={`core-card glass${fieldBool(d, 'autoRecall') ? ' enabled-glow' : ''}${coreRecallVisible ? '' : ' hidden-by-search'}`}>
                <div className="core-top">
                  <div className="core-title"><span className="core-icon recall">↻</span>自动召回</div>
                  {switchControl('autoRecall', '自动召回', true)}
                </div>
                <p className="core-desc">发消息时自动附上相关记忆 <span className="status-chip gray" style={{ fontSize: '10px', padding: '1px 6px' }}>自动重载</span></p>
                <div className="core-foot">
                  <span className={`status-chip ${fieldBool(d, 'autoRecall') ? 'green' : 'gray'}`}><span className="dot" />{fieldBool(d, 'autoRecall') ? '已开启' : '已关闭'}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => {
                      setAccOpen(true)
                      setTimeout(() => scrollToSectionId('sec-advanced'), 60)
                    }}
                  >条数与字符预算 →</button>
                </div>
              </div>

              <div className={`core-card glass${fieldString(d, 'autoExtract') !== 'off' ? ' enabled-glow' : ''}${coreExtractVisible ? '' : ' hidden-by-search'}`}>
                <div className="core-top">
                  <div className="core-title"><span className="core-icon">✦</span>自动抽取 <Tip text="关闭时仅响应手动保存与前缀规则；开启后会在后台调用所选模型提炼记忆。切换模式会自动重载插件。" /></div>
                  <span className={`status-chip ${fieldString(d, 'autoExtract') === 'off' ? 'gray' : 'amber'}`}>{fieldString(d, 'autoExtract') === 'off' ? '已关闭' : '已开启'}</span>
                </div>
                <div data-settings-field="autoExtract">
                  <SegControl
                    groupKey="extractMode"
                    options={[['off', '关闭'], ['host', '宿主模型'], ['openai', 'OpenAI 接口']]}
                    value={['off', 'host', 'openai'].includes(fieldString(d, 'autoExtract')) ? fieldString(d, 'autoExtract') : 'off'}
                    onChange={(v) => p.onFieldChange('autoExtract', v)}
                  />
                </div>
                <p className="core-desc">{fieldString(d, 'autoExtract') === 'off' ? '仅手动保存与前缀采集' : fieldString(d, 'autoExtract') === 'host' ? '后台用宿主模型提炼记忆' : '后台用下方 OpenAI 接口提炼记忆'}</p>
              </div>
            </div>
          </div>

          {/* 常规 */}
          <section className={`sec-anchor${generalVisibleCount > 0 ? '' : ' hidden-by-search'}`} id="sec-general" data-sec="general">
            <div className="group-card glass">
              <div className="group-head"><div className="group-title">常规</div></div>
              {rowShell('enableProjectScope', '启用项目范围', '允许 project scope 在绑定项目目录内共享记忆。保存后插件自动重载（约 1 秒）。', switchControl('enableProjectScope', '启用项目范围'))}
              {rowShell('enableAdminHttpApi', '管理 HTTP 接口', '记忆中心网页通过此本地接口读写数据；关闭后需手动修改 cordis.patch.yml 恢复。', switchControl('enableAdminHttpApi', '管理 HTTP 接口'), 'http api 网页')}
              {rowShell('databasePath', '数据库路径', '留空使用系统默认路径；自定义需为绝对路径且以 .sqlite 结尾。保存后自动重载插件。',
                <input id="ds-field-databasePath" type="text" className={`inp mono${fieldErrors['databasePath'] ? ' err' : ''}`} value={fieldString(d, 'databasePath')} placeholder="默认 · memory.sqlite" data-settings-field="databasePath" onChange={(e) => p.onFieldChange('databasePath', e.currentTarget.value)} />,
                'sqlite 路径')}
            </div>
          </section>

          {/* 模型接口与思考深度 */}
          <section className={`sec-anchor${modelAnyItemVisible || modelSecMatch ? '' : ' hidden-by-search'}`} id="sec-model" data-sec="model">
            <div className="group-card glass">
              <div className="group-head"><div className="group-title">模型接口与思考深度</div></div>
              <div className={`set-row${matchText('思考深度', 'reasoningEffort') || modelSecMatch ? '' : ' hidden-by-search'}${isRowDirty('reasoningEffort') ? ' unsaved' : ''}`} data-row="reasoningEffort" data-search="思考深度 reasoningEffort 推理强度">
                <div className="row-info">
                  <div className="row-label">思考深度 <Tip text="作用于后台抽取与手动测试连接；默认即不发送 reasoning_effort 参数。也可在右侧输入框填自定义值（如 minimal / max）。" /></div>
                </div>
                <div className="row-control" style={{ flexWrap: 'wrap' }}>
                  <SegControl groupKey="reasoningEffort" compact options={effortOpts} value={curEffort} onChange={(v) => p.onFieldChange('reasoningEffort', v)} />
                  <input
                    id="ds-field-reasoningEffort"
                    type="text"
                    className="inp mono"
                    list="ds-reasoning-effort-presets"
                    style={{ width: '96px', height: '30px', fontSize: '11.5px', textAlign: 'center', padding: '0 6px' }}
                    data-settings-field="reasoningEffort"
                    value={['', 'low', 'medium', 'high', 'xhigh'].includes(curEffort) ? '' : curEffort}
                    placeholder="自定义"
                    title="自定义思考深度（如 minimal / max）；选择左侧预设档位时此框留空"
                    onChange={(e) => p.onFieldChange('reasoningEffort', e.currentTarget.value)}
                  />
                  <datalist id="ds-reasoning-effort-presets">
                    <option value="none">none</option><option value="minimal">minimal</option><option value="low">low</option>
                    <option value="medium">medium</option><option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option>
                  </datalist>
                </div>
              </div>
              <div className="subgrid">
                <div className="subcard">
                  <div className="subcard-head"><div className="subcard-title">宿主模型接口 <Tip text="复用 DSH 已登录的模型渠道；留空自动跟随当前会话模型。" /></div><span className="status-chip gray">host</span></div>
                  <div className="subcard-body">
                    <div className="mini-field">
                      <label htmlFor="ds-field-hostProvider">Provider</label>
                      <input id="ds-field-hostProvider" className="inp mono" list="ds-host-provider-list" value={fieldString(d, 'hostProvider')} placeholder="跟随当前会话" data-settings-field="hostProvider" onChange={(e) => p.onFieldChange('hostProvider', e.currentTarget.value)} />
                      <datalist id="ds-host-provider-list">{p.hostProviders.map(pv => <option key={pv.id} value={pv.id}>{pv.name}</option>)}</datalist>
                    </div>
                    <div className="mini-field">
                      <label htmlFor="ds-field-hostModel">模型</label>
                      <input id="ds-field-hostModel" className="inp mono" list="ds-host-model-list" value={fieldString(d, 'hostModel')} placeholder="自动选择" data-settings-field="hostModel" onChange={(e) => p.onFieldChange('hostModel', e.currentTarget.value)} />
                      <datalist id="ds-host-model-list">{p.hostModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>
                    </div>
                    <div className="probe-bar">
                      <span style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={p.onLoadHostProviders} disabled={busy} data-settings-action="host-providers">{p.busyAction === 'host-providers' ? '加载中…' : '加载目录'}</button>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={p.onLoadHostModels} disabled={busy} data-settings-action="host-models">{p.busyAction === 'host-models' ? '查询中…' : '查询模型'}</button>
                      </span>
                      <button type="button" className="btn btn-sm" onClick={() => p.onTestModel('host')} disabled={busy || p.busyAction === 'model-test'} data-settings-action="model-test-host">
                        {p.busyAction === 'model-test' ? '测试中…' : '测试连接'}
                      </button>
                    </div>
                    {p.hostModels.length > 0 && <div style={{ fontSize: '11px', color: 'var(--label-3)' }}>可用候选 {p.hostModels.length} 个（模型输入框可直接下拉选择）</div>}
                  </div>
                </div>

                <div className="subcard">
                  <div className="subcard-head"><div className="subcard-title">OpenAI 兼容接口 <Tip text="兼容 /chat/completions 的服务均可接入；远端需 https，本机回环支持 http。" /></div><span className="status-chip gray">openai</span></div>
                  <div className="subcard-body">
                    <div className="mini-field">
                      <label htmlFor="ds-field-openaiBaseUrl">Base URL</label>
                      <input id="ds-field-openaiBaseUrl" className="inp mono" value={fieldString(d, 'openaiBaseUrl')} placeholder="https://api.deepseek.com/v1" data-settings-field="openaiBaseUrl" onChange={(e) => p.onFieldChange('openaiBaseUrl', e.currentTarget.value)} />
                    </div>
                    <div className="mini-field">
                      <label htmlFor="ds-field-openaiModel">模型</label>
                      <div className="input-row">
                        <input id="ds-field-openaiModel" className="inp mono" list="ds-openai-model-list" value={fieldString(d, 'openaiModel')} placeholder="deepseek-flash" data-settings-field="openaiModel" onChange={(e) => p.onFieldChange('openaiModel', e.currentTarget.value)} />
                        <datalist id="ds-openai-model-list">{p.openaiModels.map(id => <option key={id} value={id} />)}</datalist>
                        <button type="button" className="btn btn-sm" style={{ height: '33px' }} onClick={p.onLoadOpenAiModels} disabled={busy} data-settings-action="openai-models">{p.busyAction === 'openai-models' ? '拉取中' : '拉取'}</button>
                      </div>
                    </div>
                    <div className="mini-field" data-settings-field="openaiApiKey" data-settings-field-wrap="openaiApiKey">
                      <label>API Key <span className="opt">{p.openaiApiKeyEnvSet ? `环境变量 ${fieldString(d, 'openaiApiKeyEnv')} 已就绪` : '优先于环境变量'}</span></label>
                      {p.openaiApiKeyConfigured && !keyEditing ? (
                        <div className="secret-saved-bar">
                          <span style={{ display: 'flex', alignItems: 'center', gap: '7px', color: 'var(--green)', fontWeight: 550 }}><span className="dot" />已保存直填 Key</span>
                          <span style={{ display: 'flex', gap: '4px' }}>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setKeyEditing(true) }}>替换<span className="dm-sr-only">已配置（输入新 Key 覆盖）</span></button>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { if (p.onClearSecretNow) p.onClearSecretNow(); else { p.onToggleClearSecret(true); p.onSave() } }}>清除</button>
                          </span>
                        </div>
                      ) : (
                        <div className="input-row">
                          <div className="secret-wrap">
                            <input
                              id="ds-openai-api-key-input"
                              type={showSecret ? 'text' : 'password'}
                              className="inp mono"
                              autoComplete="new-password"
                              placeholder={p.openaiApiKeyConfigured ? '已配置（输入新 Key 覆盖）' : 'sk-…（留空读环境变量）'}
                              value={p.secretInput}
                              data-settings-field="openaiApiKey"
                              onChange={(e) => { p.onToggleClearSecret(false); p.onSecretInputChange(e.currentTarget.value) }}
                            />
                            <button type="button" className="eye-btn" title="显示/隐藏" onClick={() => setShowSecret(s => !s)}>{showSecret ? '◡' : '◉'}</button>
                          </div>
                          {p.secretInput.trim() !== '' && (
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => { if (p.onSecretSaveNow) p.onSecretSaveNow(); else p.onSave() }}>保存</button>
                          )}
                          {keyEditing && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setKeyEditing(false); p.onSecretInputChange('') }}>取消</button>}
                        </div>
                      )}
                    </div>
                    <div className="mini-field">
                      <label htmlFor="ds-field-openaiApiKeyEnv">Key 环境变量名</label>
                      <input id="ds-field-openaiApiKeyEnv" className="inp mono" style={{ height: '30px', fontSize: '11.5px' }} value={fieldString(d, 'openaiApiKeyEnv')} data-settings-field="openaiApiKeyEnv" onChange={(e) => p.onFieldChange('openaiApiKeyEnv', e.currentTarget.value)} />
                    </div>
                    <div className="probe-bar">
                      <span style={{ fontSize: '11px', color: 'var(--label-3)' }}>{p.openaiApiKeyEnvSet ? `已检测到环境变量 ${fieldString(d, 'openaiApiKeyEnv')}` : '未检测到环境变量值'}</span>
                      <button type="button" className="btn btn-sm" onClick={() => p.onTestModel('openai')} disabled={busy || p.busyAction === 'model-test'} data-settings-action="model-test-openai">
                        {p.busyAction === 'model-test' ? '测试中…' : '测试连接'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 采集与隔离 */}
          <section className={`sec-anchor${captureVisibleCount > 0 ? '' : ' hidden-by-search'}`} id="sec-capture" data-sec="capture">
            <div className="group-card glass">
              <div className="group-head"><div className="group-title">采集与隔离</div></div>
              {rowShell('capturePrefixes', '采集前缀', '以这些前缀开头的消息会直接写入当前工作区，0 模型调用。回车添加、点 × 移除。',
                <div data-settings-field="capturePrefixes"><ChipBox fieldKey="capturePrefixes" value={fieldString(d, 'capturePrefixes')} onChange={(v) => p.onFieldChange('capturePrefixes', v)} /></div>, '前缀 记住 记一下')}
              {rowShell('maxBodyChars', '前缀正文上限', '超过该字数的规则前缀消息不写入（1–2000 字）。', numControl('maxBodyChars'), '字数')}
              {rowShell('localOnlyWorkspaceIds', '本地隔离工作区', '名单内工作区的内容不会发送给任何外部模型。回车添加、点 × 移除。',
                <div data-settings-field="localOnlyWorkspaceIds"><ChipBox fieldKey="localOnlyWorkspaceIds" value={fieldString(d, 'localOnlyWorkspaceIds')} neutral onChange={(v) => p.onFieldChange('localOnlyWorkspaceIds', v)} /></div>, '隔离 隐私 localOnly')}
              {rowShell('autoRecallGlobal', '召回包含全局范围', '开启后自动召回会同时检索跨项目的全局记忆；默认只检索当前工作区。', switchControl('autoRecallGlobal', '召回包含全局范围'), '全局 global')}
            </div>
          </section>

          {/* 限流与预算 */}
          <section className={`sec-anchor${limitVisibleCount > 0 ? '' : ' hidden-by-search'}`} id="sec-limits" data-sec="limits">
            <div className="group-card glass">
              <div className="group-head"><div className="group-title">限流与预算</div></div>
              {rowShell('rateLimitPerMinute', '每分钟限流', '每分钟允许的最大后台模型调用次数（1–120）。', numControl('rateLimitPerMinute'), '限流 rate')}
              {rowShell('budgetUsd', '预算上限 (USD)', '设为 0 不限制预算；非 0 时若单价为 0 会在首次无法计价后保护性暂停（cost-unknown）。', numControl('budgetUsd'), '预算 美元 budget')}
              {rowShell('inputPricePerMillion', '输入单价', '每百万输入 token 的美元价格，用于费用估算（0 = 未填单价）。', numControl('inputPricePerMillion'), '单价 token')}
              {rowShell('outputPricePerMillion', '输出单价', '每百万输出 token 的美元价格（0 = 未填单价）。', numControl('outputPricePerMillion'), '单价 token')}
            </div>
          </section>

          {/* 高级参数手风琴 */}
          <section className={`sec-anchor${advVisibleCount > 0 || q === '' ? '' : ' hidden-by-search'}`} id="sec-advanced" data-sec="advanced">
            <div className="group-card glass">
              <button type="button" className="acc-head" onClick={() => setAccOpen(o => !o)} aria-expanded={isOpenAcc}>
                <span>高级参数</span>
                <svg className={`chev${isOpenAcc ? ' open' : ''}`} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              <div className={`acc-collapse${isOpenAcc ? ' open' : ''}`}>
                <div className="acc-inner">
                  <div className="acc-pad">
                    <div className={`set-row${matchText('附加请求头', 'openaiExtraHeaders') ? '' : ' hidden-by-search'}`} style={{ paddingLeft: 0, paddingRight: 0, borderTop: 'none' }} data-row="openaiExtraHeaders">
                      <div className="row-info">
                        <div className="row-label">附加请求头 <Tip text="OpenAI 兼容接口的自定义 HTTP 请求头，每行一条「Header: Value」。不能覆盖 Authorization 等受保护头。" /></div>
                        <div className={`row-err${fieldErrors['openaiExtraHeaders'] ? ' show' : ''}`}>{fieldErrors['openaiExtraHeaders'] ?? ''}</div>
                      </div>
                      <div className="row-control">
                        <RowState dirty={isRowDirty('openaiExtraHeaders')} savedFlash={rowFlash('openaiExtraHeaders')} />
                        <textarea className="inp mono" rows={2} data-settings-field="openaiExtraHeaders" placeholder={'Header-Name: value'} style={{ width: '260px' }} value={fieldString(d, 'openaiExtraHeaders')} onChange={(e) => p.onFieldChange('openaiExtraHeaders', e.currentTarget.value)} />
                      </div>
                    </div>
                    <div className="num-grid" style={{ marginTop: '10px' }}>
                      {([
                        ['extractionMinChars', '最少消息字符数'], ['extractionDebounceMs', '防抖毫秒'],
                        ['extractionTimeoutMs', '抽取超时毫秒'], ['extractionMaxOutputTokens', '抽取最大输出 token'],
                        ['autoRecallMaxItems', '召回最大条数'], ['autoRecallMaxChars', '召回字符预算'], ['autoRecallTimeoutMs', '召回超时毫秒'],
                      ] as const).map(([k, label]) => (
                        <div className={`num-cell${matchText(label, k) || q === '' ? '' : ' hidden-by-search'}`} key={k} data-row={k} data-search={`${label} ${k} 高级 细项`}>
                          <label htmlFor={`ds-field-${k}`}>{label} <RowState dirty={isRowDirty(k)} savedFlash={rowFlash(k)} /></label>
                          <input id={`ds-field-${k}`} className={`inp mono${fieldErrors[k] ? ' err' : ''}`} type="number" value={fieldString(d, k)} data-settings-field={k} onChange={(e) => p.onFieldChange(k, e.currentTarget.value)} />
                          <div className={`row-err${fieldErrors[k] ? ' show' : ''}`}>{fieldErrors[k] ?? ''}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {!anyVisible && <div className="glass" style={{ padding: '40px', textAlign: 'center', color: 'var(--label-3)', borderRadius: '16px' }}>没有匹配的设置项</div>}

          {/* 手动模式底部兜底保存按钮（无未保存修改时显示配置状态） */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '10px', color: 'var(--label-3)', fontSize: '12px' }}>
            <span className="mono" style={{ fontSize: '11px', marginRight: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '60%' }} title={p.configFilePath}>{p.configFilePath || 'cordis.patch.yml'}</span>
            {saveMode === 'manual' && (
              <button type="button" className="btn btn-primary" disabled={!p.writable || p.dirtyCount === 0 || busy} onClick={p.onSave}>
                {p.busyAction === 'save' ? '正在保存…' : `保存全部修改${p.dirtyCount > 0 ? `（${p.dirtyCount} 项）` : ''}`}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 关闭管理 HTTP 接口确认弹窗（毛玻璃虚化背景） */}
      {p.httpConfirmOpen === true && (
        <div className="modal-backdrop" onClick={() => p.onHttpConfirm?.(false)}>
          <div className="modal-card glass-pop" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">关闭管理 HTTP 接口？</h3>
            <p className="modal-text">关闭后记忆中心界面将无法再读写配置和记忆，需手动编辑 cordis.patch.yml 把 enableAdminHttpApi 改回 true 恢复。确定关闭吗？</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" className="btn" onClick={() => p.onHttpConfirm?.(false)}>取消</button>
              <button type="button" className="btn btn-primary" style={{ background: 'var(--red)' }} onClick={() => p.onHttpConfirm?.(true)}>确认关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 底部毛玻璃状态胶囊（原地切 class，真过渡动画） */}
      <div className="status-dock">
        <StatusDockPill busySave={p.busyAction === 'save'} saveMode={saveMode} dirtyCount={p.dirtyCount} dirtyKeys={dirtyKeys} writable={p.writable} busy={busy} instantPill={p.instantPill ?? null} onSave={p.onSave} onDiscard={p.onResetDraft} />
      </div>
    </div>
  )
}

function StatusDockPill(props: {
  readonly busySave: boolean
  readonly saveMode: SaveMode
  readonly dirtyCount: number
  readonly dirtyKeys: readonly string[]
  readonly writable: boolean
  readonly busy: boolean
  readonly instantPill: InstantPillState | null
  readonly onSave: () => void
  readonly onDiscard: () => void
}): ReactElement {
  // 1. 显式全量保存进行中：无论哪种模式统一显示「正在保存…」
  if (props.busySave) {
    return <div className="status-pill glass-pop show"><span className="spinner" /><span style={{ color: 'var(--label-1)' }}>正在保存…</span></div>
  }
  // 2. 手动模式：优先显示未保存计数胶囊
  if (props.saveMode === 'manual') {
    if (props.dirtyCount > 0) {
      return (
        <div className="status-pill glass-pop show manual">
          <span><span className="dot" style={{ color: 'var(--brand)', marginRight: '7px' }} /><strong>{props.dirtyCount} 项</strong>未保存</span>
          <span style={{ display: 'flex', gap: '6px' }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={props.onDiscard}>放弃</button>
            <button type="button" className="btn btn-sm btn-primary" data-settings-action="save" disabled={!props.writable || props.busy} onClick={props.onSave}>保存更改</button>
          </span>
        </div>
      )
    }
    if (props.instantPill !== null && props.instantPill.phase !== 'saving') {
      return (
        <div className={`status-pill glass-pop show ${props.instantPill.phase === 'err' ? 'err' : props.instantPill.phase === 'ok' ? 'ok' : ''}`}>
          <span>{props.instantPill.phase === 'ok' ? `✓ ${props.instantPill.text}` : props.instantPill.text}</span>
        </div>
      )
    }
  }
  // 3. 即时模式（或手动模式空闲态瞬时提示）
  const st = props.instantPill
  const visible = st !== null
  const cls = !visible ? 'status-pill glass-pop' : st.phase === 'err' ? 'status-pill glass-pop show err' : st.phase === 'ok' ? 'status-pill glass-pop show ok' : 'status-pill glass-pop show'
  return (
    <div className={cls}>
      {st === null ? null : st.phase === 'saving'
        ? <><span className="spinner" /><span style={{ color: 'var(--label-1)' }}>{st.text}</span></>
        : st.phase === 'ok'
          ? <><span>✓</span><span>{st.text}</span></>
          : <span>{st.text}</span>}
    </div>
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export interface SettingsPanelProps {
  readonly api: ApiClient
  readonly sessionId: string
  readonly externalSearch?: string
}

interface ConfigSnapShape {
  readonly values: Record<string, unknown>
  readonly revision: string
  readonly writable: boolean
  readonly configFilePath: string
  readonly openaiApiKeyConfigured: boolean
  readonly openaiApiKeyEnvSet: boolean
  readonly automation: AutomationStatusView | null
}

export function SettingsPanel({ api, sessionId, externalSearch }: SettingsPanelProps): ReactElement {
  const [baseline, setBaseline] = useState<Record<string, unknown> | null>(null)
  const [draft, setDraft] = useState<ConfigDraft>({})
  const [secretInput, setSecretInput] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  const [openaiApiKeyConfigured, setOpenaiApiKeyConfigured] = useState(false)
  const [openaiApiKeyEnvSet, setOpenaiApiKeyEnvSet] = useState(false)
  const [writable, setWritable] = useState(true)
  const [configFilePath, setConfigFilePath] = useState('')
  const [, setAutomation] = useState<AutomationStatusView | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<SettingsActionKind>('load')
  const [banner, setBanner] = useState<SettingsBanner | null>(null)
  const [hostProviders, setHostProviders] = useState<readonly HostProviderOptionView[]>([])
  const [hostModels, setHostModels] = useState<readonly HostModelOptionView[]>([])
  const [openaiModels, setOpenaiModels] = useState<readonly string[]>([])
  const [saveMode, setSaveMode] = useState<SaveMode>('instant')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [savedKeys, setSavedKeys] = useState<readonly string[]>([])
  const [instantPill, setInstantPill] = useState<InstantPillState | null>(null)
  const [httpConfirmOpen, setHttpConfirmOpen] = useState(false)

  const actionLockRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const genRef = useRef(0)
  const baselineRef = useRef<Record<string, unknown> | null>(null)
  const revisionRef = useRef('')
  const draftRef = useRef<ConfigDraft>({})
  const secretRef = useRef('')
  const clearSecretRef = useRef(false)
  const saveModeRef = useRef<SaveMode>('instant')
  const pendingKeysRef = useRef<Set<string>>(new Set())
  const secretPendingRef = useRef(false)
  const instantTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const instantRunningRef = useRef(false)
  const pillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (instantTimerRef.current !== null) clearTimeout(instantTimerRef.current)
      if (pillTimerRef.current !== null) clearTimeout(pillTimerRef.current)
      if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
    }
  }, [])

  const showInstantPill = useCallback((pill: InstantPillState | null, autoHideMs = 0) => {
    if (pillTimerRef.current !== null) clearTimeout(pillTimerRef.current)
    setInstantPill(pill)
    if (pill !== null && autoHideMs > 0) {
      pillTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setInstantPill(null)
      }, autoHideMs)
    }
  }, [])

  const flashSaved = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return
    setSavedKeys(keys)
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => { if (mountedRef.current) setSavedKeys([]) }, 1500)
  }, [])

  const applyMetaFromSnap = useCallback((snap: ConfigSnapShape): void => {
    setWritable(snap.writable)
    setConfigFilePath(snap.configFilePath)
    setOpenaiApiKeyConfigured(snap.openaiApiKeyConfigured)
    setOpenaiApiKeyEnvSet(snap.openaiApiKeyEnvSet)
    setAutomation(snap.automation)
  }, [])

  const commitSnapshot = useCallback((snap: ConfigSnapShape, resetDraft: boolean): void => {
    if (!mountedRef.current) return
    baselineRef.current = snap.values
    revisionRef.current = snap.revision
    setBaseline(snap.values)
    if (resetDraft) {
      draftRef.current = draftFromValues(snap.values)
      setDraft(draftRef.current)
      secretRef.current = ''
      clearSecretRef.current = false
      setSecretInput('')
      setClearSecret(false)
      pendingKeysRef.current.clear()
      secretPendingRef.current = false
      setFieldErrors({})
    }
    applyMetaFromSnap(snap)
  }, [applyMetaFromSnap])

  const fetchConfigWithRetry = useCallback(async (attempts: number, gen: number): Promise<Awaited<ReturnType<NonNullable<ApiClient['getConfig']>>> | null> => {
    if (api.getConfig === undefined) return { ok: false, code: 'NOT_SUPPORTED', message: '当前插件前端未绑定配置读取接口。' }
    let lastRes: Awaited<ReturnType<NonNullable<ApiClient['getConfig']>>> | null = null
    for (let i = 0; i < attempts; i += 1) {
      if (!mountedRef.current || gen !== genRef.current) return null
      lastRes = await api.getConfig({ ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}) })
      if (lastRes.ok) return lastRes
      if (i < attempts - 1) await sleep(350)
    }
    return lastRes
  }, [api])

  const runLoad = useCallback(async (attempts: number, reasonText: string | null, invalidateGen: boolean): Promise<boolean> => {
    if (actionLockRef.current !== null && !invalidateGen) return false
    if (actionLockRef.current !== null) genRef.current += 1
    const lock = invalidateGen ? 'load' : 'initial'
    if (actionLockRef.current === null || invalidateGen) actionLockRef.current = lock
    const gen = genRef.current
    if (baselineRef.current === null) setLoading(true)
    setBusyAction('load')
    try {
      const res = await fetchConfigWithRetry(attempts, gen)
      if (!mountedRef.current || gen !== genRef.current || res === null) return false
      if (res.ok) {
        commitSnapshot(res, true)
        setBanner(reasonText !== null ? { kind: 'info', text: reasonText } : null)
        return true
      }
      setBanner({ kind: 'error', text: `读取配置失败：${res.code} ${res.message}` })
      return false
    } finally {
      if (mountedRef.current && gen === genRef.current) {
        actionLockRef.current = null
        setBusyAction(null)
        setLoading(false)
      }
    }
  }, [commitSnapshot, fetchConfigWithRetry])

  useEffect(() => {
    if (api.getConfig === undefined) {
      setLoading(false)
      setBanner({ kind: 'error', text: '当前插件版本未提供设置接口，请确认已重新安装最新包并重载插件。' })
      return
    }
    void runLoad(5, null, false)
    // 仅在挂载时自动拉取一次；切换 sessionId 不打断用户正在编辑的设置草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 静默刷新合并：只覆盖「用户在请求发出后未改动」的字段，绝不冲掉中途新输入
  const mergeFreshBaseline = useCallback((freshValues: Record<string, unknown>, freshRevision: string, touchedKeys: readonly string[]): void => {
    const oldBase = baselineRef.current ?? {}
    const oldDraft = draftFromValues(oldBase)
    const curDraft = draftRef.current
    const freshDraft = draftFromValues(freshValues)
    const nextDraft = { ...curDraft }
    for (const k of EDITABLE_FIELD_KEYS) {
      if (touchedKeys.includes(k)) {
        // 若用户在请求途中再次改了这个键（pending 集合里已有），保留其最新输入
        if (!pendingKeysRef.current.has(k) && curDraft[k] === nextDraft[k]) nextDraft[k] = freshDraft[k] ?? ''
      } else if (String(curDraft[k] ?? '') === String(oldDraft[k] ?? '')) {
        nextDraft[k] = freshDraft[k] ?? ''
      }
    }
    baselineRef.current = freshValues
    revisionRef.current = freshRevision
    draftRef.current = nextDraft
    setBaseline(freshValues)
    setDraft(nextDraft)
  }, [])

  const scheduleFlushInstant = useCallback((delayMs: number) => {
    if (instantTimerRef.current !== null) clearTimeout(instantTimerRef.current)
    instantTimerRef.current = setTimeout(() => { void flushInstantRef.current() }, delayMs)
  }, [])

  const flushInstantRef = useRef<() => Promise<void>>(async () => {})
  flushInstantRef.current = async () => {
    if (instantRunningRef.current || !mountedRef.current) return
    if (actionLockRef.current !== null) return // 正在测试连接或手动加载时稍后自动重排
    if (api.updateConfig === undefined) {
      showInstantPill({ phase: 'err', text: '当前前端未绑定配置保存接口' }, 3000)
      return
    }
    instantRunningRef.current = true
    let consecutiveFail = false
    try {
      while (mountedRef.current && (pendingKeysRef.current.size > 0 || secretPendingRef.current)) {
        const keys = [...pendingKeysRef.current]
        const includeSecret = secretPendingRef.current
        pendingKeysRef.current.clear()
        secretPendingRef.current = false
        if (baselineRef.current === null) continue
        let patch: Record<string, unknown>
        try {
          patch = buildPatchForKeys(baselineRef.current, draftRef.current, keys, secretRef.current, clearSecretRef.current, includeSecret)
        } catch (err) {
          showInstantPill({ phase: 'err', text: err instanceof Error ? err.message : '数值校验失败' }, 3200)
          consecutiveFail = true
          break
        }
        if (Object.keys(patch).length === 0) continue

        const hasReload = Object.keys(patch).some(k => RELOAD_FIELD_KEY_SET.has(k))
        showInstantPill({ phase: 'saving', text: hasReload ? '保存并自动重载插件…' : '正在保存…' })
        const sentSecret = secretRef.current
        const gen = genRef.current
        let res = await api.updateConfig({
          ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}),
          patch,
          ...(revisionRef.current !== '' ? { revision: revisionRef.current } : {}),
        })
        // 乐观锁冲突：静默拉取最新 revision 重试一次，保留本地未保存草稿
        if (!res.ok && res.code === 'CONFIG_CONFLICT') {
          const fresh = await api.getConfig?.({ ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}) })
          if (mountedRef.current && fresh !== undefined && fresh !== null && fresh.ok) {
            mergeFreshBaseline(fresh.values, fresh.revision, keys)
            res = await api.updateConfig({
              ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}),
              patch,
              ...(fresh.revision !== '' ? { revision: fresh.revision } : {}),
            })
          }
        }
        if (!mountedRef.current || gen !== genRef.current) break
        if (!res.ok) {
          showInstantPill({ phase: 'err', text: `保存失败（${res.code}）：${res.message}` }, 4200)
          setBanner({ kind: 'error', text: `自动保存失败（${res.code}）：${res.message}。可在「手动保存」模式下点保存重试。` })
          consecutiveFail = true
          break
        }

        // 若本次关掉了管理 HTTP 接口：本地直接合并基线，停止后台重拉（接口已按计划关闭）
        if (patch['enableAdminHttpApi'] === false) {
          const nextBase = { ...baselineRef.current, ...patch }
          baselineRef.current = nextBase
          setBaseline(nextBase)
          flashSaved(Object.keys(patch))
          showInstantPill({ phase: 'err', text: '管理 HTTP 接口已关闭（界面连接已断开）' }, 0)
          setBanner({ kind: 'error', text: 'enableAdminHttpApi 已关闭：本页后续读写接口已断开。请在 cordis.patch.yml 中改回 true 恢复。' })
          consecutiveFail = true
          break
        }

        secretRef.current = secretRef.current === sentSecret ? '' : secretRef.current
        clearSecretRef.current = false
        if (secretRef.current === '') {
          setSecretInput('')
          setClearSecret(false)
        }
        setBanner(null)
        flashSaved(Object.keys(patch))

        // 后台静默拉取最新基线/revision（重挂模式下自动重试），不阻塞后续批次
        let loadedFresh = false
        for (let i = 0; i < (res.applied === 'reload' ? 8 : 3); i += 1) {
          if (!mountedRef.current || gen !== genRef.current) break
          if (pendingKeysRef.current.size > 0 || secretPendingRef.current) break // 有更新的输入优先下一批保存
          const fresh = await fetchConfigWithRetry(1, gen)
          if (fresh !== null && fresh.ok) {
            mergeFreshBaseline(fresh.values, fresh.revision, keys)
            loadedFresh = true
            break
          }
          await sleep(350)
        }
        if (!loadedFresh) {
          mergeFreshBaseline({ ...baselineRef.current, ...patch }, revisionRef.current, [])
        }
        if (pendingKeysRef.current.size === 0 && !secretPendingRef.current) {
          showInstantPill({ phase: 'ok', text: res.applied === 'reload' ? '已自动重载生效' : '已生效' }, 1900)
        }
        if (pendingKeysRef.current.size > 0 || secretPendingRef.current) await sleep(60)
      }
    } catch (err) {
      if (mountedRef.current) showInstantPill({ phase: 'err', text: `保存异常：${err instanceof Error ? err.message : String(err)}` }, 4200)
      consecutiveFail = true
    } finally {
      instantRunningRef.current = false
      if (mountedRef.current && !consecutiveFail && (pendingKeysRef.current.size > 0 || secretPendingRef.current)) {
        scheduleFlushInstant(120)
      }
    }
  }

  const queueInstantKeys = useCallback((keys: readonly string[]) => {
    for (const k of keys) pendingKeysRef.current.add(k)
    showInstantPill({ phase: 'saving', text: '正在保存…' })
    scheduleFlushInstant(220)
  }, [scheduleFlushInstant, showInstantPill])

  const handleFieldChange = useCallback((key: string, value: string | boolean): void => {
    const prev = draftRef.current[key]
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    setDraft(next)

    // 即时模式下关闭管理 HTTP 接口需二次确认，确认前不落盘
    if (key === 'enableAdminHttpApi' && value === false && prev !== false && saveModeRef.current === 'instant') {
      setHttpConfirmOpen(true)
      return
    }

    const err = validateFieldValue(key, value)
    setFieldErrors(prevErr => {
      const nextErr = { ...prevErr }
      if (err !== '') nextErr[key] = err
      else delete nextErr[key]
      return nextErr
    })
    if (err !== '') {
      if (saveModeRef.current === 'instant') showInstantPill({ phase: 'err', text: `${FIELD_LABELS[key]}：${err}` }, 2800)
      return
    }
    if (saveModeRef.current === 'instant') {
      queueInstantKeys([key])
    } else {
      setBanner(null)
    }
  }, [queueInstantKeys, showInstantPill])

  const handleSave = useCallback((): void => {
    if (actionLockRef.current !== null || baselineRef.current === null) return
    // 汇总所有非法数值字段行内红字
    const errs: Record<string, string> = {}
    for (const k of Object.keys(NUMERIC_LIMITS)) {
      const e = validateFieldValue(k, draftRef.current[k])
      if (e !== '') errs[k] = e
    }
    setFieldErrors(errs)
    let patch: Record<string, unknown>
    try {
      patch = buildConfigPatch(baselineRef.current, draftRef.current, secretRef.current, clearSecretRef.current)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '表单数值校验失败，请检查标红字段。'
      setBanner({ kind: 'error', text: msg })
      showInstantPill({ phase: 'err', text: msg }, 3600)
      return
    }
    if (Object.keys(patch).length === 0) {
      showInstantPill({ phase: 'ok', text: '配置已是最新' }, 1600)
      return
    }
    if (api.updateConfig === undefined) {
      setBanner({ kind: 'error', text: '当前插件前端未绑定配置保存接口。' })
      return
    }
    actionLockRef.current = 'save'
    const gen = genRef.current
    setBusyAction('save')
    showInstantPill(null)
    void (async () => {
      try {
        const res = await api.updateConfig!({
          ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}),
          patch,
          ...(revisionRef.current !== '' ? { revision: revisionRef.current } : {}),
        })
        if (!mountedRef.current || gen !== genRef.current) return
        if (!res.ok) {
          const msg = res.code === 'CONFIG_CONFLICT' ? `${res.message}（当前未保存的修改已为你保留）` : `保存失败（${res.code}）：${res.message}`
          setBanner({ kind: 'error', text: msg })
          showInstantPill({ phase: 'err', text: `保存失败（${res.code}）` }, 3800)
          return
        }
        const sentSecret = secretRef.current
        if (secretRef.current === sentSecret) { secretRef.current = ''; setSecretInput('') }
        clearSecretRef.current = false
        setClearSecret(false)
        flashSaved(Object.keys(patch))
        if (patch['enableAdminHttpApi'] === false) {
          commitSnapshot({ values: { ...baselineRef.current, ...patch }, revision: revisionRef.current, writable, configFilePath, openaiApiKeyConfigured, openaiApiKeyEnvSet, automation: null }, true)
          setBanner({ kind: 'error', text: 'enableAdminHttpApi 已关闭，界面数据接口已断开。请手动改 cordis.patch.yml 恢复。' })
          return
        }
        let loaded = false
        for (let i = 0; i < (res.applied === 'reload' ? 10 : 3); i += 1) {
          if (!mountedRef.current || gen !== genRef.current) break
          const fresh = await fetchConfigWithRetry(1, gen)
          if (fresh !== null && fresh.ok) {
            // 手动保存成功后只更新「用户在请求发出后未再改动」的字段，保留保存途中的新输入
            mergeFreshBaseline(fresh.values, fresh.revision, [])
            loaded = true
            break
          }
          await sleep(350)
        }
        if (!loaded && baselineRef.current !== null) {
          baselineRef.current = { ...baselineRef.current, ...patch }
          setBaseline(baselineRef.current)
        }
        if (mountedRef.current && gen === genRef.current) {
          const okMsg = res.applied === 'reload' ? '已自动重载生效' : '已保存并生效'
          setBanner({ kind: 'success', text: loaded ? okMsg : `${okMsg}（状态正在后台刷新）` })
          showInstantPill({ phase: 'ok', text: okMsg }, 2200)
        }
      } catch (err) {
        if (mountedRef.current && gen === genRef.current) {
          setBanner({ kind: 'error', text: `保存异常：${err instanceof Error ? err.message : String(err)}` })
        }
      } finally {
        if (mountedRef.current && gen === genRef.current) {
          actionLockRef.current = null
          setBusyAction(null)
        }
      }
    })()
  }, [api, commitSnapshot, configFilePath, fetchConfigWithRetry, flashSaved, mergeFreshBaseline, openaiApiKeyConfigured, openaiApiKeyEnvSet, showInstantPill, writable])

  const simpleAction = useCallback((kind: Exclude<SettingsActionKind, 'load' | 'save' | null>, fn: () => Promise<void>): void => {
    if (actionLockRef.current !== null) return
    actionLockRef.current = kind
    const gen = genRef.current
    setBusyAction(kind)
    void (async () => {
      try {
        await fn()
      } catch (err) {
        if (mountedRef.current && gen === genRef.current) {
          setBanner({ kind: 'error', text: `操作异常：${err instanceof Error ? err.message : String(err)}` })
        }
      } finally {
        if (mountedRef.current && gen === genRef.current) {
          actionLockRef.current = null
          setBusyAction(null)
        }
      }
    })()
  }, [])

  const dirtyCount = useMemo(
    () => (baseline === null ? 0 : countDirtyFields(baseline, draft, secretInput, clearSecret)),
    [baseline, draft, secretInput, clearSecret],
  )
  const dirtyKeys = useMemo(() => {
    if (baseline === null) return []
    const out: string[] = []
    for (const k of EDITABLE_FIELD_KEYS) {
      const v = draft[k]
      let canonical: unknown
      if (BOOLEAN_FIELD_KEYS.has(k)) canonical = v === true
      else if (ARRAY_FIELD_KEYS.has(k)) canonical = parseLines(String(v ?? ''))
      else if (NUMBER_FIELD_KEYS.has(k)) {
        const t = String(v ?? '').trim()
        canonical = t !== '' && Number.isFinite(Number(t)) ? Number(t) : `__invalid__:${t}`
      } else canonical = String(v ?? '').trim()
      const bv = baseline[k]
      const same = Array.isArray(canonical) && Array.isArray(bv)
        ? arrEquals(canonical, bv.filter((x): x is string => typeof x === 'string'))
        : canonical === bv
      if (!same) out.push(k)
    }
    return out
  }, [baseline, draft])

  const hasReloadChanges = useMemo(() => {
    if (baseline === null) return false
    try {
      return deepHasReloadChange(buildConfigPatch(baseline, draft, secretInput, clearSecret))
    } catch {
      return Object.keys(draft).some(k => RELOAD_FIELD_KEY_SET.has(k) && String(draft[k]) !== String(baseline[k]))
    }
  }, [baseline, draft, secretInput, clearSecret])

  return (
    <SettingsFormView
      loading={loading}
      writable={writable}
      configFilePath={configFilePath}
      hasBaseline={baseline !== null}
      draft={draft}
      onFieldChange={handleFieldChange}
      secretInput={secretInput}
      onSecretInputChange={(v) => {
        secretRef.current = v
        setSecretInput(v)
        if (saveModeRef.current === 'manual') setBanner(null)
      }}
      clearSecret={clearSecret}
      onToggleClearSecret={(v) => { clearSecretRef.current = v; setClearSecret(v) }}
      openaiApiKeyConfigured={openaiApiKeyConfigured}
      openaiApiKeyEnvSet={openaiApiKeyEnvSet}
      dirtyCount={dirtyCount}
      hasReloadChanges={hasReloadChanges}
      busyAction={busyAction}
      banner={banner}
      automation={null}
      hostProviders={hostProviders}
      hostModels={hostModels}
      openaiModels={openaiModels}
      onSave={handleSave}
      onReload={() => {
        if (actionLockRef.current !== null) return
        void runLoad(8, '已重新加载最新配置（未保存的草稿已重置）。', true)
      }}
      onResetDraft={() => {
        if (baselineRef.current === null) return
        draftRef.current = draftFromValues(baselineRef.current)
        setDraft(draftRef.current)
        secretRef.current = ''
        clearSecretRef.current = false
        setSecretInput('')
        setClearSecret(false)
        pendingKeysRef.current.clear()
        secretPendingRef.current = false
        setFieldErrors({})
        setBanner(null)
        showInstantPill({ phase: 'info', text: '已放弃未保存修改' }, 1800)
      }}
      onRefreshStatus={() => {
        simpleAction('refresh-status', async () => {
          if (api.getConfig === undefined) return
          const res = await api.getConfig({ ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}) })
          if (!mountedRef.current) return
          if (!res.ok) { setBanner({ kind: 'error', text: `刷新状态失败：${res.message}` }); return }
          setAutomation(res.automation)
          setOpenaiApiKeyConfigured(res.openaiApiKeyConfigured)
          setOpenaiApiKeyEnvSet(res.openaiApiKeyEnvSet)
          setBanner({ kind: 'info', text: '运行状态已刷新（你的表单修改未受影响）。' })
        })
      }}
      onLoadHostProviders={() => {
        simpleAction('host-providers', async () => {
          if (api.listModels === undefined) return
          const res = await api.listModels({ mode: 'host', ...(sessionId !== '' ? { sessionId } : {}) })
          if (!mountedRef.current) return
          if (!res.ok) { setBanner({ kind: 'error', text: `加载 Provider 失败（${res.code}）：${res.message}` }); return }
          setHostProviders(res.providers ?? [])
          setBanner({ kind: 'info', text: `已加载 ${(res.providers ?? []).length} 个宿主 Provider（Provider 输入框可直接下拉选择）。` })
        })
      }}
      onLoadHostModels={() => {
        simpleAction('host-models', async () => {
          if (api.listModels === undefined) return
          const prov = fieldString(draftRef.current, 'hostProvider').trim()
          const res = await api.listModels({ mode: 'host', ...(prov !== '' ? { provider: prov } : {}), ...(sessionId !== '' ? { sessionId } : {}) })
          if (!mountedRef.current) return
          if (!res.ok) { setBanner({ kind: 'error', text: `查询模型失败（${res.code}）：${res.message}` }); return }
          if (res.providers !== undefined) setHostProviders(res.providers)
          const models = (res.models ?? []).map(m => typeof m === 'string' ? { id: m, name: m } : { id: m.id, name: m.name })
          setHostModels(models)
          if (res.provider !== undefined && fieldString(draftRef.current, 'hostProvider').trim() === '') handleFieldChange('hostProvider', res.provider)
          setBanner({ kind: 'success', text: `已获取 ${res.provider ?? '所选 Provider'} 的 ${models.length} 个可用模型（模型输入框可下拉选择）。` })
        })
      }}
      onLoadOpenAiModels={() => {
        simpleAction('openai-models', async () => {
          if (api.listModels === undefined) return
          const key = secretRef.current.trim()
          const res = await api.listModels({
            mode: 'openai',
            baseUrl: fieldString(draftRef.current, 'openaiBaseUrl'),
            apiKeyEnv: fieldString(draftRef.current, 'openaiApiKeyEnv'),
            extraHeaders: fieldString(draftRef.current, 'openaiExtraHeaders'),
            ...(key !== '' ? { apiKey: key } : {}),
            ...(sessionId !== '' ? { sessionId } : {}),
          })
          if (!mountedRef.current) return
          if (!res.ok) { setBanner({ kind: 'error', text: `拉取模型列表失败（${res.code}）：${res.message}` }); return }
          const list = (res.models ?? []).map(m => typeof m === 'string' ? m : m.id)
          setOpenaiModels(list)
          setBanner({ kind: list.length > 0 ? 'success' : 'info', text: list.length > 0 ? `成功拉取到 ${list.length} 个模型，模型输入框可直接下拉选择。` : '接口请求成功，但未返回模型列表（可直接手输模型 ID 后点测试连接）。' })
        })
      }}
      onTestModel={(mode) => {
        simpleAction('model-test', async () => {
          if (api.testModel === undefined) return
          const d = draftRef.current
          const key = secretRef.current.trim()
          const res = mode === 'host'
            ? await api.testModel({
                mode: 'host',
                provider: fieldString(d, 'hostProvider').trim(),
                model: fieldString(d, 'hostModel').trim(),
                reasoningEffort: fieldString(d, 'reasoningEffort').trim(),
                ...(sessionId !== '' ? { sessionId } : {}),
              })
            : await api.testModel({
                mode: 'openai',
                baseUrl: fieldString(d, 'openaiBaseUrl').trim(),
                model: fieldString(d, 'openaiModel').trim(),
                apiKeyEnv: fieldString(d, 'openaiApiKeyEnv').trim(),
                extraHeaders: fieldString(d, 'openaiExtraHeaders'),
                reasoningEffort: fieldString(d, 'reasoningEffort').trim(),
                ...(key !== '' ? { apiKey: key } : {}),
                ...(sessionId !== '' ? { sessionId } : {}),
              })
          if (!mountedRef.current) return
          if (!res.ok) {
            setBanner({ kind: 'error', text: `连接测试未通过（${res.code}）：${res.message}` })
            showInstantPill({ phase: 'err', text: '连接测试未通过' }, 2600)
            return
          }
          setBanner({ kind: 'success', text: `${res.message} 返回样例：「${res.sample}」` })
          showInstantPill({ phase: 'ok', text: '连接测试通过' }, 2400)
        })
      }}
      saveMode={saveMode}
      onSaveModeChange={(mode) => {
        saveModeRef.current = mode
        setSaveMode(mode)
        if (mode === 'manual') {
          if (instantTimerRef.current !== null) clearTimeout(instantTimerRef.current)
          showInstantPill(null)
          setBanner(null)
        } else {
          // 切回即改即生效：把当前未保存的有效字段一次性排入保存队列
          const dirty = dirtyKeys.filter(k => validateFieldValue(k, draftRef.current[k]) === '')
          if (dirty.length > 0) queueInstantKeys(dirty)
          if (secretInput.trim() !== '') { secretPendingRef.current = true; scheduleFlushInstant(80) }
        }
      }}
      fieldErrors={fieldErrors}
      savedKeys={savedKeys}
      dirtyKeys={dirtyKeys}
      instantPill={instantPill}
      httpConfirmOpen={httpConfirmOpen}
      onHttpConfirm={(confirm) => {
        setHttpConfirmOpen(false)
        if (confirm) {
          pendingKeysRef.current.add('enableAdminHttpApi')
          queueInstantKeys(['enableAdminHttpApi'])
        } else {
          const baseVal = baselineRef.current?.['enableAdminHttpApi'] !== false
          draftRef.current = { ...draftRef.current, enableAdminHttpApi: baseVal }
          setDraft(draftRef.current)
        }
      }}
      onSecretSaveNow={() => {
        if (saveModeRef.current === 'manual') { handleSave(); return }
        secretPendingRef.current = true
        scheduleFlushInstant(40)
      }}
      onClearSecretNow={() => {
        clearSecretRef.current = true
        setClearSecret(true)
        secretRef.current = ''
        setSecretInput('')
        if (saveModeRef.current === 'manual') {
          handleSave()
        } else {
          secretPendingRef.current = true
          scheduleFlushInstant(40)
        }
      }}
      {...(externalSearch !== undefined ? { externalSearch } : {})}
    />
  )
}
