import type { Context } from '@deepseek-ai/cordis'
import type { DreamoraDataAdmin, PreviewImportResult } from './exchange.js'
import type { Failure, ScopeSelector } from './types.js'
import { fail } from './types.js'

export const DATA_COMMAND_NAMES = [
  'dreamora-export-json',
  'dreamora-export-markdown',
  'dreamora-import-preview',
  'dreamora-import-confirm',
  'dreamora-backup',
  'dreamora-restore-copy',
] as const

export interface DataCommandResult {
  readonly kind: 'success' | 'error'
  readonly text: string
}

export interface DataCommandInvocation {
  readonly agent: {
    readonly session: {
      readonly id: unknown
      readonly header: { readonly origin?: string | undefined }
    }
  }
  readonly rawInput: string
  readonly signal: AbortSignal
}

export interface DataCommandDefinition {
  readonly name: string
  readonly description: string
  readonly input: { readonly hint: string }
  readonly recordInput: boolean
  readonly handler: (invocation: DataCommandInvocation) => Promise<DataCommandResult>
}

export interface CommandRuntimeLike {
  register(definition: DataCommandDefinition): () => void
}

type Parsed<T> = { readonly ok: true; readonly value: T } | Failure

/** Tokenizes slash-command input: whitespace separated, double quotes group spaces, no backslash escapes. */
export function tokenizeCommandInput(rawInput: string): Parsed<string[]> {
  const tokens: string[] = []
  let i = 0
  const len = rawInput.length
  while (i < len) {
    while (i < len && /\s/u.test(rawInput[i] ?? '')) i++
    if (i >= len) break
    if (rawInput[i] === '"') {
      i++
      let value = ''
      while (i < len && rawInput[i] !== '"') {
        value += rawInput[i] ?? ''
        i++
      }
      if (i >= len || rawInput[i] !== '"') return fail('INVALID_INPUT', '命令参数中有未闭合的双引号。')
      i++
      if (i < len && !/\s/u.test(rawInput[i] ?? '')) {
        return fail('INVALID_INPUT', '双引号结束后必须跟空格或结束输入。')
      }
      tokens.push(value)
    } else {
      let value = ''
      while (i < len && !/\s/u.test(rawInput[i] ?? '')) {
        if (rawInput[i] === '"') return fail('INVALID_INPUT', '未加引号的参数中不能混入双引号，请用双引号包住完整路径。')
        value += rawInput[i] ?? ''
        i++
      }
      tokens.push(value)
    }
  }
  return { ok: true, value: tokens }
}

/** Parses trailing `[workspace|global|project "<repoDir>"]` scope arguments (default workspace). */
export function parseScopeArgs(rest: readonly string[]): Parsed<ScopeSelector> {
  if (rest.length === 0) return { ok: true, value: { kind: 'workspace' } }
  const kind = rest[0]
  if (kind === 'workspace' || kind === 'global') {
    if (rest.length !== 1) return fail('INVALID_INPUT', `${kind} scope 后不能再跟其它参数。`)
    return { ok: true, value: { kind } }
  }
  if (kind === 'project') {
    const repoDir = rest[1]
    if (rest.length !== 2 || repoDir === undefined || repoDir.length === 0) {
      return fail('INVALID_INPUT', 'project scope 必须跟仓库目录：project "C:\\path\\to\\repo"。')
    }
    return { ok: true, value: { kind: 'project', repoDir } }
  }
  return fail('INVALID_INPUT', 'scope 参数只能是 workspace（默认）、global 或 project "<repoDir>"。')
}

function parseFileAndScope(rawInput: string, expectedExt: '.json' | '.md'): Parsed<{ file: string; selector: ScopeSelector }> {
  const tokenized = tokenizeCommandInput(rawInput)
  if (!tokenized.ok) return tokenized
  const tokens = tokenized.value
  const file = tokens[0]
  if (tokens.length < 1 || tokens.length > 3 || file === undefined || file.length === 0) {
    return fail(
      'INVALID_INPUT',
      `用法："<文件路径${expectedExt}>" [workspace|global] 或 "<文件路径${expectedExt}>" project "<repoDir>"。`,
    )
  }
  const scopeParsed = parseScopeArgs(tokens.slice(1))
  if (!scopeParsed.ok) return scopeParsed
  return { ok: true, value: { file, selector: scopeParsed.value } }
}

function callerOf(inv: DataCommandInvocation): { sessionId: string; origin: string | undefined } {
  return { sessionId: String(inv.agent.session.id), origin: inv.agent.session.header.origin }
}

function errorText(code: string, message: string): DataCommandResult {
  return { kind: 'error', text: `${code}：${message}` }
}

