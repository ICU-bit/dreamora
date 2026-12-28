import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

interface BindingRow {
  readonly workspaceId: string
  readonly repoDir: string
  readonly projectId: string
}

interface PersistedFile {
  readonly version: 1
  readonly bindings: readonly BindingRow[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validKeyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.isWellFormed() && value.trim() === value
}

function repoKey(canonicalRepoDir: string): string {
  return process.platform === 'win32' ? canonicalRepoDir.toLowerCase() : canonicalRepoDir
}

/**
 * Persistent (workspaceId, canonicalRepoDir) -> projectUuid mapping stored beside the Core database
 * (never in the repo or in DSH profile config). Nested by workspaceId so a project binding can never
 * be resolved from a different workspace. Writes are atomic and update memory only after disk succeeds.
 */
export class ProjectBindings {
  private readonly filename: string
  private loaded = false
  private rows = new Map<string, Map<string, { readonly repoDir: string; readonly projectId: string }>>()

  constructor(filename: string) {
    this.filename = filename
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    const next = new Map<string, Map<string, { readonly repoDir: string; readonly projectId: string }>>()
    const seenProjectIds = new Set<string>()
    if (existsSync(this.filename)) {
      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(this.filename, 'utf8'))
      } catch {
        throw new Error('PROJECT_BINDINGS_CORRUPT')
      }
      if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.bindings)) {
        throw new Error('PROJECT_BINDINGS_CORRUPT')
      }
      for (const item of parsed.bindings) {
        if (!isRecord(item) || !validKeyString(item.workspaceId) || !validKeyString(item.repoDir) || !validKeyString(item.projectId)) {
          throw new Error('PROJECT_BINDINGS_CORRUPT')
        }
        const workspaceId = item.workspaceId
        const repoDir = item.repoDir
        const projectId = item.projectId
        if (seenProjectIds.has(projectId)) throw new Error('PROJECT_BINDINGS_CORRUPT')
        seenProjectIds.add(projectId)
        const key = repoKey(repoDir)
        const inner = next.get(workspaceId) ?? new Map<string, { readonly repoDir: string; readonly projectId: string }>()
        if (inner.has(key)) throw new Error('PROJECT_BINDINGS_CORRUPT')
        inner.set(key, { repoDir, projectId })
        next.set(workspaceId, inner)
      }
    }
    this.rows = next
    this.loaded = true
  }

  private serializeFrom(rows: ReadonlyMap<string, ReadonlyMap<string, { readonly repoDir: string; readonly projectId: string }>>): PersistedFile {
    const bindings: BindingRow[] = []
    for (const [workspaceId, inner] of rows) {
      for (const entry of inner.values()) {
        bindings.push({ workspaceId, repoDir: entry.repoDir, projectId: entry.projectId })
      }
    }
    bindings.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId) || a.repoDir.localeCompare(b.repoDir))
    return { version: 1, bindings }
  }

  private persistNext(next: Map<string, Map<string, { readonly repoDir: string; readonly projectId: string }>>): void {
    const content = `${JSON.stringify(this.serializeFrom(next), null, 2)}\n`
    const tmp = `${this.filename}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 })
    try {
      renameSync(tmp, this.filename)
    } catch (error) {
      try {
        unlinkSync(tmp)
      } catch {
        // Best-effort temp cleanup; original write failure is rethrown below.
      }
      throw error
    }
  }

  find(workspaceId: string, canonicalRepoDir: string): string | undefined {
    this.ensureLoaded()
    return this.rows.get(workspaceId)?.get(repoKey(canonicalRepoDir))?.projectId
  }

  resolveOrCreate(workspaceId: string, canonicalRepoDir: string): string {
    this.ensureLoaded()
    const existing = this.find(workspaceId, canonicalRepoDir)
    if (existing !== undefined) return existing

    const projectId = randomUUID()
    const inner = new Map(this.rows.get(workspaceId) ?? [])
    inner.set(repoKey(canonicalRepoDir), { repoDir: canonicalRepoDir, projectId })
    const next = new Map(this.rows)
    next.set(workspaceId, inner)
    this.persistNext(next)
    this.rows = next
    return projectId
  }

  /** Returns the unique workspace owner of a projectId, if bound. */
  ownerWorkspaceOf(projectId: string): string | undefined {
    this.ensureLoaded()
    for (const [workspaceId, inner] of this.rows) {
      for (const entry of inner.values()) {
        if (entry.projectId === projectId) return workspaceId
      }
    }
    return undefined
  }
}
