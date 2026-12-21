import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Card, CardHeader, Empty, Field, Input, Notice, PageHeader, Select, Spinner, Textarea, Badge } from '@/components/ui'
import { get, post, errorMessage } from '@/lib/api'
import { useCanWrite } from '@/lib/session'
import { toast } from 'sonner'
import '@/styles/data-sources.css'

// A-02 / UA-02-4：外部数据来源（千瓜 / 蝉妈妈 / 灰豚 / 手动）导入页。
// 合规口径见 D-236：仅导入用户自行导出的报表；不做绕过登录、验证码、反爬的自动抓取。
// 路由、导航项与 settings-registry 条目由 UINT-W4 接线（见交付报告接线请求）。

type ProviderKey = 'qiangua' | 'chanmama' | 'huitun' | 'manual'

interface ExtRecord {
  kind: 'account' | 'work'
  row: number
  external_key: string
  display_name?: string
  title?: string
  platform: string
  captured_at?: string
  publish_at?: string
  metrics: Record<string, string | number>
}

interface ExtRowError {
  row: number
  field: string
  message: string
}

interface ExtImport {
  id: string
  source_id: string | null
  format: string
  provider: string
  file_name: string
  file_sha256: string
  headers: string[]
  mapping: Record<string, string>
  row_count: number
  status: 'preview' | 'committed' | 'failed' | 'discarded'
  records?: ExtRecord[]
  errors: ExtRowError[]
  idempotent: boolean
  created_at: string
  committed_at: string | null
}

interface ExtSource {
  id: string
  provider: ProviderKey
  name: string
  status: string
  config: Record<string, unknown>
  created_at: string
}

const PROVIDERS: { key: ProviderKey; label: string }[] = [
  { key: 'qiangua', label: '千瓜' },
  { key: 'chanmama', label: '蝉妈妈' },
  { key: 'huitun', label: '灰豚' },
  { key: 'manual', label: '手动录入' },
]

const FIELD_LABELS: Record<string, string> = {
  external_key: '账号 / 作品标识',
  display_name: '账号昵称',
  title: '作品标题',
  platform: '平台',
  captured_at: '采集时间',
  publish_at: '发布时间',
}

const FIELD_ORDER = ['external_key', 'display_name', 'title', 'platform', 'captured_at', 'publish_at']

const STATUS_META: Record<ExtImport['status'], { label: string; tone: 'gray' | 'green' | 'red' | 'gamboge' }> = {
  preview: { label: '待提交', tone: 'gamboge' },
  committed: { label: '已提交', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  discarded: { label: '已废弃', tone: 'gray' },
}

function formatTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN') : '—'
}

function metricSummary(metrics: Record<string, string | number>) {
  const entries = Object.entries(metrics)
  if (entries.length === 0) return '—'
  return entries.map(([k, v]) => `${k}: ${v}`).join(' · ')
}