function formatPreviewText(r: Extract<PreviewImportResult, { ok: true }>): string {
  const p = r.preview
  const b = r.breakdown
  const lines = [
    '导入预览（尚未写入任何数据）',
    `目标 scope：${r.scope.kind} (${r.scope.id})`,
    `文件共 ${p.total} 条：预计新增 ${p.wouldInsert}，完全相同跳过 ${p.unchanged}，冲突跳过 ${p.conflicts.length}` +
      `（跨范围不符 ${b.scopeMismatch} / 本地已有修改或删除墓碑 ${b.differentRecord} / 事件ID冲突 ${b.eventIdConflict}）。`,
  ]
  if (r.sensitiveRecords > 0) {
    lines.push(`安全提示：${r.sensitiveRecords} 条记录疑似含凭据格式文本，确认前请核实文件来源。`)
  }
  lines.push(
    '请在 10 分钟内执行下面的命令确认导入（单次有效；确认时 Core 会在写事务内重新检查冲突，绝不覆盖本地修改或删除墓碑）：',
    `/dreamora-import-confirm ${r.token}`,
  )
  return lines.join('\n')
}

type RawHandler = (inv: DataCommandInvocation) => Promise<DataCommandResult>

/** Ensures no handler exception ever leaks into CommandRuntime.execute (which rethrows to the UI caller). */
function safeHandler(fn: (inv: DataCommandInvocation) => DataCommandResult): RawHandler {
  return async (inv) => {
    try {
      if (inv.signal.aborted) return { kind: 'error', text: '命令已取消。' }
      const result = fn(inv)
      if (inv.signal.aborted) return { kind: 'error', text: '命令已取消（文件类结果请以磁盘实际状态为准）。' }
      return result
    } catch {
      return { kind: 'error', text: 'INTERNAL_ERROR：数据处理失败（已安全终止，未中断会话）。' }
    }
  }
}

