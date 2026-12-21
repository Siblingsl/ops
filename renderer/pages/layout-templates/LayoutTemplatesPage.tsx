import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button, Empty, Field, Input, PageHeader, Select } from '@/components/ui'
import { del, errorMessage, get, post, put, rawRequest } from '@/lib/api'
import {
  LAYOUT_SCHEMA_VERSION,
  defaultThemeTokens,
  normalizeBlockProps,
  validateTemplate,
  type LayoutBlock,
  type LayoutBlockProps,
  type LayoutBlockType,
  type LayoutPlatform,
  type LayoutTemplateDTO,
  type LayoutTheme,
} from '../../../shared/layout-template'
import { BlockLibrary } from './BlockLibrary'
import { Canvas } from './Canvas'
import { PropertyPanel } from './PropertyPanel'
import { ThemePanel } from './ThemePanel'
import { Preview } from './Preview'
import '@/styles/layout-templates.css'

interface DraftTemplate {
  name: string
  platform: LayoutPlatform
  blocks: LayoutBlock[]
  theme: LayoutTheme
}

function emptyDraft(): DraftTemplate {
  return {
    name: '未命名模板',
    platform: 'wechat_mp',
    blocks: [],
    theme: { name: '默认主题', tokens: defaultThemeTokens() },
  }
}

function draftFromDTO(dto: LayoutTemplateDTO): DraftTemplate {
  return {
    name: dto.name,
    platform: dto.platform,
    blocks: dto.blocks,
    theme: dto.theme,
  }
}

