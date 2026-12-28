const LOCATOR_PREFIX = 'dsh-session://'
const LOCATOR_PATTERN = /^dsh-session:\/\/([A-Za-z0-9._~%+-]+)\/(0|[1-9][0-9]*)$/u

/** Encode a DSH message coordinate into Core's opaque source id (no message text). */
export function formatMessageLocator(sessionId: string, seq: number): string {
  if (typeof sessionId !== 'string' || sessionId.length === 0 || !sessionId.isWellFormed()) {
    throw new Error('Invalid session id for message locator')
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error('Invalid event seq for message locator')
  }
  const value = `${LOCATOR_PREFIX}${encodeURIComponent(sessionId)}/${String(seq)}`
  if (value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('Message locator exceeds Core source id limits')
  }
  return value
}

/** Strictly decode a canonical locator; rejects query strings, fragments, extra slashes, leading zeros and traversal. */
export function parseMessageLocator(value: unknown): { sessionId: string; seq: number } | undefined {
  if (typeof value !== 'string' || !value.startsWith(LOCATOR_PREFIX)) return undefined
  const match = LOCATOR_PATTERN.exec(value)
  if (match === null) return undefined
  const encoded = match[1]
  const rawSeq = match[2]
  if (encoded === undefined || rawSeq === undefined) return undefined
  let sessionId: string
  try {
    sessionId = decodeURIComponent(encoded)
  } catch {
    return undefined
  }
  if (
    sessionId.length === 0 ||
    sessionId.trim() !== sessionId ||
    !sessionId.isWellFormed() ||
    /[\\/\u0000-\u001f\u007f]/u.test(sessionId)
  ) {
    return undefined
  }
  const seq = Number(rawSeq)
  if (!Number.isSafeInteger(seq) || seq < 0) return undefined
  return { sessionId, seq }
}
