const SECRET_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'private-key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/u },
  { label: 'github-token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/u },
  { label: 'github-pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/u },
  { label: 'openai-style-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/u },
  { label: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/u },
  { label: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u },
  { label: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u },
  { label: 'password-assignment', pattern: /(?:password|passwd)\s*[:=：＝]\s*['"]?[^\s'"]{4,}/iu },
  { label: 'password-assignment-zh', pattern: /(?:密码|口令)\s*[:=：＝]\s*\S{3,}/u },
  { label: 'credential-assignment', pattern: /\b(?:api[_-]?key|apikey|secret[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?secret)\s*[:=：＝]\s*['"]?[^\s'"]{8,}/iu },
]

/**
 * Pre-write credential/secret filter required by the Dreamora boundary: Core is not a secret filter.
 * Returns a coarse category only, never the matched secret text.
 */
export function findSensitiveReason(text: string): string | undefined {
  const bounded = text.slice(0, 2000)
  for (const entry of SECRET_PATTERNS) {
    if (entry.pattern.test(bounded)) return entry.label
  }
  return undefined
}

/** Returns undefined when valid for Core's body validator (1..2000 chars, non-blank, well-formed, no NUL). */
export function bodyValidationError(body: string): string | undefined {
  if (typeof body !== 'string' || body.length === 0 || body.length > 2000 || body.trim().length === 0) {
    return 'INVALID_BODY'
  }
  if (!body.isWellFormed() || body.includes('\0')) return 'INVALID_BODY'
  if (findSensitiveReason(body) !== undefined) return 'SENSITIVE_CONTENT'
  return undefined
}

export type NormalizedTags =
  | { readonly ok: true; readonly value: readonly string[] | undefined }
  | { readonly ok: false }

const CONTROL_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/u

/** Trims and NFC-normalizes tags to satisfy Core validTags; preserves undefined to avoid accidental tag wipes. */
export function normalizeTags(tags: readonly string[] | undefined): NormalizedTags {
  if (tags === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(tags) || tags.length > 32) return { ok: false }
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    if (typeof raw !== 'string') return { ok: false }
    const tag = raw.trim().normalize('NFC')
    if (tag.length === 0) continue
    if (tag.length > 64 || CONTROL_CHARS.test(tag)) return { ok: false }
    if (!seen.has(tag)) {
      seen.add(tag)
      out.push(tag)
    }
  }
  if (out.length > 32) return { ok: false }
  return { ok: true, value: out }
}
