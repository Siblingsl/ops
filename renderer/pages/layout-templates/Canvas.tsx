import type { DragEvent } from 'react'
import { X } from 'lucide-react'
import { LAYOUT_BLOCK_TYPE_LABELS, type LayoutBlock } from '../../../shared/layout-template'

interface CanvasProps {
  blocks: LayoutBlock[]
  selectedBlockId: string | null
  onSelect: (id: string) => void
  onMove: (index: number, direction: -1 | 1) => void
  onReorder: (from: number, to: number) => void
  onRemove: (id: string) => void
}

function blockSummary(block: LayoutBlock): string {
  const p = block.props
  switch (block.type) {
    case 'heading':
      return p.text || '标题'
    case 'paragraph':
      return p.text || '正文'
    case 'quote':
      return p.text || '引用'
    case 'image':
      return p.image_alt || p.caption || '图片'
    case 'card':
      return p.title || '卡片'
    case 'divider':
      return '分割线'
    case 'cta':
      return p.button_label || '行动按钮'
    case 'qrcode':
      return p.qrcode_alt || '二维码'
    default:
      return '区块'
  }
}

/** 画布：区块列表，支持上移/下移、拖拽排序与选中；键盘可达（按钮带 aria-label）。 */
export function Canvas({ blocks, selectedBlockId, onSelect, onMove, onReorder, onRemove }: CanvasProps) {
  const handleDrop = (event: DragEvent<HTMLDivElement>, to: number) => {
    event.preventDefault()
    const raw = event.dataTransfer.getData('text/plain')
    const from = Number.parseInt(raw, 10)
    if (Number.isFinite(from) && from !== to) {
      onReorder(from, to)
    }
  }

  if (blocks.length === 0) {
    return <div className="lt-canvas-empty" data-testid="lt-canvas-empty">画布为空：从左侧区块库添加一个区块开始排版。</div>
  }

  return (
    <div className="lt-canvas" role="list" aria-label="排版区块">
      {blocks.map((block, index) => (
        <div
          key={block.id}
          className="lt-block"
          role="listitem"
          data-selected={selectedBlockId === block.id}
          draggable
          onDragStart={(e) => e.dataTransfer.setData('text/plain', String(index))}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => handleDrop(e, index)}
          onClick={() => onSelect(block.id)}
          data-testid={`lt-block-${block.id}`}
        >
          <div className="lt-block-body">
            <span className="lt-block-label">{LAYOUT_BLOCK_TYPE_LABELS[block.type]}</span>
            <span className="lt-block-text">{blockSummary(block)}</span>
          </div>
          <div className="lt-block-actions">
            <button
              type="button"
              className="lt-icon-btn"
              aria-label={`上移区块 ${index + 1}`}
              disabled={index === 0}
              onClick={(e) => {
                e.stopPropagation()
                onMove(index, -1)
              }}
            >
              ↑
            </button>
            <button
              type="button"
              className="lt-icon-btn"
              aria-label={`下移区块 ${index + 1}`}
              disabled={index === blocks.length - 1}
              onClick={(e) => {
                e.stopPropagation()
                onMove(index, 1)
              }}
            >
              ↓
            </button>
            <button
              type="button"
              className="lt-icon-btn"
              aria-label={`删除区块 ${index + 1}`}
              onClick={(e) => {
                e.stopPropagation()
                onRemove(block.id)
              }}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
