import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import type { ApiClient, AutomationStatusView, HostModelOptionView, HostProviderOptionView } from './api.js'

/**
 * 「记忆中心 → 插件设置」页。
 *
 * 覆盖全部 28 个配置键（27 个常规键 + `openaiApiKey` secret 直填密钥）：
 * - `.volatile()` 字段保存后由宿主原地更新引用，插件内部通过 getter 即时读取，不重挂插件；
 * - 结构字段（autoExtract/autoRecall/databasePath/enableProjectScope/enableAdminHttpApi）由 Loader 自动重挂插件；
 * - 所有写入带乐观锁 revision，冲突时保留用户表单草稿并提示重新加载。
 */

const PS = {
  root: {
    height: '100%',
    overflowY: 'auto',
    boxSizing: 'border-box',
    padding: '16px 24px 36px',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    fontSize: '13px',
    lineHeight: 1.55,
  } as CSSProperties,
  inner: { maxWidth: '980px', margin: '0 auto' } as CSSProperties,
  card: {
    background: 'var(--dsw-alias-bg-layer-1, #f6f8fa)',
    border: '1px solid var(--dsw-alias-border-l1, #d0d7de)',
    borderRadius: 'var(--dsw-radius-md, 8px)',
    padding: '14px 16px',
    marginTop: '12px',
  } as CSSProperties,
  sectionTitle: { margin: 0, fontSize: '15px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as CSSProperties,
  muted: { color: 'var(--dsw-alias-label-secondary, #656d76)', fontSize: '12px' } as CSSProperties,
  label: { display: 'block', fontWeight: 500, marginBottom: '4px', fontSize: '13px' } as CSSProperties,
  input: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 9px',
    borderRadius: '6px',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    fontSize: '13px',
    fontFamily: 'inherit',
  } as CSSProperties,
  btn: {
    cursor: 'pointer',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    borderRadius: '6px',
    padding: '5px 11px',
    fontSize: '12.5px',
  } as CSSProperties,
  btnPrimary: {
    cursor: 'pointer',
    border: '1px solid transparent',
    background: 'var(--dsw-alias-state-business-primary, #0969da)',
    color: '#ffffff',
    borderRadius: '6px',
    padding: '6px 14px',
    fontSize: '13px',
    fontWeight: 500,
  } as CSSProperties,
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '10px 18px', marginTop: '10px' } as CSSProperties,
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as CSSProperties,
  pill: {
    display: 'inline-block',
    fontSize: '11.5px',
    padding: '1px 8px',
    borderRadius: '999px',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    color: 'var(--dsw-alias-label-secondary, #656d76)',
    fontWeight: 400,
  } as CSSProperties,
}

export const RELOAD_FIELD_KEY_SET: ReadonlySet<string> = new Set(['databasePath', 'enableProjectScope', 'enableAdminHttpApi', 'autoExtract', 'autoRecall'])
const BOOLEAN_FIELD_KEYS: ReadonlySet<string> = new Set(['enableProjectScope', 'enableAdminHttpApi', 'autoRecall', 'autoRecallGlobal'])
const ARRAY_FIELD_KEYS: ReadonlySet<string> = new Set(['capturePrefixes', 'localOnlyWorkspaceIds'])
const FLOAT_FIELD_KEYS: ReadonlySet<string> = new Set(['budgetUsd', 'inputPricePerMillion', 'outputPricePerMillion'])
const NUMBER_FIELD_KEYS: ReadonlySet<string> = new Set([
  'maxBodyChars',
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
])

/** 27 个非 secret 可编辑字段 + `openaiApiKey` 单独处理（后端白名单共 28 个键）。 */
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

/** 将多行文本拆成去空白、去空行、去重后的字符串数组。 */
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

/** 从后端返回的公开 `values` 构造表单草稿（不触碰 secret 明文，后端本来也不下发明文）。 */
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

/**
 * 计算改动补丁：只输出与基线值不同的字段（避免误覆盖其他窗口同时改的字段）。
 * strict=false 用于实时计算脏字段数（允许用户正在输入半截数字）；strict=true 用于保存前强校验，非法输入抛出中文提示。
 */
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

function fieldString(draft: ConfigDraft, key: string): string {
  return String(draft[key] ?? '')
}

function fieldBool(draft: ConfigDraft, key: string): boolean {
  return draft[key] === true
}

