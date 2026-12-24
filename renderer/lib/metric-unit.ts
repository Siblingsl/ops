// B-16：复盘指标量级单位与归一化纯逻辑（手工补录与截图校对共用）。
// 口径：个/万/千归一为整数计数值并落库为 count；% 与未选单位拒绝写入计数字段。
export type MagnitudeUnit = 'count' | 'wan' | 'qian' | 'percent' | 'unknown'

export const MAGNITUDE_OPTIONS: { value: MagnitudeUnit; label: string }[] = [
  { value: 'count', label: '个' },
  { value: 'wan', label: '万' },
  { value: 'qian', label: '千' },
  { value: 'percent', label: '%' },
  { value: 'unknown', label: '未知' },
]

export const MAGNITUDE_MULTIPLIER: Record<'count' | 'wan' | 'qian', number> = { count: 1, wan: 10000, qian: 1000 }

// 从原始单元格文本识别量级 token（"1.2万" → wan、"3千" → qian、"4.5%" → percent、"10万+" → wan）。
export function parseMagnitudeToken(raw: string): MagnitudeUnit {
  const t = String(raw ?? '').trim().replace(/[，,\s]/g, '').replace(/\+$/, '')
  if (!t) return 'unknown'
  if (t.endsWith('%')) return 'percent'
  if (t.endsWith('万') || /[wW]$/.test(t)) return 'wan'
  if (t.endsWith('千')) return 'qian'
  return 'count'
}

// 按声明量级把单元格归一化为整数计数值；比率类/未选单位/非法数字返回 error。
export function normalizeCountValue(raw: string, unit: MagnitudeUnit): { value: number | null; ratio: boolean; error?: string } {
  const original = String(raw ?? '').trim().replace(/[，,\s]/g, '')
  if (!original) return { value: null, ratio: false }
  const t = original.replace(/\+$/, '')
  if (!t) return { value: null, ratio: false, error: '不是有效非负数字' }
  if (unit === 'percent' || t.includes('%')) return { value: null, ratio: true, error: '比率单位（%）不适用于计数字段，请核对后再保存' }
  if (unit === 'unknown') return { value: null, ratio: false, error: '请为有数值的字段选择单位' }
  const numeric = t.replace(/[万千wW]/g, '')
  if (!numeric || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(numeric)) return { value: null, ratio: false, error: '不是有效非负数字' }
  const num = Number(numeric)
  if (!Number.isFinite(num) || num < 0) return { value: null, ratio: false, error: '不是有效非负数字' }
  const mult = MAGNITUDE_MULTIPLIER[unit as 'count' | 'wan' | 'qian'] ?? 1
  const value = Math.round(num * mult)
  if (!Number.isSafeInteger(value)) return { value: null, ratio: false, error: '超出安全整数范围' }
  return { value, ratio: false }
}

// 量级 token 对应的预览文案（仅展示，不改写入库值）。
export function previewCountValue(value: number | null, unit: MagnitudeUnit): string {
  if (value == null) return ''
  if (unit === 'wan' && value % 10000 === 0) return `${value / 10000}万`
  if (unit === 'qian' && value % 1000 === 0) return `${value / 1000}千`
  return String(value)
}

// 计数量级归一化后落库的 DB 口径单位（count 为 schema 允许值；users/times 由人工口径选择给出）。
export function magnitudeToDBUnit(unit: MagnitudeUnit): string | null {
  if (unit === 'count' || unit === 'wan' || unit === 'qian') return 'count'
  return null
}