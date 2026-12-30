import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import { SettingsPanel } from './SettingsPanel.js'
import { OverviewPanel } from './OverviewPanel.js'
import { DREAMORA_CSS, detectHostTheme } from './dm-theme.js'
import {
  formatTagText,
  parseTagText,
  type ApiClient,
  type ApiFailureView,
  type ImportPreviewResultView,
  type MemoryItemView,
  type ScopeOptionView,
  type ScopeSelectorView,
} from './api'

/**
 * Memory Center styles use only DSH theme custom properties (with safe fallbacks) so
 * both dark and light themes work without any CSS loader or external icon package.
 */
const S = {
  page: {
    height: '100%',
    overflowY: 'auto',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    padding: '20px 24px',
    boxSizing: 'border-box',
    fontSize: '14px',
    lineHeight: 1.5,
  } as CSSProperties,
  inner: { maxWidth: '1120px', margin: '0 auto' } as CSSProperties,
  headerRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } as CSSProperties,
  title: { margin: 0, fontSize: '20px', fontWeight: 600 } as CSSProperties,
  muted: { color: 'var(--dsw-alias-label-secondary, #656d76)', fontSize: '13px' } as CSSProperties,
  subtle: { color: 'var(--dsw-alias-label-tertiary, #8c959f)', fontSize: '12px' } as CSSProperties,
  card: {
    background: 'var(--dsw-alias-bg-layer-1, #f6f8fa)',
    border: '1px solid var(--dsw-alias-border-l1, #d0d7de)',
    borderRadius: 'var(--dsw-radius-md, 8px)',
    padding: '12px 14px',
    marginTop: '10px',
  } as CSSProperties,
  btn: {
    cursor: 'pointer',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '5px 12px',
    fontSize: '13px',
  } as CSSProperties,
  btnPrimary: {
    cursor: 'pointer',
    border: '1px solid transparent',
    background: 'var(--dsw-alias-state-business-primary, #0969da)',
    color: '#ffffff',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '6px 14px',
    fontSize: '13px',
    fontWeight: 500,
  } as CSSProperties,
  btnDanger: {
    cursor: 'pointer',
    border: '1px solid #cf222e',
    background: 'transparent',
    color: '#cf222e',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '5px 12px',
    fontSize: '13px',
  } as CSSProperties,
  btnActive: {
    cursor: 'pointer',
    border: '1px solid var(--dsw-alias-state-business-primary, #0969da)',
    background: 'var(--dsw-alias-interactive-bg-hover, rgba(9,105,218,0.08))',
    color: 'var(--dsw-alias-state-business-primary, #0969da)',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '5px 12px',
    fontSize: '13px',
    fontWeight: 600,
  } as CSSProperties,
  input: {
    width: '100%',
    boxSizing: 'border-box',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '7px 10px',
    fontSize: '14px',
    fontFamily: 'inherit',
  } as CSSProperties,
  textarea: {
    width: '100%',
    boxSizing: 'border-box',
    minHeight: '72px',
    resize: 'vertical',
    border: '1px solid var(--dsw-alias-border-l2, #d0d7de)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f2328)',
    borderRadius: 'var(--dsw-radius-md, 6px)',
    padding: '8px 10px',
    fontSize: '14px',
    fontFamily: 'inherit',
  } as CSSProperties,
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as CSSProperties,
  tag: {
    display: 'inline-block',
    border: '1px solid var(--dsw-alias-border-l1, #d0d7de)',
    borderRadius: '10px',
    padding: '0 8px',
    fontSize: '12px',
    color: 'var(--dsw-alias-label-secondary, #656d76)',
  } as CSSProperties,
  quote: {
    marginTop: '6px',
    padding: '8px 10px',
    borderLeft: '3px solid var(--dsw-alias-state-business-primary, #0969da)',
    background: 'var(--dsw-alias-bg-base, #ffffff)',
    whiteSpace: 'pre-wrap',
    fontSize: '13px',
  } as CSSProperties,
  errorBox: {
    marginTop: '12px',
    padding: '10px 12px',
    borderRadius: 'var(--dsw-radius-md, 8px)',
    border: '1px solid #cf222e',
    color: '#cf222e',
  } as CSSProperties,
  infoBox: {
    marginTop: '12px',
    padding: '10px 12px',
    borderRadius: 'var(--dsw-radius-md, 8px)',
    border: '1px solid var(--dsw-alias-border-l1, #d0d7de)',
  } as CSSProperties,
} as const

export interface BannerState {
  readonly kind: 'info' | 'error'
  readonly text: string
}

