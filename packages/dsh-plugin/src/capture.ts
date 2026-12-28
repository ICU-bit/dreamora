import { createHash } from 'node:crypto'
import { bodyValidationError } from './security.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Real human text only: source.kind === 'user' without a context-injection `form`. */
export function extractUserMessageTextData(data: unknown): string | undefined {
  if (!isRecord(data) || !isRecord(data.source)) return undefined
  if (data.source.kind !== 'user') return undefined
  if ('form' in data.source && data.source.form !== undefined) return undefined
  if (!Array.isArray(data.content)) return undefined

  const parts: string[] = []
  for (const block of data.content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  const text = parts.join('')
  return text.trim().length > 0 ? text : undefined
}

export function extractUserMessageTextFromEvent(event: unknown): string | undefined {
  if (!isRecord(event) || event.type !== 'user/message' || !('data' in event)) return undefined
  return extractUserMessageTextData(event.data)
}

/**
 * Shared filter for both live `session/event` capture and stored message verification:
 * main session (origin undefined), non-inherited own seq, real user input.
 */
export function extractLiveRealUserMessage(
  eventType: string,
  seq: number,
  inheritedEventCount: number,
  origin: string | undefined,
  eventData: unknown,
): { readonly text: string; readonly seq: number } | undefined {
  if (origin !== undefined || eventType !== 'user/message') return undefined
  if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(inheritedEventCount) || seq < inheritedEventCount) {
    return undefined
  }
  const text = extractUserMessageTextData(eventData)
  return text === undefined ? undefined : { text, seq }
}

export function extractCaptureBody(
  text: string,
  prefixes: readonly string[],
  maxBodyChars: number,
): string | undefined {
  if (prefixes.length === 0) return undefined
  const trimmed = text.trimStart()
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const body = trimmed.slice(prefix.length).trim()
      if (body.length > maxBodyChars) return undefined
      if (bodyValidationError(body) !== undefined) return undefined
      return body
    }
  }
  return undefined
}

/** Deterministic RFC 4122 version-5-shaped UUID from stable parts (for event replay idempotency). */
export function deterministicUuid(parts: readonly string[]): string {
  const digest = createHash('sha256').update(parts.join('\u0000'), 'utf8').digest()
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80
  const h = digest.subarray(0, 16).toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}
