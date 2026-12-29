import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { MemoryError, MemoryStore } from '@dreamora/core'
import type { ImportPreview, ImportResult, Scope } from '@dreamora/core'
import type { ScopeResolver } from './scope.js'
import type { Failure, ScopeSelector } from './types.js'
import { fail } from './types.js'
import { findSensitiveReason } from './security.js'

/** In-memory preview-confirm cache bounds: short-lived, single-use, bounded count and payload. */
export const IMPORT_PREVIEW_TTL_MS = 10 * 60 * 1000
export const MAX_PENDING_IMPORTS = 8
const MAX_PREVIEW_CACHE_CHARS = 20_000_000
const MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024

interface PendingImport {
  readonly scope: Scope
  readonly selector: ScopeSelector
  readonly text: string
  readonly sha256: string
  readonly summary: ImportPreview
  readonly createdAt: number
  readonly expiresAt: number
}

export interface ConflictBreakdown {
  readonly scopeMismatch: number
  readonly differentRecord: number
  readonly eventIdConflict: number
}

export type ExportDataResult =
  | { readonly ok: true; readonly scope: Scope; readonly count: number; readonly content: string }
  | Failure

export type ExportFileResult =
  | { readonly ok: true; readonly scope: Scope; readonly count: number; readonly path: string; readonly bytes: number }
  | Failure

export type PreviewImportResult =
  | {
      readonly ok: true
      readonly token: string
      readonly expiresAt: number
      readonly scope: Scope
      readonly preview: ImportPreview
      readonly breakdown: ConflictBreakdown
      readonly sensitiveRecords: number
    }
  | Failure

export type ConfirmImportResult =
  | {
      readonly ok: true
      readonly scope: Scope
      readonly result: ImportResult
      readonly previewWouldInsert: number
    }
  | Failure

export type ReadImportFileResult = { readonly ok: true; readonly text: string } | Failure

export type AdminPathResult =
  | { readonly ok: true; readonly path: string; readonly message: string }
  | Failure

export interface DreamoraDataAdminDeps {
  readonly store: MemoryStore
  readonly resolver: ScopeResolver
  /** Optional clock override for tests. */
  readonly now?: () => number
}

export interface DreamoraDataAdmin {
  exportJson(req: { readonly sessionId: string; readonly origin?: string | undefined; readonly selector: ScopeSelector }): ExportDataResult
  exportMarkdown(req: { readonly sessionId: string; readonly origin?: string | undefined; readonly selector: ScopeSelector }): ExportDataResult
  exportJsonToFile(req: {
    readonly sessionId: string
    readonly origin?: string | undefined
    readonly selector: ScopeSelector
    readonly destination: string
  }): ExportFileResult
  exportMarkdownToFile(req: {
    readonly sessionId: string
    readonly origin?: string | undefined
    readonly selector: ScopeSelector
    readonly destination: string
  }): ExportFileResult
  readImportFile(source: string): ReadImportFileResult
  previewImport(req: {
    readonly sessionId: string
    readonly origin?: string | undefined
    readonly selector: ScopeSelector
    readonly text: string
  }): PreviewImportResult
  confirmImport(req: { readonly sessionId: string; readonly origin?: string | undefined; readonly token: string }): ConfirmImportResult
  backupDatabase(req: { readonly sessionId: string; readonly origin?: string | undefined; readonly destination: string }): AdminPathResult
  restoreBackupCopy(req: {
    readonly sessionId: string
    readonly origin?: string | undefined
    readonly source: string
    readonly destination: string
  }): AdminPathResult
  /** Clears all cached preview tokens (called on plugin dispose). */
  clearPending(): void
  /** Test/diagnostic visibility into pending preview count. */
  pendingCount(): number
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function messageForCoreError(code: string): string {
  switch (code) {
    case 'INVALID_INPUT':
      return 'Content is not a valid dreamora-memory v1 JSON payload (schema, field limits or UTF-16 length limit violated).'
    case 'INVALID_SCOPE':
      return 'Resolved scope is invalid.'
    case 'CLOSED':
      return 'Memory store is closed.'
    case 'DATABASE_BUSY':
      return 'Memory store is busy; retry shortly (preview again before importing).'
    case 'DATABASE_LOCATION':
      return 'SQLite path violates Core location rules: canonical absolute .sqlite path, existing parent, non-existing destination, outside repo and cwd.'
    case 'DATABASE_FORMAT':
      return 'Database or backup file format/version is not supported.'
    case 'BACKUP_FAILED':
      return 'Snapshot creation or verification failed (destination filesystem must support hard links and be writable).'
    case 'EXPORT_LIMIT':
      return 'Export exceeds Core limit (10,000 records or 20,000,000 UTF-16 code units); nothing was truncated.'
    default:
      return 'Memory data operation failed safely.'
  }
}

const CORE_ERROR_CODES: ReadonlySet<string> = new Set([
  'CLOSED', 'INVALID_SCOPE', 'INVALID_INPUT', 'DATABASE_LOCATION', 'DATABASE_FORMAT',
  'NOT_FOUND', 'REVISION_CONFLICT', 'EVENT_CONFLICT', 'MEMORY_DELETED', 'BACKUP_FAILED',
  'DATABASE_BUSY', 'EXPORT_LIMIT',
])

function fromThrown(error: unknown): Failure {
  // Accept both bundled Core MemoryError instances and instances from a directly linked @dreamora/core
  // (unit tests construct stores via external @dreamora/core). Whitelist known codes so fs/SQLite codes never leak.
  if (error instanceof MemoryError) return fail(error.code, messageForCoreError(error.code))
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && CORE_ERROR_CODES.has(code)) return fail(code, messageForCoreError(code))
  }
  return fail('INTERNAL_ERROR', 'Memory data operation failed safely.')
}

