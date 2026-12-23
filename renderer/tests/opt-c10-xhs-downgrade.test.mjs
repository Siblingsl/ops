// C-10（O6 批准 B 降级）：小红书自动填草稿未通过真实账号复验前，UI 不展示自动草稿执行入口；
// 保留一键复制/打开图片文件夹/明确降级原因/独立开关与既有 RulePack 能力。只锁源码契约，
// 不重跑界面；真实账号复验仍外部阻塞，本用例不宣称自动回填通过。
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

  // 降级提示行：明确人工接管范围、RulePack/执行器保留、复验后再开放。
  assert.match(source, /data-testid="publish-capability-xhs-downgrade"/)
  assert.match(source, /尚未通过真实账号复验/)
  assert.match(source, /RulePack 与执行器保留/)

  // 汇总通道文案排除未复验的 xhs 桌面通道，避免头部仍把“桌面自动填写”列为可用入口。
  assert.match(source, /const summaryChannels = channels\.filter\(\(item\) => !xhsDesktopUnverified\(platform\.id, item\.channel, item\.calibrated\)\)/)
  assert.match(source, /summaryChannels\.map\(\(item\) => channelLabels\[item\.channel\]/)

  // 人工通道渲染分支不被降级改动波及。
  assert.match(source, /channelLabels\[item\.channel\] \|\| item\.channel/)
})

test('看板：xhs 失败/掉线行不提供重跑自动回填的重试，改为手动/跳过保留', async () => {
  const source = await readSource('components/publish-task-board.tsx')

  // 既有提交闸门：xhs 不提供桌面直接提交按钮（逐张确认，不绕红线）。
  assert.match(source, /row\.state === 'filled' && row\.mode === 'desktop' && row\.platform !== 'xhs'/)

  // 重试按钮仅对非 xhs 渲染；改为手动/跳过对 xhs 保留。
  const retryGuard = /\{row\.platform !== 'xhs' && \(\s*<Button[\s\S]{0,200}>重试<\/Button>/
  assert.match(source, retryGuard, 'xhs 重试入口必须按平台隐藏')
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

  assert.match(source, /尚未通过真实账号复验/)
  assert.match(source, /RulePack 与执行器保留/)
  // 不代发红线文案保留。
  assert.match(source, /不会代发/)
})