/** Pure presentational view: all state and callbacks are supplied via props (SSR/unit-test friendly). */
export interface MemoryCenterViewProps {
  readonly loading: boolean
  readonly scopes: readonly ScopeOptionView[]
  readonly activeScopeKey: string
  readonly workspaceDir: string
  readonly memories: readonly MemoryItemView[]
  readonly query: string
  readonly searchMode: 'substring' | 'words'
  readonly newBody: string
  readonly newTags: string
  readonly editingId: string | null
  readonly editBody: string
  readonly editTags: string
  readonly confirmingDeleteId: string | null
  readonly expandedSourcesId: string | null
  readonly sourceTexts: Readonly<Record<string, string>>
  readonly sourceErrors: Readonly<Record<string, string>>
  readonly banner: BannerState | null
  readonly importPreview: ImportPreviewResultView | null
  readonly busy: boolean
  readonly onSelectScope: (key: string) => void
  readonly onQueryChange: (q: string) => void
  readonly onSearchModeChange: (mode: 'substring' | 'words') => void
  readonly onSearch: () => void
  readonly onClearQuery: () => void
  readonly onRefresh: () => void
  readonly onNewBodyChange: (v: string) => void
  readonly onNewTagsChange: (v: string) => void
  readonly onCreate: () => void
  readonly onStartEdit: (m: MemoryItemView) => void
  readonly onCancelEdit: () => void
  readonly onEditBodyChange: (v: string) => void
  readonly onEditTagsChange: (v: string) => void
  readonly onSaveEdit: (m: MemoryItemView) => void
  readonly onAskDelete: (memoryId: string | null) => void
  readonly onConfirmDelete: (m: MemoryItemView) => void
  readonly onToggleSources: (memoryId: string) => void
  readonly onReadSource: (m: MemoryItemView, sourceId: string) => void
  readonly onExport: (format: 'json' | 'markdown') => void
  readonly onPreviewImportText: (text: string) => void
  readonly onConfirmImport: () => void
  readonly onDismissImport: () => void
}

function sourceKey(memoryId: string, sourceId: string): string {
  return `${memoryId}::${sourceId}`
}

function scopeKeyOf(option: ScopeOptionView): string {
  return option.kind === 'project' && option.selector.repoDir !== undefined
    ? `project:${option.selector.repoDir}`
    : option.kind
}

