import { useMe } from '@/lib/session'
import { AddServiceWizard } from './AddServiceWizard'

// AI-23（B04 / CL-06）：旧「快速配置」入口已合并进统一三步向导 AddServiceWizard。
// 本文件保留 QuickSetupDialog 命名导出与旧 props（desktop/onGoLocalAI/onClose），
// AiAccessPage 与旧测试在 AI-27 装配新入口前无需改动；旧入口与「添加 AI 服务」共用同一向导。
export interface QuickSetupDialogProps {
  desktop: boolean
  onGoLocalAI: () => void
  onClose: () => void
}

export function QuickSetupDialog({ desktop, onGoLocalAI, onClose }: QuickSetupDialogProps) {
  const { data: me } = useMe()
  return (
    <AddServiceWizard
      desktop={desktop}
      onGoLocalAI={onGoLocalAI}
      onClose={onClose}
      role={me?.role}
    />
  )
}
