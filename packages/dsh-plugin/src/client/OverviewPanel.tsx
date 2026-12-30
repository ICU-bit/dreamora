import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { ApiClient, AutomationStatusView, ConfigSnapshotView, ScopeOverview } from './api.js'
import { SegControl, SwitchControl, Tip } from './dm-controls.js'
import { copyTextToClipboard } from './dm-theme.js'

/**
 * 「运行状态」仪表盘 + 「精细化监控」面板（纯真实数据驱动，无任何模拟造假按钮）。
 *
 * - 基础视图：进入「运行状态」标签时读取 config-get + overview（之后每 10 秒轻量刷新）；
 * - 勾选「精细化监控」：平滑展开全部监控模块并开启 5 秒快照 diff 轮询（1 秒倒计时提示）；
 * - 离开「运行状态」标签（active=false）或取消勾选时，所有定时器立刻清理停止，不写库、不发外部请求。
 */

type FineGroup = 'all' | 'chain' | 'tools' | 'funnel' | 'cost'

interface FeedEvent {
  readonly id: number
  readonly time: string
  readonly tag: string
  readonly text: string
  readonly level: 'ok' | 'warn' | ''
}

export interface OverviewPanelProps {
  readonly api: ApiClient
  readonly sessionId: string
  readonly active: boolean
  readonly onJumpSettings: () => void
  readonly onJumpTag: (tag: string) => void
  /** 仅用于无 DOM 环境 SSR 单测注入初始快照；浏览器正常挂载不传 */
  readonly initialCfg?: ConfigSnapshotView | null
  readonly initialOv?: ScopeOverview | null
  readonly initialFineMode?: boolean
}

