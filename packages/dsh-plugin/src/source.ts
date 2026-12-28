import type { MemoryStore } from '@dreamora/core'
import { extractUserMessageTextFromEvent } from './capture.js'
import { parseMessageLocator } from './locator.js'
import type { ScopeResolver } from './scope.js'
import type { Failure, ScopeSelector, SessionQueryLike, WorkspaceRegistryLike } from './types.js'
import { fail } from './types.js'

export type SourceReadResult =
  | {
      readonly ok: true
      readonly text: string
      readonly sessionId: string
      readonly seq: number
    }
  | Failure

export interface SourceReadDeps {
  readonly store: MemoryStore
  readonly resolver: ScopeResolver
  readonly workspaces: WorkspaceRegistryLike
  readonly sessionQuery: SessionQueryLike
}

export interface SourceReadInput {
  readonly sessionId: string
  readonly origin?: string | undefined
  readonly selector: ScopeSelector
  readonly memoryId: string
  readonly sourceId: string
  readonly signal?: AbortSignal | undefined
}

function revoked(message = 'Source message is no longer authorized.'): Failure {
  return fail('SOURCE_REVOKED', message)
}

/**
 * Reads original user text for a message source linked to one memory in the caller's resolved scope.
 * Enforces both memory-scope isolation and current source authorization on every read:
 * 1. Caller is a current main-session workspace member resolving the exact scope.
 * 2. Memory exists in that scope AND sourceId is present in memory.sources (blocks arbitrary message reading).
 * 3. Source session is currently accounted by the SAME workspace as the caller (even for global memories).
 * 4. Host sessionQuery.readEvent succeeds and the target is a non-inherited real user message in a main session.
 * 5. After awaiting readEvent, authorization and workspace ownership are re-checked (closes async TOCTOU window).
 */
export async function readAuthorizedSource(deps: SourceReadDeps, input: SourceReadInput): Promise<SourceReadResult> {
  const resolved = deps.resolver.resolveScope(
    input.sessionId,
    input.origin,
    input.selector,
    { createProject: false },
  )
  if (!resolved.ok) return resolved
  const initialCallerWorkspaceId = resolved.workspaceId

  const locator = parseMessageLocator(input.sourceId)
  if (locator === undefined) {
    return fail('INVALID_LOCATOR', 'Invalid source locator format.')
  }

  let memory
  try {
    memory = deps.store.get(resolved.scope, input.memoryId)
  } catch {
    return fail('MEMORY_UNAVAILABLE', 'Memory store could not read this scope.')
  }
  if (memory === undefined) {
    return fail('NOT_FOUND', 'Memory was not found in the selected scope.')
  }
  const linked = memory.sources.some((source) => source.kind === 'message' && source.id === input.sourceId)
  if (!linked) {
    return fail('SOURCE_NOT_LINKED', 'This source is not attached to the specified memory.')
  }

  const initialSourceWorkspace = deps.workspaces.resolveBySession(locator.sessionId)
  if (initialSourceWorkspace === undefined || initialSourceWorkspace.id !== initialCallerWorkspaceId) {
    return revoked('Source session is not in the caller current workspace.')
  }
  if (input.signal?.aborted) {
    return fail('ABORTED', 'Source read was cancelled.')
  }

  let window: Awaited<ReturnType<SessionQueryLike['readEvent']>>
  try {
    window = await deps.sessionQuery.readEvent({ sessionId: locator.sessionId, seq: locator.seq })
  } catch {
    return revoked('Source session or message is unavailable.')
  }

  // Re-check after the asynchronous host read: revocation/deletion/migration during await must win.
  if (input.signal?.aborted) {
    return fail('ABORTED', 'Source read was cancelled.')
  }
  const postCaller = deps.resolver.resolveCallerWorkspace(input.sessionId, input.origin)
  if (!postCaller.ok || postCaller.workspaceId !== initialCallerWorkspaceId) {
    return revoked('Caller workspace changed during source read.')
  }
  const postSourceWorkspace = deps.workspaces.resolveBySession(locator.sessionId)
  if (postSourceWorkspace === undefined || postSourceWorkspace.id !== initialCallerWorkspaceId) {
    return revoked('Source workspace ownership changed during source read.')
  }

  if (window.session.id !== locator.sessionId || window.session.origin !== undefined) {
    return revoked('Source event does not belong to an ordinary main session.')
  }
  if (!Number.isSafeInteger(window.inheritedEventCount) || window.inheritedEventCount < 0 || locator.seq < window.inheritedEventCount) {
    return revoked('Source sequence belongs to a fork-inherited prefix.')
  }
  const text = extractUserMessageTextFromEvent(window.target)
  if (text === undefined) {
    return revoked('Source event is not a real user message.')
  }

  return { ok: true, text, sessionId: locator.sessionId, seq: locator.seq }
}
