import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { createApiClient } from './api'
import { DreamoraIcon, MemoryCenter } from './MemoryCenter'

export const PANEL_ID = 'dreamora' as MainPanelId

/** Cordis browser service names (distinct from package.json dsh.client.inject npm package names). */
export const inject = ['slots']

export function apply(ctx: Context): void {
  const api = createApiClient()
  const Panel = () => createElement(MemoryCenter, { api })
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
