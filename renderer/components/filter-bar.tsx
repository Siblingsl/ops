import { ChevronDown, Search } from 'lucide-react'
import { useEffect, useRef, useState, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { Button, Card, cn, Input, Select } from './ui'

/**
 * 列表页统一过滤条（UI 审计 L3/L6）：
 * 一行排布「搜索 200–240px + 1–2 个下拉 + 更多筛选 + 右侧操作」。
 *
 * 纯布局原语：className 透传到根节点，桌面形态历史 class 钩子
 * （desktop-*-filterbar / desktop-*-search 等）与直接子元素结构保持不变，
 * 以兼容 styles/desktop-creative.css 中按类名 / 直接子元素写的规则。
 */
export function FilterBar({ as = 'div', className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { as?: 'div' | 'card' }) {
  const cls = cn('flex flex-wrap items-center gap-2.5', as === 'card' && 'p-3', className)
  if (as === 'card') {
    return (
      <Card className={cls} {...rest}>
        {children}
      </Card>
    )
  }
  return (
    <div className={cls} {...rest}>
      {children}
    </div>
  )
}

/** 搜索框：图标 + 32px Input；宽度由调用方按形态传（浏览器 w-56/w-60，桌面走历史 class）。 */
export function FilterSearch({ className, inputClassName, ...rest }: InputHTMLAttributes<HTMLInputElement> & { inputClassName?: string }) {
  return (
    <div className={cn('relative shrink-0', className)}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mist-400" />
      <Input className={cn('pl-9', inputClassName)} {...rest} />
    </div>
  )
}

/**
 * 下拉：统一走 ui.tsx 的 Select（32px、圆角 8、自绘 chevron）。
 * ui Select 基类带 w-full，浏览器形态用 width（px 或 %）内联定宽；
 * 桌面形态不传 width，由 desktop-creative.css 中未分层的历史 class 规则接管宽度。
 */
export function FilterSelect({ className, width, style, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { width?: number | string }) {
  return (
    <Select
      className={cn('shrink-0', className)}
      style={{ ...(width !== undefined ? { width: typeof width === 'number' ? `${width}px` : width } : null), ...style }}
      {...rest}
    >
      {children}
    </Select>
  )
}

/** 更多筛选：把低频过滤项收进轻量弹层，触发按钮仍是工具条高度。 */
export function FilterMore({ label = '更多筛选', className, children }: { label?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={boxRef} className={cn('relative shrink-0', className)}>
      <Button variant="ghost" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
      </Button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1.5 w-72 rounded-xl border border-mist-200 bg-white p-3 shadow-pop">
          <div className="flex flex-col gap-2.5">{children}</div>
        </div>
      )}
    </div>
  )
}

/** FilterMore 弹层内的字段标签。 */
export function FilterMoreField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-mist-600">
      {label}
      {children}
    </label>
  )
}
