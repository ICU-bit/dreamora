import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

/** 解释气泡：把说明文字收进 `?` 悬停气泡，保持行内极简。 */
export function Tip({ text }: { readonly text: string }): ReactElement {
  return (
    <span className="tip-icon" tabIndex={0} aria-label={text}>
      ?<span className="tip-bubble" role="tooltip">{text}</span>
    </span>
  )
}

/**
 * 真动画 Switch：原生 `<input type="checkbox" role="switch">` 画轨道、::after 画滑块。
 * React 更新 `checked` 时 DOM 节点保持不变，CSS `transition` 弹性动画 100% 真实播放。
 */
export function SwitchControl(props: {
  readonly checked: boolean
  readonly onChange: (next: boolean) => void
  readonly fieldKey?: string
  readonly label?: string
  readonly large?: boolean
  readonly disabled?: boolean
  readonly testIdAttr?: string
}): ReactElement {
  return (
    <input
      type="checkbox"
      role="switch"
      className={props.large ? 'dm-switch dm-switch-lg' : 'dm-switch'}
      checked={props.checked}
      disabled={props.disabled === true}
      aria-label={props.label ?? ''}
      {...(props.fieldKey !== undefined ? { 'data-settings-field': props.fieldKey } : {})}
      {...(props.testIdAttr !== undefined ? { 'data-fine-switch': props.testIdAttr } : {})}
      onChange={(e) => props.onChange(e.currentTarget.checked)}
    />
  )
}

/** 带弹性滑动滑块的分段选择器：所有按钮常驻不重建，glider 通过 transform/width 平滑移动。 */
export function SegControl<T extends string>(props: {
  readonly groupKey: string
  readonly options: readonly (readonly [T, string])[]
  readonly value: T
  readonly onChange: (next: T) => void
  readonly compact?: boolean
}): ReactElement {
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [pos, setPos] = useState<{ x: number; w: number; ready: boolean }>({ x: 0, w: 0, ready: false })

  useEffect(() => {
    const measure = (): void => {
      const el = btnRefs.current[props.value]
      if (el !== null && el !== undefined && el.offsetWidth > 0) {
        setPos({ x: el.offsetLeft, w: el.offsetWidth, ready: true })
      }
    }
    measure()
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    return undefined
  }, [props.value, props.options.length, props.options.map(o => o[1]).join('|')])

  return (
    <div className="seg-track" role="group" aria-label={props.groupKey} data-glider-group={props.groupKey}>
      <span
        className="seg-glider"
        style={{
          opacity: pos.ready ? 1 : 0,
          transform: `translateX(${pos.x}px)`,
          ...(pos.ready ? { width: `${pos.w}px` } : {}),
        }}
      />
      {props.options.map(([val, label]) => {
        const on = props.value === val
        return (
          <button
            key={val}
            ref={(el) => { btnRefs.current[val] = el }}
            type="button"
            className={`seg-btn${on ? ' active' : ''}`}
            aria-pressed={on}
            data-seg-key={props.groupKey}
            data-seg-val={val}
            style={props.compact === true ? { padding: '4px 10px', fontSize: '12px' } : undefined}
            onClick={() => props.onChange(val)}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

/** 行右侧保存状态小标记：手动模式提示未保存，刚保存成功短暂打勾。 */
export function RowState({ dirty, savedFlash }: { readonly dirty: boolean; readonly savedFlash: boolean }): ReactElement | null {
  if (dirty) return <span className="row-state"><span className="typing-dot" /></span>
  if (savedFlash) return <span className="row-state"><span className="ok-flash">✓</span></span>
  return null
}

function splitDraftLines(text: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/u)) {
    const s = line.trim()
    if (s !== '' && !out.includes(s)) out.push(s)
  }
  return out
}

/** Chip 输入器：把数组编辑转换为 `\n` 拼接写回 ConfigDraft，复用原有 draft/buildConfigPatch 链路。 */
export function ChipBox({ fieldKey, value, onChange, neutral, placeholder }: {
  readonly fieldKey: string
  readonly value: string
  readonly onChange: (next: string) => void
  readonly neutral?: boolean
  readonly placeholder?: string
}): ReactElement {
  const [buf, setBuf] = useState('')
  const items = splitDraftLines(value)

  const commitBuf = (): void => {
    const next = buf.trim()
    if (next !== '') {
      const merged = [...items, ...next.split(/[,，\n]/u).map(s => s.trim()).filter(Boolean)]
      onChange([...new Set(merged)].join('\n'))
    }
    setBuf('')
  }

  return (
    <div className="chip-box">
      {items.map(item => (
        <span className={`chip${neutral === true ? ' neutral' : ''}`} key={item}>
          {item}
          <button
            type="button"
            className="chip-x"
            aria-label={`移除 ${item}`}
            onClick={() => onChange(items.filter(x => x !== item).join('\n'))}
          >×</button>
        </span>
      ))}
      <input
        className="chip-input"
        data-chip-input={fieldKey}
        placeholder={items.length > 0 ? (placeholder ?? '+ 回车添加') : (placeholder ?? '输入后按回车')}
        value={buf}
        onChange={(e) => setBuf(e.currentTarget.value)}
        onBlur={() => commitBuf()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commitBuf()
          } else if (e.key === 'Backspace' && buf === '' && items.length > 0) {
            onChange(items.slice(0, -1).join('\n'))
          }
        }}
      />
    </div>
  )
}
