import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

// UB-04-3：手工/AI 计划预览 → 创建构建 options.cards 映射；报告引用原样回传。
async function loadOptionsBuilder() {
  const npm = sharedNpmAliases(import.meta.url)
  const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false }, appType: 'custom', resolve: { alias: [{ find: /^@\//, replacement: '/' }, { find: 'sonner', replacement: npm.sonner }, { find: 'marked', replacement: npm.marked }] } })
  try {
    const module = await server.ssrLoadModule('/pages/work/cx-visual-cards-render.ts')
    return module.cxBuildCardsOptions
  } finally {
    await server.close()
  }
}

test('预览映射保留模板/比例/DNA/模板版本并采用 cards 为 options.cards', async () => {
  const cxBuildCardsOptions = await loadOptionsBuilder()
  const cards = [
    { card_id: 'cover-1', type: 'cover', section_ids: ['sec-1'], headline: '封面', body: '封面正文', asset_ids: [], source_refs: ['section:sec-1'] },
    { card_id: 'point-1', type: 'point', section_ids: ['sec-1'], headline: '要点', body: '要点正文', asset_ids: [], source_refs: ['section:sec-1'] },
    { card_id: 'end-1', type: 'end', section_ids: ['sec-1'], headline: '结尾', body: '结尾正文', asset_ids: [], source_refs: ['section:sec-1'] },
  ]
  const preview = {
    basis_revision: 3, params_hash: 'p'.repeat(64), source_hash: 's'.repeat(64),
    template: 'swiss', ratio: '9:16', dna_version: 2, template_version: 'ops.xhs-cards/v1', cards,
    visual_plan: { diagnosis_id: 'diag-1', input_hash: 'h'.repeat(64), result_revision: 5 },
    warnings: ['要点卡文案取自来源段落'],
  }
  const options = cxBuildCardsOptions(preview)
  assert.equal(options.template, 'swiss')
  assert.equal(options.ratio, '9:16')
  assert.equal(options.dna_version, 2)
  assert.equal(options.template_version, 'ops.xhs-cards/v1')
  assert.deepEqual(options.cards, cards)
  assert.deepEqual(options.visual_plan, preview.visual_plan)
})

test('无报告引用时 options 不带 visual_plan 字段', async () => {
  const cxBuildCardsOptions = await loadOptionsBuilder()
  const preview = {
    basis_revision: 1, params_hash: 'p'.repeat(64), source_hash: 's'.repeat(64),
    template: 'editorial', ratio: '3:4', dna_version: null, template_version: 'ops.xhs-cards/v1',
    cards: [], visual_plan: null, warnings: [],
  }
  const options = cxBuildCardsOptions(preview)
  assert.equal('visual_plan' in options, false)
  assert.equal(options.dna_version, null)
})
