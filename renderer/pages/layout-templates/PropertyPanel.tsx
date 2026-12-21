import { Field, Input, Select, Textarea } from '@/components/ui'
import type { LayoutBlock, LayoutBlockProps } from '../../../shared/layout-template'

interface PropertyPanelProps {
  block: LayoutBlock | null
  onChange: (id: string, props: LayoutBlockProps) => void
}

/** 属性面板：编辑当前选中区块的属性；未选中时给出空态提示。 */
export function PropertyPanel({ block, onChange }: PropertyPanelProps) {
  if (!block) {
    return <div className="lt-canvas-empty">选中画布中的区块以编辑属性。</div>
  }

  const set = (key: keyof LayoutBlockProps, value: string) => {
    onChange(block.id, { ...block.props, [key]: value })
  }

  return (
    <div className="lt-props">
      {block.type === 'heading' && (
        <>
          <Field label="标题文本">
            <Textarea value={block.props.text ?? ''} onChange={(e) => set('text', e.target.value)} rows={2} />
          </Field>
          <Field label="标题级别">
            <Select
              value={String(block.props.level ?? 2)}
              onChange={(e) => set('level', e.target.value)}
              aria-label="标题级别"
            >
              {[1, 2, 3, 4, 5, 6].map((level) => (
                <option key={level} value={level}>H{level}</option>
              ))}
            </Select>
          </Field>
        </>
      )}

      {block.type === 'paragraph' && (
        <Field label="正文文本">
          <Textarea value={block.props.text ?? ''} onChange={(e) => set('text', e.target.value)} rows={4} />
        </Field>
      )}

      {block.type === 'quote' && (
        <>
          <Field label="引用内容">
            <Textarea value={block.props.text ?? ''} onChange={(e) => set('text', e.target.value)} rows={3} />
          </Field>
          <Field label="出处">
            <Input value={block.props.caption ?? ''} onChange={(e) => set('caption', e.target.value)} placeholder="作者 / 来源" />
          </Field>
        </>
      )}

      {block.type === 'image' && (
        <>
          <Field label="图片链接（https/http）">
            <Input value={block.props.image_url ?? ''} onChange={(e) => set('image_url', e.target.value)} placeholder="https://" />
          </Field>
          <Field label="替代文本">
            <Input value={block.props.image_alt ?? ''} onChange={(e) => set('image_alt', e.target.value)} />
          </Field>
          <Field label="图注">
            <Input value={block.props.caption ?? ''} onChange={(e) => set('caption', e.target.value)} />
          </Field>
        </>
      )}

      {block.type === 'card' && (
        <>
          <Field label="卡片标题">
            <Input value={block.props.title ?? ''} onChange={(e) => set('title', e.target.value)} />
          </Field>
          <Field label="卡片正文">
            <Textarea value={block.props.body ?? ''} onChange={(e) => set('body', e.target.value)} rows={3} />
          </Field>
        </>
      )}

      {block.type === 'cta' && (
        <>
          <Field label="按钮文案">
            <Input value={block.props.button_label ?? ''} onChange={(e) => set('button_label', e.target.value)} />
          </Field>
          <Field label="按钮链接（https/http）">
            <Input value={block.props.button_url ?? ''} onChange={(e) => set('button_url', e.target.value)} placeholder="https://" />
          </Field>
        </>
      )}

      {block.type === 'qrcode' && (
        <>
          <Field label="二维码链接（https/http）">
            <Input value={block.props.qrcode_url ?? ''} onChange={(e) => set('qrcode_url', e.target.value)} placeholder="https://" />
          </Field>
          <Field label="替代文本">
            <Input value={block.props.qrcode_alt ?? ''} onChange={(e) => set('qrcode_alt', e.target.value)} />
          </Field>
        </>
      )}

      {block.type === 'divider' && <div className="lt-canvas-empty">分割线区块无属性可编辑。</div>}
    </div>
  )
}
