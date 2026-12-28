import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { createScope } from '@dreamora/core'
import type { ProjectBindings } from './bindings.js'
import type { Failure, ScopeResolution, ScopeSelector, WorkspaceRef, WorkspaceRegistryLike } from './types.js'
import { fail } from './types.js'

export interface CallerWorkspace {
  readonly ok: true
  readonly workspaceId: string
  readonly workspaceDir: string
}

export type CallerWorkspaceResolution = CallerWorkspace | Failure

function compareKey(p: string): string {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isWithinDirectory(parentDir: string, childDir: string): boolean {
  const rel = relative(compareKey(parentDir), compareKey(childDir))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * Resolves exact Core scopes from host-registered identity only:
 * - workspace: only WorkspaceRegistry.resolveBySession(sessionId); never cwd or path.
 * - project: caller supplies an existing directory under the workspace's canonical mainDirectory;
 *   adapter maps (workspaceId, canonicalRepoDir) to an opaque UUID via ProjectBindings.
 * - global: explicit 'user:$local' only.
 * All scopes require a currently valid main-session workspace context (fail closed, never degrade).
 */
export class ScopeResolver {
  private readonly workspaces: WorkspaceRegistryLike
  private readonly bindings: ProjectBindings
  private readonly enableProjectScope: boolean

  constructor(deps: { workspaces: WorkspaceRegistryLike; bindings: ProjectBindings; enableProjectScope: boolean }) {
    this.workspaces = deps.workspaces
    this.bindings = deps.bindings
    this.enableProjectScope = deps.enableProjectScope
  }

  resolveCallerWorkspace(sessionId: string, origin: string | undefined): CallerWorkspaceResolution {
    if (origin !== undefined) {
      return fail('NOT_MAIN_SESSION', 'Only main sessions (without origin) may access memory.')
    }
    let ws: WorkspaceRef | undefined
    try {
      ws = this.workspaces.resolveBySession(sessionId)
    } catch {
      return fail('SCOPE_UNAVAILABLE', 'Workspace lookup failed.')
    }
    if (ws === undefined || ws.id.length === 0 || ws.id.trim() !== ws.id) {
      return fail('SCOPE_UNAVAILABLE', 'Session is not accounted by a current workspace.')
    }
    try {
      const canonicalMain = realpathSync(this.workspaces.mainDirectory(ws.defaultEnvironmentId))
      if (!statSync(canonicalMain).isDirectory()) {
        return fail('SCOPE_UNAVAILABLE', 'Workspace main directory is not a directory.')
      }
      return { ok: true, workspaceId: ws.id, workspaceDir: canonicalMain }
    } catch {
      return fail('SCOPE_UNAVAILABLE', 'Workspace environment is unavailable.')
    }
  }

  resolveScope(
    sessionId: string,
    origin: string | undefined,
    selector: ScopeSelector,
    options: { readonly createProject: boolean },
  ): ScopeResolution {
    const caller = this.resolveCallerWorkspace(sessionId, origin)
    if (!caller.ok) return caller

    if (selector.kind === 'workspace') {
      return {
        ok: true,
        scope: createScope('workspace', caller.workspaceId),
        workspaceId: caller.workspaceId,
        workspaceDir: caller.workspaceDir,
      }
    }

    if (selector.kind === 'global') {
      return {
        ok: true,
        scope: createScope('global', 'user:$local'),
        workspaceId: caller.workspaceId,
        workspaceDir: caller.workspaceDir,
      }
    }

    if (!this.enableProjectScope) {
      return fail('PROJECT_SCOPE_DISABLED', 'Project scope is disabled by plugin configuration.')
    }
    const repoDir = selector.repoDir
    if (typeof repoDir !== 'string' || repoDir.length === 0 || !isAbsolute(repoDir)) {
      return fail('INVALID_REPO_DIR', 'repoDir must be an absolute path when scope is project.')
    }

    let canonicalRepoDir: string
    try {
      canonicalRepoDir = realpathSync(repoDir)
      if (!statSync(canonicalRepoDir).isDirectory()) {
        return fail('INVALID_REPO_DIR', 'repoDir is not an existing directory.')
      }
    } catch {
      return fail('INVALID_REPO_DIR', 'repoDir does not exist or cannot be resolved.')
    }

    if (!isWithinDirectory(caller.workspaceDir, canonicalRepoDir)) {
      return fail('REPO_OUTSIDE_WORKSPACE', 'repoDir must be inside or equal to the current workspace main directory.')
    }

    try {
      const projectId = options.createProject
        ? this.bindings.resolveOrCreate(caller.workspaceId, canonicalRepoDir)
        : this.bindings.find(caller.workspaceId, canonicalRepoDir)
      if (projectId === undefined) {
        return fail('PROJECT_NOT_BOUND', 'This repoDir is not bound to a project in this workspace yet.')
      }
      if (this.bindings.ownerWorkspaceOf(projectId) !== caller.workspaceId) {
        return fail('PROJECT_OWNERSHIP_MISMATCH', 'Project binding ownership mismatch.')
      }
      return {
        ok: true,
        scope: createScope('project', projectId),
        workspaceId: caller.workspaceId,
        workspaceDir: caller.workspaceDir,
      }
    } catch {
      return fail('PROJECT_BINDINGS_UNAVAILABLE', 'Project binding store is unavailable or corrupt.')
    }
  }
}
