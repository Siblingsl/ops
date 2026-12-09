import { Badge, PageHeader } from '@/components/ui'
import { useMe } from '@/lib/session'
import { CapabilityList } from '@/pages/agent/CapabilityList'

// FN-06：设置内只读能力清单（不新增一级导航）。
export default function CapabilitiesSettings() {
  const { data: me } = useMe()
  const roleLabel = me?.role === 'owner' ? '所有者' : me?.role === 'editor' ? '编辑' : me?.role === 'viewer' ? '观察者' : '只读'
  return <div className="animate-fade-in space-y-5">
    <PageHeader title="智能体能力" desc="按业务域列出智能体能做什么、需要什么权限、当前是否可用。能力由工作区设置与你的角色决定；不可用的能力在对话中也不会执行。"
      action={<div className="flex items-center gap-2"><Badge tone="ink">只读</Badge><Badge tone="gray">当前角色 {roleLabel}</Badge></div>} />
    <CapabilityList />
  </div>
}