/** Validates a user-supplied new text export target: absolute, exact ext, non-existing, existing canonical parent. */
export function resolveNewExportTarget(rawPath: string, expectedExt: '.json' | '.md'): { ok: true; path: string } | Failure {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.trim() !== rawPath || rawPath.includes('\0')) {
    return fail('INVALID_PATH', 'Target path must be a non-empty absolute path without surrounding whitespace or NUL.')
  }
  if (!isAbsolute(rawPath)) {
    return fail('INVALID_PATH', 'Target path must be absolute (quote it in double quotes when using a slash command).')
  }
  const target = resolve(rawPath)
  if (extname(target).toLowerCase() !== expectedExt) {
    return fail('INVALID_PATH', `Target file must end with ${expectedExt} to avoid clobbering unrelated files.`)
  }
  try {
    const parent = realpathSync(dirname(target))
    if (!statSync(parent).isDirectory()) return fail('DIRECTORY_NOT_FOUND', 'Target parent directory is not a directory.')
  } catch {
    return fail('DIRECTORY_NOT_FOUND', 'Target parent directory must already exist.')
  }
  if (lstatSync(target, { throwIfNoEntry: false })) {
    return fail('FILE_EXISTS', 'Target file already exists; exports never overwrite existing files. Choose a new filename.')
  }
  return { ok: true, path: target }
}

