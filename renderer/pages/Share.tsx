import { BookOpen, Inbox } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { VoiceButton } from '@/components/voice'
import { Button, Card, cn, Field, PageHeader, Select, Textarea } from '@/components/ui'
import { errorMessage, post } from '@/lib/api'
import { useCurrentAccount } from '@/lib/session'
import type { MaterialKind } from '@/lib/types'
import { kindMeta } from './Materials'

type Dest = 'inbox' | 'material'

/** Share target (PWA, EX-O-01): text shared from other apps lands here; the user picks inbox or material library — one item, nothing automatic. */
export default function SharePage() {
  const [params] = useSearchParams()
  const acc = useCurrentAccount()
  const nav = useNavigate()
  const initial = [params.get('title'), params.get('text'), params.get('url')].filter(Boolean).join('\n')
  const [text, setText] = useState(initial)
  const [dest, setDest] = useState<Dest>('inbox')
  const [kind, setKind] = useState<MaterialKind>('case')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      if (dest === 'inbox') {
        await post('/inbox', { account_id: acc?.id ?? null, content: text.trim(), source: 'share' })
        toast.success('已记入灵感收件箱')
        nav(acc ? `/a/${acc.id}/topics?tab=inbox` : '/')
      } else {
        await post('/materials', { account_id: acc?.id ?? null, kind, content: text.trim(), source: (params.get('url') || '分享').slice(0, 200) })
        toast.success('已存入素材库')
        nav(acc ? `/a/${acc.id}/materials` : '/')
      }
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const opt = (d: Dest, icon: React.ReactNode, label: string, desc: string) => (
    <button type="button" onClick={() => setDest(d)} aria-pressed={dest === d}
      className={cn('flex min-h-[78px] cursor-pointer items-start gap-[10px] rounded-[12px] border p-3 text-left transition', dest === d ? 'border-[var(--ops-accent)] bg-[var(--ops-accent-soft)] shadow-[0_0_0_2px_color-mix(in_srgb,var(--ops-accent)_12%,transparent)]' : 'border-[var(--ops-border)] bg-[var(--ops-surface)] hover:border-[var(--ops-muted)]')}>
      <span className={cn('grid size-[34px] shrink-0 place-items-center rounded-[10px] [&_svg]:size-[17px]', dest === d ? 'bg-[var(--ops-surface)] text-[var(--ops-accent)]' : 'bg-[var(--ops-subtle)] text-[var(--ops-muted)]')}>{icon}</span>
      <span className="min-w-0"><span className="block text-[13.5px] font-semibold leading-[1.4] text-[var(--ops-text)]">{label}</span><span className="mt-[3px] block text-[11.5px] leading-[1.55] text-[var(--ops-muted)]">{desc}</span></span>
    </button>
  )
  return (
    <div className="mx-auto max-w-xl animate-fade-in pt-[2px] pb-[10px] [&>div:first-child]:mb-[18px] [&>div:first-child_h1]:font-[650] [&>div:first-child_h1]:leading-[1.35] [&>div:first-child_h1]:tracking-[-.03em] [&>div:first-child_p]:mt-[7px] [&>div:first-child_p]:text-[12.5px] [&>div:first-child_p]:leading-[1.7]">
      <PageHeader title="保存分享内容" desc="从其他应用分享过来的内容，先存下来，之后再逐条整理。" />
      <Card className="p-5 rounded-[16px]">
        <div className="mb-[17px] grid grid-cols-2 gap-[10px]">
          {opt('inbox', <Inbox />, '灵感收件箱', '还没想好怎么用，之后在选题池「收件箱」里整理')}
          {opt('material', <BookOpen />, '素材库', '是可以直接引用的经历、案例、数据或观点')}
        </div>
        {dest === 'material' && (
          <Field label="素材类型" className="mt-[14px] [&>div]:mb-[8px] [&>div]:items-center [&>div>span]:text-[12.5px] [&>div>span]:font-semibold">
            <Select className="text-[13px]" value={kind} onChange={(e) => setKind(e.target.value as MaterialKind)}>
              {(Object.keys(kindMeta) as MaterialKind[]).map((k) => <option key={k} value={k}>{kindMeta[k].label}</option>)}
            </Select>
          </Field>
        )}
        <Field className="mt-[15px] [&>div]:mb-[8px] [&>div]:items-center [&>div>span]:text-[12.5px] [&>div>span]:font-semibold [&_textarea]:p-[13px_14px] [&_textarea]:leading-[1.75]" label={<span className="flex items-center justify-between">内容<VoiceButton className="-my-1 rounded-[9px]" onText={(t) => setText((v) => v + t)} /></span>}>
          <Textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder="分享的文字或链接" className="min-h-[196px] resize-y text-[13.5px] break-words placeholder:text-mist-500" />
        </Field>
        <div className="mt-5 flex items-center justify-end gap-[9px] border-t border-mist-100 pt-4">
          <Button variant="ghost" className="rounded-[10px] text-[13px]" onClick={() => nav(-1)}>取消</Button>
          <Button variant="primary" className="min-w-[118px] rounded-[10px] text-[13px]" icon={dest === 'inbox' ? <Inbox className="size-4" /> : <BookOpen className="size-4" />} loading={busy} disabled={!text.trim()} onClick={save}>
            {dest === 'inbox' ? '存入收件箱' : '存入素材库'}
          </Button>
        </div>
      </Card>
    </div>
  )
}
