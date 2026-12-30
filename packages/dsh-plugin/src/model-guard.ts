import type {
  BackgroundModelSource,
  ModelCompletionRequest,
  ModelCompletionResult,
} from './model-source.js'

export type GovernorRejectReason = 'rate-limit' | 'budget-exceeded' | 'cost-unknown' | 'unauthorized'

export class ModelGovernorError extends Error {
  readonly code = 'MODEL_GOVERNOR_REJECTED' as const
  readonly reason: GovernorRejectReason
  readonly retryAfterMs?: number

  constructor(reason: GovernorRejectReason, message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'ModelGovernorError'
    this.reason = reason
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs
  }
}

export interface ModelGovernorSnapshot {
  readonly modelKind: 'host' | 'openai'
  readonly rateLimitPerMinute: number
  readonly callsInWindow: number
  readonly totalCallsStarted: number
  readonly totalCallsSucceeded: number
  readonly totalCallsFailed: number
  readonly knownInputTokens: number
  readonly knownOutputTokens: number
  /** Number of completed calls where provider did not report authoritative token usage. Never summed as 0. */
  readonly unknownUsageCalls: number
  readonly budgetUsd: number
  /** Estimated cost of priced calls only (partial sum; never claim it is total when estimatedCostUsd is null). */
  readonly knownEstimatedCostUsd: number
  /** Total estimated cost, or null if any call lacked reliable usage/pricing so exact cost is unknown. */
  readonly estimatedCostUsd: number | null
  readonly budgetWarning80: boolean
  readonly pausedReason: 'budget-exceeded' | 'cost-unknown' | null
  readonly rejectedByRateLimit: number
  readonly rejectedByBudget: number
  readonly rejectedByRevocation: number
}

export interface ModelGovernorDeps {
  readonly source: BackgroundModelSource
  readonly rateLimitPerMinute: number
  readonly budgetUsd: number
  /** Per-million-token USD price; <= 0 or non-finite means price unknown (not free!). */
  readonly inputPricePerMillion: number
  readonly outputPricePerMillion: number
  /** When budgetUsd > 0 and cost cannot be reliably estimated, pause billed background tasks. Default true. */
  readonly blockOnUnknownCost?: boolean
  /** Live revocation check; re-evaluated right before actual dispatch (after queue wait). */
  readonly isAuthorized?: () => boolean
  readonly now?: () => number
}

/**
 * Adapter-side guardrails for background model calls:
 * - single-flight serialization (concurrency 1, never queues parallel provider calls);
 * - sliding 60s window call limit (retries that hit the provider also occupy quota);
 * - optional USD budget with 80% warning, 100% pause, and pause-on-unestimable-cost;
 * - explicit unknown-usage/unknown-cost counters (never report unknown as zero);
 * - revocation predicate re-checked at dispatch time.
 */
export class ModelGovernor {
  private readonly source: BackgroundModelSource
  private rateLimitPerMinute: number
  private budgetUsd: number
  private inputPricePerMillion: number
  private outputPricePerMillion: number
  private readonly blockOnUnknownCost: boolean
  private readonly isAuthorized: (() => boolean) | undefined
  private readonly now: () => number

  private callTimestamps: number[] = []
  private tail: Promise<unknown> = Promise.resolve()
  private totalCallsStarted = 0
  private totalCallsSucceeded = 0
  private totalCallsFailed = 0
  private knownInputTokens = 0
  private knownOutputTokens = 0
  private unknownUsageCalls = 0
  private knownEstimatedCostUsd = 0
  private unknownCostCalls = 0
  private rejectedByRateLimit = 0
  private rejectedByBudget = 0
  private rejectedByRevocation = 0

  constructor(deps: ModelGovernorDeps) {
    this.source = deps.source
    this.rateLimitPerMinute = deps.rateLimitPerMinute
    this.budgetUsd = deps.budgetUsd
    this.inputPricePerMillion = deps.inputPricePerMillion
    this.outputPricePerMillion = deps.outputPricePerMillion
    this.blockOnUnknownCost = deps.blockOnUnknownCost !== false
    this.isAuthorized = deps.isAuthorized
    this.now = deps.now ?? (() => Date.now())
  }

  /** 热更新限流与预算参数（由 `loader/volatile-update` 触发；数值均已在 config 层完成范围校验）。 */
  updateLimits(limits: {
    readonly rateLimitPerMinute?: number
    readonly budgetUsd?: number
    readonly inputPricePerMillion?: number
    readonly outputPricePerMillion?: number
  }): void {
    if (limits.rateLimitPerMinute !== undefined && Number.isFinite(limits.rateLimitPerMinute) && limits.rateLimitPerMinute >= 1) {
      this.rateLimitPerMinute = Math.floor(limits.rateLimitPerMinute)
    }
    if (limits.budgetUsd !== undefined && Number.isFinite(limits.budgetUsd) && limits.budgetUsd >= 0) {
      this.budgetUsd = limits.budgetUsd
    }
    if (limits.inputPricePerMillion !== undefined && Number.isFinite(limits.inputPricePerMillion) && limits.inputPricePerMillion >= 0) {
      this.inputPricePerMillion = limits.inputPricePerMillion
    }
    if (limits.outputPricePerMillion !== undefined && Number.isFinite(limits.outputPricePerMillion) && limits.outputPricePerMillion >= 0) {
      this.outputPricePerMillion = limits.outputPricePerMillion
    }
  }

