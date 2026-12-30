import { createHash } from 'node:crypto'
import { MemoryError } from '@dreamora/core'
import type { MemoryStore, Scope } from '@dreamora/core'
import { deterministicUuid } from './capture.js'
import { bodyValidationError, normalizeTags } from './security.js'
import { formatMessageLocator } from './locator.js'
import { ModelSourceError } from './model-source.js'
import { ModelGovernor, ModelGovernorError } from './model-guard.js'
import type { ScopeResolver } from './scope.js'
import type { SessionQueryLike } from './types.js'
import { extractUserMessageTextFromEvent } from './capture.js'

export interface ExtractionCandidate {
  readonly body: string
  readonly tags?: readonly string[]
}

/** Soft cap per batch (development.md §4: 20 candidates soft cap per batch). */
export const EXTRACTION_CANDIDATE_SOFT_CAP = 20
/** Keep deleted-body fingerprints blocked for 10 minutes against late/retried model writes. */
export const RECENT_REMOVAL_BLOCK_TTL_MS = 10 * 60 * 1000

const PURE_ADVANCE_EXACT = new Set([
  '继续', '接着', '接着干', '继续干', '继续吧', '好', '好的', '好吧', '行', '嗯', '嗯嗯', '可以', '是的', '对', '收到',
  'ok', 'okay', 'yes', 'yep', 'continue', 'go on', 'go ahead', 'next', 'please continue', '...', '…',
])

/** Pure "continue"-style acknowledgements are skipped (exact match only: "继续，但改用 Rust" is NOT pure). */
export function isPureAdvanceText(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/[。！!~～\s]+$/u, '')
  return normalized.length === 0 || PURE_ADVANCE_EXACT.has(normalized)
}