export function MemoryCenterView(props: MemoryCenterViewProps): ReactElement {
  const p = props
  return (
    <div style={S.page} data-testid="dreamora-memory-center">
      <div style={S.inner}>
        <div style={S.headerRow}>
          <div>
            <h2 style={S.title}>记忆中心 · Dreamora Memory</h2>
            <div style={S.muted}>纯本地读写，不调用模型；仅主会话可访问。选择范围后浏览、搜索、更正或查看原话来源。</div>
            {p.workspaceDir !== '' && <div style={S.subtle}>当前工作区目录：{p.workspaceDir}</div>}
          </div>
          <button type="button" style={S.btn} onClick={p.onRefresh} disabled={p.busy}>
            {p.loading ? '加载中…' : '刷新列表'}
          </button>
        </div>

        <div style={{ ...S.row, marginTop: '12px' }} role="group" aria-label="记忆范围">
          {p.scopes.map((opt) => {
            const key = scopeKeyOf(opt)
            return (
              <button
                key={key}
                type="button"
                data-scope-key={key}
                style={p.activeScopeKey === key ? S.btnActive : S.btn}
                onClick={() => p.onSelectScope(key)}
              >
                {opt.label}
              </button>
            )
          })}
        </div>

        {p.banner !== null && (
          <div style={p.banner.kind === 'error' ? S.errorBox : S.infoBox} data-banner-kind={p.banner.kind} role="status">
            {p.banner.text}
          </div>
        )}

        <div style={{ ...S.row, marginTop: '14px', flexWrap: 'nowrap' }}>
          <input
            type="search"
            style={{ ...S.input, flex: 1 }}
            placeholder="搜索记忆正文（支持中文，本地全文检索）…"
            value={p.query}
            onChange={(e) => p.onQueryChange(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') p.onSearch()
            }}
          />
          <select
            aria-label="搜索方式"
            style={{ ...S.btn, background: 'var(--dsw-alias-bg-base, #ffffff)' }}
            value={p.searchMode}
            onChange={(e) => p.onSearchModeChange(e.currentTarget.value === 'words' ? 'words' : 'substring')}
          >
            <option value="substring">包含子串</option>
            <option value="words">分词全含</option>
          </select>
          <button type="button" style={S.btnPrimary} onClick={p.onSearch} disabled={p.busy}>
            搜索
          </button>
          <button type="button" style={S.btn} onClick={p.onClearQuery} disabled={p.busy || (p.query === '' && p.memories.length >= 0)}>
            显示全部
          </button>
        </div>

        <div style={S.card}>
          <div style={{ fontWeight: 600, marginBottom: '6px' }}>手动新增一条记忆</div>
          <textarea
            style={S.textarea}
            placeholder="正文（1–2000 字，请勿写入密钥或密码）"
            value={p.newBody}
            onChange={(e) => p.onNewBodyChange(e.currentTarget.value)}
          />
          <div style={{ ...S.row, marginTop: '8px', flexWrap: 'nowrap' }}>
            <input
              type="text"
              style={S.input}
              placeholder="标签（可选，中英文逗号分隔，最多 32 个）"
              value={p.newTags}
              onChange={(e) => p.onNewTagsChange(e.currentTarget.value)}
            />
            <button type="button" style={{ ...S.btnPrimary, whiteSpace: 'nowrap' }} onClick={p.onCreate} disabled={p.busy}>
              新增记忆
            </button>
          </div>
        </div>

        <div style={{ marginTop: '16px' }}>
          <div style={S.muted}>当前列表 {p.memories.length} 条</div>
          {p.memories.length === 0 && !p.loading && (
            <div style={{ ...S.card, color: 'var(--dsw-alias-label-secondary, #656d76)' }}>
              当前范围和筛选条件下暂无记忆。可用上方「手动新增」直接写入，或在对话中发送「记住：……」。
            </div>
          )}
          {p.memories.map((m) => {
            const isEditing = p.editingId === m.memoryId
            const sourcesOpen = p.expandedSourcesId === m.memoryId
            return (
              <div key={m.memoryId} style={S.card} data-memory-id={m.memoryId} data-revision={m.revision}>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '15px' }}>{m.body}</div>
                <div style={{ ...S.row, marginTop: '8px' }}>
                  {m.tags.map((tag) => (
                    <span key={tag} style={S.tag}>
                      {tag}
                    </span>
                  ))}
                  <span style={S.subtle}>版本 v{m.revision}</span>
                </div>
                <div style={{ ...S.row, marginTop: '10px' }}>
                  {!isEditing && (
                    <button type="button" style={S.btn} onClick={() => p.onStartEdit(m)}>
                      更正内容
                    </button>
                  )}
                  <button type="button" style={S.btn} onClick={() => p.onToggleSources(m.memoryId)}>
                    {sourcesOpen ? '收起来源' : `来源 (${m.sources.length})`}
                  </button>
                  {p.confirmingDeleteId !== m.memoryId ? (
                    <button type="button" style={S.btnDanger} onClick={() => p.onAskDelete(m.memoryId)}>
                      删除
                    </button>
                  ) : (
                    <>
                      <button type="button" style={S.btnDanger} onClick={() => p.onConfirmDelete(m)} disabled={p.busy}>
                        确认删除（写入墓碑，不可恢复正文）
                      </button>
                      <button type="button" style={S.btn} onClick={() => p.onAskDelete(null)}>
                        取消
                      </button>
                    </>
                  )}
                </div>

                {isEditing && (
                  <div style={{ marginTop: '10px' }} data-edit-panel={m.memoryId}>
                    <textarea
                      style={S.textarea}
                      value={p.editBody}
                      onChange={(e) => p.onEditBodyChange(e.currentTarget.value)}
                    />
                    <input
                      type="text"
                      style={{ ...S.input, marginTop: '6px' }}
                      value={p.editTags}
                      onChange={(e) => p.onEditTagsChange(e.currentTarget.value)}
                    />
                    <div style={{ ...S.row, marginTop: '8px' }}>
                      <button type="button" style={S.btnPrimary} onClick={() => p.onSaveEdit(m)} disabled={p.busy}>
                        保存更正（校验版本号）
                      </button>
                      <button type="button" style={S.btn} onClick={p.onCancelEdit}>
                        取消编辑
                      </button>
                    </div>
                  </div>
                )}

                {sourcesOpen && (
                  <div style={{ marginTop: '10px' }} data-sources-panel={m.memoryId}>
                    {m.sources.length === 0 && <div style={S.subtle}>该记忆没有挂接消息来源（例如手动创建）。</div>}
                    {m.sources.map((s) => {
                      const key = sourceKey(m.memoryId, s.id)
                      return (
                        <div key={s.id} style={{ marginTop: '6px' }}>
                          <div style={{ ...S.row, justifyContent: 'space-between' }}>
                            <span style={S.subtle}>
                              {s.kind} · {s.id}
                            </span>
                            {s.kind === 'message' && (
                              <button type="button" style={S.btn} onClick={() => p.onReadSource(m, s.id)}>
                                读取授权原话
                              </button>
                            )}
                          </div>
                          {p.sourceTexts[key] !== undefined && <div style={S.quote}>{p.sourceTexts[key]}</div>}
                          {p.sourceErrors[key] !== undefined && (
                            <div style={{ ...S.muted, color: '#cf222e', marginTop: '4px' }}>{p.sourceErrors[key]}</div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <details style={{ ...S.card, marginBottom: '24px' }} data-exchange-section="true">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>数据导入与导出（人工预览确认，不经模型）</summary>
          <div style={{ ...S.row, marginTop: '10px' }}>
            <button type="button" style={S.btn} onClick={() => p.onExport('json')} disabled={p.busy}>
              导出 JSON（浏览器下载）
            </button>
            <button type="button" style={S.btn} onClick={() => p.onExport('markdown')} disabled={p.busy}>
              导出 Markdown（仅阅读）
            </button>
          </div>
          <div style={{ ...S.subtle, marginTop: '6px' }}>
            全库 SQLite 备份与恢复副本请在主会话输入斜杠命令 /dreamora-backup、/dreamora-restore-copy（含路径，仅人工可见）。
          </div>
          <div style={{ marginTop: '12px' }}>
            <label style={{ ...S.btn, display: 'inline-block' }}>
              选择 dreamora-memory v1 JSON 文件预览…
              <input
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                data-import-input="true"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  if (file) {
                    void file.text().then((text) => p.onPreviewImportText(text))
                  }
                }}
              />
            </label>
          </div>
          {p.importPreview !== null && (
            <div style={{ ...S.infoBox, marginTop: '10px' }} data-import-preview="true">
              <div>
                预览结果：可插入 {String(p.importPreview.preview.wouldInsert)} 条，未变更跳过 {String(p.importPreview.preview.unchanged)} 条，冲突跳过 {String(p.importPreview.preview.conflicts.length)} 条
              </div>
              <div style={S.subtle}>
                冲突拆分：跨范围 {p.importPreview.breakdown.scopeMismatch} / 内容不同 {p.importPreview.breakdown.differentRecord} / 事件号冲突{' '}
                {p.importPreview.breakdown.eventIdConflict}
              </div>
              {p.importPreview.sensitiveRecords > 0 && (
                <div style={{ color: '#bf8700', marginTop: '4px' }}>
                  警告：文件中有 {p.importPreview.sensitiveRecords} 条内容疑似包含密钥/敏感串，请谨慎导入。
                </div>
              )}
              <div style={S.subtle}>令牌 10 分钟内单次有效；导入只增不覆盖，本地更正与墓碑优先，重复回导不增加版本号。</div>
              <div style={{ ...S.row, marginTop: '8px' }}>
                <button type="button" style={S.btnPrimary} onClick={p.onConfirmImport} disabled={p.busy}>
                  确认导入（只增不覆盖）
                </button>
                <button type="button" style={S.btn} onClick={p.onDismissImport}>
                  放弃预览
                </button>
              </div>
            </div>
          )}
        </details>
      </div>
    </div>
  )
}

function defaultDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function failMessage(res: ApiFailureView): string {
  if (res.code === 'REVISION_CONFLICT') return `版本冲突：该记忆刚被其他会话修改，列表已刷新，请查看最新内容后再编辑。`
  if (res.code === 'SOURCE_REVOKED') return `来源已撤权或不可读（${res.code}）：会话可能被删除、移动或跨工作区隔离。`
  return `${res.code}: ${res.message}`
}

export interface MemoryCenterProps {
  readonly api: ApiClient
  readonly download?: (filename: string, content: string, mime: string) => void
  /** Host-selected session id from uiWorkspace.selection; updates when user switches sidebar sessions/workspaces. */
  readonly selectedSessionId?: string
}

/** Stateful container owning API calls; delegates memory list structure to pure MemoryCenterView. */
export function MemoryCenter({ api, download = defaultDownload, selectedSessionId = '' }: MemoryCenterProps): ReactElement {
  const [panelTab, setPanelTab] = useState<'overview' | 'memories' | 'settings'>('overview')
  const [theme, setTheme] = useState<'dark' | 'light'>(() => detectHostTheme())
  const [settingsSearch, setSettingsSearch] = useState('')
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [gliderPos, setGliderPos] = useState<{ x: number; w: number; ready: boolean }>({ x: 0, w: 0, ready: false })
  const [sessionId, setSessionId] = useState<string>('')
  const [scopes, setScopes] = useState<readonly ScopeOptionView[]>([])
  const [activeSelector, setActiveSelector] = useState<ScopeSelectorView>({ kind: 'workspace' })
  const [activeScopeKey, setActiveScopeKey] = useState<string>('workspace')
  const [workspaceDir, setWorkspaceDir] = useState<string>('')
  const [memories, setMemories] = useState<readonly MemoryItemView[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [busy, setBusy] = useState<boolean>(false)
  const [query, setQuery] = useState<string>('')
  const [searchMode, setSearchMode] = useState<'substring' | 'words'>('substring')
  const [newBody, setNewBody] = useState<string>('')
  const [newTags, setNewTags] = useState<string>('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editBody, setEditBody] = useState<string>('')
  const [editTags, setEditTags] = useState<string>('')
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null)
  const [expandedSourcesId, setExpandedSourcesId] = useState<string | null>(null)
  const [sourceTexts, setSourceTexts] = useState<Record<string, string>>({})
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<BannerState | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreviewResultView | null>(null)

  const activeSelectorRef = useRef(activeSelector)
  activeSelectorRef.current = activeSelector
  const queryRef = useRef(query)
  queryRef.current = query
  const searchModeRef = useRef(searchMode)
  searchModeRef.current = searchMode
  const listSeqRef = useRef(0)
  const overviewSeqRef = useRef(0)

  const fetchList = useCallback(
    async (sid: string, selector: ScopeSelectorView, q: string, mode: 'substring' | 'words') => {
      const seq = ++listSeqRef.current
      const res = await api.list({
        ...(sid !== '' ? { sessionId: sid } : {}),
        selector,
        query: q,
        mode,
        limit: 100,
      })
      if (seq !== listSeqRef.current) return
      if (res.ok) {
        setMemories(res.memories)
      } else {
        setBanner({ kind: 'error', text: failMessage(res) })
      }
    },
    [api],
  )

  const refreshList = useCallback(
    async (sid: string, selector: ScopeSelectorView, q = query, mode = searchMode) => {
      await fetchList(sid, selector, q, mode)
    },
    [fetchList, query, searchMode],
  )

  // 重新拉 overview 解析当前会话的工作区，并按 scope 语义刷新列表（带序号保护，快速切换不串台）。
  const syncOverview = useCallback(
    async (preferredSessionId: string) => {
      const seq = ++overviewSeqRef.current
      listSeqRef.current += 1
      setLoading(true)
      const ov = await api.overview(preferredSessionId !== '' ? preferredSessionId : undefined)
      if (seq !== overviewSeqRef.current) return
      if (!ov.ok) {
        setBanner({ kind: 'error', text: failMessage(ov) })
        setLoading(false)
        return
      }
      setSessionId(ov.sessionId)
      setScopes(ov.scopes)
      setWorkspaceDir(ov.workspaceDir)

      const curSel = activeSelectorRef.current
      const wsOpt = ov.scopes.find((s) => s.kind === 'workspace')
      const globalOpt = ov.scopes.find((s) => s.kind === 'global')
      let nextOpt: (typeof ov.scopes)[number] | undefined
      if (curSel.kind === 'global' && globalOpt !== undefined) {
        // 用户主动停留在跨项目全局范围时保持全局，不强行切走。
        nextOpt = globalOpt
      } else if (curSel.kind === 'project') {
        // 同一项目内切换会话保留项目范围；跨工作区切换回退到目标当前工作区，避免 REPO_OUTSIDE_WORKSPACE。
        nextOpt = ov.scopes.find((s) => s.kind === 'project' && s.selector.repoDir === curSel.repoDir) ?? wsOpt ?? globalOpt
      } else {
        nextOpt = wsOpt ?? globalOpt ?? ov.scopes[0]
      }
      if (nextOpt !== undefined) {
        setActiveSelector(nextOpt.selector)
        setActiveScopeKey(scopeKeyOf(nextOpt))
        setEditingId(null)
        setExpandedSourcesId(null)
        setConfirmingDeleteId(null)
        setImportPreview(null)
        await fetchList(ov.sessionId, nextOpt.selector, queryRef.current, searchModeRef.current)
      } else {
        setMemories([])
      }
      if (seq === overviewSeqRef.current) setLoading(false)
    },
    [api, fetchList],
  )

  // 挂载时初始化一次；之后宿主当前选中会话变化（或 selectedSessionId 变化）时自动跟随。
  useEffect(() => {
    void syncOverview(selectedSessionId)
  }, [selectedSessionId, syncOverview])

  const handleSelectScope = useCallback(
    (key: string) => {
      const found = scopes.find((opt) => scopeKeyOf(opt) === key)
      if (!found) return
      setActiveScopeKey(key)
      setActiveSelector(found.selector)
      setEditingId(null)
      setExpandedSourcesId(null)
      setConfirmingDeleteId(null)
      setImportPreview(null)
      void refreshList(sessionId, found.selector, query, searchMode)
    },
    [scopes, sessionId, query, searchMode, refreshList],
  )

  const handleSearch = useCallback(() => {
    void refreshList(sessionId, activeSelector, query, searchMode)
  }, [sessionId, activeSelector, query, searchMode, refreshList])

  const handleClearQuery = useCallback(() => {
    setQuery('')
    void refreshList(sessionId, activeSelector, '', searchMode)
  }, [sessionId, activeSelector, searchMode, refreshList])

  const handleCreate = useCallback(() => {
    void (async () => {
      setBusy(true)
      const body = newBody.trim()
      const res = await api.create({
        ...(sessionId !== '' ? { sessionId } : {}),
        selector: activeSelector,
        body,
        tags: parseTagText(newTags),
      })
      if (res.ok) {
        setNewBody('')
        setNewTags('')
        setBanner({ kind: 'info', text: '已新增本地记忆。' })
        await refreshList(sessionId, activeSelector)
      } else {
        setBanner({ kind: 'error', text: failMessage(res) })
      }
      setBusy(false)
    })()
  }, [api, newBody, newTags, sessionId, activeSelector, refreshList])

  const handleSaveEdit = useCallback(
    (m: MemoryItemView) => {
      void (async () => {
        setBusy(true)
        const res = await api.correct({
          ...(sessionId !== '' ? { sessionId } : {}),
          selector: activeSelector,
          memoryId: m.memoryId,
          revision: m.revision,
          body: editBody,
          tags: parseTagText(editTags),
        })
        if (res.ok) {
          setEditingId(null)
          setBanner({ kind: 'info', text: `更正已保存（v${res.revision}，旧任务无法覆盖此版本）。` })
        } else {
          setBanner({ kind: 'error', text: failMessage(res) })
        }
        await refreshList(sessionId, activeSelector)
        setBusy(false)
      })()
    },
    [api, editBody, editTags, sessionId, activeSelector, refreshList],
  )

  const handleConfirmDelete = useCallback(
    (m: MemoryItemView) => {
      void (async () => {
        setBusy(true)
        const res = await api.remove({
          ...(sessionId !== '' ? { sessionId } : {}),
          selector: activeSelector,
          memoryId: m.memoryId,
          revision: m.revision,
        })
        setConfirmingDeleteId(null)
        if (res.ok) {
          setBanner({ kind: 'info', text: '已删除并写入墓碑。' })
        } else {
          setBanner({ kind: 'error', text: failMessage(res) })
        }
        await refreshList(sessionId, activeSelector)
        setBusy(false)
      })()
    },
    [api, sessionId, activeSelector, refreshList],
  )

  const handleReadSource = useCallback(
    (m: MemoryItemView, sourceId: string) => {
      void (async () => {
        const res = await api.readSource({
          ...(sessionId !== '' ? { sessionId } : {}),
          selector: activeSelector,
          memoryId: m.memoryId,
          sourceId,
        })
        const key = sourceKey(m.memoryId, sourceId)
        if (res.ok) {
          setSourceTexts((prev) => ({ ...prev, [key]: res.text }))
          setSourceErrors((prev) => {
            const next = { ...prev }
            delete next[key]
            return next
          })
        } else {
          setSourceErrors((prev) => ({ ...prev, [key]: failMessage(res) }))
        }
      })()
    },
    [api, sessionId, activeSelector],
  )

  const handleExport = useCallback(
    (format: 'json' | 'markdown') => {
      void (async () => {
        setBusy(true)
        const res = await api.exportData({
          ...(sessionId !== '' ? { sessionId } : {}),
          selector: activeSelector,
          format,
        })
        if (res.ok) {
          download(res.filename, res.content, format === 'json' ? 'application/json' : 'text/markdown')
          setBanner({ kind: 'info', text: `已导出 ${res.count} 条到 ${res.filename}（浏览器下载）。` })
        } else {
          setBanner({ kind: 'error', text: failMessage(res) })
        }
        setBusy(false)
      })()
    },
    [api, sessionId, activeSelector, download],
  )

  const handlePreviewImportText = useCallback(
    (text: string) => {
      void (async () => {
        setBusy(true)
        const res = await api.previewImport({
          ...(sessionId !== '' ? { sessionId } : {}),
          selector: activeSelector,
          text,
        })
        if (res.ok) {
          setImportPreview(res)
          setBanner({ kind: 'info', text: '已生成导入预览（尚未写入任何数据），确认无误后点「确认导入」。' })
        } else {
          setImportPreview(null)
          setBanner({ kind: 'error', text: failMessage(res) })
        }
        setBusy(false)
      })()
    },
    [api, sessionId, activeSelector],
  )

  const handleConfirmImport = useCallback(() => {
    if (importPreview === null) return
    void (async () => {
      setBusy(true)
      const res = await api.confirmImport({
        ...(sessionId !== '' ? { sessionId } : {}),
        token: importPreview.token,
      })
      if (res.ok) {
        setImportPreview(null)
        setBanner({
          kind: 'info',
          text: `导入完成：新增 ${String(res.result.inserted)} 条，未变更跳过 ${String(res.result.unchanged)} 条，冲突跳过 ${String(res.result.conflicts.length)} 条。`,
        })
        await refreshList(sessionId, activeSelector)
      } else {
        setBanner({ kind: 'error', text: failMessage(res) })
      }
      setBusy(false)
    })()
  }, [api, importPreview, sessionId, activeSelector, refreshList])

  useEffect(() => {
    const measure = (): void => {
      const el = tabBtnRefs.current[panelTab]
      if (el !== null && el !== undefined && el.offsetWidth > 0) setGliderPos({ x: el.offsetLeft, w: el.offsetWidth, ready: true })
    }
    measure()
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    return undefined
  }, [panelTab])

  // 设置页快捷键：`/` 或 Ctrl+K 聚焦顶栏搜索，Esc 清空
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (panelTab !== 'settings') return
      const target = e.target as { tagName?: string } | null
      const inInput = target !== null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      if ((e.key === '/' && !inInput) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault()
        searchInputRef.current?.focus()
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        setSettingsSearch('')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelTab])

  const handleJumpTag = useCallback((tag: string): void => {
    setPanelTab('memories')
    setQuery(tag)
    void (async () => {
      const sid = sessionId !== '' ? { sessionId } : {}
      const candidates = activeSelector.kind === 'workspace'
        ? scopes.map(s => s.selector)
        : [{ kind: 'workspace' } as ScopeSelectorView, ...scopes.map(s => s.selector)]
      for (const selector of candidates) {
        const res = await api.list({ ...sid, selector, query: '', mode: 'substring', limit: 100 })
        if (res.ok) {
          const matched = res.memories.filter(m => m.tags.includes(tag) || m.body.includes(tag))
          if (matched.length > 0) {
            setActiveSelector(selector)
            const opt = scopes.find(s => s.kind === selector.kind && (s.selector.repoDir ?? '') === (selector.repoDir ?? ''))
            if (opt !== undefined) setActiveScopeKey(scopeKeyOf(opt))
            setMemories(matched)
            return
          }
        }
      }
      // 标签热榜跨 scope 汇总，若 100 条内未命中则回退普通关键词检索
      void refreshList(sessionId, activeSelector, tag, searchMode)
    })()
  }, [activeSelector, api, refreshList, scopes, searchMode, sessionId])

  return (
    <div className="dm-root" data-theme={theme} style={{ height: '100%' }}>
      <style data-dreamora-style="1">{DREAMORA_CSS}</style>
      <div className="panel-top">
        <div className="seg-track" role="tablist" aria-label="记忆中心功能标签">
          <span
            className="seg-glider"
            style={{
              opacity: gliderPos.ready ? 1 : 0,
              transform: `translateX(${gliderPos.x}px)`,
              ...(gliderPos.ready ? { width: `${gliderPos.w}px` } : {}),
            }}
          />
          {([['overview', '运行状态'], ['memories', '记忆管理'], ['settings', '插件设置']] as const).map(([id, label]) => (
            <button
              key={id}
              ref={(el) => { tabBtnRefs.current[id] = el }}
              type="button"
              role="tab"
              aria-selected={panelTab === id}
              data-memory-tab={id}
              className={`seg-btn${panelTab === id ? ' active' : ''}`}
              onClick={() => setPanelTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {panelTab === 'settings' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto' }}>
            <div className="search-bar">
              <svg className="search-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input
                ref={searchInputRef}
                placeholder="搜索设置：如 Key、限流、思考…"
                autoComplete="off"
                value={settingsSearch}
                onChange={(e) => setSettingsSearch(e.currentTarget.value)}
                data-settings-search="1"
              />
              {settingsSearch !== '' ? (
                <button type="button" className="search-clear" title="清空搜索" onClick={() => setSettingsSearch('')}>×</button>
              ) : <span className="kbd-hint">/</span>}
            </div>
          </div>
        ) : (
          <span style={{ fontSize: '11.5px', color: 'var(--label-3)', marginLeft: 'auto' }}>
            {panelTab === 'overview' ? '本地运行 · 实时指标概览' : '本地持久化 · 可追溯来源原话'}
          </span>
        )}
        <button type="button" className="btn btn-sm btn-ghost" title="切换深色 / 浅色玻璃主题" onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}>
          {theme === 'dark' ? (
            <><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 4, verticalAlign: '-2px' }}><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>深色</>
          ) : (
            <><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 4, verticalAlign: '-2px' }}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></svg>浅色</>
          )}
        </button>
      </div>

      <div className="dm-body-wrap">
        <div className="dm-ambient" aria-hidden="true"><div className="blob blob-1" /><div className="blob blob-2" /><div className="blob blob-3" /></div>

        {/* 三标签常驻挂载，切换只切 display，设置草稿与搜索输入不丢失 */}
        <div className="dm-tab-pane" style={{ display: panelTab === 'overview' ? 'block' : 'none' }}>
          <OverviewPanel
            api={api}
            sessionId={sessionId}
            active={panelTab === 'overview'}
            onJumpSettings={() => setPanelTab('settings')}
            onJumpTag={handleJumpTag}
          />
        </div>

        <div className="dm-tab-pane" style={{ display: panelTab === 'memories' ? 'block' : 'none' }}>
          <MemoryCenterView
            loading={loading}
            scopes={scopes}
            activeScopeKey={activeScopeKey}
            workspaceDir={workspaceDir}
            memories={memories}
            query={query}
            searchMode={searchMode}
            newBody={newBody}
            newTags={newTags}
            editingId={editingId}
            editBody={editBody}
            editTags={editTags}
            confirmingDeleteId={confirmingDeleteId}
            expandedSourcesId={expandedSourcesId}
            sourceTexts={sourceTexts}
            sourceErrors={sourceErrors}
            banner={banner}
            importPreview={importPreview}
            busy={busy}
            onSelectScope={handleSelectScope}
            onQueryChange={setQuery}
            onSearchModeChange={setSearchMode}
            onSearch={handleSearch}
            onClearQuery={handleClearQuery}
            onRefresh={() => {
              void syncOverview(selectedSessionId)
            }}
            onNewBodyChange={setNewBody}
            onNewTagsChange={setNewTags}
            onCreate={handleCreate}
            onStartEdit={(m) => {
              setEditingId(m.memoryId)
              setEditBody(m.body)
              setEditTags(formatTagText(m.tags))
              setConfirmingDeleteId(null)
            }}
            onCancelEdit={() => setEditingId(null)}
            onEditBodyChange={setEditBody}
            onEditTagsChange={setEditTags}
            onSaveEdit={handleSaveEdit}
            onAskDelete={setConfirmingDeleteId}
            onConfirmDelete={handleConfirmDelete}
            onToggleSources={(id) => setExpandedSourcesId((prev) => (prev === id ? null : id))}
            onReadSource={handleReadSource}
            onExport={handleExport}
            onPreviewImportText={handlePreviewImportText}
            onConfirmImport={handleConfirmImport}
            onDismissImport={() => setImportPreview(null)}
          />
        </div>

        <div className="dm-tab-pane" style={{ display: panelTab === 'settings' ? 'block' : 'none' }}>
          <SettingsPanel api={api} sessionId={sessionId} externalSearch={settingsSearch} />
        </div>
      </div>
    </div>
  )
}

/** Sidebar navigation icon (inherits text color via currentColor). */
export function DreamoraIcon({ size }: { readonly size: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <ellipse cx="12" cy="5.5" rx="7" ry="2.8" />
      <path d="M5 5.5v6c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-6" />
      <path d="M5 11.5v6c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-6" />
    </svg>
  )
}
