// C-10（D-250.6 / D-258）：小红书自动填草稿未校准前，UI 不展示自动草稿执行入口；
// 保留一键复制/打开图片文件夹/明确降级原因/独立开关与既有 RulePack 能力；真实成功回读且
// 适配器版本一致的 calibrated=true 时自动恢复普通可用/已校准分支与自动草稿入口。
// 只锁源码契约，不重跑界面；不放开单次单项确认与不自动发布红线。
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8')
}

test('发布区：未复验的 xhs 桌面自动填写通道被降级隐藏，人工通道保留', async () => {
  const source = await readSource('components/publish-manifest.tsx')

  // 复用既有 calibrated 信号判定“未复验”，不新增伪造的“已验证”字段。
  assert.match(source, /function xhsDesktopUnverified\(platform: string, channel: string, calibrated: boolean\)/)
  assert.match(source, /platform === 'xhs' && channel === 'desktop' && !calibrated/)

  // 降级提示行：明确未校准范围、自动校准恢复 A 口径、人工接管范围与 RulePack/执行器保留。
  assert.match(source, /data-testid="publish-capability-xhs-downgrade"/)
  assert.match(source, /未校准 · 入口已隐藏/)
  assert.match(source, /尚未完成真实草稿保存回读校准/)
  assert.match(source, /真实草稿保存成功并回读通过后将自动校准并恢复自动回填/)
  assert.match(source, /RulePack 与执行器保留/)
  assert.doesNotMatch(source, /复验通过后再开放自动回填/)

  // 汇总通道文案排除未复验的 xhs 桌面通道，避免头部仍把“桌面自动填写”列为可用入口。
  assert.match(source, /const summaryChannels = channels\.filter\(\(item\) => !xhsDesktopUnverified\(platform\.id, item\.channel, item\.calibrated\)\)/)
  assert.match(source, /summaryChannels\.map\(\(item\) => channelLabels\[item\.channel\]/)

  // 人工通道渲染分支不被降级改动波及。
  assert.match(source, /channelLabels\[item\.channel\] \|\| item\.channel/)

  // D-258：calibrated=true 时不再命中降级分支，回到普通分支显示“可用 · 已校准”。
  assert.match(source, /if \(xhsDesktopUnverified\(platform, item\.channel, item\.calibrated\)\) \{[\s\S]{0,1200}data-testid="publish-capability-xhs-downgrade"/)
  assert.match(source, /data-testid={`publish-capability-available-\$\{platform\}-\$\{item\.channel\}`}/)
  assert.match(source, /可用\{item\.calibrated \? ' · 已校准' : ''\}/)
})

test('看板：xhs 失败/掉线行不提供重跑自动回填的重试，改为手动/跳过保留', async () => {
  const source = await readSource('components/publish-task-board.tsx')

  // 既有提交闸门（TP-F04）：立即提交按钮改由注册表 direct_submit_policy 统一判定，forbidden 平台（含 xhs）不渲染。
  assert.match(source, /function directSubmitForbidden\(platform: string\): boolean \{\s*return platformDescriptor\(platform\)\?\.direct_submit_policy === 'forbidden'/)
  assert.match(source, /row\.state === 'filled' && row\.mode === 'desktop' && !directSubmitForbidden\(row\.platform\)/)

  // 重试按钮仅对非 forbidden 平台渲染；改为手动/跳过对 forbidden 平台保留。
  const retryGuard = /\{!directSubmitForbidden\(row\.platform\) && \(\s*<Button[\s\S]{0,240}>重试<\/Button>/
  assert.match(source, retryGuard, 'forbidden 平台重试入口必须按平台隐藏')
  assert.match(source, /<Button size="sm" variant="ghost"[\s\S]{0,220}>改为手动<\/Button>/)
  assert.match(source, /<Button size="sm" variant="ghost"[\s\S]{0,220}>跳过<\/Button>/)

  // 不得出现批量执行/全部确认类入口。
  assert.doesNotMatch(source, /<Button[^>]*>\s*(批量发布|全部执行|全部确认|一键发布|批量执行|全部入库)/)
})

test('人工接管包：复制标题/正文/话题与打开图片文件夹能力保留，并明示降级原因', async () => {
  const source = await readSource('components/xhs-manual-fallback.tsx')

  for (const testid of [
    'xhs-fallback-copy-title',
    'xhs-fallback-copy-body',
    'xhs-fallback-open-images',
    'xhs-manual-fallback-reason',
    'xhs-manual-fallback-downgrade',
  ]) {
    assert.ok(source.includes(testid), `人工接管包缺少控件：${testid}`)
  }

  assert.match(source, /尚未完成真实草稿保存回读/)
  assert.match(source, /真实草稿保存成功并回读通过后将自动校准并恢复自动回填/)
  assert.match(source, /RulePack 与执行器保留/)
  // 不代发红线文案保留。
  assert.match(source, /不会代发/)
})