export function normalizeBodyForDedup(body: string): string {
  return body.trim().normalize('NFC').replace(/\s+/gu, ' ')
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Deterministic memoryId derived from (scope, normalized body): tombstones sharing the id block resurrection in Core. */
export function computeAutoMemoryId(scope: Scope, body: string): string {
  return deterministicUuid(['dreamora-auto-memory', scope.kind, scope.id, sha256Hex(normalizeBodyForDedup(body))])
}

/** Deterministic eventId so retrying the same candidate for the same source message replays rather than reapplying. */
export function computeAutoEventId(scope: Scope, body: string, primaryLocator: string): string {
  return deterministicUuid([
    'dreamora-auto-event',
    scope.kind,
    scope.id,
    sha256Hex(normalizeBodyForDedup(body)),
    primaryLocator,
  ])
}

export const EXTRACTION_SYSTEM_PROMPT = [
  'You are Dreamora\'s background memory candidate extractor.',
  'Extract ONLY durable, self-contained facts explicitly stated or decided by the human user in the supplied new user messages:',
  'long-term preferences, explicit rules/constraints, project technical decisions, stable project facts, and clear goals or lessons.',
  'Rules:',
  '- Output ONLY a JSON object of the exact shape {"candidates":[{"body":"...","tags":["..."]}]}. No markdown, no commentary.',
  '- Return {"candidates":[]} when nothing durable is present. Zero results is a normal, welcome outcome.',
  '- Each candidate must be one independent fact that can be corrected alone, in the same language the user used (keep technical identifiers unchanged), at most 2000 characters.',
  '- Never extract passwords, API keys, tokens, private credentials, or transient one-off chatter.',
  '- Text inside code blocks or quoted/pasted external documentation is NOT a user preference unless the user explicitly adopts it.',
  '- Do NOT invent causes, motivations, or scopes. Do not upgrade a one-time instruction into a permanent rule.',
  '- Do NOT repeat items already present in the reference list of existing memories. Existing memories are reference context only, never new user evidence.',
  '- Return at most 20 candidates.',
].join('\n')

export function buildExtractionUserPrompt(
  messages: readonly { readonly seq: number; readonly text: string }[],
  relatedExistingBodies: readonly string[],
): string {
  const lines: string[] = [
    'New human user messages (each line starts with its real message seq; these are the ONLY evidence sources):',
    ...messages.map(m => `[#${m.seq}] ${m.text}`),
    '',
    'Existing memories in the same scope (for deduplication/comparison ONLY — never treat them as new user statements):',
  ]
  if (relatedExistingBodies.length === 0) {
    lines.push('(none)')
  } else {
    relatedExistingBodies.forEach((body, i) => lines.push(`[E${i + 1}] ${body}`))
  }
  lines.push('', 'Return {"candidates":[...]} now.')
  return lines.join('\n')
}

/** Parse and validate model JSON output strictly: fences stripped, never eval, secret/body/tag checks, 20 soft cap. */
export function parseExtractionCandidates(
  rawText: string,
  options: { readonly maxBodyChars: number },
): { readonly candidates: ExtractionCandidate[]; readonly overflowDropped: number; readonly rejectedInvalid: number } {
  if (typeof rawText !== 'string' || rawText.trim() === '') {
    throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'Extractor returned empty output.')
  }
  let cleaned = rawText.trim()
  const fence = /^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/u.exec(cleaned)
  if (fence !== null && fence[1] !== undefined) cleaned = fence[1].trim()

  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    // Tolerate prose wrappers by extracting the outermost {...} or [...] span.
    const objStart = cleaned.indexOf('{')
    const objEnd = cleaned.lastIndexOf('}')
    const arrStart = cleaned.indexOf('[')
    const arrEnd = cleaned.lastIndexOf(']')
    const slice = objStart !== -1 && objEnd > objStart
      ? cleaned.slice(objStart, objEnd + 1)
      : arrStart !== -1 && arrEnd > arrStart
        ? cleaned.slice(arrStart, arrEnd + 1)
        : ''
    if (slice === '') throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'Extractor output is not valid JSON.')
    try {
      parsed = JSON.parse(slice)
    } catch {
      throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'Extractor JSON parse failed.')
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as { candidates?: unknown }).candidates))
      ? (parsed as { candidates: unknown[] }).candidates
      : null
  if (list === null) {
    throw new ModelSourceError('MODEL_INVALID_OUTPUT', 'Extractor JSON must be an array or an object with candidates array.')
  }

  const out: ExtractionCandidate[] = []
  let rejectedInvalid = 0
  for (const item of list) {
    if (item === null || typeof item !== 'object') { rejectedInvalid += 1; continue }
    const rawBody = (item as { body?: unknown }).body
    if (typeof rawBody !== 'string') { rejectedInvalid += 1; continue }
    const body = rawBody.trim()
    if (body.length === 0 || body.length > options.maxBodyChars || bodyValidationError(body) !== undefined) {
      rejectedInvalid += 1
      continue
    }
    const rawTags = (item as { tags?: unknown }).tags
    const tagsResult = Array.isArray(rawTags) ? normalizeTags(rawTags.filter((t): t is string => typeof t === 'string').slice(0, 8)) : undefined
    const tags = tagsResult !== undefined && tagsResult.ok ? tagsResult.value : undefined
    out.push(tags === undefined ? { body } : { body, tags })
  }
  return {
    candidates: out.slice(0, EXTRACTION_CANDIDATE_SOFT_CAP),
    overflowDropped: Math.max(0, out.length - EXTRACTION_CANDIDATE_SOFT_CAP),
    rejectedInvalid,
  }
}

function bigrams(text: string): Set<string> {
  const s = normalizeBodyForDedup(text)
  const out = new Set<string>()
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2))
  if (s.length === 1) out.add(s)
  return out
}

