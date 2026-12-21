import { Field, Input } from '@/components/ui'
import { clampSize, type LayoutTheme, type LayoutThemeTokens } from '../../../shared/layout-template'

interface ThemePanelProps {
  theme: LayoutTheme
  onChange: (theme: LayoutTheme) => void
}

const COLOR_FIELDS: Array<{ key: keyof LayoutThemeTokens['colors']; label: string }> = [
  { key: 'primary', label: '主色' },
  { key: 'accent', label: '强调色' },
  { key: 'text', label: '正文色' },
  { key: 'muted', label: '弱化色' },
  { key: 'background', label: '背景色' },
  { key: 'border', label: '边框色' },
  { key: 'onAccent', label: '按钮文字色' },
]

const FONT_FIELDS: Array<{ key: keyof LayoutThemeTokens['fontSize']; label: string }> = [
  { key: 'heading', label: '标题字号' },
  { key: 'body', label: '正文字号' },
  { key: 'quote', label: '引用字号' },
  { key: 'cta', label: '按钮字号' },
]

const SPACING_FIELDS: Array<{ key: keyof LayoutThemeTokens['spacing']; label: string }> = [
  { key: 'section', label: '区块间距' },
  { key: 'block', label: '块内间距' },
  { key: 'padding', label: '内边距' },
]

/** 主题编辑：颜色 / 字号 / 间距 / 圆角 / 阴影 Token。 */
export function ThemePanel({ theme, onChange }: ThemePanelProps) {
  const tokens = theme.tokens

  const patchColors = (key: keyof LayoutThemeTokens['colors'], value: string) => {
    onChange({ ...theme, tokens: { ...tokens, colors: { ...tokens.colors, [key]: value } } })
  }
  const patchFont = (key: keyof LayoutThemeTokens['fontSize'], raw: string) => {
    onChange({ ...theme, tokens: { ...tokens, fontSize: { ...tokens.fontSize, [key]: clampSize(Number(raw), tokens.fontSize[key]) } } })
  }
  const patchSpacing = (key: keyof LayoutThemeTokens['spacing'], raw: string) => {
    onChange({ ...theme, tokens: { ...tokens, spacing: { ...tokens.spacing, [key]: clampSize(Number(raw), tokens.spacing[key], 0, 120) } } })
  }

  return (
    <div className="lt-props">
      <Field label="主题名称">
        <Input value={theme.name} onChange={(e) => onChange({ ...theme, name: e.target.value })} />
      </Field>

      <div className="lt-token-grid">
        {COLOR_FIELDS.map(({ key, label }) => (
          <Field key={key} label={label}>
            <Input type="color" value={tokens.colors[key]} onChange={(e) => patchColors(key, e.target.value)} aria-label={label} />
          </Field>
        ))}
      </div>

      <div className="lt-token-grid">
        {FONT_FIELDS.map(({ key, label }) => (
          <Field key={key} label={label}>
            <Input type="number" min={0} max={120} value={tokens.fontSize[key]} onChange={(e) => patchFont(key, e.target.value)} aria-label={label} />
          </Field>
        ))}
      </div>

      <div className="lt-token-grid">
        {SPACING_FIELDS.map(({ key, label }) => (
          <Field key={key} label={label}>
            <Input type="number" min={0} max={120} value={tokens.spacing[key]} onChange={(e) => patchSpacing(key, e.target.value)} aria-label={label} />
          </Field>
        ))}
      </div>

      <Field label="圆角（px）">
        <Input type="number" min={0} max={60} value={tokens.borderRadius} onChange={(e) =>
          onChange({ ...theme, tokens: { ...tokens, borderRadius: clampSize(Number(e.target.value), tokens.borderRadius, 0, 60) } })
        } aria-label="圆角" />
      </Field>

      <Field label="阴影">
        <Input value={tokens.shadow} onChange={(e) => onChange({ ...theme, tokens: { ...tokens, shadow: e.target.value } })} />
      </Field>
    </div>
  )
}
