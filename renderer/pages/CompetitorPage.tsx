// A-08 / UA-08-5：行业竞品大数据分析页入口。
// 路由 / 导航 / settings-registry 接线归 UINT-W5，本页面不修改共享路由表。
import { PageHeader, Notice } from '@/components/ui'
import { CompetitorAccountsPanel } from './CompetitorAccountsPanel'
import { CompetitorInsightsPanel } from './CompetitorInsightsPanel'
import '@/styles/competitor-analytics.css'

export default function CompetitorPage() {
  return (
    <section className="cmp-page" aria-label="竞品分析">
      <PageHeader
        title="竞品分析"
        desc="工作区级竞品账号库、订阅观测、每日快照、行业榜单、指标对比、趋势与选题机会；指标仅来自已导入/已授权来源。"
      />
      <Notice tone="gamboge" className="cmp-notice">
        合规口径：不做绕过登录、验证码或反爬的未授权抓取；选题机会为只读建议，需人工确认后再入库。
      </Notice>
      <CompetitorAccountsPanel />
      <CompetitorInsightsPanel />
    </section>
  )
}