/** B-12 / D-235：工作区级组件化排版模板编辑器。路由挂载与入口由 UINT-W4 接线。 */
export default function LayoutTemplatesPage() {
  const qc = useQueryClient()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftTemplate>(emptyDraft)
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null)
  const [history, setHistory] = useState<DraftTemplate[]>([])

  const templates = useQuery({
    queryKey: ['layout-templates'],
    queryFn: () => get<LayoutTemplateDTO[]>('/layout-templates'),
    staleTime: 30_000,
  })

  const selectedBlock = useMemo(
    () => draft.blocks.find((block) => block.id === selectedBlockId) ?? null,
    [draft.blocks, selectedBlockId],
  )

  const pushHistory = (next: DraftTemplate) => {
    setHistory((prev) => [...prev.slice(-19), draft])
    setDraft(next)
  }

  const addBlock = (type: LayoutBlockType) => {
    const block: LayoutBlock = {
      id: crypto.randomUUID(),
      type,
      props: normalizeBlockProps(type, {}),
    }
    pushHistory({ ...draft, blocks: [...draft.blocks, block] })
    setSelectedBlockId(block.id)
  }

  const moveBlock = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= draft.blocks.length) return
    const blocks = [...draft.blocks]
    ;[blocks[index], blocks[target]] = [blocks[target], blocks[index]]
    pushHistory({ ...draft, blocks })
  }

  const reorderBlock = (from: number, to: number) => {
    if (from === to) return
    const blocks = [...draft.blocks]
    const [moved] = blocks.splice(from, 1)
    blocks.splice(to, 0, moved)
    pushHistory({ ...draft, blocks })
  }

  const removeBlock = (id: string) => {
    pushHistory({ ...draft, blocks: draft.blocks.filter((block) => block.id !== id) })
    if (selectedBlockId === id) setSelectedBlockId(null)
  }

  const updateBlock = (id: string, props: LayoutBlockProps) => {
    pushHistory({
      ...draft,
      blocks: draft.blocks.map((block) => (block.id === id ? { ...block, props } : block)),
    })
  }

  const updateTheme = (theme: LayoutTheme) => pushHistory({ ...draft, theme })

  const selectTemplate = (dto: LayoutTemplateDTO) => {
    setSelectedId(dto.id)
    setDraft(draftFromDTO(dto))
    setSelectedBlockId(null)
    setHistory([])
  }

  const newTemplate = () => {
    setSelectedId(null)
    setDraft(emptyDraft())
    setSelectedBlockId(null)
    setHistory([])
  }

  const validateDraft = (): boolean => {
    const result = validateTemplate({ blocks: draft.blocks, theme: draft.theme })
    if (!result.ok) {
      toast.error(result.errors.join('；'))
      return false
    }
    return true
  }

  const save = async () => {
    if (!validateDraft()) return
    const body = {
      name: draft.name,
      platform: draft.platform,
      blocks: draft.blocks,
      theme: draft.theme,
      schema_version: LAYOUT_SCHEMA_VERSION,
    }
    try {
      const saved = selectedId
        ? await put<LayoutTemplateDTO>(`/layout-templates/${selectedId}`, body)
        : await post<LayoutTemplateDTO>('/layout-templates', body)
      setSelectedId(saved.id)
      setDraft(draftFromDTO(saved))
      setHistory([])
      void qc.invalidateQueries({ queryKey: ['layout-templates'] })
      toast.success('模板已保存')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const rename = async () => {
    if (!selectedId) return
    try {
      await put(`/layout-templates/${selectedId}/rename`, { name: draft.name })
      void qc.invalidateQueries({ queryKey: ['layout-templates'] })
      toast.success('已重命名')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const copy = async () => {
    if (!selectedId) return
    try {
      const copied = await post<LayoutTemplateDTO>(`/layout-templates/${selectedId}/copy`, {})
      void qc.invalidateQueries({ queryKey: ['layout-templates'] })
      selectTemplate(copied)
      toast.success(`已复制为「${copied.name}」`)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const remove = async () => {
    if (!selectedId) return
    try {
      await del(`/layout-templates/${selectedId}`)
      newTemplate()
      void qc.invalidateQueries({ queryKey: ['layout-templates'] })
      toast.success('模板已删除')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const exportTemplate = async () => {
    if (!selectedId) return
    try {
      const res = await rawRequest('GET', `/layout-templates/${selectedId}/export`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${draft.name || 'layout-template'}.json`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const importTemplate = async (file: File) => {
    try {
      const text = await file.text()
      const payload = JSON.parse(text) as { schema_version?: number; name?: string; platform: LayoutPlatform; blocks: LayoutBlock[]; theme: LayoutTheme }
      if (payload.schema_version !== LAYOUT_SCHEMA_VERSION) {
        toast.error('模板 schema 版本与当前版本不符，无法导入')
        return
      }
      const imported = await post<LayoutTemplateDTO>('/layout-templates/import', payload)
      void qc.invalidateQueries({ queryKey: ['layout-templates'] })
      selectTemplate(imported)
      toast.success('模板已导入')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const undo = () => {
    setHistory((prev) => {
      if (prev.length === 0) return prev
      const last = prev[prev.length - 1]
      setDraft(last)
      return prev.slice(0, -1)
    })
  }

  return (
    <div className="animate-fade-in" data-testid="lt-page">
      <PageHeader
        eyebrow="内容生产 / 排版模板"
        title="组件化排版模板"
        desc="区块 + 主题 Token 组合工作区模板，支持排序、属性编辑、实时预览与公众号内联 HTML 导出。"
      />

      <div className="lt-editor">
        <div className="lt-toolbar">
          <Button size="sm" variant="outline" onClick={newTemplate}>新建模板</Button>
          <Button size="sm" onClick={save}>保存</Button>
          <Button size="sm" variant="outline" onClick={undo} disabled={history.length === 0}>撤销</Button>
          <Button size="sm" variant="outline" onClick={copy} disabled={!selectedId}>复制</Button>
          <Button size="sm" variant="outline" onClick={exportTemplate} disabled={!selectedId}>导出 JSON</Button>
          <label className="lt-library-item" data-testid="lt-import-label">
            <span>导入 JSON</span>
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void importTemplate(file)
                e.target.value = ''
              }}
            />
          </label>
          <Button size="sm" variant="outline" onClick={rename} disabled={!selectedId}>重命名</Button>
          <Button size="sm" variant="outline" onClick={remove} disabled={!selectedId}>删除</Button>
        </div>

        <div className="lt-grid">
          <section className="lt-panel" aria-label="模板列表">
            <h3 className="lt-panel-title">模板库</h3>
            {(templates.data ?? []).length === 0 ? (
              <Empty title="暂无模板" desc="新建一个工作区模板，或导入已有 JSON。" />
            ) : (
              <div className="lt-template-list">
                {(templates.data ?? []).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="lt-template-item"
                    data-active={item.id === selectedId}
                    data-testid="lt-template-item"
                    onClick={() => selectTemplate(item)}
                  >
                    <span className="lt-template-name">{item.name}</span>
                    <span className="lt-block-label">{item.platform === 'wechat_mp' ? '公众号' : '小红书'}</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="lt-panel" aria-label="画布与预览">
            <Field label="模板名称">
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="目标平台">
              <Select
                value={draft.platform}
                onChange={(e) => setDraft({ ...draft, platform: e.target.value as LayoutPlatform })}
                aria-label="目标平台"
              >
                <option value="wechat_mp">公众号</option>
                <option value="xiaohongshu">小红书</option>
              </Select>
            </Field>
            <BlockLibrary onAdd={addBlock} />
            <Canvas
              blocks={draft.blocks}
              selectedBlockId={selectedBlockId}
              onSelect={setSelectedBlockId}
              onMove={moveBlock}
              onReorder={reorderBlock}
              onRemove={removeBlock}
            />
            <Preview blocks={draft.blocks} theme={draft.theme} />
          </section>

          <section className="lt-panel" aria-label="属性与主题">
            <h3 className="lt-panel-title">区块属性</h3>
            <PropertyPanel block={selectedBlock} onChange={updateBlock} />
            <h3 className="lt-panel-title">主题 Token</h3>
            <ThemePanel theme={draft.theme} onChange={updateTheme} />
          </section>
        </div>
      </div>
    </div>
  )
}
