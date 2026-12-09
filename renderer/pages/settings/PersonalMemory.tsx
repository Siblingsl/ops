import { useCallback, useEffect, useState } from 'react'
import { Badge, Button, Card, CardHeader, Input, Notice, PageHeader, Switch } from '@/components/ui'
import { api } from '@/lib/api'

// DEV-AI27-13（W13）：设置→个性化→记忆（27 §11.1.1）。
// 两个独立开关（使用已确认记忆 / 自动提炼候选）；候选逐项确认/修改/忽略；
// 启用中的记忆可停用/删除。没有"全部确认"，模型不能自行确认（红线）。

interface PersonalMemory {
  id: string
  text: string
  state: 'candidate' | 'active' | 'ignored' | 'disabled' | 'source_unavailable' | 'deleted'
  source_conversation_id?: string
  revision: number
  updated_at: string
}

interface MemorySettings {
  use_enabled: boolean
  capture_enabled: boolean
  revision: number
}

const stateLabels: Record<PersonalMemory['state'], string> = {
  candidate: '待确认候选',
  active: '使用中',
  ignored: '已忽略',
  disabled: '已停用',
  source_unavailable: '来源失效',
  deleted: '已删除',
}

function MemorySwitchRow({ title, desc, label, checked, disabled, onChange }: {
  title: string
  desc: string
  label: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return <div className="flex items-start justify-between gap-4 px-5 py-4">
    <span className="min-w-0">
      <span className="block text-[13.5px] font-medium text-mist-800">{title}</span>
      <span className="mt-0.5 block text-[12.5px] leading-relaxed text-mist-500">{desc}</span>
    </span>
    <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
  </div>
}

export default function Memory() {
  const [settings, setSettings] = useState<MemorySettings | null>(null)
  const [items, setItems] = useState<PersonalMemory[]>([])
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string; revision: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [s, list] = await Promise.all([
        api('GET', '/agent/memory-settings'),
        api('GET', '/agent/personal-memories'),
      ])
      setSettings(s as MemorySettings)
      setItems((list as { memories: PersonalMemory[] }).memories)
      setError('')
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  const patchSettings = async (patch: Record<string, unknown>) => {
    if (!settings) return
    setBusy(true)
    try {
      const next = await api('PATCH', '/agent/memory-settings', { ...patch, expected_revision: settings.revision })
      setSettings(next as MemorySettings)
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const patchMemory = async (id: string, body: Record<string, unknown>) => {
    setBusy(true)
    try {
      await api('PATCH', '/agent/personal-memories/' + id, body)
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (!draft.trim()) return
    setBusy(true)
    try {
      await api('POST', '/agent/personal-memories', { text: draft })
      setDraft('')
      await reload()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(false)
    }
  }

  const candidates = items.filter((m) => m.state === 'candidate')
  const actives = items.filter((m) => m.state === 'active' || m.state === 'disabled' || m.state === 'source_unavailable')

  return <div className="mx-auto max-w-3xl animate-fade-in space-y-5" data-testid="settings-memory-page">
    <PageHeader
      title="个性化 · 记忆"
      desc="跨对话记忆只属于你本人，确认后才会注入后续对话。账号业务写作记忆在账号档案里单独管理，互不影响。"
      action={<Badge tone="ink">仅本人可见</Badge>}
    />

    {error && <Notice tone="gamboge">{error}</Notice>}

    <Card data-testid="memory-settings">
      <CardHeader title="记忆开关" desc="两个独立开关；关闭不会删除已保存内容。" />
      <div className="divide-y divide-mist-100">
        <MemorySwitchRow
          title="使用已确认记忆"
          desc="关闭后新对话不再注入记忆，已保存内容不受影响。"
          label="使用已确认记忆"
          checked={settings?.use_enabled ?? false}
          disabled={busy || !settings}
          onChange={(value) => void patchSettings({ use_enabled: value })}
        />
        <MemorySwitchRow
          title="自动提炼候选"
          desc="AI 在任务完成阶段把你明确表达的稳定偏好整理成候选；候选不经确认不会生效。"
          label="自动提炼候选"
          checked={settings?.capture_enabled ?? false}
          disabled={busy || !settings}
          onChange={(value) => void patchSettings({ capture_enabled: value })}
        />
      </div>
    </Card>

    <Card data-testid="memory-candidates">
      <CardHeader
        title={`待确认候选（${candidates.length}）`}
        desc="逐条确认、修改或忽略；候选不经确认不会生效。"
        action={candidates.length ? <Badge tone="gamboge">需要逐项处理</Badge> : undefined}
      />
      {candidates.length === 0 && <p className="px-5 py-4 text-xs text-mist-500">当前没有待确认的候选。</p>}
      <ul className="space-y-3 p-5">
        {candidates.map((m) => <li key={m.id} className="rounded-xl border border-mist-200 bg-mist-50/40 p-4">
          {editing?.id === m.id ? <div className="space-y-3">
            <Input value={editing.text} aria-label="修改记忆内容" onChange={(event) => setEditing({ ...editing, text: event.target.value })} />
            <div className="flex gap-2">
              <Button size="sm" variant="primary" disabled={busy} onClick={() => { void patchMemory(m.id, { action: 'edit', text: editing.text, expected_revision: m.revision }).then(() => setEditing(null)) }}>保存并启用</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>取消</Button>
            </div>
          </div> : <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="gamboge">{stateLabels[m.state]}</Badge>
              <span className="text-[11.5px] text-mist-400">更新于 {m.updated_at}</span>
            </div>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ink-700">{m.text}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void patchMemory(m.id, { action: 'confirm', expected_revision: m.revision })}>确认保存</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing({ id: m.id, text: m.text, revision: m.revision })}>修改后保存</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void patchMemory(m.id, { action: 'ignore', expected_revision: m.revision })}>忽略</Button>
            </div>
          </>}
        </li>)}
      </ul>
    </Card>

    <Card data-testid="memory-active-list">
      <CardHeader title={`已保存记忆（${actives.length}）`} desc="使用中的记忆会注入后续对话；停用后保留内容。" />
      {actives.length === 0 && <p className="px-5 py-4 text-xs text-mist-500">还没有已保存的记忆。</p>}
      <ul className="space-y-3 p-5">
        {actives.map((m) => <li key={m.id} className="rounded-xl border border-mist-200 bg-white p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={m.state === 'active' ? 'green' : m.state === 'source_unavailable' ? 'red' : 'gray'}>{stateLabels[m.state]}</Badge>
            <span className="text-[11.5px] text-mist-400">更新于 {m.updated_at}</span>
          </div>
          <p className="mt-2 text-[13.5px] leading-relaxed text-ink-700">{m.text}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {m.state === 'active' && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void patchMemory(m.id, { action: 'disable', expected_revision: m.revision })}>停用</Button>}
            <Button size="sm" variant="ghost" className="text-danger" disabled={busy} onClick={() => void api('DELETE', '/agent/personal-memories/' + m.id).then(reload)}>删除</Button>
          </div>
        </li>)}
      </ul>
    </Card>

    <Card>
      <CardHeader title="手动添加记忆" desc="只在明确保存后加入；不会自动确认候选。" />
      <div className="space-y-3 p-5">
        <Input value={draft} aria-label="新记忆内容" placeholder="例如：报告里的数字必须标注来源时间" onChange={(event) => setDraft(event.target.value)} />
        <Button size="sm" variant="primary" disabled={busy || !draft.trim()} onClick={() => void create()}>保存为启用中的记忆</Button>
      </div>
    </Card>
  </div>
}
