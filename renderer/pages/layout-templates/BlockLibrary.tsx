import { LAYOUT_BLOCK_TYPES, LAYOUT_BLOCK_TYPE_LABELS, type LayoutBlockType } from '../../../shared/layout-template'

interface BlockLibraryProps {
  onAdd: (type: LayoutBlockType) => void
}

/** 区块库：列出可插入的区块类型；点击追加到画布末尾。 */
export function BlockLibrary({ onAdd }: BlockLibraryProps) {
  return (
    <div className="lt-block-library" role="group" aria-label="区块库">
      {LAYOUT_BLOCK_TYPES.map((type) => (
        <button
          key={type}
          type="button"
          className="lt-library-item"
          data-testid={`lt-add-${type}`}
          onClick={() => onAdd(type)}
        >
          <span>{LAYOUT_BLOCK_TYPE_LABELS[type]}</span>
        </button>
      ))}
    </div>
  )
}
