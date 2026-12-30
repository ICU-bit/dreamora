import { randomUUID } from 'node:crypto'
import { MemoryError } from '@dreamora/core'
import type { MemoryReceipt, MemorySource, Scope, ScopedMemory } from '@dreamora/core'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { formatMessageLocator } from './locator.js'
import { findSensitiveReason, normalizeTags, bodyValidationError } from './security.js'

// 正文长度校验失败专用文案：不得与 memoryId/revision 校验失败混用，避免模型盲改正文/标签。
const BODY_INPUT_MESSAGE = 'body must be 1-2000 non-blank characters, well-formed, and contain no NUL character.'
import { readAuthorizedSource } from './source.js'
import type { ScopeResolver } from './scope.js'
import type { ScopeSelector, SessionQueryLike, WorkspaceRegistryLike } from './types.js'

export const TOOL_NAMES = [
  'dreamora_search',
  'dreamora_save',
  'dreamora_correct',
  'dreamora_forget',
  'dreamora_source',
] as const

export interface ToolDeps {
  readonly store: import('@dreamora/core').MemoryStore
  readonly resolver: ScopeResolver
  readonly workspaces: WorkspaceRegistryLike
  readonly sessionQuery: SessionQueryLike
  readonly lastUserSeq: ReadonlyMap<string, number>
  /** Optional hook after a successful manual forget so background auto-extraction can drop pending work. */
  readonly onMemoryRemoved?: (scope: Scope, deletedBody: string | undefined) => void
  /** Optional hook after a successful manual correction so background auto-extraction drops stale batches and old body. */
  readonly onMemoryCorrected?: (scope: Scope, previousBody: string | undefined) => void
}

const memoryViewSpec = {
  type: 'object',
  additionalProperties: false,
  properties: {
    memoryId: { type: 'string' },
    revision: { type: 'integer' },
    body: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string' },
          id: { type: 'string' },
        },
      },
    },
  },
} as const

const scopeParams = {
  scope: {
    type: 'string',
    enum: ['workspace', 'project', 'global'],
    description:
      'Exact scope to use: workspace (default; also use for ordinary user preferences) or project (requires repoDir). ' +
      'Pass global ONLY when the user explicitly asks to remember across all projects/workspaces.',
  },
  repoDir: {
    type: 'string',
    description: 'Absolute repository directory inside the current workspace; required when scope is project.',
  },
} as const

function toSelector(args: { readonly scope?: 'workspace' | 'project' | 'global'; readonly repoDir?: string }): ScopeSelector {
  const kind = args.scope ?? 'workspace'
  // repoDir 仅在 project scope 下有意义；其他 scope 忽略模型顺手带上的 repoDir，防止误路由。
  return kind === 'project' && args.repoDir !== undefined ? { kind, repoDir: args.repoDir } : { kind }
}

/**
 * 同范围重复写入的保守正文归一化键：只做 NFC、折叠空白、去掉书名号式引号与末尾句号。
 * 目的：让模型把「记住：本项目测试暗号是蓝鲸 7391」改写成带「」和句号的版本时也能识别为同一条事实。
 */
function canonicalBodyKey(text: string): string {
  return text.normalize('NFC').trim().replace(/[「」『』]/gu, '').replace(/\s+/gu, ' ').replace(/[。．.]+$/u, '').trim()
}

/** 在目标精确 scope 内查找正文等价的活跃记忆（list 本身只返回 is_deleted=0 的记录）。 */
function findEquivalentMemory(store: import('@dreamora/core').MemoryStore, scope: Scope, body: string): ScopedMemory | undefined {
  const key = canonicalBodyKey(body)
  return store.list(scope).find((m) => canonicalBodyKey(m.body ?? '') === key)
}

function requireMainSession(exec: ToolRunContext): { ok: true; sessionId: string } | { ok: false; code: string; message: string } {
  const agent = exec.agent
  if (agent === undefined) {
    return { ok: false, code: 'NO_AGENT', message: 'Memory tools require an agent session.' }
  }
  const origin: string | undefined = agent.session.header.origin
  if (origin !== undefined) {
    return { ok: false, code: 'NOT_MAIN_SESSION', message: 'Subagent and side/rewind sessions cannot access memory.' }
  }
  return { ok: true, sessionId: String(agent.session.id) }
}

