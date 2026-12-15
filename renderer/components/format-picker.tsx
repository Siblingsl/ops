import { Check, X } from 'lucide-react'
import React from 'react'
import type { FormatDef } from '../../shared/platform-registry'
import { Badge, Button, cn, Field, Notice, platformFormatDefs, platformFormatLabel } from './ui'

// D-232：形态选择统一走平台注册表（platformFormatDefs），不手写平台/形态清单。
export type FormatPickerProps = {
  platform: string
  value?: string
  values?: string[]
  mode?: 'single' | 'multi'
  onChange?: (key: string) => void
  onChangeMulti?: (keys: string[]) => void
  showPlanned?: boolean
  aiSuggested?: string
  disabled?: boolean
  columns?: 1 | 2
  testId?: string
}

/** 取 AI 简要说明首句，最多 40 字，避免卡片内换行溢出。 */
function formatBrief(def: FormatDef): string {
  const first = def.ai_brief.split(/[。；\n]/)[0]?.trim() ?? ''
  const text = first || def.label
  return text.length > 40 ? `${text.slice(0, 39)}…` : text
}

export function FormatPicker({
  platform,
  value,
  values,
  mode = 'single',
  onChange,
  onChangeMulti,
  showPlanned = false,
  aiSuggested,
  disabled,
  columns,
  testId,
}: FormatPickerProps) {
  const defs = platformFormatDefs(platform, showPlanned)
  const selectedKeys = mode === 'multi' ? (values ?? []) : value ? [value] : []
  const known = new Set(defs.map((d) => d.key))
  const stale = mode === 'multi'
    ? (values ?? []).filter((key) => !known.has(key))
    : value && !known.has(value) ? [value] : []
  const groupRef = React.useRef<HTMLDivElement>(null)
  const gridClass = columns === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'

  const select = (key: string) => {
    if (disabled) return
    if (mode === 'multi') {
      const cur = values ?? []
      onChangeMulti?.(cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key])
    } else {
      onChange?.(key)
    }
  }

  const move = (key: string, delta: number) => {
    if (!defs.length) return
    const index = defs.findIndex((d) => d.key === key)
    if (index < 0) return
    const next = defs[(index + delta + defs.length) % defs.length]
    if (!next || next.key === key) return
    onChange?.(next.key)
    requestAnimationFrame(() => {
      groupRef.current?.querySelector<HTMLButtonElement>(`[data-format-key="${next.key}"]`)?.focus()
    })
  }

  return (
    <div ref={groupRef} className="space-y-2" data-testid={testId}>
      {defs.length === 0 && <Notice tone="gray">该平台暂无可选形态</Notice>}
      {defs.length > 0 && (
        <div role={mode === 'single' ? 'radiogroup' : 'group'} className={cn('grid gap-2', gridClass)}>
          {defs.map((f, index) => {
            const selected = selectedKeys.includes(f.key)
            return (
              <button
                key={f.key}
                type="button"
                role={mode === 'single' ? 'radio' : 'checkbox'}
                aria-checked={selected}
                data-format-key={f.key}
                data-testid={testId ? `${testId}-${f.key}` : undefined}
                disabled={disabled}
                onClick={() => select(f.key)}
                onKeyDown={(event) => {
                  if (disabled) return
                  if (mode === 'single') {
                    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); move(f.key, -1) }
                    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); move(f.key, 1) }
                  } else if (event.key === ' ') {
                    event.preventDefault()
                    select(f.key)
                  }
                }}
                className={cn(
                  'flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-400',
                  selected ? 'border-ink-400 bg-ink-50/60 ring-3 ring-ink-100' : 'border-mist-200 bg-white hover:border-mist-300',
                  disabled && 'opacity-45 pointer-events-none',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-mist-800">{f.label}</span>
                    {aiSuggested === f.key && <Badge tone="ink">AI 建议</Badge>}
                  </span>
                  <span className="mt-0.5 block text-xs text-mist-500">{formatBrief(f)}</span>
                </span>
                {mode === 'multi' && (selected
                  ? <Check className="mt-0.5 size-3.5 shrink-0 text-ink-600" aria-hidden />
                  : <span className="mt-0.5 text-[11px] tabular-nums text-mist-400">{index + 1}</span>)}
              </button>
            )
          })}
        </div>
      )}
      {stale.length > 0 && (
        <div className="space-y-1">
          {stale.map((key) => (
            <div key={key} className="rounded-xl border border-dashed border-mist-200 px-3.5 py-2.5 text-xs text-mist-500">
              已失效形态：{key}
            </div>
          ))}
          <p className="text-xs text-mist-400">该形态已不在当前平台可选范围内，请重新选择。</p>
        </div>
      )}
    </div>
  )
}

export type PreferredFormatsFieldProps = {
  platform: string
  value: string[]
  onChange: (v: string[]) => void
  disabled?: boolean
  error?: string
  max?: number
}

export function PreferredFormatsField({ platform, value, onChange, disabled, error, max = 8 }: PreferredFormatsFieldProps) {
  const handleChange = (keys: string[]) => {
    if (disabled || keys.length > max) return
    onChange(keys)
  }
  const remove = (key: string) => {
    if (disabled) return
    onChange(value.filter((k) => k !== key))
  }
  return (
    <Field
      label="常用形态偏好（可选）"
      hint="常用形态偏好，可多选、可留空；只用于默认推荐和 AI 上下文，不限制这个账号能创建哪些形态。"
      error={error}
      plain
    >
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        {value.length === 0 && <span className="text-xs text-mist-400">尚未选择常用形态</span>}
        {value.map((key) => (
          <button
            key={key}
            type="button"
            disabled={disabled}
            onClick={() => remove(key)}
            aria-label={`移除 ${platformFormatLabel(platform, key)}`}
            className="cursor-pointer disabled:opacity-45 disabled:pointer-events-none"
          >
            <Badge tone="ink">
              {platformFormatLabel(platform, key)}
              <X className="size-3" aria-hidden />
            </Badge>
          </button>
        ))}
        {value.length > 0 && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange([])} className="ml-auto">
            清空
          </Button>
        )}
      </div>
      <FormatPicker
        platform={platform}
        mode="multi"
        values={value}
        onChangeMulti={handleChange}
        disabled={disabled}
      />
    </Field>
  )
}