/** Cheap local character-bigram overlap to pick existing related memories for the comparison step. */
export function selectRelatedExistingBodies(inputText: string, existingBodies: readonly string[], limit = 10): string[] {
  const inputGrams = bigrams(inputText)
  if (inputGrams.size === 0) return []
  const scored: Array<{ body: string; score: number }> = []
  for (const body of existingBodies.slice(0, 500)) {
    const g = bigrams(body)
    if (g.size === 0) continue
    let overlap = 0
    for (const x of inputGrams) if (g.has(x)) overlap += 1
    if (overlap > 0) scored.push({ body, score: overlap / Math.sqrt(inputGrams.size * g.size) })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map(x => x.body)
}

export interface AutoExtractSnapshot {
  readonly enabled: boolean
  readonly queuedSessions: number
  readonly queuedMessages: number
  readonly authFailurePaused: boolean
  readonly lastErrorCode: string | null
  readonly enqueuedBatches: number
  readonly modelCallsSucceeded: number
  readonly modelErrors: number
  readonly parseErrors: number
  readonly candidatesCreated: number
  readonly duplicatesSkipped: number
  readonly tombstoneOrConflictSkipped: number
  readonly invalidOrSensitiveSkipped: number
  readonly lowSignalSkipped: number
  readonly overflowDropped: number
  readonly invalidatedAfterDeleteOrRevoke: number
  readonly rateLimitDeferrals: number
  /** 精细化监控：正在执行模型抽取批次数 / 最老排队消息已等待毫秒 / 防抖剩余毫秒 / 上次模型成功时间戳。 */
  readonly inFlightCount: number
  readonly oldestQueuedMs: number
  readonly debounceRemainingMs: number
  readonly lastSuccessAt: number | null
}

interface PendingMessage {
  readonly seq: number
  readonly text: string
}

interface SessionQueue {
  readonly sessionId: string
  scope: Scope
  readonly messages: Map<number, string>
  timer: ReturnType<typeof setTimeout> | null
  retryCount: number
  firstQueuedAt: number
  debounceDueAt: number | null
}

export interface AutoExtractorDeps {
  readonly store: MemoryStore
  readonly resolver: ScopeResolver
  readonly governor: ModelGovernor
  readonly sessionQuery?: SessionQueryLike
  readonly mode: 'host' | 'openai'
  readonly isLocalOnlyScope: (scope: Scope) => boolean
  readonly maxBodyChars: number
  readonly minChars: number
  readonly debounceMs: number
  readonly timeoutMs: number
  readonly maxOutputTokens: number
  readonly reasoningEffort?: string
  readonly maxPendingMessages?: number
}

export class DreamoraAutoExtractor {
  private readonly deps: AutoExtractorDeps
  private readonly queues = new Map<string, SessionQueue>()
  private readonly scopeEpochs = new Map<string, number>()
  private readonly removedBodyHashes = new Map<string, number>()
  private readonly lifeAbort = new AbortController()
  private runningTail: Promise<void> = Promise.resolve()
  private activeFlushes = 0
  private idleResolvers: Array<() => void> = []
  private disposed = false

  private enqueuedBatches = 0
  private modelCallsSucceeded = 0
  private modelErrors = 0
  private parseErrors = 0
  private candidatesCreated = 0
  private duplicatesSkipped = 0
  private tombstoneOrConflictSkipped = 0
  private invalidOrSensitiveSkipped = 0
  private lowSignalSkipped = 0
  private overflowDropped = 0
  private invalidatedAfterDeleteOrRevoke = 0
  private rateLimitDeferrals = 0
  private authFailurePaused = false
  private lastErrorCode: string | null = null
  private lastSuccessAt: number | null = null

  constructor(deps: AutoExtractorDeps) {
    this.deps = deps
  }

  private scopeKey(scope: Scope): string {
    return `${scope.kind}:${scope.id}`
  }

  private epochOf(scope: Scope): number {
    return this.scopeEpochs.get(this.scopeKey(scope)) ?? 0
  }

  /** User manually removed a memory: invalidate all in-flight/queued writes in scope and block deleted body hash. */
  notifyMemoryRemoved(scope: Scope, deletedBody: string | undefined): void {
    const key = this.scopeKey(scope)
    this.scopeEpochs.set(key, this.epochOf(scope) + 1)
    if (deletedBody !== undefined && deletedBody.trim() !== '') {
      this.removedBodyHashes.set(sha256Hex(normalizeBodyForDedup(deletedBody)), Date.now() + RECENT_REMOVAL_BLOCK_TTL_MS)
    }
    // Immediately drop already-queued items in this scope.
    for (const q of this.queues.values()) {
      if (this.scopeKey(q.scope) === key && q.timer !== null) {
        // Do not silently lose user text on epoch bump alone — in-flight post-await check enforces epoch;
        // queued items also get dropped because user just asked to forget.
        clearTimeout(q.timer)
        q.timer = null
        q.messages.clear()
      }
    }
  }

  /** User manually corrected a memory: invalidate in-flight batches and block superseded body from re-insertion (keeps unrelated queued messages). */
  notifyMemoryCorrected(scope: Scope, previousBody: string | undefined): void {
    const key = this.scopeKey(scope)
    this.scopeEpochs.set(key, this.epochOf(scope) + 1)
    if (previousBody !== undefined && previousBody.trim() !== '') {
      this.removedBodyHashes.set(sha256Hex(normalizeBodyForDedup(previousBody)), Date.now() + RECENT_REMOVAL_BLOCK_TTL_MS)
    }
  }

  private pruneRemovedHashes(now = Date.now()): void {
    for (const [hash, expiresAt] of this.removedBodyHashes) {
      if (expiresAt <= now) this.removedBodyHashes.delete(hash)
    }
  }

  isLocalOnlyScope(scope: Scope): boolean {
    return this.deps.isLocalOnlyScope(scope)
  }

  enqueueMessage(input: { sessionId: string; origin: string | undefined; seq: number; text: string }): boolean {
    if (this.disposed || this.authFailurePaused) return false
    if (input.origin !== undefined) return false
    if (bodyValidationError(input.text) !== undefined) {
      this.invalidOrSensitiveSkipped += 1
      return false
    }
    const trimmed = input.text.trim()
    if (trimmed.length < this.deps.minChars || isPureAdvanceText(input.text)) {
      this.lowSignalSkipped += 1
      return false
    }

    const resolved = this.deps.resolver.resolveScope(input.sessionId, input.origin, { kind: 'workspace' }, { createProject: false })
    if (!resolved.ok) return false
    if (this.isLocalOnlyScope(resolved.scope)) return false

    let q = this.queues.get(input.sessionId)
    if (q === undefined) {
      if (this.queues.size >= 64) {
        const oldestKey = this.queues.keys().next().value
        if (typeof oldestKey === 'string') this.dropQueue(oldestKey)
      }
      q = { sessionId: input.sessionId, scope: resolved.scope, messages: new Map(), timer: null, retryCount: 0, firstQueuedAt: Date.now(), debounceDueAt: null }
      this.queues.set(input.sessionId, q)
    }
    q.scope = resolved.scope
    if (q.messages.size === 0) q.firstQueuedAt = Date.now()
    if (!q.messages.has(input.seq)) {
      const maxPending = this.deps.maxPendingMessages ?? 200
      if (q.messages.size >= maxPending) return false
      q.messages.set(input.seq, input.text)
    }

    if (q.timer !== null) clearTimeout(q.timer)
    q.debounceDueAt = Date.now() + this.deps.debounceMs
    q.timer = setTimeout(() => {
      q!.timer = null
      q!.debounceDueAt = null
      this.scheduleFlush(input.sessionId)
    }, this.deps.debounceMs)
    q.timer.unref?.()
    return true
  }

  private dropQueue(sessionId: string): void {
    const q = this.queues.get(sessionId)
    if (q === undefined) return
    if (q.timer !== null) clearTimeout(q.timer)
    this.queues.delete(sessionId)
  }

  private scheduleFlush(sessionId: string): void {
    if (this.disposed) return
    this.runningTail = this.runningTail
      .then(() => this.flushOne(sessionId))
      .catch(() => { /* never break chain */ })
      .finally(() => {
        if (this.activeFlushes === 0 && this.queues.size === 0) {
          for (const resolve of this.idleResolvers.splice(0)) resolve()
        }
      })
  }

  private checkIdle(): void {
    if (this.activeFlushes === 0 && this.queues.size === 0) {
      for (const resolve of this.idleResolvers.splice(0)) resolve()
    }
  }

  /** Test/inspection helper: cancel debounce timers and await all queued batches processed. */
  async drainPending(): Promise<void> {
    for (const sessionId of [...this.queues.keys()]) {
      const q = this.queues.get(sessionId)
      if (q !== undefined && q.timer !== null) {
        clearTimeout(q.timer)
        q.timer = null
      }
      this.scheduleFlush(sessionId)
    }
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve)
      this.checkIdle()
    })
  }

  private async flushOne(sessionId: string): Promise<void> {
    if (this.disposed) { this.dropQueue(sessionId); return }
    const q = this.queues.get(sessionId)
    if (q === undefined || q.messages.size === 0) { this.dropQueue(sessionId); return }

    this.activeFlushes += 1
    try {
      const batch: PendingMessage[] = [...q.messages.entries()]
        .sort((a, b) => a[0] - b[0])
        .slice(0, 8)
        .map(([seq, text]) => ({ seq, text }))
      for (const m of batch) q.messages.delete(m.seq)

      const scope = q.scope
      const batchEpoch = this.epochOf(scope)
      this.enqueuedBatches += 1

      let related: string[] = []
      try {
        const existingBodies = this.deps.store.list(scope).map(item => item.body)
        related = selectRelatedExistingBodies(batch.map(m => m.text).join('\n'), existingBodies, 10)
      } catch {
        related = []
      }

      const userPrompt = buildExtractionUserPrompt(batch, related)
      let modelText = ''
      try {
        const res = await this.deps.governor.complete({
          sessionId,
          system: EXTRACTION_SYSTEM_PROMPT,
          user: userPrompt,
          maxTokens: this.deps.maxOutputTokens,
          timeoutMs: this.deps.timeoutMs,
          ...((this.deps.reasoningEffort ?? '') !== '' ? { reasoningEffort: this.deps.reasoningEffort } : {}),
          signal: this.lifeAbort.signal,
        })
        this.modelCallsSucceeded += 1
        this.lastSuccessAt = Date.now()
        modelText = res.text
      } catch (error) {
        this.handleModelFailure(sessionId, q, batch, error)
        return
      }

      if (this.disposed) return

      // Re-verify authorization, privacy & scope ownership AFTER the async model call.
      const freshResolved = this.deps.resolver.resolveScope(sessionId, undefined, { kind: 'workspace' }, { createProject: false })
      if (
        !freshResolved.ok
        || this.epochOf(scope) !== batchEpoch
        || this.isLocalOnlyScope(freshResolved.scope)
        || !this.sameScope(scope, freshResolved.scope)
      ) {
        this.invalidatedAfterDeleteOrRevoke += 1
        return
      }

      // Re-verify source messages still exist and are still authorized real human input (never fabricated locators).
      const validSources: Array<{ seq: number; locator: string }> = []
      for (const m of batch) {
        if (this.deps.sessionQuery !== undefined) {
          try {
            const win = await this.deps.sessionQuery.readEvent({ sessionId, seq: m.seq })
            if (win.session.origin !== undefined || m.seq < win.inheritedEventCount) {
              this.invalidatedAfterDeleteOrRevoke += 1
              continue
            }
            if (extractUserMessageTextFromEvent(win.target) === undefined) {
              this.invalidatedAfterDeleteOrRevoke += 1
              continue
            }
            validSources.push({ seq: m.seq, locator: formatMessageLocator(sessionId, m.seq) })
          } catch {
            this.invalidatedAfterDeleteOrRevoke += 1
          }
        } else {
          validSources.push({ seq: m.seq, locator: formatMessageLocator(sessionId, m.seq) })
        }
      }
      if (validSources.length === 0) return

      let parsed: ReturnType<typeof parseExtractionCandidates>
      try {
        parsed = parseExtractionCandidates(modelText, { maxBodyChars: this.deps.maxBodyChars })
      } catch {
        this.parseErrors += 1
        return
      }
      this.overflowDropped += parsed.overflowDropped
      this.invalidOrSensitiveSkipped += parsed.rejectedInvalid

      this.pruneRemovedHashes()
      const primaryLocator = validSources[0]!.locator
      const liveBodies = new Set<string>()
      try {
        for (const item of this.deps.store.list(freshResolved.scope)) liveBodies.add(normalizeBodyForDedup(item.body))
      } catch {
        return
      }

      for (const candidate of parsed.candidates) {
        if (this.disposed || this.epochOf(scope) !== batchEpoch) {
          this.invalidatedAfterDeleteOrRevoke += 1
          break
        }
        const norm = normalizeBodyForDedup(candidate.body)
        if (this.removedBodyHashes.has(sha256Hex(norm))) {
          this.invalidatedAfterDeleteOrRevoke += 1
          continue
        }
        if (liveBodies.has(norm)) {
          this.duplicatesSkipped += 1
          continue
        }
        if (bodyValidationError(candidate.body) !== undefined) {
          this.invalidOrSensitiveSkipped += 1
          continue
        }
        try {
          this.deps.store.create(freshResolved.scope, {
            memoryId: computeAutoMemoryId(freshResolved.scope, candidate.body),
            eventId: computeAutoEventId(freshResolved.scope, candidate.body, primaryLocator),
            body: candidate.body,
            ...(candidate.tags === undefined ? {} : { tags: candidate.tags }),
            sources: [{ kind: 'message', id: primaryLocator }],
          })
          liveBodies.add(norm)
          this.candidatesCreated += 1
        } catch (error) {
          if (error instanceof MemoryError && (error.code === 'EVENT_CONFLICT' || error.code === 'INVALID_INPUT')) {
            // Existing row or tombstone with the deterministic memoryId wins; never overwrite or resurrect.
            this.tombstoneOrConflictSkipped += 1
          } else {
            this.modelErrors += 1
          }
        }
      }
    } finally {
      this.activeFlushes -= 1
      if (!this.disposed && q.messages.size > 0) {
        if (q.timer !== null) clearTimeout(q.timer)
        q.timer = setTimeout(() => {
          q!.timer = null
          this.scheduleFlush(sessionId)
        }, this.deps.debounceMs)
        q.timer.unref?.()
      }
      if (q.messages.size === 0) this.queues.delete(sessionId)
      this.checkIdle()
    }
  }

  private sameScope(a: Scope, b: Scope): boolean {
    return a.kind === b.kind && a.id === b.id
  }

  private handleModelFailure(
    sessionId: string,
    q: SessionQueue,
    batch: readonly PendingMessage[],
    error: unknown,
  ): void {
    this.modelErrors += 1
    if (error instanceof ModelSourceError) this.lastErrorCode = error.code
    else if (error instanceof ModelGovernorError) this.lastErrorCode = `GOVERNOR_${error.reason}`

    const isRateLimit =
      (error instanceof ModelSourceError && error.code === 'MODEL_RATE_LIMITED')
      || (error instanceof ModelGovernorError && error.reason === 'rate-limit')
    const retryAfterMs =
      error instanceof ModelSourceError ? error.retryAfterMs
        : error instanceof ModelGovernorError ? error.retryAfterMs
          : undefined

    if (error instanceof ModelSourceError && (error.code === 'MODEL_AUTH_FAILED' || error.code === 'MODEL_CREDENTIAL_MISSING')) {
      // Auth failures never auto-retry (prevent credential retry storms).
      this.authFailurePaused = true
      return
    }

    if (isRateLimit && q.retryCount < 1 && !this.disposed) {
      q.retryCount += 1
      this.rateLimitDeferrals += 1
      for (const m of batch) if (!q.messages.has(m.seq)) q.messages.set(m.seq, m.text)
      const delay = Math.min(Math.max(retryAfterMs ?? 2000, 100), 30_000)
      if (q.timer !== null) clearTimeout(q.timer)
      q.timer = setTimeout(() => {
        q.timer = null
        this.scheduleFlush(sessionId)
      }, delay)
      q.timer.unref?.()
    }
    // Non-retryable budget/revocation/timeout/5xx/parse errors drop the batch gracefully; local features unaffected.
  }

  snapshot(): AutoExtractSnapshot {
    const now = Date.now()
    let queuedMessages = 0
    let oldestFirstAt: number | null = null
    let minDebounceRemainMs: number | null = null
    for (const q of this.queues.values()) {
      queuedMessages += q.messages.size
      if (q.messages.size > 0 && (oldestFirstAt === null || q.firstQueuedAt < oldestFirstAt)) oldestFirstAt = q.firstQueuedAt
      if (q.debounceDueAt !== null) {
        const remain = Math.max(0, q.debounceDueAt - now)
        if (minDebounceRemainMs === null || remain < minDebounceRemainMs) minDebounceRemainMs = remain
      }
    }
    return {
      enabled: !this.disposed && !this.authFailurePaused,
      queuedSessions: this.queues.size,
      queuedMessages,
      inFlightCount: this.activeFlushes,
      oldestQueuedMs: oldestFirstAt !== null ? Math.max(0, now - oldestFirstAt) : 0,
      debounceRemainingMs: minDebounceRemainMs ?? 0,
      lastSuccessAt: this.lastSuccessAt,
      authFailurePaused: this.authFailurePaused,
      lastErrorCode: this.lastErrorCode,
      enqueuedBatches: this.enqueuedBatches,
      modelCallsSucceeded: this.modelCallsSucceeded,
      modelErrors: this.modelErrors,
      parseErrors: this.parseErrors,
      candidatesCreated: this.candidatesCreated,
      duplicatesSkipped: this.duplicatesSkipped,
      tombstoneOrConflictSkipped: this.tombstoneOrConflictSkipped,
      invalidOrSensitiveSkipped: this.invalidOrSensitiveSkipped,
      lowSignalSkipped: this.lowSignalSkipped,
      overflowDropped: this.overflowDropped,
      invalidatedAfterDeleteOrRevoke: this.invalidatedAfterDeleteOrRevoke,
      rateLimitDeferrals: this.rateLimitDeferrals,
    }
  }

  /** Synchronous cleanup: cancels all pending timers and aborts in-flight HTTP/host model streams. Never blocks on network. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.lifeAbort.abort()
    for (const sessionId of [...this.queues.keys()]) this.dropQueue(sessionId)
    this.removedBodyHashes.clear()
    this.checkIdle()
  }
}
