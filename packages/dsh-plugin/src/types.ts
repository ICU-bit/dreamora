import type { Scope } from '@dreamora/core'

export interface WorkspaceRef {
  readonly id: string
  readonly defaultEnvironmentId: string
}

/** Narrow host surface so adapter logic never touches full Cordis service instances. */
export interface WorkspaceRegistryLike {
  resolveBySession(sessionId: string): WorkspaceRef | undefined
  mainDirectory(defaultEnvironmentId: string): string
}

export interface SessionWindowLike {
  readonly session: { readonly id: string; readonly origin?: string | undefined }
  readonly inheritedEventCount: number
  readonly target: unknown
}

export interface SessionQueryLike {
  readEvent(request: { readonly sessionId: string; readonly seq: number }): Promise<SessionWindowLike>
}

export type RequestedScopeKind = 'workspace' | 'project' | 'global'

export interface ScopeSelector {
  readonly kind: RequestedScopeKind
  readonly repoDir?: string
}

export interface Failure {
  readonly ok: false
  readonly code: string
  readonly message: string
}

export type ScopeResolution =
  | {
      readonly ok: true
      readonly scope: Scope
      readonly workspaceId: string
      readonly workspaceDir: string
    }
  | Failure

export function fail(code: string, message: string): Failure {
  return { ok: false, code, message }
}