export function memoryErrorMessage(code: string): string {
  switch (code) {
    case 'REVISION_CONFLICT':
      return 'Revision changed; read the memory again before modifying it.'
    case 'MEMORY_DELETED':
      return 'Memory has a deletion tombstone and cannot be reused under the same id.'
    case 'NOT_FOUND':
      return 'Memory was not found in this scope.'
    case 'EVENT_CONFLICT':
      return 'Event id conflicts with an earlier write; retry with a fresh write.'
    case 'INVALID_INPUT':
      return 'Invalid memory input: check body (1-2000 non-blank chars), tags (<=32 items of <=64 chars), memoryId (omit or empty string to create; non-empty valid id to update), and revision (integer >= 1 when updating).'
    case 'INVALID_SCOPE':
      return 'Resolved scope is invalid.'
    case 'CLOSED':
      return 'Memory store is closed.'
    case 'DATABASE_BUSY':
      return 'Memory store is busy; retry shortly.'
    default:
      return 'Memory operation failed safely.'
  }
}

type TagsResult =
  | { readonly ok: true; readonly value: readonly string[] | undefined }
  | { readonly ok: false; readonly code: string; readonly message: string }

export function prepareTags(raw: readonly string[] | undefined): TagsResult {
  const normalized = normalizeTags(raw)
  if (!normalized.ok) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Tags must be at most 32 items of at most 64 characters without control characters.' }
  }
  if (normalized.value !== undefined) {
    for (const tag of normalized.value) {
      if (findSensitiveReason(tag) !== undefined) {
        return { ok: false, code: 'SENSITIVE_CONTENT', message: 'Refused: tag looks like a credential or secret.' }
      }
    }
  }
  return { ok: true, value: normalized.value }
}

function sourceForCurrentTurn(sessionId: string, lastUserSeq: ReadonlyMap<string, number>): MemorySource[] | undefined {
  const seq = lastUserSeq.get(sessionId)
  if (seq === undefined) return undefined
  try {
    return [{ kind: 'message', id: formatMessageLocator(sessionId, seq) }]
  } catch {
    return undefined
  }
}

function textBlock(text: string): ContentBlock[] {
  return [{ type: 'text', text }]
}

function toMemoryView(m: ScopedMemory) {
  return {
    memoryId: m.memoryId,
    revision: m.revision,
    body: m.body,
    tags: [...m.tags],
    sources: m.sources.map((s) => ({ kind: s.kind as string, id: s.id })),
  }
}