function num(obj: Record<string, unknown> | null | undefined, key: string, fallback = 0): number {
  const v = obj?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function str(obj: Record<string, unknown> | null | undefined, key: string, fallback = ''): string {
  const v = obj?.[key]
  return typeof v === 'string' ? v : fallback
}

function boolOf(obj: Record<string, unknown> | null | undefined, key: string): boolean {
  return obj?.[key] === true
}

function fmtClock(ms: number): string {
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

function agoText(ms: number | null | undefined, now = Date.now()): string {
  if (ms === null || ms === undefined || ms <= 0) return '未发生'
  const sec = Math.max(0, Math.round((now - ms) / 1000))
  if (sec < 5) return '刚刚'
  if (sec < 60) return `${sec} 秒前`
  return `${Math.floor(sec / 60)} 分钟前`
}

function agoMsText(ageMs: number): string {
  const sec = Math.round(Math.max(0, ageMs) / 1000)
  if (sec < 5) return '刚刚'
  if (sec < 60) return `${sec}s 前`
  return `${Math.floor(sec / 60)}m 前`
}

function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return '—'
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${n} B`
}

function percentiles(arr: readonly number[]): [number, number] {
  if (arr.length === 0) return [0, 0]
  const s = [...arr].sort((a, b) => a - b)
  const at = (p: number): number => s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] ?? 0
  return [at(0.5), at(0.95)]
}

function Sparkline({ values, seed }: { readonly values: readonly number[]; readonly seed: string }): ReactElement {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const vals = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0]
  const w = 200, h = 30
  const max = Math.max(1, ...vals)
  const min = Math.min(...vals, 0)
  const span = Math.max(1, max - min)
  const pts = vals.map((v, i) => [(i / Math.max(1, vals.length - 1)) * w, h - 3 - ((v - min) / span) * (h - 8)])
  const lineD = 'M' + pts.map(p => `${p[0]!.toFixed(1)},${p[1]!.toFixed(1)}`).join(' L')
  const areaD = `${lineD} L${w},${h} L0,${h} Z`
  const gid = `sg-${seed}-${uid}`
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.26" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaD} fill={`url(#${gid})`} />
      <path className="line" d={lineD} />
    </svg>
  )
}

interface SparkState {
  readonly cand: number[]
  readonly rec: number[]
  readonly pre: number[]
  readonly burn: number[]
}

const INITIAL_SPARK: SparkState = { cand: [], rec: [], pre: [], burn: [] }

export function OverviewPanel({ api, sessionId, active, onJumpSettings, onJumpTag, initialCfg = null, initialOv = null, initialFineMode = false }: OverviewPanelProps): ReactElement {
  const [cfg, setCfg] = useState<ConfigSnapshotView | null>(() => initialCfg)
  const [ov, setOv] = useState<ScopeOverview | null>(() => initialOv)
  const [loading, setLoading] = useState(initialCfg === null && initialOv === null)
  const [refreshing, setRefreshing] = useState(false)
  const [errMsg, setErrMsg] = useState<string | null>(null)
  const [fineMode, setFineMode] = useState(initialFineMode)
  const [fineGroup, setFineGroup] = useState<FineGroup>('all')
  const [events, setEvents] = useState<readonly FeedEvent[]>([])
  const [countdown, setCountdown] = useState(5)
  const [spark, setSpark] = useState<SparkState>(INITIAL_SPARK)
  const [copied, setCopied] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const prevAutoRef = useRef<AutomationStatusView | null>(null)
  const prevTokensRef = useRef<number | null>(null)
  const fetchingRef = useRef(false)
  const eventSeqRef = useRef(0)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const pushEvents = useCallback((items: ReadonlyArray<{ tag: string; text: string; level?: 'ok' | 'warn' | '' }>) => {
    if (items.length === 0) return
    const nowStr = fmtClock(Date.now())
    const mapped: FeedEvent[] = items.map(it => ({ id: ++eventSeqRef.current, time: nowStr, tag: it.tag, text: it.text, level: it.level ?? '' }))
    setEvents(prev => [...mapped, ...prev].slice(0, 30))
  }, [])

  const loadAll = useCallback(async (manual: boolean): Promise<void> => {
    if (fetchingRef.current) return
    fetchingRef.current = true
    if (manual) setRefreshing(true)
    try {
      const sid = sessionId !== '' ? { sessionId } : {}
      const [cfgRes, ovRes] = await Promise.all([
        api.getConfig !== undefined ? api.getConfig(sid) : Promise.resolve(null),
        api.overview(sessionId !== '' ? sessionId : undefined),
      ])
      if (!mountedRef.current) return
      if (ovRes.ok) setOv(ovRes)
      if (cfgRes !== null) {
        if (cfgRes.ok) {
          setCfg(cfgRes)
          const auto: AutomationStatusView | null = cfgRes.automation ?? (ovRes.ok ? (ovRes.automation ?? null) : null)
          const prev = prevAutoRef.current
          if (auto !== null) {
            if (prev !== null) {
              const diffs: Array<{ tag: string; text: string; level?: 'ok' | 'warn' | '' }> = []
              const ex0 = prev.extract ?? {}, ex1 = auto.extract ?? {}
              const rc0 = prev.recall ?? {}, rc1 = auto.recall ?? {}
              const gv0 = prev.governor ?? {}, gv1 = auto.governor ?? {}
              const dc = num(ex1, 'candidatesCreated') - num(ex0, 'candidatesCreated')
              if (dc > 0) diffs.push({ tag: '抽取', text: `新增 ${dc} 条有效候选记忆`, level: 'ok' })
              const dd = num(ex1, 'duplicatesSkipped') - num(ex0, 'duplicatesSkipped')
              if (dd > 0) diffs.push({ tag: '去重', text: `跳过 ${dd} 条重复候选` })
              const dp = num(rc1, 'publishedMessages') - num(rc0, 'publishedMessages')
              if (dp > 0) diffs.push({ tag: '召回', text: `触发 ${dp} 次本地记忆检索` })
              const di = num(rc1, 'injectedItems') - num(rc0, 'injectedItems')
              if (di > 0) diffs.push({ tag: '注入', text: `向上下文注入 ${di} 条记忆`, level: 'ok' })
              const dt = num(rc1, 'timeouts') - num(rc0, 'timeouts')
              if (dt > 0) diffs.push({ tag: '超时', text: `发生 ${dt} 次召回超时（已自动降级不阻塞对话）`, level: 'warn' })
              const gc = num(gv1, 'totalCallsStarted') - num(gv0, 'totalCallsStarted')
              if (gc > 0) diffs.push({ tag: '模型', text: `后台模型调用 +${gc} 次` })
              const gr = num(gv1, 'rejectedByRateLimit') - num(gv0, 'rejectedByRateLimit')
              if (gr > 0) diffs.push({ tag: '限流', text: `守卫拦截 ${gr} 次超限调用`, level: 'warn' })
              const gp = (auto.monitor?.prefixCaptures ?? 0) - (prev.monitor?.prefixCaptures ?? 0)
              if (gp > 0) diffs.push({ tag: '前缀', text: `规则前缀直接采集 ${gp} 条（0 模型调用）`, level: 'ok' })
              pushEvents(diffs)
            }
            prevAutoRef.current = auto
            setSpark((s) => {
              const ex = auto.extract ?? {}, rc = auto.recall ?? {}
              const candV = num(ex, 'candidatesCreated')
              const recV = num(rc, 'injectedItems')
              const preV = auto.monitor?.prefixCaptures ?? 0
              const tokNow = num(auto.governor, 'knownInputTokens') + num(auto.governor, 'knownOutputTokens')
              const burnDelta = prevTokensRef.current === null ? 0 : Math.max(0, tokNow - prevTokensRef.current)
              prevTokensRef.current = tokNow
              const pushCap = (arr: number[], v: number): number[] => [...(arr.length === 0 ? [v] : arr), v].slice(-20)
              return {
                cand: pushCap(s.cand, candV),
                rec: pushCap(s.rec, recV),
                pre: pushCap(s.pre, preV),
                burn: [...s.burn, burnDelta].slice(-16),
              }
            })
          }
          setErrMsg(null)
        } else {
          setErrMsg(`读取运行快照失败（${cfgRes.code}）：${cfgRes.message}`)
        }
      } else if (ovRes.ok) {
        setErrMsg(null)
      } else {
        setErrMsg(`overview 接口异常：${ovRes.code}`)
      }
    } catch (err) {
      if (mountedRef.current) setErrMsg(`运行数据请求异常：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      fetchingRef.current = false
      if (mountedRef.current) { setLoading(false); setRefreshing(false) }
    }
  }, [api, pushEvents, sessionId])

  // 首次挂载拉取一次
  useEffect(() => {
    mountedRef.current = true
    void loadAll(true)
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    }
  }, [loadAll])

  // 轮询策略：仅在「运行状态」激活标签页运行；精细化开启时 5s，关闭时 10s 轻量刷新
  useEffect(() => {
    if (!active) return undefined
    setCountdown(5)
    const periodMs = fineMode ? 5000 : 10000
    let left = 5
    const pollTimer = setInterval(() => {
      void loadAll(false)
      left = 5
      setCountdown(5)
    }, periodMs)
    const tickTimer = fineMode
      ? setInterval(() => {
          left = left <= 1 ? 5 : left - 1
          setCountdown(left)
        }, 1000)
      : null
    return () => {
      clearInterval(pollTimer)
      if (tickTimer !== null) clearInterval(tickTimer)
    }
  }, [active, fineMode, loadAll])

  const toggleFine = (next: boolean): void => {
    setFineMode(next)
    setCountdown(5)
    if (next) {
      pushEvents([{ tag: '系统', text: '已开启精细化监控 · 建立快照基线，每 5 秒对比一次增量', level: 'ok' }])
      void loadAll(false)
    }
  }

  const copyLabel = (kind: string, text: string): void => {
    void copyTextToClipboard(text).then((ok) => {
      setCopied(ok ? `${kind}:ok` : `${kind}:fail`)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(null), 1800)
    })
  }

  // 后端 automation 数据源（config-get 与 overview 双源兜底）
  const auto: AutomationStatusView | null = cfg?.automation ?? ov?.automation ?? null
  const ex = auto?.extract ?? null
  const rc = auto?.recall ?? null
  const gv = auto?.monitor ? (auto.governor ?? {}) : (auto?.governor ?? {})
  const mon = auto?.monitor ?? null
  const values = cfg?.values ?? {}
  const autoExtractMode = typeof values['autoExtract'] === 'string' ? String(values['autoExtract']) : (auto?.autoExtractMode ?? 'off')
  const autoRecallOn = typeof values['autoRecall'] === 'boolean' ? values['autoRecall'] : (auto?.autoRecallEnabled ?? false)
  const extractLabel = autoExtractMode === 'off' ? '关闭' : autoExtractMode === 'host' ? '宿主模型' : 'OpenAI 接口'
  const pausedReason = str(gv, 'pausedReason')
  const authPaused = boolOf(ex, 'authFailurePaused')
  const paused = pausedReason !== '' || authPaused

  const callsInWindow = num(gv, 'callsInWindow')
  const rateLimit = num(gv, 'rateLimitPerMinute', num(values, 'rateLimitPerMinute') || 6)
  const ratePct = Math.min(100, Math.round((callsInWindow / Math.max(1, rateLimit)) * 100))
  const inTok = num(gv, 'knownInputTokens'), outTok = num(gv, 'knownOutputTokens')
  const knownCost = num(gv, 'knownEstimatedCostUsd')
  const totalCalls = num(gv, 'totalCallsStarted')
  const budgetUsd = num(values, 'budgetUsd', num(gv, 'budgetUsd'))
  const priceIn = num(values, 'inputPricePerMillion'), priceOut = num(values, 'outputPricePerMillion')

  const memTotal = ov?.memorySummary?.total ?? 0
  const byKind = ov?.memorySummary?.byKind ?? { workspace: 0, project: 0, global: 0 }
  const topTags = ov?.memorySummary?.tags ?? []
  const candCreated = num(ex, 'candidatesCreated')
  const injectedItems = num(rc, 'injectedItems')
  const prefixCount = mon?.prefixCaptures ?? 0
  const timeoutMs = num(rc, 'timeoutMs', num(values, 'autoRecallTimeoutMs') || 150)
  const durations = Array.isArray(rc?.['recentDurationsMs']) ? (rc!['recentDurationsMs'] as readonly number[]).map(n => Number(n) || 0) : []
  const [p50, p95] = percentiles(durations)
  const ratio = p95 / Math.max(1, timeoutMs)
  const overCnt = durations.filter(ms => ms >= timeoutMs).length
  const scale = Math.max(timeoutMs, ...durations, 1)

  // 抽取状态机阶段推导（真实快照字段）
  const inFlight = num(ex, 'inFlightCount')
  const debounceRemain = num(ex, 'debounceRemainingMs')
  const queuedMsgs = num(ex, 'queuedMessages')
  const lastSuccessAt = typeof ex?.['lastSuccessAt'] === 'number' ? Number(ex['lastSuccessAt']) : null
  const phase: 'idle' | 'debounce' | 'request' | 'done' =
    inFlight > 0 ? 'request'
      : debounceRemain > 0 || queuedMsgs > 0 ? 'debounce'
        : lastSuccessAt !== null && Date.now() - lastSuccessAt < 30000 ? 'done'
          : 'idle'
  const phasePct = phase === 'request' ? 72 : phase === 'debounce' ? 42 : phase === 'done' ? 100 : 0
  const phaseText = phase === 'idle' ? '队列空闲，等待新消息' : phase === 'debounce' ? (debounceRemain > 0 ? '防抖窗口合并消息中' : '批次排队等待串行执行') : phase === 'request' ? '后台模型请求已发出' : '候选已写入并完成去重'
  const phaseRight = phase === 'debounce' && debounceRemain > 0 ? `剩余 ${(debounceRemain / 1000).toFixed(1)}s` : phase === 'request' ? `在途 ${inFlight} 个` : phase === 'done' ? '最近 30s 内有成功批次' : '—'

  const isFollowRoute = autoExtractMode === 'host' && str(values, 'hostProvider') === ''
  const localOnly = Array.isArray(values['localOnlyWorkspaceIds']) ? values['localOnlyWorkspaceIds'].map(String) : (auto?.localOnlyWorkspaceIds ?? [])
  const scopes = ov?.scopes ?? []
  const workspaceDir = ov?.workspaceDir ?? ''
  const liveKeysCount = cfg?.liveKeys.length ?? 23
  const reloadKeysCount = cfg?.reloadKeys.length ?? 5
  const backups = cfg?.backups

  const avgTok = candCreated > 0 ? Math.round((inTok + outTok) / candCreated) : 0
  const avgUsd = candCreated > 0 ? (inTok * priceIn + outTok * priceOut) / 1e6 / candCreated : 0
  const burnBars = spark.burn.length > 0 ? spark.burn : [0]
  const maxBurn = Math.max(1, ...burnBars)
  const recentBurn = Math.round(burnBars.slice(-3).reduce((a, b) => a + b, 0) / Math.min(3, burnBars.length))

  const showGroup = (g: FineGroup): string => (fineGroup === 'all' || fineGroup === g ? 'block' : 'none')

  return (
    <div className="page-wrap" data-overview-root="true">
      {/* 顶部健康横幅 */}
      <div className="ov-hero glass">
        <div className="ov-hero-glow" style={paused ? { background: 'radial-gradient(ellipse, var(--amber-soft) 0%, transparent 70%)' } : undefined} />
        <div className="ov-hero-top">
          <div className="ov-state-title">
            <div className={`pulse-orb${paused ? ' amber' : ''}`}><div className="inner" /></div>
            <div>
              <div className="ov-big-status">{paused ? '后台模型已暂停' : loading ? '正在读取状态…' : '插件运行正常'}</div>
              <div className="ov-big-sub">自动抽取：{extractLabel} · 自动召回：{autoRecallOn ? '已开启' : '已关闭'}</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <span className={`status-chip ${paused ? 'amber' : 'green'}`}><span className="dot" />{paused ? '暂停中' : '运行中'}</span>
            <div className="toggle-inline" title="展开抽取过滤漏斗、模型守卫拒绝与预算明细、工具调用、耗时红线、标签热榜与快照事件流">
              <span className="lbl" style={{ fontSize: '12px', fontWeight: 550, color: 'var(--label-1)', cursor: 'pointer', userSelect: 'none', display: 'inline-flex', alignItems: 'center', gap: '5px' }} onClick={() => toggleFine(!fineMode)}>
                精细化监控 <Tip text="勾选后展开模型路由、抽取状态机、召回耗时红线、工具调用流水、漏斗与守卫明细、范围/标签/成本分布及 5 秒快照 diff 事件流。全部来自本地接口，不写库。" />
              </span>
              <SwitchControl checked={fineMode} onChange={toggleFine} label="精细化监控" testIdAttr="1" />
            </div>
            <button type="button" className="btn btn-sm" onClick={() => { void loadAll(true) }} disabled={refreshing} data-overview-refresh="1">
              {refreshing ? '刷新中…' : '↻ 刷新状态'}
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginTop: '18px', fontSize: '11.5px', color: 'var(--label-3)' }}>
          <span>模型累计调用 <strong style={{ color: 'var(--label-2)' }}>{totalCalls}</strong> 次</span>
          <span>限流窗口 <strong style={{ color: 'var(--label-2)' }}>{callsInWindow}</strong> / {rateLimit}</span>
          <span>Token 累计 <strong style={{ color: 'var(--label-2)' }}>{inTok + outTok}</strong></span>
          <span>已知估算费用 <strong style={{ color: 'var(--label-2)' }}>${knownCost.toFixed(4)}{num(gv, 'unknownUsageCalls') > 0 ? '*' : ''}</strong></span>
          {pausedReason !== '' && <span style={{ color: 'var(--amber)' }}>暂停原因：<code>{pausedReason}</code></span>}
        </div>
      </div>

      {errMsg !== null && (
        <div className="glass" role="alert" style={{ borderRadius: '12px', padding: '10px 14px', marginBottom: '16px', color: 'var(--red)', fontSize: '12px' }}>{errMsg}</div>
      )}

      {/* 4 张 KPI 卡 */}
      <div className="kpi-grid">
        <div className="kpi-card glass">
          <div className="kpi-label">本地记忆 <span className="status-chip green" style={{ padding: '1px 7px', fontSize: '10px' }}>SQLite</span></div>
          <div className="kpi-val">{memTotal}<small style={{ fontSize: '13px', fontWeight: 500, color: 'var(--label-3)', marginLeft: '4px' }}>条</small></div>
          <div className="kpi-foot">当前工作区 {byKind.workspace} · 全局 {byKind.global} · 项目 {byKind.project}</div>
          <Sparkline values={spark.cand.length > 0 ? [memTotal, memTotal] : [0, 0]} seed="mem" />
        </div>
        <div className="kpi-card glass">
          <div className="kpi-label">抽取候选生成</div>
          <div className="kpi-val">{candCreated}</div>
          <div className="kpi-foot">去重跳过 {num(ex, 'duplicatesSkipped')} 条</div>
          <Sparkline values={spark.cand} seed="cand" />
        </div>
        <div className="kpi-card glass">
          <div className="kpi-label">自动召回注入</div>
          <div className="kpi-val">{injectedItems}<small style={{ fontSize: '13px', fontWeight: 500, color: 'var(--label-3)', marginLeft: '4px' }}>条</small></div>
          <div className="kpi-foot">触发 {num(rc, 'publishedMessages')} · 零命中 {num(rc, 'zeroHit')}</div>
          <Sparkline values={spark.rec} seed="rec" />
        </div>
        <div className="kpi-card glass">
          <div className="kpi-label">规则前缀采集</div>
          <div className="kpi-val">{prefixCount}<small style={{ fontSize: '13px', fontWeight: 500, color: 'var(--label-3)', marginLeft: '4px' }}>次</small></div>
          <div className="kpi-foot">本次运行累计 · 0 模型调用</div>
          <Sparkline values={spark.pre} seed="pre" />
        </div>
      </div>

      {/* 三列详情 */}
      <div className="ov-cols">
        <div className="stat-card glass">
          <div className="stat-card-head"><span>自动抽取详情</span><span className={`status-chip ${autoExtractMode === 'off' ? 'gray' : 'blue'}`}>{extractLabel}</span></div>
          <div className="stat-row"><span>模型成功调用</span><strong>{num(ex, 'modelCallsSucceeded')}</strong></div>
          <div className="stat-row"><span>模型调用失败</span><strong>{num(ex, 'modelErrors')}</strong></div>
          <div className="stat-row"><span>队列中会话 / 消息</span><strong>{num(ex, 'queuedSessions')} / {queuedMsgs}</strong></div>
          <div className="stat-row"><span>最近错误码</span><strong className="mono" style={{ fontSize: '11.5px' }}>{str(ex, 'lastErrorCode') || '无'}</strong></div>
        </div>

        <div className="stat-card glass">
          <div className="stat-card-head"><span>自动召回详情</span><span className={`status-chip ${autoRecallOn ? 'green' : 'gray'}`}>{autoRecallOn ? '已开启' : '已关闭'}</span></div>
          <div className="stat-row"><span>触发检索消息</span><strong>{num(rc, 'publishedMessages')}</strong></div>
          <div className="stat-row"><span>累计注入记忆</span><strong>{injectedItems}</strong></div>
          <div className="stat-row"><span>召回超时 / 报错</span><strong>{num(rc, 'timeouts')} / {num(rc, 'errors')}</strong></div>
          <div className="stat-row"><span>召回上限</span><strong style={{ fontWeight: 500, color: 'var(--label-2)' }}>≤ {num(rc, 'maxItems', num(values, 'autoRecallMaxItems') || 5)} 条 · {num(rc, 'maxChars', num(values, 'autoRecallMaxChars') || 1600)} 字</strong></div>
        </div>

        <div className="stat-card glass">
          <div className="stat-card-head"><span>模型守卫</span><span className={`status-chip ${paused ? 'amber' : 'green'}`}>{paused ? '已暂停' : '正常'}</span></div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '7px' }}><span style={{ color: 'var(--label-2)' }}>当前分钟限流窗口</span><strong>{callsInWindow} / {rateLimit}</strong></div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${ratePct}%` }} /></div>
          </div>
          <div className="stat-row" style={{ marginTop: '2px' }}><span>输入 / 输出 tokens</span><strong>{inTok} / {outTok}</strong></div>
          <div className="stat-row"><span>预算上限</span><strong>{budgetUsd > 0 ? `$${budgetUsd}` : '未限制'}</strong></div>
        </div>
      </div>

      {/* 精细化监控平滑展开面板 */}
      <div className={`acc-collapse fine-box${fineMode ? ' open' : ''}`} data-fine-collapse="1">
        <div className="acc-inner">
          <div style={{ paddingTop: '2px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
              <SegControl<FineGroup>
                groupKey="fineGroup"
                compact
                options={[['all', '全部模块'], ['chain', '实时链路'], ['tools', '工具调用'], ['funnel', '漏斗守卫'], ['cost', '分布与成本']]}
                value={fineGroup}
                onChange={setFineGroup}
              />
              <span style={{ fontSize: '11px', color: 'var(--label-3)' }}>分段筛选只看某一组，事件流始终常驻底部</span>
            </div>

            {/* chain：实时链路三卡 */}
            <div data-fine-group="chain" style={{ display: showGroup('chain') }}>
              <div className="chain-grid">
                <div className="fine-card glass">
                  <div className="fine-card-head"><span>当前模型路由追踪</span><span className="status-chip blue">实时路由</span></div>
                  <div style={{ padding: '11px 13px', borderRadius: '12px', background: 'color-mix(in srgb, var(--bg-base) 60%, transparent)', border: '1px solid var(--line-1)' }}>
                    <div style={{ fontSize: '11px', color: 'var(--label-3)', marginBottom: '4px' }}>当前会话最近使用的模型</div>
                    {mon?.currentRoute ? (
                      <>
                        <div className="mono" style={{ fontSize: '13px', fontWeight: 650, color: 'var(--label-1)', wordBreak: 'break-all' }}>{mon.currentRoute.provider}</div>
                        <div className="mono" style={{ fontSize: '12.5px', color: 'var(--brand)', marginTop: '2px' }}>{mon.currentRoute.model}</div>
                      </>
                    ) : (
                      <div style={{ fontSize: '12px', color: 'var(--label-3)', lineHeight: 1.5 }}>尚未观测到模型路由<br /><span style={{ fontSize: '11px' }}>在会话中发送一条消息后自动采集</span></div>
                    )}
                  </div>
                  <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}>
                    <span>自动抽取模型来源</span>
                    <span className={`status-chip ${autoExtractMode === 'off' ? 'gray' : autoExtractMode === 'openai' ? 'blue' : isFollowRoute ? 'amber' : 'green'}`}>
                      {autoExtractMode === 'off' ? '抽取已关闭' : autoExtractMode === 'openai' ? '独立 OpenAI 接口' : isFollowRoute ? '跟随会话回落' : '指定 Provider/Model'}
                    </span>
                  </div>
                  <div className="stat-row" style={{ padding: '3px 0' }}>
                    <span>抽取实际指向</span>
                    <strong className="mono" style={{ fontSize: '11px' }}>
                      {autoExtractMode === 'off' ? '—' : autoExtractMode === 'openai' ? (str(values, 'openaiModel') || '未填写模型') : (isFollowRoute ? (mon?.currentRoute?.model ?? '跟随会话模型') : (str(values, 'hostModel') || mon?.currentRoute?.model || '自动选择'))}
                    </strong>
                  </div>
                  <div className="fine-sec-title" style={{ marginTop: '3px' }}>最近会话路由（lastRouteBySession）</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {mon !== null && mon.recentRoutes !== undefined && mon.recentRoutes.length > 0 ? mon.recentRoutes.map(rt => (
                      <div key={rt.sessionShort} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', gap: '6px', padding: '5px 8px', borderRadius: '7px', background: 'color-mix(in srgb, var(--bg-base) 50%, transparent)' }}>
                        <span className="mono" style={{ color: 'var(--label-3)' }}>{rt.sessionShort}</span>
                        <span className="mono" style={{ fontSize: '10.5px', color: 'var(--label-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rt.provider}/{rt.model}</span>
                        <span style={{ fontSize: '10.5px', color: 'var(--label-3)', whiteSpace: 'nowrap' }}>{agoMsText(rt.ageMs)}</span>
                      </div>
                    )) : <div style={{ fontSize: '11.5px', color: 'var(--label-3)' }}>暂无会话路由记录</div>}
                  </div>
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>抽取实时状态机</span><span className={`status-chip ${autoExtractMode !== 'off' ? 'blue' : 'gray'}`}>{autoExtractMode !== 'off' ? '运行跟踪中' : '未开启'}</span></div>
                  <div className="pipe-steps">
                    <div className={`pipe-step${phase === 'idle' ? ' active' : ''}`}>空闲</div>
                    <div className={`pipe-step${phase === 'debounce' ? ' active' : ''}`}>防抖中</div>
                    <div className={`pipe-step${phase === 'request' ? ' active' : ''}`}>请求模型中</div>
                    <div className={`pipe-step${phase === 'done' ? ' done active' : ''}`}>已写入</div>
                  </div>
                  <div className="meter-item" style={{ marginTop: '2px' }}>
                    <div className="meter-top"><span>{phaseText}</span><strong>{phaseRight}</strong></div>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${phasePct}%`, transition: 'width 0.65s cubic-bezier(0.22,1,0.36,1)' }} /></div>
                  </div>
                  <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>在途模型请求 in-flight</span><strong>{inFlight} 个</strong></div>
                  <div className="stat-row" style={{ padding: '3px 0' }}><span>最老排队消息已等待</span><strong>{num(ex, 'oldestQueuedMs')} ms</strong></div>
                  <div className="stat-row" style={{ padding: '3px 0' }}><span>上次成功抽取</span><strong style={{ color: lastSuccessAt ? 'var(--green)' : 'var(--label-3)' }}>{agoText(lastSuccessAt)}</strong></div>
                  <div style={{ fontSize: '11px', color: 'var(--label-3)', lineHeight: 1.5 }}>
                    超时上限 {num(values, 'extractionTimeoutMs', 30000) / 1000}s · 防抖 {num(values, 'extractionDebounceMs', 2000)}ms
                    {autoExtractMode === 'off' && <button type="button" className="btn btn-sm btn-ghost" style={{ marginLeft: '6px', color: 'var(--brand)' }} onClick={onJumpSettings}>去开启自动抽取 →</button>}
                  </div>
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>召回耗时与超时线</span><span className="status-chip gray">近 20 次样本</span></div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '14px', flexWrap: 'wrap' }}>
                    <div><span style={{ fontSize: '11px', color: 'var(--label-3)' }}>P50 </span><strong style={{ fontSize: '18px', fontVariantNumeric: 'tabular-nums' }}>{durations.length > 0 ? p50 : '—'}</strong><small style={{ color: 'var(--label-3)', fontSize: '11px' }}> ms</small></div>
                    <div><span style={{ fontSize: '11px', color: 'var(--label-3)' }}>P95 </span><strong style={{ fontSize: '18px', fontVariantNumeric: 'tabular-nums', color: ratio >= 0.8 && durations.length > 0 ? 'var(--amber)' : 'var(--label-1)' }}>{durations.length > 0 ? p95 : '—'}</strong><small style={{ color: 'var(--label-3)', fontSize: '11px' }}> ms</small></div>
                    <span className={`status-chip ${durations.length === 0 ? 'gray' : overCnt > 0 || ratio >= 0.8 ? 'amber' : 'green'}`} style={{ marginLeft: 'auto', fontSize: '10.5px' }}>
                      {durations.length === 0 ? '发消息即采集' : overCnt > 0 ? `样本含 ${overCnt} 次超时` : ratio >= 0.8 ? `P95 达阈值 ${Math.round(ratio * 100)}% · 建议上调` : `P95 低于阈值 ${Math.round((1 - ratio) * 100)}%`}
                    </span>
                  </div>
                  <div className="hist-box">
                    <div className="hist-limit" style={{ bottom: `${Math.min(100, (timeoutMs / scale) * 100)}%` }}><span className="hist-limit-lbl">超时红线 {timeoutMs}ms</span></div>
                    <div className="hist-bars">
                      {durations.length > 0
                        ? durations.map((ms, idx) => <div key={idx} className={`hist-bar${ms >= timeoutMs ? ' over' : ms >= timeoutMs * 0.75 ? ' warm' : ''}`} style={{ height: `${Math.min(100, Math.max(3, (ms / scale) * 100))}%` }} title={`${ms}ms`} />)
                        : Array.from({ length: 20 }, (_, i) => <div key={i} className="hist-bar empty" style={{ height: '8%' }} />)}
                    </div>
                  </div>
                  <div className="stat-row" style={{ borderTop: 'none', padding: '4px 0 0' }}><span>超时后行为</span><strong style={{ fontWeight: 500, fontSize: '11px', color: 'var(--label-2)' }}>本轮直接降级不注入，不阻塞对话</strong></div>
                </div>
              </div>
            </div>

            {/* tools：5 个记忆工具真实调用统计与流水 */}
            <div data-fine-group="tools" style={{ display: showGroup('tools') }}>
              <div className="fine-card glass" style={{ marginBottom: '14px' }}>
                <div className="fine-card-head">
                  <span>记忆工具调用监控 <Tip text="统计模型主动发起的 dreamora_search / save / correct / forget / source 工具调用。区分「模型口头答应但没调工具」与「调了工具但被参数/权限校验拒绝」，直接指导真机测试。只记结果码，不记正文。" /></span>
                  <span className="status-chip green">5 个工具已注册</span>
                </div>
                <div className="tool-grid">
                  {(mon?.tools ?? [
                    { name: 'dreamora_search', calls: 0, succeeded: 0, failed: 0, lastAt: null },
                    { name: 'dreamora_save', calls: 0, succeeded: 0, failed: 0, lastAt: null },
                    { name: 'dreamora_correct', calls: 0, succeeded: 0, failed: 0, lastAt: null },
                    { name: 'dreamora_forget', calls: 0, succeeded: 0, failed: 0, lastAt: null },
                    { name: 'dreamora_source', calls: 0, succeeded: 0, failed: 0, lastAt: null },
                  ]).map(t => (
                    <div className="tool-mini" key={t.name}>
                      <div className="tool-name">{t.name.replace('dreamora_', '')}</div>
                      <div className="tool-num">{t.calls}</div>
                      <div className="tool-sub">成功率 {t.calls ? Math.round((t.succeeded / t.calls) * 100) : 100}% · {t.lastAt ? agoText(t.lastAt) : '未调用'}</div>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: '11.5px', color: 'var(--label-3)', marginTop: '4px' }}>在会话里让模型记一条 / 查一条记忆后，勾选保持打开约 5 秒内自动刷新</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  {mon !== null && mon.recentToolLogs !== undefined && mon.recentToolLogs.length > 0 ? mon.recentToolLogs.map((l, i) => (
                    <div className="tool-log-row" key={`${l.at}-${i}`}>
                      <span className="tl-time mono">{fmtClock(l.at)}</span>
                      <span className="mono" style={{ fontSize: '11.5px', color: l.ok ? 'var(--label-1)' : 'var(--amber)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.tool}</span>
                      <span className={`status-chip ${l.ok ? 'green' : 'amber'}`} style={{ fontSize: '10px', justifyContent: 'center' }}>{l.code}</span>
                      <span style={{ color: 'var(--label-2)', fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.summary}</span>
                    </div>
                  )) : (
                    <div style={{ fontSize: '12px', color: 'var(--label-3)', padding: '8px 4px' }}>暂无工具调用记录。模型调用 dreamora_* 工具后，这里会显示调用时间与结果码。</div>
                  )}
                </div>
              </div>
            </div>

            {/* funnel：漏斗守卫 4 张细化卡 */}
            <div data-fine-group="funnel" style={{ display: showGroup('funnel') }}>
              <div className="fine-grid">
                <div className="fine-card glass">
                  <div className="fine-card-head"><span>抽取漏斗与队列</span><span className={`status-chip ${ex !== null ? 'blue' : 'gray'}`}>{ex !== null ? 'extract 快照' : '未挂载'}</span></div>
                  {ex === null ? (
                    <div style={{ padding: '20px 12px', textAlign: 'center', fontSize: '12.5px', color: 'var(--label-3)' }}>
                      自动抽取当前未挂载（autoExtract = {autoExtractMode}）<br />
                      <button type="button" className="btn btn-sm" style={{ marginTop: '10px' }} onClick={onJumpSettings}>去开启自动抽取 →</button>
                    </div>
                  ) : (() => {
                    const funnelItems: ReadonlyArray<readonly [string, number, string]> = [
                      ['低信号过滤', num(ex, 'lowSignalSkipped'), 'var(--bg-layer-3)'],
                      ['去重跳过', num(ex, 'duplicatesSkipped'), 'var(--brand)'],
                      ['墓碑/冲突跳过', num(ex, 'tombstoneOrConflictSkipped'), 'var(--purple)'],
                      ['敏感/非法拦截', num(ex, 'invalidOrSensitiveSkipped'), 'var(--red)'],
                      ['限流延后入队', num(ex, 'rateLimitDeferrals'), 'var(--amber)'],
                      ['队列溢出丢弃', num(ex, 'overflowDropped'), '#ff8a5c'],
                      ['删库/撤权作废', num(ex, 'invalidatedAfterDeleteOrRevoke'), '#7f8ea3'],
                    ]
                    const filterTotal = funnelItems.reduce((s, x) => s + x[1], 0)
                    const funnelScale = Math.max(1, candCreated + filterTotal)
                    return (
                      <>
                        <div className="fine-sec-title">候选产出与过滤去向</div>
                        <div className="funnel-track">
                          <div className="funnel-seg" style={{ width: `${(candCreated / funnelScale) * 100}%`, background: 'var(--green)' }} title={`有效候选 ${candCreated}`} />
                          {funnelItems.map(([label, n, c]) => <div key={label} className="funnel-seg" style={{ width: `${(n / funnelScale) * 100}%`, background: c }} title={`${label} ${n}`} />)}
                        </div>
                        <div className="funnel-legend">
                          <div className="funnel-item"><span className="lbl"><i className="funnel-dot" style={{ background: 'var(--green)' }} />有效候选生成</span><strong>{candCreated}</strong></div>
                          {funnelItems.map(([label, n, c]) => <div className="funnel-item" key={label}><span className="lbl"><i className="funnel-dot" style={{ background: c }} />{label}</span><strong>{n}</strong></div>)}
                        </div>
                        <div className="fine-sec-title" style={{ marginTop: '4px' }}>队列与解析健康度</div>
                        <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>排队会话 / 消息</span><strong>{num(ex, 'queuedSessions')} / {queuedMsgs}</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>累计入队批次</span><strong>{num(ex, 'enqueuedBatches')}</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>输出解析失败</span><strong style={{ color: num(ex, 'parseErrors') > 0 ? 'var(--amber)' : 'inherit' }}>{num(ex, 'parseErrors')}</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>认证异常暂停</span><span className={`status-chip ${authPaused ? 'amber' : 'green'}`}>{authPaused ? '已触发' : '正常'}</span></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>最近错误码</span><strong className="mono" style={{ fontSize: '11px' }}>{str(ex, 'lastErrorCode') || '无'}</strong></div>
                      </>
                    )
                  })()}
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>模型守卫调用与预算</span><span className={`status-chip ${str(gv, 'modelKind') === 'host' ? 'blue' : 'green'}`}>{str(gv, 'modelKind') || 'host'}</span></div>
                  {(() => {
                    const started = num(gv, 'totalCallsStarted')
                    const succ = num(gv, 'totalCallsSucceeded')
                    const successRate = started ? Math.round((succ / started) * 100) : 100
                    const ioTotal = Math.max(1, inTok + outTok)
                    const inPct = Math.round((inTok / ioTotal) * 100)
                    const rejRate = num(gv, 'rejectedByRateLimit'), rejBudget = num(gv, 'rejectedByBudget'), rejRevoke = num(gv, 'rejectedByRevocation')
                    const rejectTotal = Math.max(1, rejRate + rejBudget + rejRevoke)
                    const estNull = gv['estimatedCostUsd'] === null && started > 0
                    const costLabel = estNull ? '含未计价调用 · 总额未知' : `$${knownCost.toFixed(4)}`
                    const pauseLabel = pausedReason === 'budget-exceeded' ? '预算超支暂停' : pausedReason === 'cost-unknown' ? '费用不可知暂停' : '未暂停'
                    return (
                      <>
                        <div className="meter-item">
                          <div className="meter-top"><span>模型调用成功率（{succ} 成功 / {num(gv, 'totalCallsFailed')} 失败）</span><strong>{successRate}%</strong></div>
                          <div className="bar-track"><div className="bar-fill" style={{ width: `${successRate}%`, background: 'linear-gradient(90deg, var(--green), #63e6a8)' }} /></div>
                        </div>
                        <div className="meter-item">
                          <div className="meter-top"><span>Token 构成（入 {inTok} / 出 {outTok}）</span><strong>{inPct}% 输入</strong></div>
                          <div className="funnel-track"><div className="funnel-seg" style={{ width: `${inPct}%`, background: 'var(--brand)' }} /><div className="funnel-seg" style={{ width: `${100 - inPct}%`, background: 'var(--purple)' }} /></div>
                        </div>
                        <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>未上报 Token 用量调用</span><strong title="供应商未返回 usage 时单独计数，不当作 0 token">{num(gv, 'unknownUsageCalls')} 次</strong></div>
                        <div className="fine-sec-title" style={{ marginTop: '4px' }}>守卫拦截原因</div>
                        <div className="funnel-track">
                          <div className="funnel-seg" style={{ width: `${(rejRate / rejectTotal) * 100}%`, background: 'var(--amber)' }} />
                          <div className="funnel-seg" style={{ width: `${(rejBudget / rejectTotal) * 100}%`, background: 'var(--red)' }} />
                          <div className="funnel-seg" style={{ width: `${(rejRevoke / rejectTotal) * 100}%`, background: 'var(--purple)' }} />
                        </div>
                        <div className="funnel-legend" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                          <div className="funnel-item"><span className="lbl"><i className="funnel-dot" style={{ background: 'var(--amber)' }} />限流拒绝</span><strong>{rejRate}</strong></div>
                          <div className="funnel-item"><span className="lbl"><i className="funnel-dot" style={{ background: 'var(--red)' }} />预算拒绝</span><strong>{rejBudget}</strong></div>
                          <div className="funnel-item"><span className="lbl"><i className="funnel-dot" style={{ background: 'var(--purple)' }} />撤权拒绝</span><strong>{rejRevoke}</strong></div>
                        </div>
                        <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>预算上限 / 80% 预警</span><strong>{budgetUsd > 0 ? `$${budgetUsd}` : '未限制'} · <span style={{ color: boolOf(gv, 'budgetWarning80') ? 'var(--amber)' : 'var(--label-3)' }}>{boolOf(gv, 'budgetWarning80') ? '已触发' : '未触发'}</span></strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>估算费用 / 守卫状态</span><strong style={{ fontSize: '11.5px' }}>{costLabel} · {pauseLabel}</strong></div>
                      </>
                    )
                  })()}
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>召回质量与延迟预算</span><span className={`status-chip ${autoRecallOn ? 'green' : 'gray'}`}>{autoRecallOn ? '已开启' : '未开启'}</span></div>
                  {(() => {
                    const pub = num(rc, 'publishedMessages')
                    const hitRate = pub ? Math.round(((pub - num(rc, 'zeroHit')) / pub) * 100) : 0
                    const avgInject = pub ? (injectedItems / pub).toFixed(1) : '0.0'
                    return (
                      <>
                        <div className="meter-item">
                          <div className="meter-top"><span>召回命中率（触发 {pub} 次 / 零命中 {num(rc, 'zeroHit')} 次）</span><strong>{hitRate}%</strong></div>
                          <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.min(100, Math.max(0, hitRate))}%` }} /></div>
                        </div>
                        <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>平均每次注入</span><strong>{avgInject} 条（上限 ≤ {num(rc, 'maxItems', 5)} 条）</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>零命中次数</span><strong>{num(rc, 'zeroHit')}</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>会话内重复召回跳过</span><strong>{num(rc, 'duplicateSkipped')}</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>召回超时次数</span><strong style={{ color: num(rc, 'timeouts') > 0 ? 'var(--amber)' : 'inherit' }}>{num(rc, 'timeouts')} 次（超时阈值 {timeoutMs}ms）</strong></div>
                        <div className="stat-row" style={{ padding: '3px 0' }}><span>召回错误 / 字符预算</span><strong>{num(rc, 'errors')} / {num(rc, 'maxChars', 1600)} 字</strong></div>
                      </>
                    )
                  })()}
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>作用域、隔离与生效方式</span><span className="status-chip gray">overview</span></div>
                  <div className="fine-sec-title">当前会话可用范围（overview.scopes）</div>
                  <div className="chip-list">
                    {scopes.length > 0 ? scopes.map(s => <span key={`${s.kind}-${s.label}`} className="code-chip">{s.kind} · {s.label}</span>) : <span className="code-chip">workspace · 当前工作区</span>}
                  </div>
                  <div className="fine-sec-title" style={{ marginTop: '4px' }}>工作区与存储路径</div>
                  <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0', alignItems: 'center' }}>
                    <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>workspaceDir</span>
                    <code className="mono" style={{ fontSize: '11px', color: 'var(--label-1)', wordBreak: 'break-all', textAlign: 'right' }}>{workspaceDir || '—'}</code>
                  </div>
                  <div className="stat-row" style={{ padding: '3px 0' }}><span>管理端口隔离鉴权</span><strong style={{ fontSize: '11.5px' }}>仅主会话 SessionId 可读</strong></div>
                  <div className="fine-sec-title" style={{ marginTop: '4px' }}>本地隔离工作区完整名单（localOnlyWorkspaceIds）</div>
                  {localOnly.length > 0
                    ? <div className="chip-list">{localOnly.map(id => <span className="code-chip" key={id} style={{ color: 'var(--green)', background: 'var(--green-soft)' }}>{id}</span>)}</div>
                    : <div style={{ fontSize: '12px', color: 'var(--label-3)' }}>未设置隔离名单 · 所有工作区按当前模型配置路由</div>}
                  <div className="fine-sec-title" style={{ marginTop: '4px' }}>配置热生效划分（config-get）</div>
                  <div className="stat-row" style={{ borderTop: 'none', padding: '3px 0' }}><span>实时生效（volatile）</span><strong>{liveKeysCount} 项 · 改完即生效</strong></div>
                  <div className="stat-row" style={{ padding: '3px 0' }}><span>自动重载（reload）</span><strong>{reloadKeysCount} 项 · 自动重载插件</strong></div>
                </div>
              </div>
            </div>

            {/* cost：分布、标签、成本与自动备份 */}
            <div data-fine-group="cost" style={{ display: showGroup('cost') }}>
              <div className="fine-grid">
                <div className="fine-card glass">
                  <div className="fine-card-head"><span>记忆范围分布与标签热榜</span><span className="status-chip gray">精确统计</span></div>
                  {(() => {
                    const totalScope = Math.max(1, byKind.workspace + byKind.project + byKind.global)
                    const defs = [['当前工作区', byKind.workspace, 'var(--brand)'], ['项目范围', byKind.project, 'var(--green)'], ['全局范围', byKind.global, 'var(--purple)']] as const
                    return (
                      <>
                        <div className="funnel-track" style={{ height: '8px' }}>
                          {defs.map(d => <div key={d[0]} className="funnel-seg" style={{ width: `${(d[1] / totalScope) * 100}%`, background: d[2] }} />)}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px' }}>
                          {defs.map(d => <span key={d[0]} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: 'var(--label-2)' }}><i className="funnel-dot" style={{ background: d[2] }} />{d[0]} <strong style={{ color: 'var(--label-1)' }}>{d[1]}</strong></span>)}
                        </div>
                        <div className="fine-sec-title" style={{ marginTop: '4px' }}>高频标签 Top 8 · 点击跳转「记忆管理」自动过滤</div>
                        <div className="tag-cloud">
                          {topTags.length > 0 ? topTags.map(([tag, n]) => (
                            <button key={tag} type="button" className="tag-cloud-chip" data-tag-jump={tag} onClick={() => onJumpTag(tag)}><span>{tag}</span><b>{n}</b></button>
                          )) : <span style={{ fontSize: '12px', color: 'var(--label-3)' }}>暂无标签统计</span>}
                        </div>
                      </>
                    )
                  })()}
                </div>

                <div className="fine-card glass">
                  <div className="fine-card-head"><span>Token 燃烧速率与单条成本</span><span className="status-chip blue">内存采样</span></div>
                  <div style={{ display: 'flex', gap: '22px', alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <div><div style={{ fontSize: '11px', color: 'var(--label-3)' }}>每条候选均摊 token</div><div style={{ fontSize: '21px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{avgTok}<small style={{ fontSize: '12px', fontWeight: 500, color: 'var(--label-3)' }}> tok</small></div></div>
                    <div><div style={{ fontSize: '11px', color: 'var(--label-3)' }}>折合美元</div><div style={{ fontSize: '20px', fontWeight: 700, color: priceIn > 0 || priceOut > 0 ? 'var(--green)' : 'var(--label-3)' }}>{priceIn > 0 || priceOut > 0 ? `$${avgUsd.toFixed(5)}` : '未填单价'}</div></div>
                    <div style={{ marginLeft: 'auto', textAlign: 'right' }}><div style={{ fontSize: '11px', color: 'var(--label-3)' }}>近窗口均耗增量</div><div className="mono" style={{ fontSize: '12.5px', color: 'var(--label-1)', fontWeight: 600 }}>{recentBurn} tok/窗</div></div>
                  </div>
                  <div className="burn-bars">
                    {burnBars.map((v, i) => <div key={i} className="burn-bar" style={{ height: `${Math.max(5, (v / maxBurn) * 100)}%` }} title={`窗口增量 ${v} tokens`} />)}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--label-3)', marginTop: '-4px' }}><span>最早</span><span>采样窗口 →</span><span>当前</span></div>
                  <div className="stat-row" style={{ borderTop: '1px solid var(--line-1)', padding: '7px 0 0' }}><span>预算护栏与已知花费</span><strong style={{ fontSize: '11.5px', color: budgetUsd > 0 ? 'var(--green)' : 'var(--label-3)' }}>{budgetUsd > 0 ? `上限 $${budgetUsd} · 已计 $${knownCost.toFixed(4)}` : '未设预算上限（0 = 不限）'}</strong></div>
                </div>

                <div className="fine-card glass" style={{ gridColumn: '1 / -1' }}>
                  <div className="fine-card-head">
                    <span>配置自动备份与存储文件</span>
                    <span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <span className="status-chip green">累计 {backups?.total ?? 0} 份备份</span>
                      {backups !== undefined && (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => copyLabel('backup', backups.backupDir)}>
                          {copied === 'backup:ok' ? '✓ 路径已复制' : copied === 'backup:fail' ? '复制失败' : '复制备份目录路径'}
                        </button>
                      )}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '18px', alignItems: 'start' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div className="stat-row" style={{ borderTop: 'none', padding: '2px 0' }}><span>memory.sqlite 大小</span><strong>{fmtBytes(mon?.dbSizeBytes)}</strong></div>
                      <div className="stat-row" style={{ padding: '2px 0' }}><span>备份触发时机</span><strong style={{ fontWeight: 500, fontSize: '11.5px', color: 'var(--label-2)' }}>每次写入配置前自动备份</strong></div>
                      <div className="stat-row" style={{ padding: '2px 0', alignItems: 'center' }}><span style={{ whiteSpace: 'nowrap' }}>备份目录</span><code className="mono" style={{ fontSize: '10.5px', color: 'var(--label-2)', textAlign: 'right', wordBreak: 'break-all' }}>{backups?.backupDir ?? '%LOCALAPPDATA%\\Dreamora\\config-backups'}</code></div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                      {backups !== undefined && backups.items.length > 0 ? backups.items.map((b, i) => (
                        <div key={b.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '6px 10px', borderRadius: '8px', background: 'color-mix(in srgb, var(--bg-base) 55%, transparent)', fontSize: '11.5px' }}>
                          <span className="mono" style={{ fontSize: '11px', color: 'var(--label-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                          <span style={{ color: i === 0 ? 'var(--green)' : 'var(--label-3)', whiteSpace: 'nowrap' }}>{i === 0 ? '最近 · ' : ''}{new Date(b.mtimeMs).toLocaleString('zh-CN', { hour12: false })}</span>
                        </div>
                      )) : <div style={{ fontSize: '12px', color: 'var(--label-3)', padding: '6px 4px' }}>保存过一次配置修改后，这里会显示自动生成的 YAML 备份。</div>}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 实时指标事件流（常驻底部） */}
            <div className="fine-card glass" style={{ marginBottom: '16px' }}>
              <div className="fine-card-head">
                <span>实时指标事件流 <Tip text="每 5 秒读取一次本地 automation 快照并与上一次对比（diff），把字段增量翻译成可读事件。仅在内存保留最近 30 条，不写库、不发外部网络。" /></span>
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 400, fontSize: '11.5px', color: 'var(--label-3)' }}>
                  <span className="dot" style={{ color: 'var(--green)' }} /><span>{`下次轮询 ${countdown}s`}</span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => { void loadAll(true) }}>立即采样</button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEvents([])}>清空</button>
                </span>
              </div>
              <div className="feed-list" data-feed-list="1">
                {events.length === 0 ? (
                  <div style={{ fontSize: '12px', color: 'var(--label-3)', padding: '8px 4px' }}>等待指标变化… 对话中产生召回、前缀写入、工具调用或后台抽取后，这里会自动追加增量事件。</div>
                ) : events.map(ev => (
                  <div className="feed-item" key={ev.id}>
                    <span className="feed-time mono">{ev.time}</span>
                    <span className={`feed-tag${ev.level === 'warn' ? ' warn' : ev.level === 'ok' ? ' ok' : ''}`}>{ev.tag}</span>
                    <span style={{ color: 'var(--label-1)' }}>{ev.text}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 底部存储条 */}
      <div className="storage-bar glass">
        <div className="storage-item">
          <span>数据库</span>
          <code className="mono" style={{ color: 'var(--label-1)' }}>{mon?.dbFilePath || str(values, 'databasePath') || '%LOCALAPPDATA%\\Dreamora\\memory.sqlite'}</code>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => copyLabel('db', mon?.dbFilePath || str(values, 'databasePath') || '%LOCALAPPDATA%\\Dreamora\\memory.sqlite')}>
            {copied === 'db:ok' ? '✓ 已复制' : '复制路径'}
          </button>
        </div>
        <div className="storage-item">
          <span>隔离工作区：<strong style={{ color: 'var(--label-1)' }}>{localOnly.length ? `${localOnly.length} 个` : '未设置'}</strong></span>
          <span>模型工具：<strong style={{ color: 'var(--label-1)' }}>5 个已注册</strong></span>
        </div>
      </div>
    </div>
  )
}
