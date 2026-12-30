import { statSync } from 'node:fs'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/**
 * 运行状态「精细化监控」的纯内存指标采集器。
 *
 * 安全与隐私边界：
 * - 所有数据仅存于进程内存（有界数组/Map，最多 32 条会话路由、20 条工具流水），重启即清零、绝不写库；
 * - 不记录任何记忆正文、搜索词或密钥，只记录工具名、结果码和不含正文的模板摘要；
 * - 会话 ID 仅暴露尾号后 4 位（`…xxxx`），不在监控面板泄露完整 sessionId。
 */

export interface RouteMonitorEntry {
  readonly sessionShort: string
  readonly provider: string
  readonly model: string
  readonly ageMs: number
}

export interface ToolMonitorStat {
  readonly name: string
  readonly calls: number
  readonly succeeded: number
  readonly failed: number
  readonly lastAt: number | null
}

export interface ToolMonitorLog {
  readonly at: number
  readonly tool: string
  readonly ok: boolean
  readonly code: string
  readonly summary: string
}

export interface AutomationMonitorSnapshot {
  readonly currentRoute: { readonly provider: string; readonly model: string } | null
  readonly recentRoutes: readonly RouteMonitorEntry[]
  readonly prefixCaptures: number
  readonly dbSizeBytes: number | null
  readonly dbFilePath: string | null
  readonly tools: readonly ToolMonitorStat[]
  readonly recentToolLogs: readonly ToolMonitorLog[]
}

export interface RuntimeMonitor {
  recordRoute(sessionId: string, provider: string, model: string): void
  recordToolResult(tool: string, ok: boolean, code: string, summary: string): void
  recordPrefixCapture(): void
  snapshot(): AutomationMonitorSnapshot
}

const MONITORED_TOOLS = [
  'dreamora_search',
  'dreamora_save',
  'dreamora_correct',
  'dreamora_forget',
  'dreamora_source',
] as const

export interface RuntimeMonitorDeps {
  readonly getDbFilePath: () => string | null
}

export function createRuntimeMonitor(deps: RuntimeMonitorDeps): RuntimeMonitor {
  const routes = new Map<string, { provider: string; model: string; updatedAt: number; seq: number }>()
  const toolStats = new Map<string, { calls: number; succeeded: number; failed: number; lastAt: number | null }>()
  for (const name of MONITORED_TOOLS) toolStats.set(name, { calls: 0, succeeded: 0, failed: 0, lastAt: null })
  const toolLogs: ToolMonitorLog[] = []
  let prefixCaptures = 0
  let routeSeq = 0

  return {
    recordRoute(sessionId, provider, model) {
      if (provider === '' || model === '') return
      const now = Date.now()
      routeSeq += 1
      if (routes.has(sessionId)) routes.delete(sessionId)
      if (routes.size >= 32) {
        const oldest = routes.keys().next().value
        if (typeof oldest === 'string') routes.delete(oldest)
      }
      routes.set(sessionId, { provider, model, updatedAt: now, seq: routeSeq })
    },
    recordToolResult(tool, ok, code, summary) {
      const now = Date.now()
      const cur = toolStats.get(tool) ?? { calls: 0, succeeded: 0, failed: 0, lastAt: null }
      cur.calls += 1
      if (ok) cur.succeeded += 1
      else cur.failed += 1
      cur.lastAt = now
      toolStats.set(tool, cur)
      toolLogs.unshift({ at: now, tool, ok, code, summary: summary.slice(0, 120) })
      if (toolLogs.length > 20) toolLogs.length = 20
    },
    recordPrefixCapture() {
      prefixCaptures += 1
    },
    snapshot() {
      const now = Date.now()
      const sortedEntries = [...routes.entries()].sort((a, b) => b[1].seq - a[1].seq)
      const latest = sortedEntries[0]?.[1]
      const recentRoutes: RouteMonitorEntry[] = sortedEntries.slice(0, 3).map(([sid, r]) => ({
        sessionShort: `…${sid.slice(-4)}`,
        provider: r.provider,
        model: r.model,
        ageMs: Math.max(0, now - r.updatedAt),
      }))
      let dbSizeBytes: number | null = null
      let dbFilePath: string | null = null
      try {
        const p = deps.getDbFilePath()
        if (p !== null && p !== '') {
          dbSizeBytes = statSync(p).size
          dbFilePath = p
        }
      } catch {
        dbSizeBytes = null
        dbFilePath = null
      }
      return {
        currentRoute: latest !== undefined ? { provider: latest.provider, model: latest.model } : null,
        recentRoutes,
        prefixCaptures,
        dbSizeBytes,
        dbFilePath,
        tools: MONITORED_TOOLS.map((name) => {
          const st = toolStats.get(name)!
          return { name, calls: st.calls, succeeded: st.succeeded, failed: st.failed, lastAt: st.lastAt }
        }),
        recentToolLogs: toolLogs.slice(0, 12),
      }
    },
  }
}

/**
 * 在不改动 `defineTool` 对象原型/描述/参数契约的前提下原地包装 `execute` 计数。
 * 只读取 args.scope（范围枚举）与返回码，绝不读取或记录 args.body/query 正文。
 */
export function wrapToolForMonitor(tool: ToolDefinition, monitor: RuntimeMonitor): ToolDefinition {
  const rawExecute = (tool as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }).execute.bind(tool)
  const name = tool.name
  ;(tool as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }).execute = async (args, exec) => {
    try {
      const res = (await rawExecute(args, exec)) as { ok?: unknown; code?: unknown; memories?: unknown } | null | undefined
      const ok = res !== null && typeof res === 'object' ? res.ok !== false : false
      const code = ok ? 'OK' : (typeof res?.code === 'string' && res.code !== '' ? res.code : 'ERROR')
      const scope = (args as { scope?: unknown } | null)?.scope
      const scopeText = scope === 'global' || scope === 'project' || scope === 'workspace' ? scope : 'workspace'
      let summary = ''
      if (!ok) {
        summary = `scope=${scopeText} · 调用被校验/权限拒绝`
      } else if (name === 'dreamora_search') {
        const cnt = Array.isArray(res?.memories) ? res.memories.length : 0
        summary = `scope=${scopeText} · 返回 ${cnt} 条命中`
      } else if (name === 'dreamora_save') {
        summary = `scope=${scopeText} · 写入成功`
      } else if (name === 'dreamora_correct') {
        summary = `scope=${scopeText} · 更正成功`
      } else if (name === 'dreamora_forget') {
        summary = `scope=${scopeText} · 删除成功`
      } else {
        summary = `读取来源原话成功`
      }
      monitor.recordToolResult(name, ok, code, summary)
      return res
    } catch (err) {
      monitor.recordToolResult(name, false, 'INTERNAL_ERROR', '工具执行异常抛出')
      throw err
    }
  }
  return tool
}