  private pricesKnown(): boolean {
    return this.inputPricePerMillion > 0 && this.outputPricePerMillion > 0
      && Number.isFinite(this.inputPricePerMillion) && Number.isFinite(this.outputPricePerMillion)
  }

  private currentPausedReason(): 'budget-exceeded' | 'cost-unknown' | null {
    if (this.budgetUsd <= 0) return null
    if (this.knownEstimatedCostUsd >= this.budgetUsd) return 'budget-exceeded'
    if (this.blockOnUnknownCost && this.unknownCostCalls > 0) return 'cost-unknown'
    return null
  }

  snapshot(): ModelGovernorSnapshot {
    const cutoff = this.now() - 60_000
    this.callTimestamps = this.callTimestamps.filter(t => t > cutoff)
    const budgetUsd = this.budgetUsd
    return {
      modelKind: this.source.kind,
      rateLimitPerMinute: this.rateLimitPerMinute,
      callsInWindow: this.callTimestamps.length,
      totalCallsStarted: this.totalCallsStarted,
      totalCallsSucceeded: this.totalCallsSucceeded,
      totalCallsFailed: this.totalCallsFailed,
      knownInputTokens: this.knownInputTokens,
      knownOutputTokens: this.knownOutputTokens,
      unknownUsageCalls: this.unknownUsageCalls,
      budgetUsd,
      knownEstimatedCostUsd: this.knownEstimatedCostUsd,
      estimatedCostUsd: this.unknownCostCalls > 0 ? null : this.knownEstimatedCostUsd,
      budgetWarning80: budgetUsd > 0 && this.knownEstimatedCostUsd >= budgetUsd * 0.8,
      pausedReason: this.currentPausedReason(),
      rejectedByRateLimit: this.rejectedByRateLimit,
      rejectedByBudget: this.rejectedByBudget,
      rejectedByRevocation: this.rejectedByRevocation,
    }
  }

  /** Enqueue one model call onto the single-concurrency chain; rejects fast on quota/budget/revocation. */
  complete(request: ModelCompletionRequest): Promise<ModelCompletionResult> {
    const runOne = async (): Promise<ModelCompletionResult> => {
      if (this.isAuthorized !== undefined && !this.isAuthorized()) {
        this.rejectedByRevocation += 1
        throw new ModelGovernorError('unauthorized', 'Background model authorization is revoked; call not dispatched.')
      }
      const paused = this.currentPausedReason()
      if (paused !== null) {
        this.rejectedByBudget += 1
        throw new ModelGovernorError(paused === 'cost-unknown' ? 'cost-unknown' : 'budget-exceeded',
          paused === 'cost-unknown'
            ? 'Background model budget is paused because call cost cannot be reliably estimated.'
            : 'Background model budget limit has been reached.')
      }

      const now = this.now()
      const cutoff = now - 60_000
      this.callTimestamps = this.callTimestamps.filter(t => t > cutoff)
      if (this.callTimestamps.length >= this.rateLimitPerMinute) {
        const oldest = this.callTimestamps[0] ?? now
        const retryAfterMs = Math.max(100, oldest + 60_000 - now)
        this.rejectedByRateLimit += 1
        throw new ModelGovernorError('rate-limit', `Background model rate limit (${this.rateLimitPerMinute}/min) reached.`, retryAfterMs)
      }

      this.callTimestamps.push(now)
      this.totalCallsStarted += 1
      try {
        const result = await this.source.complete(request)
        this.totalCallsSucceeded += 1
        if (result.usage !== null) {
          this.knownInputTokens += result.usage.inputTokens
          this.knownOutputTokens += result.usage.outputTokens
          if (this.pricesKnown()) {
            this.knownEstimatedCostUsd += (
              result.usage.inputTokens * this.inputPricePerMillion
              + result.usage.outputTokens * this.outputPricePerMillion
            ) / 1_000_000
          } else {
            this.unknownCostCalls += 1
          }
        } else {
          this.unknownUsageCalls += 1
          this.unknownCostCalls += 1
        }
        return result
      } catch (error) {
        this.totalCallsFailed += 1
        throw error
      }
    }

    const next = this.tail.then(runOne, runOne)
    // Keep chain alive regardless of individual rejection.
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }
}
