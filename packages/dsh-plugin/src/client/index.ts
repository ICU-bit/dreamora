import { createElement, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { createApiClient } from './api'
import type { ApiClient } from './api'
import { DreamoraIcon, MemoryCenter } from './MemoryCenter'

export const PANEL_ID = 'dreamora' as MainPanelId

/** Cordis browser service names (distinct from package.json dsh.client.inject npm package names). */
export const inject = ['slots']

interface SelectionSourceLike {
  getSnapshot?: () => { sessionId?: unknown }
  subscribe?: (listener: () => void) => (() => void) | undefined
}

/** Read the browser's currently selected session id from official uiWorkspace.selection. */
export function readHostSelectedSessionId(ctx: Context): string {
  try {
    const uws = ctx.get('uiWorkspace') as unknown as { selection?: SelectionSourceLike } | undefined
    const snap = uws?.selection?.getSnapshot?.()
    return typeof snap?.sessionId === 'string' ? snap.sessionId : ''
  } catch {
    return ''
  }
}

/** Panel root component: subscribes to host session selection so every visit/switch follows the current session. */
export function createPanelComponent(ctx: Context, api: ApiClient): () => ReturnType<typeof createElement> {
  return function DreamoraPanel() {
    const [selectedSessionId, setSelectedSessionId] = useState<string>(() => readHostSelectedSessionId(ctx))
    useEffect(() => {
      let disposed = false
      let unsubscribe: (() => void) | undefined
      const update = () => {
        if (disposed) return
        const next = readHostSelectedSessionId(ctx)
        setSelectedSessionId(prev => (prev === next ? prev : next))
      }
      const attach = () => {
        if (unsubscribe !== undefined) return
        try {
          const uws = ctx.get('uiWorkspace') as unknown as { selection?: SelectionSourceLike } | undefined
          const source = uws?.selection
          if (source !== undefined && typeof source.subscribe === 'function') {
            const off = source.subscribe(update)
            unsubscribe = () => {
              if (typeof off === 'function') off()
            }
          }
        } catch {
          // 订阅暂不可用或宿主服务晚挂载时由下方低频兜底同步补齐。
        }
      }
      update()
      attach()
      const timer = setInterval(() => { attach(); update() }, 2000)
      return () => {
        disposed = true
        clearInterval(timer)
        if (unsubscribe !== undefined) unsubscribe()
      }
    }, [])
    return createElement(MemoryCenter, { api, selectedSessionId })
  }
}

export function apply(ctx: Context): void {
  const api = createApiClient()
  const Panel = createPanelComponent(ctx, api)
  ctx.effect(() => {
    const disposePanel = ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID, inject: () => ({}) },
        Panel,
      ),
    )
    const disposeNav = ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        { name: 'sidebar.panellist', id: 'dreamora', order: 15, label: '记忆中心' },
        DreamoraIcon,
      ),
    )
    return () => {
      disposeNav()
      disposePanel()
    }
  }, 'dreamora: memory center slots')
}

export { createApiClient, parseTagText, formatTagText } from './api'
export { MemoryCenter, MemoryCenterView, DreamoraIcon } from './MemoryCenter'
export { SettingsPanel, SettingsFormView, buildConfigPatch, draftFromValues, countDirtyFields, parseLines, EDITABLE_FIELD_KEYS } from './SettingsPanel'
export { OverviewPanel } from './OverviewPanel'
export { DREAMORA_CSS } from './dm-theme'
export type { ApiClient, ScopeSelectorView } from './api'
