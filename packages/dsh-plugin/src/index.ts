import { mkdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryStore, defaultDatabaseFilename } from '@dreamora/core'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { Config, createLiveConfig, resolveConfig } from './config.js'
import { createDreamoraConfigAdmin } from './admin-config.js'
import type { ConfigEditorLike, HostLlmDirectoryLike } from './admin-config.js'
import type { ResolvedConfig } from './config.js'
import { extractLiveRealUserMessage, extractCaptureBody, deterministicUuid } from './capture.js'
import { formatMessageLocator } from './locator.js'
import { ProjectBindings } from './bindings.js'
import { ScopeResolver } from './scope.js'
import { readAuthorizedSource } from './source.js'
import { findSensitiveReason, normalizeTags, bodyValidationError } from './security.js'
import { TOOL_NAMES, createDreamoraTools } from './tools.js'
import { createDreamoraDataAdmin } from './exchange.js'
import type { DreamoraDataAdmin } from './exchange.js'
import { registerDataCommandsLifecycle } from './commands.js'
import { registerAdminHttpLifecycle } from './http-api.js'
import type { SessionQueryLike, WorkspaceRegistryLike } from './types.js'
import { createHostModelSource, createOpenAiCompatibleModelSource } from './model-source.js'
import type { HostLlmRuntimeLike } from './model-source.js'
import { ModelGovernor } from './model-guard.js'
import { DreamoraAutoExtractor } from './auto-extract.js'
import { registerAutoRecall } from './auto-recall.js'
import { registerCaptureNotice, computePrefixCaptureIds } from './capture-notice.js'
import type { AutoExtractSnapshot } from './auto-extract.js'
import type { ModelGovernorSnapshot } from './model-guard.js'
import type { AutoRecallSnapshot } from './auto-recall.js'
import { createRuntimeMonitor, wrapToolForMonitor } from './runtime-monitor.js'
import type { AutomationMonitorSnapshot } from './runtime-monitor.js'

export interface DreamoraAutomationStatus {
  readonly autoExtractMode: 'off' | 'host' | 'openai'
  readonly autoRecallEnabled: boolean
  readonly localOnlyWorkspaceIds: readonly string[]
  readonly extract: AutoExtractSnapshot | null
  readonly governor: ModelGovernorSnapshot | null
  readonly recall: AutoRecallSnapshot | null
  readonly monitor: AutomationMonitorSnapshot
}

export interface DreamoraAutomationService {
  status(): DreamoraAutomationStatus
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Programmatic host/UI data-exchange service (export/preview-confirm import/backup/restore copy). */
    readonly dreamoraData?: DreamoraDataAdmin
    /** Read-only alpha.2 automation & model budget/usage status. */
    readonly dreamoraAutomation?: DreamoraAutomationService
  }
}

export const name = 'dreamora'
// Only hard-require `tools`: official dsh-base mounts `tools` and `sessionQuery`, while `workspaceRegistry`
// is mounted only by web/sdk bundles. Resolving the other two dynamically via ctx.get keeps the plugin active
// on profiles without them (all scope operations fail closed with SCOPE_UNAVAILABLE / SOURCE_REVOKED instead).
export const inject = ['tools']

export interface PluginHandle {
  readonly store: MemoryStore
  readonly resolver: ScopeResolver
  readonly config: ResolvedConfig
}