export default function DataSources() {
  const canWrite = useCanWrite()
  const queryClient = useQueryClient()

  const [provider, setProvider] = useState<ProviderKey>('qiangua')
  const [mode, setMode] = useState<'file' | 'link'>('file')
  const [file, setFile] = useState<File | null>(null)
  const [linkText, setLinkText] = useState('')
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<ExtImport | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const { data: sources } = useQuery({
    queryKey: ['ext-sources'],
    queryFn: () => get<ExtSource[]>('/external-sources'),
    staleTime: 30_000,
  })
  const { data: imports, isLoading: importsLoading, refetch } = useQuery({
    queryKey: ['ext-imports'],
    queryFn: () => get<ExtImport[]>('/external-imports'),
    staleTime: 30_000,
  })

  const refresh = () => {
    void refetch()
    void queryClient.invalidateQueries({ queryKey: ['ext-sources'] })
  }

  const handlePreview = async () => {
    setBusy(true)
    setNotice('')
    try {
      let result: ExtImport
      if (mode === 'file') {
        if (!file) {
          setNotice('请先选择要导入的 CSV 文件')
          return
        }
        const form = new FormData()
        form.append('file', file)
        form.append('provider', provider)
        form.append('mapping', JSON.stringify(mapping))
        result = await post<ExtImport>('/external-imports/preview', form)
      } else {
        if (!linkText.trim()) {
          setNotice('请粘贴要导入的链接文本')
          return
        }
        result = await post<ExtImport>('/external-imports/preview', {
          format: 'link_text',
          provider,
          text: linkText,
          mapping,
        })
      }
      setPreview(result)
      if (result.idempotent) {
        toast.info('该报表已导入过，已返回原有记录')
      } else {
        toast.success('预览完成，请核对后提交')
      }
    } catch (e) {
      const message = errorMessage(e)
      setNotice(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const handleCommit = async () => {
    if (!preview) return
    setBusy(true)
    setNotice('')
    try {
      await post<{ import_id: string; status: string; account_count: number; work_count: number }>(
        `/external-imports/${preview.id}/commit`,
        {},
      )
      toast.success('导入已提交')
      setPreview(null)
      refresh()
    } catch (e) {
      const message = errorMessage(e)
      setNotice(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const bindMapping = (field: string, column: string) => {
    setMapping((prev) => ({ ...prev, [field]: column }))
  }

  const headers = preview?.headers ?? []
  const records = preview?.records ?? []
  const rowErrors = preview?.errors ?? []
  const canCommit = canWrite && !!preview && rowErrors.length === 0 && records.length > 0

  return (
    <section className="ds-page" aria-label="外部数据来源">
      <PageHeader
        title="外部数据来源"
        desc="导入千瓜 / 蝉妈妈 / 灰豚自行导出的报表，作为选题与复盘的对标事实；仅处理用户导出文件，不做绕过登录或验证码的自动抓取。"
      />

      {!canWrite && (
        <Notice tone="gamboge" className="ds-notice">
          观察者仅可浏览，不能导入或提交数据。
        </Notice>
      )}
      {notice && (
        <Notice tone="red" className="ds-notice">{notice}</Notice>
      )}

      <Card className="ds-card">
        <CardHeader title="导入准备" desc="选择数据平台与报表形式，可在预览步骤调整列映射。" />
        <div className="ds-form-grid">
          <Field label="数据平台">
            <Select value={provider} onChange={(e) => setProvider(e.target.value as ProviderKey)}>
              {PROVIDERS.map((p) => (
                <option key={p.key} value={p.key}>{p.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="报表形式">
            <Select value={mode} onChange={(e) => setMode(e.target.value as 'file' | 'link')}>
              <option value="file">CSV 文件</option>
              <option value="link">链接文本</option>
            </Select>
          </Field>
        </div>

        {mode === 'file' ? (
          <Field label="CSV 文件" hint="单文件不超过 20MB、不超过 5000 行；XLSX 解析需独立依赖工单接线，暂未开放。">
            <Input
              type="file"
              accept=".csv"
              disabled={!canWrite}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        ) : (
          <Field label="链接文本" hint="每行一条作品链接；可写「标题 链接」，用空格分隔。">
            <Textarea
              rows={5}
              placeholder={'示例笔记一 https://www.xiaohongshu.com/explore/2002'}
              disabled={!canWrite}
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
            />
          </Field>
        )}

        <div className="ds-mapping">
          <div className="ds-mapping-title">列映射</div>
          <div className="ds-mapping-grid">
            {FIELD_ORDER.map((field) => (
              <Field key={field} label={FIELD_LABELS[field]}>
                <Select
                  value={mapping[field] ?? ''}
                  disabled={!canWrite}
                  onChange={(e) => bindMapping(field, e.target.value)}
                >
                  <option value="">未绑定</option>
                  {headers.map((col) => (
                    <option key={col} value={col}>{col}</option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
        </div>

        <div className="ds-actions">
          <Button loading={busy} disabled={!canWrite} onClick={handlePreview}>解析预览</Button>
          <Button variant="primary" loading={busy} disabled={!canCommit} onClick={handleCommit}>提交导入</Button>
        </div>
      </Card>

      <Card className="ds-card">
        <CardHeader title="预览结果" desc="逐行核对标识、名称与指标；存在错误行时请修正映射或报表后重新解析。" />
        {preview ? (
          <>
            <div className="ds-preview-meta">
              <Badge tone="gray">{preview.format}</Badge>
              <Badge tone="gray">{preview.provider}</Badge>
              <span>有效记录 {records.length} 条</span>
              <span>问题行 {rowErrors.length} 条</span>
            </div>
            {rowErrors.length > 0 && (
              <ul className="ds-error-list">
                {rowErrors.map((err, idx) => (
                  <li key={`${err.row}-${idx}`} className="ds-error-row">
                    第 {err.row} 行 · {FIELD_LABELS[err.field] ?? err.field}：{err.message}
                  </li>
                ))}
              </ul>
            )}
            {records.length > 0 ? (
              <div className="ds-table-wrap">
                <table className="ds-table">
                  <thead>
                    <tr>
                      <th>类型</th>
                      <th>标识</th>
                      <th>名称 / 标题</th>
                      <th>平台</th>
                      <th>时间</th>
                      <th>指标</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((rec) => (
                      <tr key={`${rec.row}-${rec.external_key}`}>
                        <td><Badge tone={rec.kind === 'work' ? 'blue' : 'ink'}>{rec.kind === 'work' ? '作品' : '账号'}</Badge></td>
                        <td className="ds-cell-key">{rec.external_key}</td>
                        <td>{rec.display_name || rec.title || '—'}</td>
                        <td>{rec.platform || '—'}</td>
                        <td>{formatTime(rec.captured_at ?? rec.publish_at)}</td>
                        <td className="ds-cell-metrics">{metricSummary(rec.metrics)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="暂无可导入记录" desc="当前报表没有通过校验的行，请查看问题行提示。" />
            )}
          </>
        ) : (
          <Empty title="尚未解析报表" desc="选择文件或粘贴链接后点击「解析预览」。" />
        )}
      </Card>

      <Card className="ds-card">
        <CardHeader title="导入历史" desc="当前工作区已导入的报表批次与来源。" />
        {importsLoading ? (
          <div className="ds-loading"><Spinner /> 读取中…</div>
        ) : !imports || imports.length === 0 ? (
          <Empty title="暂无导入记录" desc="提交后的报表批次会显示在这里。" />
        ) : (
          <div className="ds-history">
            {imports.map((item) => {
              const meta = STATUS_META[item.status]
              return (
                <div key={item.id} className="ds-history-row">
                  <div className="ds-history-main">
                    <span className="ds-history-name">{item.file_name || '链接文本'}</span>
                    <Badge tone="gray">{item.provider}</Badge>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    <span className="ds-history-count">{item.row_count} 行 · 问题 {item.errors.length}</span>
                  </div>
                  <div className="ds-history-meta">
                    <span>导入于 {formatTime(item.created_at)}</span>
                    <span>提交于 {formatTime(item.committed_at)}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {sources && sources.length > 0 && (
          <div className="ds-sources">
            <span className="ds-sources-title">来源：</span>
            {sources.map((src) => (
              <Badge key={src.id} tone="ink">{src.name}</Badge>
            ))}
          </div>
        )}
      </Card>
    </section>
  )
}