function readObjNum(obj: Record<string, unknown> | null, key: string): number {
  const v = obj?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function strProp(obj: Record<string, unknown> | null, key: string): string {
  const v = obj?.[key]
  return typeof v === 'string' ? v : ''
}

export type SettingsBanner = { readonly kind: 'success' | 'error' | 'info'; readonly text: string }
export type SettingsActionKind = 'load' | 'save' | 'host-providers' | 'host-models' | 'openai-models' | 'model-test' | 'refresh-status' | null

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
}

function FieldShell(props: { label: string; htmlFor: string; hint?: string; children: ReactElement }): ReactElement {
  return (
    <div>
      <label style={PS.label} htmlFor={props.htmlFor}>{props.label}</label>
      {props.children}
      {props.hint !== undefined && <div style={{ ...PS.muted, marginTop: '3px' }}>{props.hint}</div>}
    </div>
  )
}

/** Pure view for the settings tab (renderable to static markup in tests). */
export function SettingsFormView(p: SettingsFormViewProps): ReactElement {
  const d = p.draft
  const busy = p.busyAction !== null
  const numInput = (key: string, min: number, max: number, hint?: string): ReactElement => (
    <FieldShell label={`${FIELD_LABELS[key]}`} htmlFor={`ds-field-${key}`} {...(hint !== undefined ? { hint } : {})}>
      <input
        id={`ds-field-${key}`}
        type="number"
        step={FLOAT_FIELD_KEYS.has(key) ? '0.01' : '1'}
        min={min}
        max={max}
        style={PS.input}
        value={fieldString(d, key)}
        data-settings-field={key}
        onChange={(e) => p.onFieldChange(key, e.currentTarget.value)}
      />
    </FieldShell>
  )
  const textInput = (key: string, placeholder: string, hint?: string, listId?: string): ReactElement => (
    <FieldShell label={`${FIELD_LABELS[key]}`} htmlFor={`ds-field-${key}`} {...(hint !== undefined ? { hint } : {})}>
      <input
        id={`ds-field-${key}`}
        type="text"
        style={PS.input}
        placeholder={placeholder}
        value={fieldString(d, key)}
        data-settings-field={key}
        {...(listId !== undefined ? { list: listId } : {})}
        onChange={(e) => p.onFieldChange(key, e.currentTarget.value)}
      />
    </FieldShell>
  )
  const checkRow = (key: string, label: string, hint: string): ReactElement => (
    <label style={{ ...PS.row, alignItems: 'flex-start', cursor: 'pointer', marginTop: '10px' }} htmlFor={`ds-field-${key}`}>
      <input
        id={`ds-field-${key}`}
        type="checkbox"
        checked={fieldBool(d, key)}
        data-settings-field={key}
        style={{ marginTop: '3px' }}
        onChange={(e) => p.onFieldChange(key, e.currentTarget.checked)}
      />
      <span>
        <strong>{label}</strong>
        <div style={PS.muted}>{hint}</div>
      </span>
    </label>
  )

  const gov = p.automation?.governor ?? null
  const ext = p.automation?.extract ?? null
  const rec = p.automation?.recall ?? null
  const pausedReason = strProp(gov, 'pausedReason')
  const budgetUsd = readObjNum(gov, 'budgetUsd')
  const budgetText = budgetUsd > 0 ? `$${budgetUsd}` : '不限'

  return (
    <div style={PS.root} data-settings-root="true">
      <div style={PS.inner}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px' }}>插件设置 · 接口、模型与功能参数</h2>
            <div style={{ ...PS.muted, marginTop: '4px' }}>
              共 28 个可配置项。标注「实时」的修改保存后立即生效；标注「自动重载」的结构项保存后由宿主自动重挂本插件（通常 1–3 秒，无需重启 Desktop）。
            </div>
            <div style={{ ...PS.muted, marginTop: '2px', wordBreak: 'break-all' }}>
              配置文件：{p.configFilePath !== '' ? p.configFilePath : '由宿主 Loader 管理（cordis.patch.yml）'}
              {!p.writable && <span style={{ color: '#cf222e', marginLeft: '8px' }}>当前环境未挂载配置编辑器，仅可查看不可保存</span>}
            </div>
          </div>
          <div style={PS.row}>
            <button type="button" style={PS.btn} onClick={p.onReload} disabled={busy} data-settings-action="reload">重新加载配置</button>
            <button type="button" style={PS.btn} onClick={p.onResetDraft} disabled={busy || p.dirtyCount === 0} data-settings-action="reset-draft">放弃未保存修改</button>
            <button
              type="button"
              style={{ ...PS.btnPrimary, opacity: !p.writable || p.dirtyCount === 0 || busy ? 0.55 : 1 }}
              onClick={p.onSave}
              disabled={!p.writable || p.dirtyCount === 0 || busy}
              data-settings-action="save"
            >
              {p.busyAction === 'save' ? '正在保存…' : `保存修改${p.dirtyCount > 0 ? `（${p.dirtyCount} 项）` : ''}`}
            </button>
          </div>
        </div>

        {p.hasReloadChanges && p.dirtyCount > 0 && (
          <div style={{ ...PS.card, borderColor: '#bf8700', marginTop: '10px' }} role="note" data-settings-reload-note="true">
            当前修改包含「自动重载」结构项，点击保存后本插件会被宿主自动重挂（会话不受影响），保存完成后页面会自动拉取最新状态。
          </div>
        )}
        {p.banner !== null && (
          <div
            style={{
              ...PS.card,
              marginTop: '10px',
              borderColor: p.banner.kind === 'error' ? '#cf222e' : p.banner.kind === 'success' ? '#1a7f37' : undefined,
              color: p.banner.kind === 'error' ? '#cf222e' : p.banner.kind === 'success' ? '#1a7f37' : undefined,
            }}
            role={p.banner.kind === 'error' ? 'alert' : 'status'}
            data-settings-banner={p.banner.kind}
          >
            {p.banner.text}
          </div>
        )}
        {p.loading && <div style={{ ...PS.card }} role="status">正在读取插件配置…</div>}

        {/* 运行状态只读卡片：「刷新状态」只更新此卡片，绝不清空表单未保存草稿 */}
        <section style={PS.card} aria-label="运行状态">
          <div style={PS.row}>
            <h3 style={{ margin: 0, fontSize: '14px' }}>当前运行状态</h3>
            <span style={PS.pill}>自动抽取：{p.automation?.autoExtractMode ?? 'off'}</span>
            <span style={PS.pill}>自动召回：{p.automation?.autoRecallEnabled ? '已开启' : '已关闭'}</span>
            <button type="button" style={{ ...PS.btn, marginLeft: 'auto' }} onClick={p.onRefreshStatus} disabled={busy} data-settings-action="refresh-status">刷新状态</button>
          </div>
          <div style={{ ...PS.muted, marginTop: '8px' }}>
            抽取：队列消息 {readObjNum(ext, 'queuedMessages')} 条 · 新增候选 {readObjNum(ext, 'candidatesCreated')} 条 · 模型成功 {readObjNum(ext, 'modelCallsSucceeded')} / 失败 {readObjNum(ext, 'modelErrors')} 次
            {strProp(ext, 'lastErrorCode') !== '' ? ` · 最近错误码 ${strProp(ext, 'lastErrorCode')}` : ''}
          </div>
          {gov !== null && (
            <div style={{ ...PS.muted, marginTop: '4px' }}>
              模型守卫：窗口内 {readObjNum(gov, 'callsInWindow')}/{readObjNum(gov, 'rateLimitPerMinute')} 次 · 累计调用 {readObjNum(gov, 'totalCallsStarted')} 次 · 已知花费 ${readObjNum(gov, 'knownEstimatedCostUsd').toFixed(4)} / 预算 {budgetText}
              {pausedReason !== '' && <strong style={{ color: '#cf222e' }}> · 已暂停（{pausedReason}）</strong>}
            </div>
          )}
          {rec !== null && (
            <div style={{ ...PS.muted, marginTop: '4px' }}>
              召回：累计注入 {readObjNum(rec, 'injectedItems')} 条记忆 / {readObjNum(rec, 'publishedMessages')} 次注入 · 零命中 {readObjNum(rec, 'zeroHit')} 次 · 超时 {readObjNum(rec, 'timeouts')} 次
            </div>
          )}
        </section>

        {/* 1. 功能开关与存储 */}
        <section style={PS.card} aria-label="功能开关与存储">
          <h3 style={PS.sectionTitle}>1. 功能开关与存储 <span style={PS.pill}>自动重载生效</span></h3>
          <div style={PS.grid2}>
            <FieldShell label="后台自动抽取模式（autoExtract）" htmlFor="ds-field-autoExtract" hint="off：只保留前缀/手动/工具记忆；host：用宿主模型抽取；openai：用下方 OpenAI 接口抽取。">
              <select id="ds-field-autoExtract" style={PS.input} value={fieldString(d, 'autoExtract')} data-settings-field="autoExtract" onChange={(e) => p.onFieldChange('autoExtract', e.currentTarget.value)}>
                <option value="off">off（关闭后台自动抽取）</option>
                <option value="host">host（复用宿主模型）</option>
                <option value="openai">openai（独立 OpenAI 兼容接口）</option>
              </select>
            </FieldShell>
            {textInput('databasePath', '留空使用默认路径（%LOCALAPPDATA%/Dreamora/memory.sqlite）', '必须是以 .sqlite 结尾的绝对路径，或留空。')}
          </div>
          {checkRow('autoRecall', '开启自动召回（autoRecall）', '按用户消息从本地记忆库检索并以运行时上下文注入，零模型调用。')}
          {checkRow('enableProjectScope', '启用项目级范围（enableProjectScope）', '允许按项目仓库目录绑定记忆；关闭后 project scope 会按隔离策略拒绝。')}
          {checkRow('enableAdminHttpApi', '启用管理 HTTP 接口（enableAdminHttpApi）', '注意：记忆中心网页本身也依赖这组接口！关闭后本网页将无法读取/修改记忆，需手动改 cordis.patch.yml 恢复。')}
          {fieldBool(d, 'enableAdminHttpApi') === false && (
            <div style={{ color: '#cf222e', marginTop: '6px', fontWeight: 600 }}>警告：你已取消管理 HTTP 接口，保存后记忆中心网页会立即失去数据接口。非排查安全问题时请保持开启。</div>
          )}
        </section>

        {/* 2. 思考深度（跨 host/openai 共用） */}
        <section style={PS.card} aria-label="思考深度">
          <h3 style={PS.sectionTitle}>2. 思考深度（模型推理强度） <span style={PS.pill}>实时生效</span></h3>
          <div style={{ ...PS.grid2, gridTemplateColumns: 'minmax(220px, 1fr)' }}>
            <FieldShell
              label="思考深度（reasoningEffort）"
              htmlFor="ds-field-reasoningEffort"
              hint="可选预设或自填任意模型支持的档位（如 low/medium/high/xhigh/max/none）。留空 = 不发送该参数，沿用模型默认，最不容易触发接口报错。OpenAI 接口以 reasoning_effort 字段发送；对不识别此参数的模型请留空或先点下方测试连接验证。"
            >
              <><input
                id="ds-field-reasoningEffort"
                type="text"
                list="ds-reasoning-effort-presets"
                placeholder="留空 = 模型默认（推荐）"
                style={PS.input}
                value={fieldString(d, 'reasoningEffort')}
                data-settings-field="reasoningEffort"
                onChange={(e) => p.onFieldChange('reasoningEffort', e.currentTarget.value)}
              />
              <datalist id="ds-reasoning-effort-presets">
                <option value="none">none（不思考）</option>
                <option value="minimal">minimal</option>
                <option value="low">low（轻度思考）</option>
                <option value="medium">medium（中等）</option>
                <option value="high">high（高）</option>
                <option value="xhigh">xhigh（超高）</option>
                <option value="max">max（最大）</option>
              </datalist></>
            </FieldShell>
          </div>
        </section>

        {/* 3. 宿主模型接口 */}
        <section style={PS.card} aria-label="宿主模型接口">
          <h3 style={PS.sectionTitle}>3. 宿主模型接口（host 模式使用） <span style={PS.pill}>实时生效</span></h3>
          <div style={PS.muted}>两者都留空时，后台抽取会自动沿用当前会话正在使用的模型路由；填了下面任意组合则会优先使用指定 provider/model。</div>
          <div style={PS.grid2}>
            {textInput('hostProvider', '例如 deepseek / anthropic / 自定义供应商 id', undefined, 'ds-host-provider-list')}
            {textInput('hostModel', '例如 deepseek-flash / deepseek-v4-pro 等模型 id', undefined, 'ds-host-model-list')}
          </div>
          <datalist id="ds-host-provider-list">
            {p.hostProviders.map(pv => <option key={pv.id} value={pv.id}>{pv.name}</option>)}
          </datalist>
          <datalist id="ds-host-model-list">
            {p.hostModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </datalist>
          <div style={{ ...PS.row, marginTop: '10px' }}>
            <button type="button" style={PS.btn} onClick={p.onLoadHostProviders} disabled={busy} data-settings-action="host-providers">
              {p.busyAction === 'host-providers' ? '加载中…' : `加载宿主 Provider 目录${p.hostProviders.length > 0 ? `（${p.hostProviders.length}）` : ''}`}
            </button>
            <button type="button" style={PS.btn} onClick={p.onLoadHostModels} disabled={busy} data-settings-action="host-models">
              {p.busyAction === 'host-models' ? '查询中…' : '查询上方 Provider 的可用模型'}
            </button>
            <button type="button" style={PS.btn} onClick={() => p.onTestModel('host')} disabled={busy} data-settings-action="model-test-host">
              {p.busyAction === 'model-test' ? '测试中…' : '测试宿主模型连接（调用 1 次模型）'}
            </button>
          </div>
          {p.hostModels.length > 0 && (
            <div style={{ ...PS.muted, marginTop: '6px' }}>可用模型示例：{p.hostModels.slice(0, 8).map(m => m.id).join('、')}{p.hostModels.length > 8 ? ` 等共 ${p.hostModels.length} 个` : ''}</div>
          )}
        </section>

        {/* 4. OpenAI 兼容接口 */}
        <section style={PS.card} aria-label="OpenAI 兼容接口">
          <h3 style={PS.sectionTitle}>4. OpenAI 兼容接口（openai 模式使用） <span style={PS.pill}>实时生效</span></h3>
          <div style={PS.grid2}>
            {textInput('openaiBaseUrl', 'https://api.deepseek.com/v1 或 http://127.0.0.1:1234/v1', '远端强制 https；仅本机回环地址（127.0.0.1/localhost）允许 http。不要在此嵌入密钥。')}
            {textInput('openaiModel', '例如 deepseek-flash、gpt-4o-mini 等', '可手输，也可点下方「拉取模型列表」后从下拉候选中选择。', 'ds-openai-model-list')}
          </div>
          <datalist id="ds-openai-model-list">
            {p.openaiModels.map(id => <option key={id} value={id} />)}
          </datalist>
          <div style={PS.grid2}>
            {textInput('openaiApiKeyEnv', 'OPENAI_API_KEY', `密钥环境变量名。当前该环境变量：${p.openaiApiKeyEnvSet ? '已检测到非空值 ✓' : '未检测到值'}`)}
            <FieldShell
              label="直填 API Key（openaiApiKey，优先于环境变量）"
              htmlFor="ds-openai-api-key-input"
              hint={p.openaiApiKeyConfigured
                ? '当前已在配置文件中保存了直填密钥（安全起见不显示明文）。输入新值并保存可覆盖；勾选下方清除可改回环境变量。'
                : '当前未保存直填密钥。在此粘贴 Key 并保存即写入配置（掩码处理，不回显）；留空则使用上面的环境变量。'}
            >
              <input
                id="ds-openai-api-key-input"
                type="password"
                autoComplete="new-password"
                placeholder={p.openaiApiKeyConfigured ? '已配置（输入新 Key 覆盖）' : '粘贴 API Key（可选）'}
                style={PS.input}
                value={p.secretInput}
                data-settings-field="openaiApiKey"
                onChange={(e) => {
                  p.onToggleClearSecret(false)
                  p.onSecretInputChange(e.currentTarget.value)
                }}
              />
            </FieldShell>
          </div>
          {p.openaiApiKeyConfigured && (
            <label style={{ ...PS.row, marginTop: '6px', cursor: 'pointer' }} htmlFor="ds-clear-secret-check">
              <input id="ds-clear-secret-check" type="checkbox" checked={p.clearSecret} data-settings-field="clearOpenaiApiKey" onChange={(e) => p.onToggleClearSecret(e.currentTarget.checked)} />
              <span>清除已保存的直填 Key，保存后回退到环境变量（{fieldString(d, 'openaiApiKeyEnv')}）</span>
            </label>
          )}
          <FieldShell
            label="附加 HTTP 请求头（openaiExtraHeaders，每行一条 Name: Value）"
            htmlFor="ds-field-openaiExtraHeaders"
            hint="用于 OpenRouter 等网关要求的 HTTP-Referer / X-Title 等自定义头。出于安全限制不能覆盖 Authorization、Content-Type、Host、Content-Length。"
          >
            <textarea
              id="ds-field-openaiExtraHeaders"
              rows={3}
              style={{ ...PS.input, fontFamily: 'ui-monospace, monospace', fontSize: '12px' }}
              placeholder={'HTTP-Referer: https://your-site.example\nX-Title: Dreamora Memory'}
              value={fieldString(d, 'openaiExtraHeaders')}
              data-settings-field="openaiExtraHeaders"
              onChange={(e) => p.onFieldChange('openaiExtraHeaders', e.currentTarget.value)}
            />
          </FieldShell>
          <div style={{ ...PS.row, marginTop: '10px' }}>
            <button type="button" style={PS.btn} onClick={p.onLoadOpenAiModels} disabled={busy} data-settings-action="openai-models">
              {p.busyAction === 'openai-models' ? '拉取中…' : `拉取模型列表（GET /models，不计 token）${p.openaiModels.length > 0 ? `（${p.openaiModels.length}）` : ''}`}
            </button>
            <button type="button" style={PS.btn} onClick={() => p.onTestModel('openai')} disabled={busy} data-settings-action="model-test-openai">
              {p.busyAction === 'model-test' ? '测试中…' : '测试 OpenAI 接口连接（调用 1 次模型）'}
            </button>
          </div>
          {p.openaiModels.length > 0 && (
            <div style={{ ...PS.muted, marginTop: '6px' }}>拉取到的模型示例：{p.openaiModels.slice(0, 8).join('、')}{p.openaiModels.length > 8 ? ` 等共 ${p.openaiModels.length} 个（已填充上方模型输入框下拉候选）` : '（已填充上方模型输入框下拉候选）'}</div>
          )}
        </section>

        {/* 5. 前缀采集与隐私隔离 */}
        <section style={PS.card} aria-label="规则采集与隐私隔离">
          <h3 style={PS.sectionTitle}>5. 规则采集前缀与隐私隔离 <span style={PS.pill}>实时生效</span></h3>
          <div style={PS.grid2}>
            <FieldShell label="采集前缀（capturePrefixes，每行一个）" htmlFor="ds-field-capturePrefixes" hint="用户消息以其中任一前缀开头时，前缀后的正文自动写入当前工作区，并向模型发送一次性回执避免重复调用 save。">
              <textarea
                id="ds-field-capturePrefixes"
                rows={3}
                style={{ ...PS.input, fontFamily: 'ui-monospace, monospace' }}
                value={fieldString(d, 'capturePrefixes')}
                data-settings-field="capturePrefixes"
                onChange={(e) => p.onFieldChange('capturePrefixes', e.currentTarget.value)}
              />
            </FieldShell>
            <div>
              {numInput('maxBodyChars', 1, 2000, '前缀采集正文允许的最大字符数（1–2000）。')}
              <div style={{ marginTop: '8px' }} />
              {textInput('localOnlyWorkspaceIds', '工作区 ID，例如 ws-xxx（不常手填可留空）', undefined, undefined)}
            </div>
          </div>
          <FieldShell label="本地隔离工作区 ID 列表（localOnlyWorkspaceIds，每行一个）" htmlFor="ds-field-localOnlyWorkspaceIdsText" hint="列在此处的 workspace ID 下产生的正文绝不会被发送给后台模型抽取（自动召回等本地检索不受影响）。">
            <textarea
              id="ds-field-localOnlyWorkspaceIdsText"
              rows={2}
              style={{ ...PS.input, fontFamily: 'ui-monospace, monospace' }}
              value={fieldString(d, 'localOnlyWorkspaceIds')}
              data-settings-field="localOnlyWorkspaceIds"
              onChange={(e) => p.onFieldChange('localOnlyWorkspaceIds', e.currentTarget.value)}
            />
          </FieldShell>
        </section>

        {/* 6. 限流、预算与单价 */}
        <section style={PS.card} aria-label="限流预算与单价">
          <h3 style={PS.sectionTitle}>6. 限流、预算与单价保护 <span style={PS.pill}>实时生效</span></h3>
          <div style={PS.muted}>防超支硬规则：当预算上限 &gt; 0 时，若输入或输出单价为 0（表示未知单价），守卫在第一次无法核算费用的调用后会暂停后续模型调用（cost-unknown），填入准确单价后才按美元累计。</div>
          <div style={PS.grid2}>
            {numInput('rateLimitPerMinute', 1, 120, '每分钟最多发起的后台模型调用次数（1–120）。')}
            {numInput('budgetUsd', 0, 1000000, '美元预算上限；0 表示不启用预算上限。')}
            {numInput('inputPricePerMillion', 0, 100000, '输入每百万 token 的美元单价（0 表示未知单价）。')}
            {numInput('outputPricePerMillion', 0, 100000, '输出每百万 token 的美元单价（0 表示未知单价）。')}
          </div>
        </section>

        {/* 7. 抽取参数细项 */}
        <section style={PS.card} aria-label="后台抽取参数">
          <h3 style={PS.sectionTitle}>7. 后台自动抽取参数 <span style={PS.pill}>实时生效</span></h3>
          <div style={PS.grid2}>
            {numInput('extractionMinChars', 1, 500, '用户消息短于此字符数不送入后台抽取（1–500）。')}
            {numInput('extractionDebounceMs', 0, 60000, '连续对话防抖合并等待毫秒（0–60000）。')}
            {numInput('extractionTimeoutMs', 1000, 300000, '单次后台模型抽取超时毫秒（1000–300000）。')}
            {numInput('extractionMaxOutputTokens', 64, 8000, '单次后台抽取最大输出 token（64–8000）。')}
          </div>
        </section>

        {/* 8. 自动召回参数细项 */}
        <section style={PS.card} aria-label="自动召回参数">
          <h3 style={PS.sectionTitle}>8. 自动召回参数 <span style={PS.pill}>实时生效（开关本身在分区 1）</span></h3>
          <div style={PS.grid2}>
            {numInput('autoRecallMaxItems', 1, 20, '每次最多注入多少条相关记忆（1–20）。')}
            {numInput('autoRecallMaxChars', 100, 8000, '单次注入记忆的总字符预算（100–8000）。')}
            {numInput('autoRecallTimeoutMs', 20, 5000, '本地召回检索最长等待毫秒（20–5000），超时自动跳过不阻塞对话。')}
            <div />
          </div>
          {checkRow('autoRecallGlobal', '召回同时搜索全局（global）范围（autoRecallGlobal）', '开启后除当前工作区外，还会按字符与条数预算附带全局记忆。')}
        </section>

        <div style={{ ...PS.row, marginTop: '16px', justifyContent: 'flex-end' }}>
          <span style={PS.muted}>{p.dirtyCount > 0 ? `有 ${p.dirtyCount} 项未保存修改` : '当前表单与已保存配置一致'}</span>
          <button
            type="button"
            style={{ ...PS.btnPrimary, opacity: !p.writable || p.dirtyCount === 0 || busy ? 0.55 : 1 }}
            onClick={p.onSave}
            disabled={!p.writable || p.dirtyCount === 0 || busy}
          >
            {p.busyAction === 'save' ? '正在保存…' : `保存全部修改${p.dirtyCount > 0 ? `（${p.dirtyCount} 项）` : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export interface SettingsPanelProps {
  readonly api: ApiClient
  readonly sessionId: string
}

/** 设置页状态容器：处理加载、草稿编辑、单飞保存锁、重挂后重试拉取、防旧请求覆盖新状态。 */
export function SettingsPanel({ api, sessionId }: SettingsPanelProps): ReactElement {
  const [baseline, setBaseline] = useState<Record<string, unknown> | null>(null)
  const [draft, setDraft] = useState<ConfigDraft>({})
  const [secretInput, setSecretInput] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  const [openaiApiKeyConfigured, setOpenaiApiKeyConfigured] = useState(false)
  const [openaiApiKeyEnvSet, setOpenaiApiKeyEnvSet] = useState(false)
  const [writable, setWritable] = useState(true)
  const [configFilePath, setConfigFilePath] = useState('')
  const [automation, setAutomation] = useState<AutomationStatusView | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<SettingsActionKind>('load')
  const [banner, setBanner] = useState<SettingsBanner | null>(null)
  const [hostProviders, setHostProviders] = useState<readonly HostProviderOptionView[]>([])
  const [hostModels, setHostModels] = useState<readonly HostModelOptionView[]>([])
  const [openaiModels, setOpenaiModels] = useState<readonly string[]>([])

  // 同步门闩：用户连续点击同一按钮时，第一次进入即消费资格，控件 disabled 只是视觉反馈。
  const actionLockRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const genRef = useRef(0)
  const baselineRef = useRef<Record<string, unknown> | null>(null)
  const revisionRef = useRef('')
  const draftRef = useRef<ConfigDraft>({})
  const secretRef = useRef('')
  const clearSecretRef = useRef(false)
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const commitSnapshot = useCallback((snap: {
    values: Record<string, unknown>
    revision: string
    writable: boolean
    configFilePath: string
    openaiApiKeyConfigured: boolean
    openaiApiKeyEnvSet: boolean
    automation: AutomationStatusView | null
  }, resetDraft: boolean): void => {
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
    }
    setWritable(snap.writable)
    setConfigFilePath(snap.configFilePath)
    setOpenaiApiKeyConfigured(snap.openaiApiKeyConfigured)
    setOpenaiApiKeyEnvSet(snap.openaiApiKeyEnvSet)
    setAutomation(snap.automation)
  }, [])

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
    if (actionLockRef.current !== null) {
      // 外部显式重新加载（如冲突后用户点击「重新加载」）允许作废正在进行的加载并接管门闩。
      genRef.current += 1
    }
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
        if (reasonText !== null) setBanner({ kind: 'info', text: reasonText })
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

  const handleFieldChange = useCallback((key: string, value: string | boolean): void => {
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    setDraft(next)
  }, [])

  const handleSave = useCallback((): void => {
    if (actionLockRef.current !== null || baselineRef.current === null) return
    let patch: Record<string, unknown>
    try {
      patch = buildConfigPatch(baselineRef.current, draftRef.current, secretRef.current, clearSecretRef.current)
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : '表单数值校验失败，请检查标红字段。' })
      return
    }
    if (Object.keys(patch).length === 0) {
      setBanner({ kind: 'info', text: '没有需要保存的修改。' })
      return
    }
    if (api.updateConfig === undefined) {
      setBanner({ kind: 'error', text: '当前插件前端未绑定配置保存接口。' })
      return
    }
    actionLockRef.current = 'save'
    const gen = genRef.current
    // 立即替换上一轮的 success/error 横幅，避免新保存请求尚未返回时界面仍显示旧的成功提示。
    setBanner({ kind: 'info', text: '正在保存配置，请稍候…' })
    setBusyAction('save')
    void (async () => {
      try {
        const res = await api.updateConfig!({
          ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}),
          patch,
          ...(revisionRef.current !== '' ? { revision: revisionRef.current } : {}),
        })
        if (!mountedRef.current || gen !== genRef.current) return
        if (!res.ok) {
          const msg = res.code === 'CONFIG_CONFLICT'
            ? `${res.message}（当前未保存的修改已为你保留）`
            : `保存失败（${res.code}）：${res.message}`
          setBanner({ kind: 'error', text: msg })
          return
        }
        // 保存成功后清空密钥输入框，并从宿主重新拉取最新基线与 revision（重挂模式下自动重试等待新 fiber 就绪）。
        secretRef.current = ''
        clearSecretRef.current = false
        if (mountedRef.current) {
          setSecretInput('')
          setClearSecret(false)
        }
        // 临时释放锁前仍保持 busyAction='save' 视觉反馈，直接在这里做拉取（不走 runLoad 避免锁冲突）。
        let loaded = false
        for (let i = 0; i < (res.applied === 'reload' ? 10 : 3); i += 1) {
          if (!mountedRef.current || gen !== genRef.current) break
          const fresh = await fetchConfigWithRetry(1, gen)
          if (fresh !== null && fresh.ok) {
            commitSnapshot(fresh, true)
            loaded = true
            break
          }
          await sleep(350)
        }
        if (mountedRef.current && gen === genRef.current) {
          setBanner({ kind: 'success', text: loaded ? res.message : `${res.message}（状态正在后台刷新，可点「刷新状态」查看最新值）` })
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
  }, [api, commitSnapshot, fetchConfigWithRetry])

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
      onSecretInputChange={(v) => { secretRef.current = v; setSecretInput(v) }}
      clearSecret={clearSecret}
      onToggleClearSecret={(v) => { clearSecretRef.current = v; setClearSecret(v) }}
      openaiApiKeyConfigured={openaiApiKeyConfigured}
      openaiApiKeyEnvSet={openaiApiKeyEnvSet}
      dirtyCount={dirtyCount}
      hasReloadChanges={hasReloadChanges}
      busyAction={busyAction}
      banner={banner}
      automation={automation}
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
        setBanner({ kind: 'info', text: '已放弃未保存的修改，恢复到最近一次读取的配置。' })
      }}
      onRefreshStatus={() => {
        simpleAction('refresh-status', async () => {
          if (api.getConfig === undefined) return
          const res = await api.getConfig({ ...(sessionIdRef.current !== '' ? { sessionId: sessionIdRef.current } : {}) })
          if (!mountedRef.current || !res.ok) {
            if (mountedRef.current && !res.ok) setBanner({ kind: 'error', text: `刷新状态失败：${res.message}` })
            return
          }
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
          setBanner({ kind: 'info', text: `已加载 ${(res.providers ?? []).length} 个宿主 Provider（输入框已可下拉选择）。` })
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
          if (res.provider !== undefined) {
            // 未手填 provider 而用了默认首项查询时，回填到表单方便用户直接保存。
            const cur = fieldString(draftRef.current, 'hostProvider')
            if (cur.trim() === '') handleFieldChange('hostProvider', res.provider)
          }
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
          setBanner({ kind: list.length > 0 ? 'success' : 'info', text: list.length > 0 ? `成功拉取到 ${list.length} 个模型，「OpenAI 模型」输入框可直接下拉选择。` : '接口请求成功，但未返回模型列表（该端点可能不支持 /models，可直接手输模型 ID 后点测试连接）。' })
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
            return
          }
          setBanner({ kind: 'success', text: `${res.message} 返回样例：「${res.sample}」` })
        })
      }}
    />
  )
}
