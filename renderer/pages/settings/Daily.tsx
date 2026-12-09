import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Field, Input, Notice, PageHeader, roleReadOnlyHint, Select } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useInvalidate, useMe } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'

export default function DailySettings(){
 const {data:me}=useMe();const inv=useInvalidate();const q=useQuery({queryKey:['daily-settings'],queryFn:()=>get<{generate:string;hour:number;primary_count:number;alternate_count:number}>('/daily-settings')});const [form,setForm]=useState(q.data);const [busy,setBusy]=useState(false)
 useEffect(()=>setForm(q.data),[q.data]);const owner=me?.role==='owner'
 useSettingsDraft(owner && !!form && JSON.stringify(form)!==JSON.stringify(q.data),busy)
 const save = async () => {
   if (!form) return
   setBusy(true)
   try { await put('/daily-settings', form); await inv(['daily-settings']); toast.success('已保存') }
   catch (e) { toast.error(errorMessage(e)) }
   finally { setBusy(false) }
 }
 return <div className="max-w-2xl animate-fade-in space-y-5">
   <PageHeader title="每日推荐设置" desc="工作区默认设置，账号可在运营方案中覆盖。" action={<Badge tone={owner ? 'green' : 'gray'}>{owner ? 'owner 可修改' : '仅可查看'}</Badge>} />
   {q.isError ? <Notice tone="red">{errorMessage(q.error)}</Notice> : form && <Card>
     <CardHeader title="每日推荐默认设置" desc="影响所有账号的默认推荐节奏；单账号可在运营方案中覆盖。" />
     <div className="space-y-5 p-5">
       <div className="grid gap-4 sm:grid-cols-2">
         <Field label="生成方式">
           <Select disabled={!owner} disabledHint={roleReadOnlyHint.owner} value={form.generate} onChange={e=>setForm({...form,generate:e.target.value})}>
             <option value="off">关闭：只手动生成</option>
             <option value="on_open">打开账号时准备（推荐）</option>
             <option value="background">每天后台准备</option>
           </Select>
         </Field>
         <Field label="后台生成小时（北京时间）" hint="只在「每天后台准备」时使用。">
           <Input disabled={!owner} disabledHint={roleReadOnlyHint.owner} type="number" min={0} max={23} value={form.hour} onChange={e=>setForm({...form,hour:Number(e.target.value)})}/>
         </Field>
       </div>
       <div className="grid gap-4 sm:grid-cols-2">
         <Field label="主推数量" hint="0 = 按发布日 1–2 条。">
           <Input disabled={!owner} disabledHint={roleReadOnlyHint.owner} type="number" min={0} max={5} value={form.primary_count} onChange={e=>setForm({...form,primary_count:Number(e.target.value)})}/>
         </Field>
         <Field label="备选数量" hint="0 = 默认 2 条。">
           <Input disabled={!owner} disabledHint={roleReadOnlyHint.owner} type="number" min={0} max={5} value={form.alternate_count} onChange={e=>setForm({...form,alternate_count:Number(e.target.value)})}/>
         </Field>
       </div>
       <Notice>后台生成不是无限跑：每个账号每天最多准备一次；任务受工作区并发数和每日 AI 用量上限约束，超限时停在待生成。</Notice>
       {!owner && <Notice tone="ink">只有工作区所有者可以修改每日推荐默认设置；账号可在运营方案中覆盖。</Notice>}
     </div>
     <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist-100 px-5 py-3.5">
       <p className="text-[12px] text-mist-500">建议保持「打开账号时准备」，避免早高峰排队。</p>
       {owner && <Button loading={busy} onClick={() => void save()}>保存默认设置</Button>}
     </div>
   </Card>}
 </div>
}