export function createDataCommandDefinitions(admin: DreamoraDataAdmin): readonly DataCommandDefinition[] {
  return [
    {
      name: 'dreamora-export-json',
      description: '导出当前精确 scope 的记忆为 dreamora-memory JSON 到新文件（不覆盖已有文件、不进模型上下文）',
      input: { hint: '"<目标文件.json>" [workspace|global] 或 "<目标文件.json>" project "<repoDir>"' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const parsed = parseFileAndScope(inv.rawInput, '.json')
        if (!parsed.ok) return errorText(parsed.code, parsed.message)
        const c = callerOf(inv)
        const r = admin.exportJsonToFile({ sessionId: c.sessionId, origin: c.origin, selector: parsed.value.selector, destination: parsed.value.file })
        if (!r.ok) return errorText(r.code, r.message)
        return {
          kind: 'success',
          text: `已导出 ${r.count} 条记忆（scope=${r.scope.kind}）到 ${r.path}（${r.bytes} 字节，新文件未覆盖）。回导请先执行 /dreamora-import-preview。`,
        }
      }),
    },
    {
      name: 'dreamora-export-markdown',
      description: '导出当前精确 scope 的记忆为只读 Markdown 阅读副本（不回写记忆库）',
      input: { hint: '"<目标文件.md>" [workspace|global] 或 "<目标文件.md>" project "<repoDir>"' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const parsed = parseFileAndScope(inv.rawInput, '.md')
        if (!parsed.ok) return errorText(parsed.code, parsed.message)
        const c = callerOf(inv)
        const r = admin.exportMarkdownToFile({ sessionId: c.sessionId, origin: c.origin, selector: parsed.value.selector, destination: parsed.value.file })
        if (!r.ok) return errorText(r.code, r.message)
        return {
          kind: 'success',
          text: `已导出 ${r.count} 条记忆的 Markdown 阅读副本（${r.bytes} 字节）到 ${r.path}。Markdown 仅用于阅读，不会被回读或写回记忆库。`,
        }
      }),
    },
    {
      name: 'dreamora-import-preview',
      description: '预览导入 dreamora-memory JSON 文件（只读不写入，生成 10 分钟单次确认令牌）',
      input: { hint: '"<导入源文件.json>" [workspace|global] 或 "<导入源文件.json>" project "<repoDir>"' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const parsed = parseFileAndScope(inv.rawInput, '.json')
        if (!parsed.ok) return errorText(parsed.code, parsed.message)
        const read = admin.readImportFile(parsed.value.file)
        if (!read.ok) return errorText(read.code, read.message)
        const c = callerOf(inv)
        const r = admin.previewImport({
          sessionId: c.sessionId,
          origin: c.origin,
          selector: parsed.value.selector,
          text: read.text,
        })
        if (!r.ok) return errorText(r.code, r.message)
        return { kind: 'success', text: formatPreviewText(r) }
      }),
    },
    {
      name: 'dreamora-import-confirm',
      description: '确认并执行一次已预览的 JSON 导入（需预览令牌，只增不覆盖，墓碑不复活）',
      input: { hint: '<预览返回的 token>' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const tokenized = tokenizeCommandInput(inv.rawInput)
        if (!tokenized.ok) return errorText(tokenized.code, tokenized.message)
        if (tokenized.value.length !== 1 || tokenized.value[0] === undefined) {
          return errorText('INVALID_INPUT', '用法：/dreamora-import-confirm <预览令牌>')
        }
        const c = callerOf(inv)
        const r = admin.confirmImport({ sessionId: c.sessionId, origin: c.origin, token: tokenized.value[0] })
        if (!r.ok) return errorText(r.code, r.message)
        return {
          kind: 'success',
          text:
            `导入完成：本次实际新增 ${r.result.inserted} 条（预览预计 ${r.previewWouldInsert} 条），` +
            `完全相同跳过 ${r.result.unchanged} 条，冲突跳过 ${r.result.conflicts.length} 条。` +
            '本地已有修改和删除墓碑均未被覆盖，重复回导不会增加新 revision。',
        }
      }),
    },
    {
      name: 'dreamora-backup',
      description: '全库一致性快照到新的 .sqlite 文件（跨全部 scope 的人工管理操作，不替换当前库）',
      input: { hint: '"<新的目标备份.sqlite>"' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const tokenized = tokenizeCommandInput(inv.rawInput)
        if (!tokenized.ok) return errorText(tokenized.code, tokenized.message)
        const dest = tokenized.value[0]
        if (tokenized.value.length !== 1 || dest === undefined) {
          return errorText('INVALID_INPUT', '用法：/dreamora-backup "<目标备份.sqlite>"（目标文件必须尚不存在）')
        }
        const c = callerOf(inv)
        const r = admin.backupDatabase({ sessionId: c.sessionId, origin: c.origin, destination: dest })
        if (!r.ok) return errorText(r.code, r.message)
        return { kind: 'success', text: `全库备份已写出并通过校验：${r.path}。当前运行中的数据库未被修改或中断。` }
      }),
    },
    {
      name: 'dreamora-restore-copy',
      description: '从备份快照物化一份独立恢复副本到新 .sqlite 文件（绝不替换当前正在使用的库）',
      input: { hint: '"<源备份.sqlite>" "<新副本.sqlite>"' },
      recordInput: false,
      handler: safeHandler((inv) => {
        const tokenized = tokenizeCommandInput(inv.rawInput)
        if (!tokenized.ok) return errorText(tokenized.code, tokenized.message)
        const source = tokenized.value[0]
        const dest = tokenized.value[1]
        if (tokenized.value.length !== 2 || source === undefined || dest === undefined) {
          return errorText('INVALID_INPUT', '用法：/dreamora-restore-copy "<源备份.sqlite>" "<新副本.sqlite>"')
        }
        const c = callerOf(inv)
        const r = admin.restoreBackupCopy({ sessionId: c.sessionId, origin: c.origin, source, destination: dest })
        if (!r.ok) return errorText(r.code, r.message)
        return {
          kind: 'success',
          text:
            `独立恢复副本已生成并通过校验：${r.path}。当前正在使用的数据库完全未改动。\n` +
            '注意：恢复旧快照可能重现快照之后已删除的记忆；如需启用该副本，请先在隔离配置下核对内容，再手动修改插件 databasePath，切勿直接覆盖正在使用的库文件。',
        }
      }),
    },
  ]
}

/**
 * Binds the 6 human-only slash commands to host `commands` service if present (dsh-base mounts it).
 * Dynamic lookup + `internal/service` listener avoids hard-injecting `commands` (bare profiles without it
 * still activate the plugin and keep programmatic `dreamoraData` service available).
 */
export function registerDataCommandsLifecycle(ctx: Context, admin: DreamoraDataAdmin): void {
  const definitions = createDataCommandDefinitions(admin)
  let activeRuntime: CommandRuntimeLike | undefined
  let activeDisposers: Array<() => void> = []

  const disposeRegistered = (): void => {
    for (const dispose of activeDisposers.splice(0).reverse()) {
      try {
        dispose()
      } catch {
        // Runtime scope may already be disposing.
      }
    }
    activeRuntime = undefined
  }

  const syncCommands = (): void => {
    const runtime = ctx.get('commands') as CommandRuntimeLike | undefined
    if (runtime === activeRuntime) return
    disposeRegistered()
    if (runtime === undefined) return
    try {
      for (const def of definitions) {
        activeDisposers.push(runtime.register(def))
      }
      activeRuntime = runtime
    } catch {
      disposeRegistered()
    }
  }

  syncCommands()
  ctx.on('internal/service', (name: string) => {
    if (name === 'commands') syncCommands()
  }, { global: true })

  ctx.effect(() => () => {
    disposeRegistered()
  }, 'dreamora.data-commands')
}
