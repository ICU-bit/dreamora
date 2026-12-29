import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryStore, defaultDatabaseFilename } from '@dreamora/core'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { Config, resolveConfig } from './config.js'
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

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Programmatic host/UI data-exchange service (export/preview-confirm import/backup/restore copy). */
    readonly dreamoraData?: DreamoraDataAdmin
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
  const cfg = resolveConfig(rawConfig)

  let store: MemoryStore
  let mapFile: string
  if (cfg.databasePath !== '') {
    if (!isAbsolute(cfg.databasePath) || !cfg.databasePath.toLowerCase().endsWith('.sqlite')) {
      throw new Error('Dreamora config.databasePath must be an absolute path ending in .sqlite')
    }
    mkdirSync(dirname(cfg.databasePath), { recursive: true })
    store = MemoryStore.open(cfg.databasePath)
    mapFile = join(dirname(cfg.databasePath), 'dreamora-project-bindings.json')
  } else {
    store = MemoryStore.openDefault()
    mapFile = join(dirname(defaultDatabaseFilename()), 'dreamora-project-bindings.json')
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

    const tools = createDreamoraTools({ store, resolver, workspaces, sessionQuery, lastUserSeq })
    for (const tool of tools) {
      ctx.tools.register(tool)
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
      liftMask(agent)
      return undefined
    }, { global: true })

    ctx.effect(() => () => {
      for (const agent of [...masks.keys()]) liftMask(agent)
    }, 'dreamora.subagent-tool-masks')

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

        const body = extractCaptureBody(message.text, cfg.capturePrefixes, cfg.maxBodyChars)
        if (body === undefined) return

        const resolved = resolver.resolveScope(sid, origin, { kind: 'workspace' }, { createProject: false })
        if (!resolved.ok || resolved.scope.kind !== 'workspace') return

        const locator = formatMessageLocator(sid, message.seq)
        const memoryId = deterministicUuid(['dreamora-memory', sid, String(message.seq), resolved.scope.id])
        const eventId = deterministicUuid(['dreamora-event', sid, String(message.seq), resolved.scope.id])
        store.create(resolved.scope, {
          memoryId,
          eventId,
          body,
          sources: [{ kind: 'message', id: locator }],
        })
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
      registerAdminHttpLifecycle(ctx, {
        store,
        resolver,
        workspaces,
        sessionQuery,
        dataAdmin,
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
