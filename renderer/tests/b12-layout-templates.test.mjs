import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  LAYOUT_SCHEMA_VERSION,
  LAYOUT_BLOCK_TYPES,
  LAYOUT_BLOCK_TYPE_LABELS,
  defaultThemeTokens,
  normalizeBlock,
  normalizeBlocks,
  isAllowedImageURL,
  validateBlocks,
  validateThemeTokens,
  validateTemplate,
  clampSize,
} from '../../shared/layout-template.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8').then((text) => text.replace(/\r\n/g, '\n'))
}

// B-12 / D-235：模板 schema 与纯函数校验。

test('schema 版本与区块枚举固定', () => {
  assert.equal(LAYOUT_SCHEMA_VERSION, 1)
  assert.deepEqual([...LAYOUT_BLOCK_TYPES], [
    'heading', 'paragraph', 'quote', 'image', 'card', 'divider', 'cta', 'qrcode',
  ])
  for (const type of LAYOUT_BLOCK_TYPES) {
    assert.ok(LAYOUT_BLOCK_TYPE_LABELS[type], `缺少区块标签 ${type}`)
  }
})

test('默认主题 Token 完整且数值收敛', () => {
  const tokens = defaultThemeTokens()
  for (const key of ['primary', 'accent', 'text', 'muted', 'background', 'border', 'onAccent']) {
    assert.match(tokens.colors[key], /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/)
  }
  assert.ok(tokens.fontSize.heading > 0 && tokens.fontSize.body > 0)
  assert.ok(tokens.spacing.section >= 0 && tokens.spacing.block >= 0 && tokens.spacing.padding >= 0)
  assert.ok(tokens.borderRadius >= 0)
  assert.ok(tokens.shadow.length > 0)
  assert.equal(clampSize(-5, 12, 0, 120), 0)
  assert.equal(clampSize(999, 12, 0, 120), 120)
  assert.equal(clampSize(18, 12, 0, 120), 18)
})

test('normalizeBlocks 过滤非法区块，保留合法区块顺序', () => {
  const raw = [
    { id: 'a', type: 'heading', props: { text: '标题' } },
    { id: 'bad', type: 'video', props: {} },
    { type: 'paragraph', props: { text: '缺 id' } },
    { id: 'b', type: 'paragraph', props: { text: '正文' } },
  ]
  const blocks = normalizeBlocks(raw)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].id, 'a')
  assert.equal(blocks[1].id, 'b')
  assert.equal(normalizeBlock(null), null)
})

test('isAllowedImageURL 仅放行 https/http 与占位符，拒绝脚本/数据/协议链接', () => {
  assert.equal(isAllowedImageURL('https://example.com/a.png'), true)
  assert.equal(isAllowedImageURL('http://example.com/a.png'), true)
  assert.equal(isAllowedImageURL(''), true)
  assert.equal(isAllowedImageURL('   '), true)
  assert.equal(isAllowedImageURL('javascript:alert(1)'), false)
  assert.equal(isAllowedImageURL('data:text/html,<script>alert(1)</script>'), false)
  assert.equal(isAllowedImageURL('ftp://x/y'), false)
  assert.equal(isAllowedImageURL('//example.com/x.png'), false)
})

test('validateBlocks 重复 id / 非法类型 / 非法链接必须报错', () => {
  const blocks = [
    { id: 'dup', type: 'heading', props: { text: 'a' } },
    { id: 'dup', type: 'paragraph', props: { text: 'b' } },
    { id: 'bad', type: 'video', props: {} },
    { id: 'img', type: 'image', props: { image_url: 'ftp://x/y' } },
  ]
  const errors = validateBlocks(blocks)
  assert.ok(errors.length > 0)
  const joined = errors.join('\n')
  assert.match(joined, /id 重复/)
  assert.match(joined, /类型非法/)
  assert.match(joined, /链接必须为 https\/http/)

  const valid = [
    { id: 'a', type: 'heading', props: { text: '标题' } },
    { id: 'b', type: 'divider', props: {} },
  ]
  assert.deepEqual(validateBlocks(valid), [])
})

test('validateThemeTokens 非法颜色 / 空阴影必须报错，合法主题通过', () => {
  const bad = defaultThemeTokens()
  bad.colors.primary = 'red'
  bad.shadow = '   '
  assert.ok(validateThemeTokens(bad).length > 0)

  const good = defaultThemeTokens()
  assert.deepEqual(validateThemeTokens(good), [])
})

test('validateTemplate 聚合区块与主题错误', () => {
  const ok = validateTemplate({
    blocks: [{ id: 'a', type: 'quote', props: { text: '引用' } }],
    theme: { name: '默认', tokens: defaultThemeTokens() },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.errors, [])

  const bad = validateTemplate({
    blocks: [{ id: 'a', type: 'video', props: {} }],
    theme: { name: '默认', tokens: defaultThemeTokens() },
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.length > 0)
})

// 前端守卫：排序可达、拖拽、属性/主题面板、预览、保存/撤销齐备；无批量/全部执行入口。

test('画布：上移/下移/删除按钮带 aria-label，支持拖拽排序', async () => {
  const canvas = await readSource('pages/layout-templates/Canvas.tsx')
  assert.match(canvas, /aria-label=\{`上移区块/)
  assert.match(canvas, /aria-label=\{`下移区块/)
  assert.match(canvas, /aria-label=\{`删除区块/)
  assert.match(canvas, /draggable/)
  assert.match(canvas, /onDrop/)
  assert.match(canvas, /onDragStart/)
})

test('编辑器页面：属性面板、主题面板、实时预览、保存与撤销齐备，无批量入口', async () => {
  const page = await readSource('pages/layout-templates/LayoutTemplatesPage.tsx')
  assert.ok(page.includes('<PropertyPanel'))
  assert.ok(page.includes('<ThemePanel'))
  assert.ok(page.includes('<Preview'))
  assert.ok(page.includes('保存'))
  assert.ok(page.includes('撤销'))
  assert.ok(!/全部起草|全部确认|全部入库|一键入库|批量执行|批量保存/.test(page))
})

test('共享契约未侵入 types/api：页面直接引用 shared/layout-template', async () => {
  const page = await readSource('pages/layout-templates/LayoutTemplatesPage.tsx')
  assert.match(page, /from '\.\.\/\.\.\/\.\.\/shared\/layout-template'/)
})
