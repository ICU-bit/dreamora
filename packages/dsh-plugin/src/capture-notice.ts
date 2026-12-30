import type { Context } from '@deepseek-ai/cordis'
import type { Scope } from '@dreamora/core'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { extractCaptureBody, extractUserMessageTextData, deterministicUuid } from './capture.js'

/**
 * 规则前缀采集回执参数。
 * 真实宿主时序（dsh-agent-loop）：先在 preStep 阶段跑完 agent/pre-step waterfall，
 * 随后在 step() 内同步 session.append('user/message', ...) 触发 session/event 规则采集落库，
 * 最后才发起 llm.stream 模型请求。因此回执必须在 pre-step 内根据待准入的真实用户消息预生成，
 * 拼进返回的 decision.messages，宿主落盘原话与回执后模型首次请求才能看到它。
 */
export interface CaptureReceipt {
  readonly memoryId: string
  readonly scopeKind: 'workspace'
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dreamora-capture': {
      readonly kind: 'dreamora-capture'
      readonly memoryId: string
      readonly scopeKind: 'workspace'
    }
  }
}

/** 与 session/event 规则采集共用同一套确定性 ID（以消息 UUID 为键，重放/重试天然幂等）。 */
export function computePrefixCaptureIds(
  sessionId: string,
  messageKey: string,
  scopeId: string,
): { readonly memoryId: string; readonly eventId: string } {
  return {
    memoryId: deterministicUuid(['dreamora-memory', sessionId, messageKey, scopeId]),
    eventId: deterministicUuid(['dreamora-event', sessionId, messageKey, scopeId]),
  }
}

/** 生成给模型看的简短英文回执文案（明确范围与禁止重复保存）。 */
export function renderCaptureNoticeText(receipt: Pick<CaptureReceipt, 'memoryId'>): string {
  return (
    `[Dreamora host capture receipt] The user's explicit capture-prefix message was ALREADY SAVED by the host plugin ` +
    `to workspace scope (memoryId=${receipt.memoryId}). ` +
    `Do NOT call dreamora_save again for this same fact or retry it in another scope. ` +
    `Tell the user it has been remembered in workspace scope. ` +
    `Use dreamora_search with scope="workspace" only if you need to verify or read it back, and use dreamora_correct/dreamora_forget ` +
    `only if the user explicitly asks to modify or delete it.`
  )
}

function captureNoticeMemoryId(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null) return undefined
  const source = (message as { source?: unknown }).source
  if (typeof source !== 'object' || source === null || (source as { kind?: unknown }).kind !== 'dreamora-capture') return undefined
  const memoryId = (source as { memoryId?: unknown }).memoryId
  return typeof memoryId === 'string' ? memoryId : undefined
}

export interface CaptureNoticeDeps {
  readonly capturePrefixes: readonly string[]
  readonly maxBodyChars: number
  /** 热更新读取器：前缀与字数上限可在不重挂插件的情况下实时修改。 */
  readonly getCaptureOptions?: () => { readonly capturePrefixes: readonly string[]; readonly maxBodyChars: number }
  readonly resolveWorkspaceScope: (sessionId: string, origin?: string | undefined) => Scope | undefined
}

/**
 * 挂载官方 agent/pre-step 监听器：
 * - 只在每回合首个模型步（step === 1）处理本步新输入（payload.messages）里的真实用户消息；
 * - 最后一条真实用户消息命中 capturePrefixes 时，返回回执拼进 decision.messages；
 * - 工具续步（step >= 2）和子会话（origin 非空）一律不注入；同一 memoryId 已存在则去重；
 * - 所有异常吞掉并返回原 decision，绝不阻塞宿主对话。
 */
export function registerCaptureNotice(ctx: Context, deps: CaptureNoticeDeps): () => void {
  const dispose = ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal.aborted) return decision

    try {
      if (payload.step !== 1) return decision
      const origin: string | undefined = payload.agent.session.header.origin
      if (origin !== undefined) return decision

      const sid = String(payload.agent.session.id)
      const scope = deps.resolveWorkspaceScope(sid, origin)
      if (scope === undefined) return decision

      const inputIds = new Set(
        (payload as { messages?: Array<{ id?: unknown }> }).messages
          ?.map(m => (typeof m.id === 'string' ? m.id : undefined))
          .filter((x): x is string => x !== undefined) ?? [],
      )

      // 只检查本步新输入里的最后一条真实用户消息，避免把上一回合旧前缀消息再次带出回执。
      for (let i = decision.messages.length - 1; i >= 0; i -= 1) {
        const candidate = decision.messages[i]
        const text = extractUserMessageTextData(candidate)
        if (text === undefined) continue
        const msgId = (candidate as { id?: unknown }).id
        if (typeof msgId !== 'string' || msgId.length === 0 || (inputIds.size > 0 && !inputIds.has(msgId))) return decision
        const cap = deps.getCaptureOptions?.() ?? { capturePrefixes: deps.capturePrefixes, maxBodyChars: deps.maxBodyChars }
        const body = extractCaptureBody(text, cap.capturePrefixes, cap.maxBodyChars)
        if (body === undefined) return decision

        const { memoryId } = computePrefixCaptureIds(sid, msgId, scope.id)
        if (decision.messages.some(m => captureNoticeMemoryId(m) === memoryId)) return decision

        const notice = createUserMessage({
          content: [{ type: 'text', text: renderCaptureNoticeText({ memoryId }) }],
          source: {
            kind: 'dreamora-capture',
            memoryId,
            scopeKind: 'workspace',
          },
        })
        return { ...decision, messages: [...decision.messages, notice] }
      }
      return decision
    } catch {
      return decision
    }
  }, { global: true })
  return dispose
}