/**
 * Builds host boundary adapters and registers tools, subagent masks, rule capture and lifetime cleanup.
 * Synchronous apply: MemoryStore.open / openDefault is synchronous in Core.
 * Never installs itself into a profile, never mutates ~/.dsh and never calls a model.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  // volatile 字段实时读取引用值（热更新不重启插件）；非 volatile 字段读取本次激活快照（改动由宿主自动重挂本插件）。
  const cfg = createLiveConfig(rawConfig, resolveConfig(rawConfig))

  let store: MemoryStore
  let mapFile: string
  let dbFilePath: string
  if (cfg.databasePath !== '') {
    if (!isAbsolute(cfg.databasePath) || !cfg.databasePath.toLowerCase().endsWith('.sqlite')) {
      throw new Error('Dreamora config.databasePath must be an absolute path ending in .sqlite')
    }
    // Core checkLocation 要求 resolve(filename) === filename；先规范化一次（兼容 Windows 正斜杠路径）。
    dbFilePath = resolve(cfg.databasePath)
    mkdirSync(dirname(dbFilePath), { recursive: true })
    try {
      store = MemoryStore.open(dbFilePath)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'DATABASE_LOCATION') {
        throw new Error(
          `DATABASE_LOCATION: databasePath must be a canonical local .sqlite path outside the process working directory and plugin install directory, without symlinks/reparse points (${dbFilePath})`,
          { cause: error },
        )
      }
      throw error
    }
    mapFile = join(dirname(dbFilePath), 'dreamora-project-bindings.json')
  } else {
    store = MemoryStore.openDefault()
    dbFilePath = defaultDatabaseFilename()
    mapFile = join(dirname(dbFilePath), 'dreamora-project-bindings.json')
  }

  try {
    const workspaces: WorkspaceRegistryLike = {
      resolveBySession: (sessionId) => {
        const registry = ctx.get('workspaceRegistry')
        if (registry === undefined) return undefined
        const ws = registry.resolveBySession(SessionId(sessionId))
        return ws === undefined ? undefined : { id: String(ws.id), defaultEnvironmentId: String(ws.defaultEnvironmentId) }
      },
      mainDirectory: (envId) => {
        const registry = ctx.get('workspaceRegistry')
        if (registry === undefined) throw new Error('workspaceRegistry is not mounted in this profile')
        return registry.environments.mainDirectory(envId as EnvironmentId)
      },
    }

    const sessionQuery: SessionQueryLike = {
      readEvent: async ({ sessionId, seq }) => {
        const query = ctx.get('sessionQuery')
        if (query === undefined) throw new Error('sessionQuery is not mounted in this profile')
        const w = await query.readEvent({
          sessionId: SessionId(sessionId),
          seq: SessionSeq(seq),
          before: 0,
          after: 0,
        })
        return {
          session: {
            id: String(w.session.id),
            ...(w.session.origin !== undefined ? { origin: w.session.origin } : {}),
          },
          inheritedEventCount: Number(w.inheritedEventCount),
          target: w.target,
        }
      },
    }

    const bindings = new ProjectBindings(mapFile)
    const resolver = new ScopeResolver({ workspaces, bindings, enableProjectScope: cfg.enableProjectScope })
    const lastUserSeq = new Map<string, number>()
    const lastRouteBySession = new Map<string, { provider: string; model: string }>()
    const runtimeMonitor = createRuntimeMonitor({
      getDbFilePath: () => {
        try {
          return statSync(dbFilePath).size >= 0 ? dbFilePath : null
        } catch {
          return null
        }
      },
    })
    const isLocalOnlyScope = (scope: { kind: string; id: string }): boolean =>
      scope.kind === 'workspace' && cfg.localOnlyWorkspaceIds.includes(scope.id)

    let extractor: DreamoraAutoExtractor | undefined
    let recallHandle: ReturnType<typeof registerAutoRecall> | undefined
    let governor: ModelGovernor | undefined

    let syncGovernorLimits: (() => void) | undefined

    if (cfg.autoExtract !== 'off') {
      const modelSource = cfg.autoExtract === 'host'
        ? createHostModelSource({
          getLlm: () => ctx.get('llm') as unknown as HostLlmRuntimeLike | undefined,
          provider: cfg.hostProvider,
          model: cfg.hostModel,
          getRoute: () => ({ provider: cfg.hostProvider, model: cfg.hostModel }),
          resolveFallbackRoute: (sessionId?: string) => {
            // 优先使用本次抽取所属会话自己的路由；未知时再退到最近观察到的主会话路由。
            if (sessionId !== undefined) {
              const own = lastRouteBySession.get(sessionId)
              if (own !== undefined) return own
            }
            let last: { provider: string; model: string } | undefined
            for (const route of lastRouteBySession.values()) last = route
            return last
          },
        })
        : createOpenAiCompatibleModelSource({
          baseUrl: cfg.openaiBaseUrl,
          model: cfg.openaiModel,
          apiKeyEnv: cfg.openaiApiKeyEnv,
          apiKey: cfg.openaiApiKey,
          extraHeaders: cfg.openaiExtraHeadersRecord,
          allowLoopbackNoAuth: true,
          getConnection: () => ({
            baseUrl: cfg.openaiBaseUrl,
            model: cfg.openaiModel,
            apiKeyEnv: cfg.openaiApiKeyEnv,
            apiKey: cfg.openaiApiKey,
            extraHeaders: cfg.openaiExtraHeadersRecord,
          }),
        })

      const activeGovernor = new ModelGovernor({
        source: modelSource,
        rateLimitPerMinute: cfg.rateLimitPerMinute,
        budgetUsd: cfg.budgetUsd,
        inputPricePerMillion: cfg.inputPricePerMillion,
        outputPricePerMillion: cfg.outputPricePerMillion,
        blockOnUnknownCost: true,
        // Fail closed if every remaining scope became local-only (revocation hook re-checked at dispatch).
        isAuthorized: () => true,
      })
      governor = activeGovernor
      syncGovernorLimits = () => {
        activeGovernor.updateLimits({
          rateLimitPerMinute: cfg.rateLimitPerMinute,
          budgetUsd: cfg.budgetUsd,
          inputPricePerMillion: cfg.inputPricePerMillion,
          outputPricePerMillion: cfg.outputPricePerMillion,
        })
      }

      extractor = new DreamoraAutoExtractor({
        store,
        resolver,
        governor: activeGovernor,
        sessionQuery,
        mode: cfg.autoExtract,
        isLocalOnlyScope,
        // getter 让抽取批次在防抖/解析时读取最新参数，热更新无需重建抽取器实例。
        get maxBodyChars() { return cfg.maxBodyChars },
        get minChars() { return cfg.extractionMinChars },
        get debounceMs() { return cfg.extractionDebounceMs },
        get timeoutMs() { return cfg.extractionTimeoutMs },
        get maxOutputTokens() { return cfg.extractionMaxOutputTokens },
        get reasoningEffort() { return cfg.reasoningEffort },
      })

      if (cfg.autoExtract === 'host') {
        // Lightweight non-blocking route observer: records which host model the session is using without changing it.
        ctx.on('agent/pre-step', ({ agent, modelSelection }, next) => {
          try {
            const ms = modelSelection as unknown as { provider?: unknown; model?: unknown }
            if (typeof ms?.provider === 'string' && typeof ms?.model === 'string' && ms.provider !== '' && ms.model !== '') {
              const sid = String(agent.session.id)
              // Map 覆盖已有 key 不改变插入顺序；先删再写以刷新最近活跃顺序。
              lastRouteBySession.delete(sid)
              if (lastRouteBySession.size >= 512) {
                const oldest = lastRouteBySession.keys().next().value
                if (typeof oldest === 'string') lastRouteBySession.delete(oldest)
              }
              lastRouteBySession.set(sid, { provider: ms.provider, model: ms.model })
              runtimeMonitor.recordRoute(sid, ms.provider, ms.model)
            }
          } catch {
            // Route hint observation is best-effort only.
          }
          return next()
        }, { global: true })
      }
    }

    if (cfg.autoRecall) {
      recallHandle = registerAutoRecall(ctx, {
        store,
        resolver,
        get maxItems() { return cfg.autoRecallMaxItems },
        get maxChars() { return cfg.autoRecallMaxChars },
        get timeoutMs() { return cfg.autoRecallTimeoutMs },
        get includeGlobal() { return cfg.autoRecallGlobal },
      })
    }

    // 宿主提交 volatile 配置时只原地更新引用并发出此事件；这里同步限流/预算到运行中的守卫，其余 getter 自动生效。
    ;(ctx.on as unknown as (name: string, cb: () => void, opts?: { global?: boolean }) => void).call(ctx, 'loader/volatile-update', () => {
      try {
        syncGovernorLimits?.()
      } catch {
        // 守卫参数同步异常绝不冒泡到宿主事件总线。
      }
    }, { global: true })

    const automationService: DreamoraAutomationService = {
      status: () => ({
        autoExtractMode: cfg.autoExtract,
        autoRecallEnabled: cfg.autoRecall,
        localOnlyWorkspaceIds: [...cfg.localOnlyWorkspaceIds],
        extract: extractor?.snapshot() ?? null,
        governor: governor?.snapshot() ?? null,
        recall: recallHandle?.engine.snapshot() ?? null,
        monitor: runtimeMonitor.snapshot(),
      }),
    }
    ctx.provide('dreamoraAutomation', automationService)

    const onMemoryRemoved = (scope: Parameters<DreamoraAutoExtractor['notifyMemoryRemoved']>[0], body: string | undefined): void => {
      extractor?.notifyMemoryRemoved(scope, body)
    }
    const onMemoryCorrected = (scope: Parameters<DreamoraAutoExtractor['notifyMemoryCorrected']>[0], body: string | undefined): void => {
      extractor?.notifyMemoryCorrected(scope, body)
    }

    const tools = createDreamoraTools({ store, resolver, workspaces, sessionQuery, lastUserSeq, onMemoryRemoved, onMemoryCorrected })
    for (const tool of tools) {
      ctx.tools.register(wrapToolForMonitor(tool, runtimeMonitor))
    }

    // Hide all dreamora_* tools from non-main sessions (subagent/side/rewind) using official agent.ctx.tools.restrict,
    // following dsh-exec-host-policy's mask table pattern. execute-time checks provide defense in depth.
    const masks = new Map<Agent, () => void>()
    const liftMask = (agent: Agent): void => {
      const dispose = masks.get(agent)
      if (dispose !== undefined) {
        masks.delete(agent)
        try {
          dispose()
        } catch {
          // Scope may already be disposed by the host.
        }
      }
    }
    const syncMask = (agent: Agent): void => {
      const origin: string | undefined = agent.session.header.origin
      if (origin === undefined) {
        liftMask(agent)
        return
      }
      if (masks.has(agent)) return
      try {
        // ctx.get('tools') resolves the scoped ToolRuntime without requiring agent.ctx fiber's inject table
        // (and binds restrict() to agent.ctx's scope, proven by host integration tests).
        const toolRuntime = agent.ctx.get('tools')
        if (toolRuntime === undefined) return
        const dispose = toolRuntime.restrict({ deny: TOOL_NAMES })
        masks.set(agent, dispose)
      } catch {
        // Scoped context may already be tearing down; execute-time checks still refuse.
      }
    }

    try {
      for (const agent of ctx.get('agents')?.list() ?? []) syncMask(agent)
    } catch {
      // Agent registry may be absent in narrow hosts; agent/created still covers future agents.
    }

    ctx.on('agent/created', ({ agent }) => {
      syncMask(agent)
      return undefined
    }, { global: true })

    ctx.on('agent/disposed', ({ agent }) => {
      lastRouteBySession.delete(String(agent.session.id))
      liftMask(agent)
      return undefined
    }, { global: true })

    ctx.effect(() => () => {
      for (const agent of [...masks.keys()]) liftMask(agent)
    }, 'dreamora.subagent-tool-masks')

    // 回执在 pre-step 同步生成并随 decision.messages 由宿主落盘；真正写库与来源证据仍由下方 session/event 统一完成。
    registerCaptureNotice(ctx, {
      capturePrefixes: cfg.capturePrefixes,
      maxBodyChars: cfg.maxBodyChars,
      getCaptureOptions: () => ({ capturePrefixes: cfg.capturePrefixes, maxBodyChars: cfg.maxBodyChars }),
      resolveWorkspaceScope: (sessionId, origin) => {
        const resolved = resolver.resolveScope(sessionId, origin, { kind: 'workspace' }, { createProject: false })
        return resolved.ok && resolved.scope.kind === 'workspace' ? resolved.scope : undefined
      },
    })

    ctx.on('session/event', (session, event) => {
      try {
        const origin: string | undefined = session.header.origin
        const seq = Number(event.seq)
        const inherited = Number(session.inheritedEventCount)
        const message = extractLiveRealUserMessage(
          event.type,
          seq,
          inherited,
          origin,
          event.type === 'user/message' ? event.data : undefined,
        )
        if (message === undefined) return

        const sid = String(session.id)
        if (lastUserSeq.size >= 2000 && !lastUserSeq.has(sid)) {
          const oldest = lastUserSeq.keys().next().value
          if (typeof oldest === 'string') lastUserSeq.delete(oldest)
        }
        lastUserSeq.set(sid, message.seq)

        // Background model extraction is a separate opt-in path (off by default) and must run BEFORE the
        // non-prefix early return below so natural-language expressions reach the extractor. Enqueue is non-blocking.
        if (extractor !== undefined) {
          try {
            extractor.enqueueMessage({ sessionId: sid, origin, seq, text: message.text })
          } catch {
            // Background enqueue is best-effort and never blocks session events.
          }
        }

        const body = extractCaptureBody(message.text, cfg.capturePrefixes, cfg.maxBodyChars) // cfg 实时读取最新前缀与上限
        if (body === undefined) return

        const resolved = resolver.resolveScope(sid, origin, { kind: 'workspace' }, { createProject: false })
        if (!resolved.ok || resolved.scope.kind !== 'workspace') return

        const locator = formatMessageLocator(sid, message.seq)
        // 优先用消息自身稳定 UUID 计算确定性 ID，与 pre-step 回执共用同一 memoryId，重放不双写。
        const rawMsgId = (event.data as { id?: unknown }).id
        const messageKey = typeof rawMsgId === 'string' && rawMsgId.length > 0 ? rawMsgId : String(message.seq)
        const { memoryId, eventId } = computePrefixCaptureIds(sid, messageKey, resolved.scope.id)
        store.create(resolved.scope, {
          memoryId,
          eventId,
          body,
          sources: [{ kind: 'message', id: locator }],
        })
        runtimeMonitor.recordPrefixCapture()
      } catch {
        // Rule capture is best-effort: replay conflicts, busy DB or closed store never break the host session loop.
      }
    }, { global: true })

    // Human-only data exchange / backup surface: exposed via the `dreamoraData` host service and optional
    // slash commands (log-only, never model tools, never send data to the model context).
    const dataAdmin = createDreamoraDataAdmin({ store, resolver })
    ctx.provide('dreamoraData', dataAdmin)
    registerDataCommandsLifecycle(ctx, dataAdmin)

    if (cfg.enableAdminHttpApi) {
      const configAdmin = createDreamoraConfigAdmin({
        getConfigEditor: () => ctx.get('configEditor') as unknown as ConfigEditorLike | undefined,
        getLiveConfig: () => cfg,
        getAutomationStatus: () => automationService.status(),
        getHostLlm: () => ctx.get('llm') as unknown as HostLlmDirectoryLike | undefined,
      })
      registerAdminHttpLifecycle(ctx, {
        store,
        resolver,
        workspaces,
        sessionQuery,
        dataAdmin,
        onMemoryRemoved,
        onMemoryCorrected,
        configAdmin,
        getAutomationStatus: () => automationService.status(),
        isMainSession: (sessionId) => {
          try {
            const sessionStore = ctx.get('sessions') as unknown as
              | { get?(id: unknown): { header?: { origin?: string } } | undefined }
              | undefined
            const live = sessionStore?.get?.(SessionId(sessionId))
            if (live !== undefined) return live.header?.origin === undefined
            for (const agent of ctx.get('agents')?.list() ?? []) {
              if (String(agent.session.id) === sessionId) return agent.session.header.origin === undefined
            }
            // 持久化但未加载为 live session/agent 的历史会话：workspaceRegistry 只把正式主会话计入
            // workspace.sessionIds（子代理会话归入子代理树，不占工作区成员名额），据此同步认定其可解析工作区。
            if (sessionId !== '' && sessionId.length <= 128 && workspaces.resolveBySession(sessionId) !== undefined) {
              return true
            }
            return false
          } catch {
            return false
          }
        },
        listMainSessionIds: () => {
          try {
            const ids: string[] = []
            for (const agent of ctx.get('agents')?.list() ?? []) {
              if (agent.session.header.origin !== undefined) continue
              const id = String(agent.session.id)
              if (workspaces.resolveBySession(id) !== undefined && !ids.includes(id)) ids.push(id)
            }
            return ids
          } catch {
            return []
          }
        },
      })
    }

    ctx.effect(() => () => {
      // Stop background timers and abort in-flight model streams BEFORE closing the SQLite store.
      extractor?.dispose()
      recallHandle?.dispose()
      lastRouteBySession.clear()
      dataAdmin.clearPending()
      lastUserSeq.clear()
      try {
        store.close()
      } catch {
        // Idempotent shutdown.
      }
    }, 'dreamora.memory-store')
  } catch (error) {
    try {
      store.close()
    } catch {
      // Best-effort close on failed setup.
    }
    throw error
  }
}

export {
  Config,
  resolveConfig,
  ProjectBindings,
  ScopeResolver,
  readAuthorizedSource,
  findSensitiveReason,
  normalizeTags,
  bodyValidationError,
  formatMessageLocator,
  extractLiveRealUserMessage,
  extractCaptureBody,
  deterministicUuid,
  TOOL_NAMES,
  createDreamoraTools,
}
export { renderCaptureNoticeText } from './capture-notice.js'
export type { CaptureReceipt } from './capture-notice.js'
export { parseMessageLocator } from './locator.js'
export { isWithinDirectory } from './scope.js'
export {
  createDreamoraDataAdmin,
  IMPORT_PREVIEW_TTL_MS,
  MAX_PENDING_IMPORTS,
  resolveNewExportTarget,
} from './exchange.js'
export type {
  DreamoraDataAdmin,
  DreamoraDataAdminDeps,
  PreviewImportResult,
  ConfirmImportResult,
  ExportDataResult,
  ExportFileResult,
} from './exchange.js'
export {
  DATA_COMMAND_NAMES,
  tokenizeCommandInput,
  parseScopeArgs,
  createDataCommandDefinitions,
  registerDataCommandsLifecycle,
} from './commands.js'
export type {
  DataCommandDefinition,
  DataCommandInvocation,
  DataCommandResult,
  CommandRuntimeLike,
} from './commands.js'
export type {
  Failure,
  RequestedScopeKind,
  ScopeResolution,
  ScopeSelector,
  SessionQueryLike,
  SessionWindowLike,
  WorkspaceRef,
  WorkspaceRegistryLike,
} from './types.js'
export type { ResolvedConfig } from './config.js'
export { ALL_CONFIG_KEYS, LIVE_CONFIG_KEYS, RELOAD_CONFIG_KEYS, createLiveConfig } from './config.js'
export { DREAMORA_ENTRY_ID, createDreamoraConfigAdmin } from './admin-config.js'
export { createRuntimeMonitor, wrapToolForMonitor } from './runtime-monitor.js'
export type { ConfigAdminDeps, ConfigAdminService, ConfigEditorLike, HostLlmDirectoryLike } from './admin-config.js'
export {
  ADMIN_HTTP_PATH_PREFIX,
  ADMIN_HTTP_ENDPOINTS,
  createDreamoraAdminRoutes,
  registerAdminHttpLifecycle,
  resolveHttpCallerSession,
} from './http-api.js'
export type {
  AdminHttpEndpoint,
  ConnectionFetchRouteLike,
  ConnectionFetchRegistryLike,
  ConnectionLike,
  DreamoraAdminHttpDeps,
} from './http-api.js'
export type { SourceReadDeps, SourceReadInput, SourceReadResult } from './source.js'
export {
  ModelSourceError,
  createHostModelSource,
  createOpenAiCompatibleModelSource,
  listOpenAiCompatibleModels,
  resolveOpenAiModelsUrl,
  resolveOpenAiChatCompletionsUrl,
  parseOpenAiChatResponseBody,
} from './model-source.js'
export type {
  BackgroundModelSource,
  HostLlmRuntimeLike,
  HostRoute,
  ModelCompletionRequest,
  ModelCompletionResult,
  ModelUsageSummary,
} from './model-source.js'
export { ModelGovernor, ModelGovernorError } from './model-guard.js'
export type { ModelGovernorDeps, ModelGovernorSnapshot, GovernorRejectReason } from './model-guard.js'
export {
  DreamoraAutoExtractor,
  EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_CANDIDATE_SOFT_CAP,
  RECENT_REMOVAL_BLOCK_TTL_MS,
  isPureAdvanceText,
  normalizeBodyForDedup,
  computeAutoMemoryId,
  computeAutoEventId,
  buildExtractionUserPrompt,
  parseExtractionCandidates,
  selectRelatedExistingBodies,
} from './auto-extract.js'
export type { AutoExtractSnapshot, ExtractionCandidate, AutoExtractorDeps } from './auto-extract.js'
export {
  DreamoraAutoRecall,
  registerAutoRecall,
  computeRecallDigest,
  extractRecallTerms,
  selectWithinCharBudget,
  renderRecallMessageText,
} from './auto-recall.js'
export type { AutoRecallDeps, AutoRecallSnapshot, RecalledItem, RegisterAutoRecallHandle } from './auto-recall.js'