export function createDreamoraTools(deps: ToolDeps): readonly ToolDefinition[] {
  const search = defineTool({
    name: 'dreamora_search',
    description:
      'Search long-term memories in exactly one scope (workspace by default, project with absolute repoDir, or explicit global). ' +
      'Results come only from the caller workspace. Never returns subagent-private data and never auto-expands scopes.',
    parameters: {
      query: { type: 'string', required: true, description: 'Literal search query (or use word search via searchWords semantics for Chinese).' },
      mode: { type: 'string', enum: ['substring', 'words'], description: 'substring = literal substring (default); words = word segmentation all-hit for natural language.' },
      limit: { type: 'integer', description: 'Maximum results (1..20, default 8).' },
      ...scopeParams,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          message: { type: 'string' },
          memories: { type: 'array', items: memoryViewSpec },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return textBlock(`Dreamora search failed (${value.code}): ${value.message}`)
        const memories = value.memories ?? []
        if (memories.length === 0) return textBlock('No memories found in the selected scope (searches never auto-expand to other scopes; if a capture prefix was used, it is saved in workspace scope).')
        const lines = memories.map((m) => {
          const src = (m.sources ?? []).map((s) => `${s.kind}:${s.id}`).join(', ')
          return `- memoryId=${m.memoryId} revision=${String(m.revision)} tags=[${(m.tags ?? []).join(', ')}] sources=[${src}]\n  ${m.body ?? ''}`
        })
        return textBlock(`${String(memories.length)} memory(ies) in scope:\n${lines.join('\n')}`)
      },
    },
    async execute(args, exec) {
      try {
        const caller = requireMainSession(exec)
        if (!caller.ok) return { ok: false, code: caller.code, message: caller.message, memories: [] }
        if (typeof args.query !== 'string' || args.query.trim().length === 0 || args.query.length > 2000 || args.query.includes('\0')) {
          return { ok: false, code: 'INVALID_INPUT', message: 'query must be 1..2000 non-blank characters.', memories: [] }
        }
        const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, toSelector(args), { createProject: false })
        if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message, memories: [] }
        const rawLimit = args.limit ?? 8
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) {
          return { ok: false, code: 'INVALID_INPUT', message: 'limit must be an integer between 1 and 20.', memories: [] }
        }
        const found = args.mode === 'words'
          ? deps.store.searchWords(resolved.scope, { query: args.query, limit: rawLimit })
          : deps.store.search(resolved.scope, { query: args.query, limit: rawLimit })
        return { ok: true, code: 'OK', message: '', memories: found.map(toMemoryView) }
      } catch (error) {
        if (error instanceof MemoryError) return { ok: false, code: error.code, message: memoryErrorMessage(error.code), memories: [] }
        return { ok: false, code: 'INTERNAL_ERROR', message: 'Memory search failed safely.', memories: [] }
      }
    },
  })

  const writeOutput = {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        code: { type: 'string' },
        message: { type: 'string' },
        memoryId: { type: 'string' },
        revision: { type: 'integer' },
        outcome: { type: 'string' },
      },
    },
  } as const

  const save = defineTool({
    name: 'dreamora_save',
    description:
      'Save a concise, non-sensitive memory in one exact scope. Omit memoryId (or pass an empty string) to create a new memory; revision is ignored on create. ' +
      'Provide a non-empty memoryId and its current positive revision to update. Secret-like content is refused. ' +
      'IMPORTANT: user messages starting with a capture prefix (default 记住：/记一下：) are already saved automatically by the host plugin to workspace scope; do NOT call dreamora_save again for such already-captured facts.',
    parameters: {
      body: { type: 'string', description: 'Memory text (1..2000 chars, no secrets). Required for create.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags (max 32, each <=64 chars).' },
      memoryId: { type: 'string', description: 'Existing memory id to update; omit or leave empty string to create a new memory.' },
      revision: { type: 'integer', description: 'Current positive revision (>=1), required only when updating an existing non-empty memoryId; ignored on create.' },
      ...scopeParams,
    },
    output: {
      ...writeOutput,
      render: (_args, value) => {
        if (!value.ok) return textBlock(`Memory save failed (${value.code}): ${value.message}`)
        if (value.code === 'ALREADY_EXISTS') {
          return textBlock(`Memory already exists in this scope (duplicate write skipped): memoryId=${value.memoryId} revision=${String(value.revision)}. No further save is needed.`)
        }
        return textBlock(`Memory ${value.outcome}: memoryId=${value.memoryId} revision=${String(value.revision)}`)
      },
    },
    async execute(args, exec) {
      const failed = (code: string, message: string) => ({ ok: false, code, message, memoryId: '', revision: 0, outcome: '' })
      try {
        const caller = requireMainSession(exec)
        if (!caller.ok) return failed(caller.code, caller.message)
        const tagResult = prepareTags(args.tags)
        if (!tagResult.ok) return failed(tagResult.code, tagResult.message)

        // 模型（尤其是 OpenAI Responses 兼容适配层）常把可选字段补成 "" / 0；空字符串必须视为「新建」。
        const memoryIdArg = typeof args.memoryId === 'string' ? args.memoryId.trim() : ''

        if (memoryIdArg === '') {
          if (args.body === undefined) return failed('INVALID_INPUT', 'body is required when creating a memory (omit memoryId and revision when creating).')
          const bodyErr = bodyValidationError(args.body)
          if (bodyErr === 'SENSITIVE_CONTENT') return failed('SENSITIVE_CONTENT', 'Refused: content looks like a credential or secret.')
          if (bodyErr !== undefined) return failed('INVALID_INPUT', BODY_INPUT_MESSAGE)
          const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, toSelector(args), { createProject: true })
          if (!resolved.ok) return failed(resolved.code, resolved.message)

          // 幂等防双写：前缀自动采集或先前成功保存若已写入等价正文，直接返回已有记录，不再生成第二条。
          const existing = findEquivalentMemory(deps.store, resolved.scope, args.body)
          if (existing !== undefined) {
            return {
              ok: true,
              code: 'ALREADY_EXISTS',
              message: 'Equivalent memory already exists in this exact scope; duplicate write skipped.',
              memoryId: existing.memoryId,
              revision: existing.revision,
              outcome: 'replayed',
            }
          }

          const memoryId = randomUUID()
          const sources = sourceForCurrentTurn(caller.sessionId, deps.lastUserSeq)
          const receipt: MemoryReceipt = deps.store.create(resolved.scope, {
            memoryId,
            eventId: randomUUID(),
            body: args.body,
            ...(tagResult.value !== undefined ? { tags: tagResult.value } : {}),
            ...(sources !== undefined ? { sources } : {}),
          })
          return { ok: true, code: 'OK', message: '', memoryId, revision: receipt.revision, outcome: receipt.outcome }
        }

        if (args.revision === undefined || !Number.isSafeInteger(args.revision) || args.revision < 1) {
          return failed('INVALID_REVISION', 'revision must be an integer >= 1 when updating an existing memoryId; to create a new memory omit memoryId (or pass "") and do not rely on revision.')
        }
        if (args.body !== undefined) {
          const bodyErr = bodyValidationError(args.body)
          if (bodyErr === 'SENSITIVE_CONTENT') return failed('SENSITIVE_CONTENT', 'Refused: content looks like a credential or secret.')
          if (bodyErr !== undefined) return failed('INVALID_INPUT', BODY_INPUT_MESSAGE)
        }
        const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, toSelector(args), { createProject: true })
        if (!resolved.ok) return failed(resolved.code, resolved.message)
        const sources = sourceForCurrentTurn(caller.sessionId, deps.lastUserSeq)
        const receipt: MemoryReceipt = deps.store.update(resolved.scope, memoryIdArg, {
          eventId: randomUUID(),
          revision: args.revision,
          ...(args.body !== undefined ? { body: args.body } : {}),
          ...(tagResult.value !== undefined ? { tags: tagResult.value } : {}),
          ...(sources !== undefined ? { addSources: sources } : {}),
        })
        return { ok: true, code: 'OK', message: '', memoryId: memoryIdArg, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        if (error instanceof MemoryError) return failed(error.code, memoryErrorMessage(error.code))
        return failed('INTERNAL_ERROR', 'Memory save failed safely.')
      }
    },
  })

  const correct = defineTool({
    name: 'dreamora_correct',
    description:
      'Explicitly correct a memory body and/or tags in one exact scope using the manual correction channel. ' +
      'Requires current revision.',
    parameters: {
      memoryId: { type: 'string', required: true, description: 'Memory id to correct.' },
      revision: { type: 'integer', required: true, description: 'Current memory revision.' },
      body: { type: 'string', description: 'Corrected body (1..2000 chars, no secrets).' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tag list (max 32, each <=64 chars).' },
      ...scopeParams,
    },
    output: {
      ...writeOutput,
      render: (_args, value) =>
        value.ok
          ? textBlock(`Memory ${value.outcome}: memoryId=${value.memoryId} revision=${value.revision}`)
          : textBlock(`Memory correction failed (${value.code}): ${value.message}`),
    },
    async execute(args, exec) {
      const failed = (code: string, message: string) => ({ ok: false, code, message, memoryId: '', revision: 0, outcome: '' })
      try {
        const caller = requireMainSession(exec)
        if (!caller.ok) return failed(caller.code, caller.message)
        if (!Number.isInteger(args.revision) || args.revision < 1) return failed('INVALID_INPUT', 'revision must be a positive integer.')
        if (args.body === undefined && args.tags === undefined) {
          return failed('INVALID_INPUT', 'Provide body and/or tags to correct.')
        }
        if (args.body !== undefined) {
          const bodyErr = bodyValidationError(args.body)
          if (bodyErr === 'SENSITIVE_CONTENT') return failed('SENSITIVE_CONTENT', 'Refused: content looks like a credential or secret.')
          if (bodyErr !== undefined) return failed('INVALID_INPUT', memoryErrorMessage('INVALID_INPUT'))
        }
        const tagResult = prepareTags(args.tags)
        if (!tagResult.ok) return failed(tagResult.code, tagResult.message)
        const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, toSelector(args), { createProject: false })
        if (!resolved.ok) return failed(resolved.code, resolved.message)
        const previousBody = (() => { try { return deps.store.get(resolved.scope, args.memoryId)?.body } catch { return undefined } })()
        const receipt = deps.store.correct(resolved.scope, args.memoryId, {
          eventId: randomUUID(),
          revision: args.revision,
          ...(args.body !== undefined ? { body: args.body } : {}),
          ...(tagResult.value !== undefined ? { tags: tagResult.value } : {}),
        })
        if (receipt.outcome !== 'replayed') deps.onMemoryCorrected?.(resolved.scope, previousBody)
        return { ok: true, code: 'OK', message: '', memoryId: args.memoryId, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        if (error instanceof MemoryError) return failed(error.code, memoryErrorMessage(error.code))
        return failed('INTERNAL_ERROR', 'Memory correction failed safely.')
      }
    },
  })

  const forget = defineTool({
    name: 'dreamora_forget',
    description:
      'Delete a memory in one exact scope by writing a deletion tombstone (clears body, tags and sources so replay cannot resurrect it). ' +
      'Requires current revision. Does not affect other scopes.',
    parameters: {
      memoryId: { type: 'string', required: true, description: 'Memory id to forget.' },
      revision: { type: 'integer', required: true, description: 'Current memory revision.' },
      ...scopeParams,
    },
    output: {
      ...writeOutput,
      render: (_args, value) =>
        value.ok
          ? textBlock(`Memory ${value.outcome}: memoryId=${value.memoryId} revision=${value.revision}`)
          : textBlock(`Memory forget failed (${value.code}): ${value.message}`),
    },
    async execute(args, exec) {
      const failed = (code: string, message: string) => ({ ok: false, code, message, memoryId: '', revision: 0, outcome: '' })
      try {
        const caller = requireMainSession(exec)
        if (!caller.ok) return failed(caller.code, caller.message)
        if (!Number.isInteger(args.revision) || args.revision < 1) return failed('INVALID_INPUT', 'revision must be a positive integer.')
        const resolved = deps.resolver.resolveScope(caller.sessionId, undefined, toSelector(args), { createProject: false })
        if (!resolved.ok) return failed(resolved.code, resolved.message)
        const removedBody = (() => { try { return deps.store.get(resolved.scope, args.memoryId)?.body } catch { return undefined } })()
        const receipt = deps.store.remove(resolved.scope, args.memoryId, {
          eventId: randomUUID(),
          revision: args.revision,
        })
        if (receipt.outcome !== 'replayed') deps.onMemoryRemoved?.(resolved.scope, removedBody)
        return { ok: true, code: 'OK', message: '', memoryId: args.memoryId, revision: receipt.revision, outcome: receipt.outcome }
      } catch (error) {
        if (error instanceof MemoryError) return failed(error.code, memoryErrorMessage(error.code))
        return failed('INTERNAL_ERROR', 'Memory forget failed safely.')
      }
    },
  })

  const source = defineTool({
    name: 'dreamora_source',
    description:
      'Read the original user message text for one message source attached to a memory in your scope. ' +
      'Checked on every call: source must be linked to that memory, belong to a real user message (not subagent, fork prefix or injected context), ' +
      'and its session must currently belong to your current workspace. Fails closed after workspace deletion, session migration or source deletion.',
    parameters: {
      memoryId: { type: 'string', required: true, description: 'Memory id whose source is being read.' },
      sourceId: { type: 'string', required: true, description: 'Opaque source id from the memory sources list (kind message).' },
      ...scopeParams,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          message: { type: 'string' },
          sessionId: { type: 'string' },
          seq: { type: 'integer' },
          text: { type: 'string' },
        },
      },
      render: (_args, value) =>
        value.ok
          ? textBlock(`Authorized source (${value.sessionId}#${String(value.seq)}):\n${value.text}`)
          : textBlock(`Source read refused (${value.code}): ${value.message}`),
    },
    async execute(args, exec) {
      const failed = (code: string, message: string) => ({ ok: false, code, message, sessionId: '', seq: 0, text: '' })
      try {
        const caller = requireMainSession(exec)
        if (!caller.ok) return failed(caller.code, caller.message)
        const result = await readAuthorizedSource(
          { store: deps.store, resolver: deps.resolver, workspaces: deps.workspaces, sessionQuery: deps.sessionQuery },
          {
            sessionId: caller.sessionId,
            origin: undefined,
            selector: toSelector(args),
            memoryId: args.memoryId,
            sourceId: args.sourceId,
            signal: exec.signal,
          },
        )
        if (!result.ok) return failed(result.code, result.message)
        return { ok: true, code: 'OK', message: '', sessionId: result.sessionId, seq: result.seq, text: result.text }
      } catch {
        return failed('INTERNAL_ERROR', 'Source read failed safely.')
      }
    },
  })

  return [search, save, correct, forget, source]
}
