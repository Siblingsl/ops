import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../pages/Calendar.tsx', import.meta.url), 'utf8')

function hsl(hex) {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2 / 255
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  if (h < 0) h += 360
  return { h, l }
}

const paletteLine = source.match(/const ACCOUNT_COLORS = \[([^\]]+)\]/)
assert.ok(paletteLine, '未找到 ACCOUNT_COLORS')
const palette = [...paletteLine[1].matchAll(/#[0-9a-fA-F]{6}/g)].map((m) => m[0])

test('P05 账号调色板不含紫色且第 5 色保持原明度', () => {
  assert.equal(palette.length, 8)
  for (const color of palette) {
    const { h } = hsl(color)
    assert.ok(h < 260 || h > 300, `色相落在 260–300（紫）：${color} h=${h.toFixed(1)}`)
  }
  const fifth = hsl(palette[4])
  // 原 #7a5af5 的 HSL 明度约 65.7%，替换色必须保持同明度（容差 4 个百分点）。
  assert.ok(Math.abs(fifth.l - 0.657) <= 0.04, `第 5 色明度偏离：${fifth.l}`)
})