/** Atomically publishes a brand-new file via sibling temp + hard link (linkSync fails if destination exists). */
export function writeNewTextFileAtomic(target: string, content: string): Failure | undefined {
  const stage = join(dirname(target), `.dreamora-export-${randomUUID()}.tmp`)
  try {
    writeFileSync(stage, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    linkSync(stage, target)
    return undefined
  } catch (error) {
    if (lstatSync(target, { throwIfNoEntry: false })) {
      return fail('FILE_EXISTS', 'Target file appeared before publish; existing file was left untouched.')
    }
    return fail('EXPORT_WRITE_FAILED', `Could not write export file (${error instanceof Error ? error.name : 'Error'}).`)
  } finally {
    try {
      unlinkSync(stage)
    } catch {
      // Stage already linked or never created.
    }
  }
}

export function createDreamoraDataAdmin(deps: DreamoraDataAdminDeps): DreamoraDataAdmin {
  const { store, resolver } = deps
  const now = deps.now ?? Date.now
  const pending = new Map<string, PendingImport>()

  function pruneExpired(): void {
    const t = now()
    for (const [token, entry] of pending) {
      if (entry.expiresAt <= t) pending.delete(token)
    }
    while (pending.size > MAX_PENDING_IMPORTS || [...pending.values()].reduce((sum, e) => sum + e.text.length, 0) > MAX_PREVIEW_CACHE_CHARS) {
      const oldest = [...pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0]
      if (oldest === undefined) break
      pending.delete(oldest[0])
    }
  }

  function resolveForCall(sessionId: string, origin: string | undefined, selector: ScopeSelector) {
    return resolver.resolveScope(sessionId, origin, selector, { createProject: false })
  }

  function doExport(
    sessionId: string,
    origin: string | undefined,
    selector: ScopeSelector,
    kind: 'json' | 'markdown',
  ): ExportDataResult {
    try {
      const resolved = resolveForCall(sessionId, origin, selector)
      if (!resolved.ok) return resolved
      const count = store.list(resolved.scope).length
      const content = kind === 'json' ? store.exportJson(resolved.scope) : store.exportMarkdown(resolved.scope)
      return { ok: true, scope: resolved.scope, count, content }
    } catch (error) {
      return fromThrown(error)
    }
  }

  function doExportFile(
    sessionId: string,
    origin: string | undefined,
    selector: ScopeSelector,
    destination: string,
    ext: '.json' | '.md',
  ): ExportFileResult {
    const target = resolveNewExportTarget(destination, ext)
    if (!target.ok) return target
    const exported = doExport(sessionId, origin, selector, ext === '.json' ? 'json' : 'markdown')
    if (!exported.ok) return exported
    const writeErr = writeNewTextFileAtomic(target.path, exported.content)
    if (writeErr !== undefined) return writeErr
    return {
      ok: true,
      scope: exported.scope,
      count: exported.count,
      path: target.path,
      bytes: Buffer.byteLength(exported.content, 'utf8'),
    }
  }

  return {
    exportJson: ({ sessionId, origin, selector }) => doExport(sessionId, origin, selector, 'json'),
    exportMarkdown: ({ sessionId, origin, selector }) => doExport(sessionId, origin, selector, 'markdown'),

    exportJsonToFile: ({ sessionId, origin, selector, destination }) =>
      doExportFile(sessionId, origin, selector, destination, '.json'),

    exportMarkdownToFile: ({ sessionId, origin, selector, destination }) =>
      doExportFile(sessionId, origin, selector, destination, '.md'),

    readImportFile(source: string): ReadImportFileResult {
      if (typeof source !== 'string' || source.length === 0 || source.trim() !== source || source.includes('\0') || !isAbsolute(source)) {
        return fail('INVALID_PATH', 'Import source must be an absolute .json file path.')
      }
      const filePath = resolve(source)
      if (extname(filePath).toLowerCase() !== '.json') {
        return fail('INVALID_PATH', 'Import source must end with .json.')
      }
      let fd: number | undefined
      try {
        const st = lstatSync(filePath, { throwIfNoEntry: true })
        if (!st.isFile()) return fail('INVALID_PATH', 'Import source must be a regular file (not a symlink or directory).')
        fd = openSync(filePath, 'r')
        const fst = fstatSync(fd)
        if (!fst.isFile() || fst.size > MAX_IMPORT_FILE_BYTES) {
          return fail('IMPORT_TOO_LARGE', 'Import file exceeds the 64 MiB read guard or is not a regular file.')
        }
        let text = readFileSync(fd, 'utf8')
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
        if (text.includes('\0')) return fail('INVALID_INPUT', 'Import file contains NUL bytes and is not valid UTF-8 JSON.')
        return { ok: true, text }
      } catch {
        return fail('READ_FAILED', 'Could not read import file (check that it exists and is readable).')
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd)
          } catch {
            // Already closed.
          }
        }
      }
    },

    previewImport({ sessionId, origin, selector, text }): PreviewImportResult {
      try {
        const resolved = resolveForCall(sessionId, origin, selector)
        if (!resolved.ok) return resolved
        const preview = store.previewImport(resolved.scope, text)

        let scopeMismatch = 0
        let differentRecord = 0
        let eventIdConflict = 0
        for (const c of preview.conflicts) {
          if (c.reason === 'scope-mismatch') scopeMismatch++
          else if (c.reason === 'different-record') differentRecord++
          else if (c.reason === 'event-id-conflict') eventIdConflict++
        }

        // Advisory count only: user explicitly chose to import a local file; Core enforces id/scope/tombstone rules.
        let sensitiveRecords = 0
        try {
          const parsed = JSON.parse(text) as { records?: unknown }
          if (Array.isArray(parsed.records)) {
            for (const r of parsed.records) {
              if (typeof r !== 'object' || r === null || !('body' in r)) continue
              const body = (r as { body?: unknown }).body
              const tags = 'tags' in r && Array.isArray((r as { tags?: unknown }).tags) ? (r as { tags: unknown[] }).tags : []
              if (
                (typeof body === 'string' && findSensitiveReason(body) !== undefined) ||
                tags.some((tag) => typeof tag === 'string' && findSensitiveReason(tag) !== undefined)
              ) {
                sensitiveRecords++
              }
            }
          }
        } catch {
          // previewImport already validated JSON shape; ignore advisory parsing hiccups.
        }

        pruneExpired()
        const token = randomUUID()
        const createdAt = now()
        const entry: PendingImport = {
          scope: resolved.scope,
          selector: selector.repoDir !== undefined ? { kind: selector.kind, repoDir: selector.repoDir } : { kind: selector.kind },
          text,
          sha256: sha256(text),
          summary: preview,
          createdAt,
          expiresAt: createdAt + IMPORT_PREVIEW_TTL_MS,
        }
        pending.set(token, entry)
        pruneExpired()
        if (!pending.has(token)) {
          return fail('PREVIEW_CACHE_FULL', 'Pending preview cache is full; confirm or discard other previews first.')
        }

        return {
          ok: true,
          token,
          expiresAt: entry.expiresAt,
          scope: resolved.scope,
          preview,
          breakdown: { scopeMismatch, differentRecord, eventIdConflict },
          sensitiveRecords,
        }
      } catch (error) {
        return fromThrown(error)
      }
    },

    confirmImport({ sessionId, origin, token }): ConfirmImportResult {
      if (typeof token !== 'string' || token.length === 0 || token.length > 64 || token.trim() !== token) {
        return fail('INVALID_INPUT', 'token must be a non-empty preview token string.')
      }
      pruneExpired()
      const entry = pending.get(token)
      if (entry === undefined) {
        return fail('IMPORT_PREVIEW_EXPIRED', 'Preview token not found, already used, or expired (10 minutes); run preview again.')
      }
      // Single-use: remove before executing. Core's insert-only transaction makes a re-preview after error safe.
      pending.delete(token)
      try {
        // Re-resolve against current caller session/workspace/project binding; never trust cached scope blindly.
        const resolved = resolveForCall(sessionId, origin, entry.selector)
        if (!resolved.ok) return resolved
        if (resolved.scope.kind !== entry.scope.kind || resolved.scope.id !== entry.scope.id) {
          return fail('IMPORT_SCOPE_CHANGED', 'Caller workspace or project binding changed since preview; preview again.')
        }
        if (sha256(entry.text) !== entry.sha256) {
          return fail('INTERNAL_ERROR', 'Preview payload integrity check failed; preview again.')
        }
        // Core re-plans inside its write transaction: local edits and tombstones always win, never duplicate.
        const result = store.importJson(resolved.scope, entry.text)
        return { ok: true, scope: resolved.scope, result, previewWouldInsert: entry.summary.wouldInsert }
      } catch (error) {
        return fromThrown(error)
      }
    },

    backupDatabase({ sessionId, origin, destination }): AdminPathResult {
      try {
        const caller = resolver.resolveCallerWorkspace(sessionId, origin)
        if (!caller.ok) return caller
        if (
          typeof destination !== 'string' || destination.length === 0 || destination.trim() !== destination ||
          destination.includes('\0') || !isAbsolute(destination) || !destination.toLowerCase().endsWith('.sqlite')
        ) {
          return fail('INVALID_PATH', 'Backup destination must be an absolute .sqlite path.')
        }
        store.backupTo(destination)
        return {
          ok: true,
          path: resolve(destination),
          message: 'Full cross-scope SQLite snapshot written and verified; live database was not interrupted.',
        }
      } catch (error) {
        return fromThrown(error)
      }
    },

    restoreBackupCopy({ sessionId, origin, source, destination }): AdminPathResult {
      try {
        const caller = resolver.resolveCallerWorkspace(sessionId, origin)
        if (!caller.ok) return caller
        if (
          typeof source !== 'string' || !isAbsolute(source) || !source.toLowerCase().endsWith('.sqlite') ||
          typeof destination !== 'string' || destination.trim() !== destination || !isAbsolute(destination) ||
          !destination.toLowerCase().endsWith('.sqlite')
        ) {
          return fail('INVALID_PATH', 'Source and destination must be absolute .sqlite paths.')
        }
        // Never touches or swaps the live store: materializes an independent verified copy at a fresh path.
        MemoryStore.restoreBackup(source, destination, { acknowledgeRollback: true })
        return {
          ok: true,
          path: resolve(destination),
          message:
            'Independent restore copy written; live database is unchanged. ' +
            'Restoring an older snapshot can bring back memories deleted afterwards; inspect the copy before pointing databasePath at it.',
        }
      } catch (error) {
        return fromThrown(error)
      }
    },

    clearPending(): void {
      pending.clear()
    },

    pendingCount(): number {
      pruneExpired()
      return pending.size
    },
  }
}
