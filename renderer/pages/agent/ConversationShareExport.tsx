import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2, Download, Trash2, LoaderCircle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button, Select, Input, Badge, MoreMenu } from '@/components/ui'
import { Drawer } from '@/components/dialog'
import { useMe } from '@/lib/session'
import { errorMessage } from '@/lib/api'
import {
  conversationShareFilename,
  SHARE_PERMISSION_LABELS,
  EXPORT_FORMAT_LABELS,
  type ConversationShareDTO,
  type ExportFormat,
} from '@/lib/conversation-share'
import {
  createConversationShare,
  listConversationShares,
  listWorkspaceMembers,
  revokeConversationShare,
  exportConversation,
} from '@/lib/conversation-share'
import '@/styles/conversation-share.css'

// 桌面 PDF 桥：主进程经 webContents.printToPDF 生成 PDF。桥未注入（Web/旧桌面）时如实提示。
type ConversationSharePdfResult = { ok: boolean; path?: string; code?: string; message?: string }
type ConversationShareBridge = {
  exportPdf(input: { title: string; html: string }): Promise<ConversationSharePdfResult>
}

function getConversationShareBridge(): ConversationShareBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { conversationShare?: ConversationShareBridge }).conversationShare ?? null
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// markdownToHtml 把服务端脱敏后的 Markdown 包成最简 HTML，供桌面 printToPDF 排版；不引入外部资源。
function markdownToHtml(markdown: string, title: string): string {
  const lines = markdown.split(/\r?\n/)
  const body = lines
    .map((line) => {
      const h1 = line.match(/^#\s+(.*)$/)
      if (h1) return `<h1>${escapeHtml(h1[1])}</h1>`
      const h2 = line.match(/^##\s+(.*)$/)
      if (h2) return `<h2>${escapeHtml(h2[1])}</h2>`
      if (!line.trim()) return ''
      return `<p>${escapeHtml(line)}</p>`
    })
    .join('\n')
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<title>${escapeHtml(title || '对话导出')}</title>`,
    '<style>:root{--pdf-text:#1f2937;--pdf-bg:#ffffff}',
    'body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:720px;margin:0 auto;padding:32px;color:var(--pdf-text);background:var(--pdf-bg)}',
    'h1{font-size: 16px;margin:0 0 16px}h2{font-size: 14px;margin:20px 0 8px}p{font-size: 14px;line-height:1.7;margin:8px 0}</style>',
    `</head><body>${body}</body></html>`,
  ].join('\n')
}

export interface ConversationShareExportProps {
  conversationId: string
  conversationTitle: string
  /** 本人可管理共享（创建/撤销）；被共享人仅可导出。 */
  canManage: boolean
}

export function ConversationShareExport({ conversationId, conversationTitle, canManage }: ConversationShareExportProps) {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [memberId, setMemberId] = useState('')
  const [permission, setPermission] = useState<'readonly' | 'comment'>('readonly')
  const [expiresAt, setExpiresAt] = useState('')
  const [exporting, setExporting] = useState<ExportFormat | 'pdf' | null>(null)

  const shares = useQuery({
    queryKey: ['conversation-shares', conversationId],
    queryFn: () => listConversationShares(conversationId),
    enabled: drawerOpen,
    staleTime: 30_000,
  })
  const members = useQuery({
    queryKey: ['workspace-members'],
    queryFn: () => listWorkspaceMembers(),
    enabled: drawerOpen && canManage,
    staleTime: 60_000,
  })

  const shareableMembers = useMemo(
    () => (members.data ?? []).filter((member) => member.user_id !== me?.user_id && member.status === 'active'),
    [members.data, me?.user_id],
  )

  const invalidateShares = () => {
    void queryClient.invalidateQueries({ queryKey: ['conversation-shares', conversationId] })
  }

  const createMutation = useMutation({
    mutationFn: () => createConversationShare(conversationId, {
      shared_with_user_id: memberId,
      permission,
      expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59`).toISOString() : null,
    }),
    onSuccess: () => {
      toast.success('已共享给所选成员')
      setMemberId('')
      setExpiresAt('')
      invalidateShares()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const revokeMutation = useMutation({
    mutationFn: (shareId: string) => revokeConversationShare(shareId),
    onSuccess: () => {
      toast.success('已撤销共享')
      invalidateShares()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleExport = async (format: ExportFormat | 'pdf') => {
    setExporting(format)
    try {
      if (format === 'pdf') {
        const bridge = getConversationShareBridge()
        if (!bridge) {
          toast.error('PDF 导出仅桌面端可用')
          return
        }
        const markdownBlob = await exportConversation(conversationId, 'markdown')
        const markdown = await markdownBlob.text()
        const result = await bridge.exportPdf({
          title: conversationTitle || '对话导出',
          html: markdownToHtml(markdown, conversationTitle),
        })
        if (result.ok) toast.success('PDF 已导出')
        else toast.error(result.message || 'PDF 导出失败')
        return
      }
      const blob = await exportConversation(conversationId, format)
      downloadBlob(blob, conversationShareFilename(conversationTitle, format))
      toast.success(`已导出 ${EXPORT_FORMAT_LABELS[format]}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setExporting(null)
    }
  }

  const shareList = shares.data ?? []

  return (
    <div className="conversation-share-export">
      {canManage && (
        <Button size="sm" variant="ghost" className="conversation-share-export-share" aria-label="共享" title="共享对话" onClick={() => setDrawerOpen((open) => !open)} aria-expanded={drawerOpen}>
          <Link2 aria-hidden="true" />
          <span className="conversation-share-export-label">共享</span>
        </Button>
      )}
      <MoreMenu
        label="导出"
        items={[
          {
            label: EXPORT_FORMAT_LABELS.markdown,
            icon: <Download aria-hidden="true" />,
            loading: exporting === 'markdown',
            onClick: () => void handleExport('markdown'),
          },
          {
            label: EXPORT_FORMAT_LABELS.json,
            icon: <Download aria-hidden="true" />,
            loading: exporting === 'json',
            onClick: () => void handleExport('json'),
          },
          {
            label: 'PDF（桌面端）',
            icon: <Download aria-hidden="true" />,
            loading: exporting === 'pdf',
            onClick: () => void handleExport('pdf'),
          },
        ]}
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="对话共享"
        desc="仅共享给工作区内显式选择的成员；未共享对话对其他成员不可见。"
        width="w-[440px]"
      >
        {canManage && (
          <div className="conversation-share-form">
            <label className="conversation-share-field">
              <span>成员</span>
              <Select aria-label="选择共享成员" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                <option value="" disabled>选择成员</option>
                {shareableMembers.map((member) => (
                  <option key={member.user_id} value={member.user_id}>{member.username}</option>
                ))}
              </Select>
            </label>
            <label className="conversation-share-field">
              <span>权限</span>
              <Select aria-label="共享权限" value={permission} onChange={(event) => setPermission(event.target.value as 'readonly' | 'comment')}>
                <option value="readonly">{SHARE_PERMISSION_LABELS.readonly}</option>
                <option value="comment">{SHARE_PERMISSION_LABELS.comment}</option>
              </Select>
            </label>
            <label className="conversation-share-field">
              <span>到期时间（可选）</span>
              <Input type="date" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} aria-label="共享到期日期" />
            </label>
            <Button
              size="sm"
              disabled={!memberId || createMutation.isPending}
              loading={createMutation.isPending}
              onClick={() => void createMutation.mutate()}
            >
              添加共享
            </Button>
            <p className="conversation-share-note">评论功能后置；「可评论」权限位先保留，暂不开放评论写入。</p>
          </div>
        )}

        <div className="conversation-share-list">
          {shares.isLoading && <div className="conversation-share-empty"><LoaderCircle className="animate-spin" aria-hidden="true" /> 加载中…</div>}
          {!shares.isLoading && shareList.length === 0 && (
            <div className="conversation-share-empty">暂无共享记录</div>
          )}
          {shareList.map((share: ConversationShareDTO) => (
            <div key={share.id} className="conversation-share-row">
              <div className="conversation-share-row-main">
                <span className="conversation-share-username">{share.shared_with_username}</span>
                <Badge tone={share.permission === 'comment' ? 'blue' : 'gray'}>{SHARE_PERMISSION_LABELS[share.permission]}</Badge>
                {!share.active && <Badge tone="gray">已撤销</Badge>}
                {share.expires_at && <span className="conversation-share-expiry">到期 {new Date(share.expires_at).toLocaleDateString('zh-CN')}</span>}
              </div>
              {canManage && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="撤销共享"
                  disabled={revokeMutation.isPending}
                  onClick={() => void revokeMutation.mutate(share.id)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </Drawer>
    </div>
  )
}
