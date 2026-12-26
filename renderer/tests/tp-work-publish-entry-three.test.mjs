// TP-F05：publish-manifest.tsx 与 platform-works.tsx 发布面板/入口收口。
// 锁定：5 平台入口；B站 tid/tid_label 合并 PATCH（顶层 platform_fields、不含 title、不覆盖既有字段）；
// 新平台禁用绑定/转草稿/单作品指标刷新并给出说明；红线：无任何立即提交/立即发布按钮。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const rendererRoot = join(here, '..')
const repoRoot = join(rendererRoot, '..')
const read = (path) => readFileSync(join(repoRoot, path), 'utf8')
const manifestSource = read('renderer/components/publish-manifest.tsx')
const worksSource = read('renderer/pages/platform-works.tsx')
const registrySource = read('shared/platform-registry.ts')

function loadRegistry() {
  const start = registrySource.indexOf('PLATFORM_REGISTRY')
  const open = registrySource.indexOf('= [', start) + 2
  const close = registrySource.indexOf('\n]\n', open)
  assert.ok(start >= 0 && open >= 0 && close > open, '无法定位 PLATFORM_REGISTRY 数组')
  return JSON.parse(registrySource.slice(open, close + 2))
}

// 从 publish-manifest.tsx 提取纯函数/常量，直接验证真实实现（不拉起整页依赖）。
function loadBilibiliHelpers() {
  const fnStart = manifestSource.indexOf('export function buildBilibiliTidPatch(')
  assert.ok(fnStart >= 0, '缺少 buildBilibiliTidPatch')
  const fnEnd = manifestSource.indexOf('\n}', fnStart) + 2
  const fnSource = manifestSource.slice(fnStart, fnEnd)
    .replace('export function', 'function')
    .replace(/:\s*Record<string,\s*unknown>\s*\|\s*undefined/, '')
    .replace(/:\s*string/g, '')
    .replace(/\):\s*\{[^}]*\}\s*\{/, ') {')
    .replace(/:\s*Record<string,\s*unknown>\s*=/g, ' =')
  const buildBilibiliTidPatch = new Function(`${fnSource}; return buildBilibiliTidPatch`)()

  const arrStart = manifestSource.indexOf('export const BILIBILI_PARTITIONS')
  assert.ok(arrStart >= 0, '缺少 BILIBILI_PARTITIONS')
  const arrOpen = manifestSource.indexOf('= [', arrStart) + 2
  const arrClose = manifestSource.indexOf('\n]', arrOpen) + 2
  const BILIBILI_PARTITIONS = new Function(`return ${manifestSource.slice(arrOpen, arrClose)}`)()
  return { buildBilibiliTidPatch, BILIBILI_PARTITIONS }
}

const registry = loadRegistry()
const availableKeys = registry.filter((item) => item.status === 'available').map((item) => item.key)

test('TP-F05：发布面板 platforms 含 5 个 available 平台且顺序来自注册表', () => {
  assert.deepEqual(availableKeys, ['wechat_mp', 'xhs', 'toutiao', 'wechat_channels', 'bilibili'])
  // 面板从共享注册表 available 派生，不再写死三平台。
  assert.match(manifestSource, /const platforms = availablePlatforms\(\)\.map\(\(item\) => \(\{/)
  for (const key of ['wechat_mp', 'xhs', 'toutiao', 'wechat_channels', 'bilibili']) {
    assert.match(manifestSource, new RegExp(`${key}:\\s*\\{\\s*name:`), `platformMeta 缺少 ${key}`)
  }
  // 类型补齐 platform_fields 与 assets。
  assert.match(manifestSource, /platform_fields\?: Record<string, unknown>/)
  assert.match(manifestSource, /assets\?: ManifestAsset\[\]/)
})

test('TP-F05：B站 PATCH 构造逻辑合并已有 platform_fields、顶层 key 为 platform_fields、不含 title', () => {
  const mod = loadBilibiliHelpers()
  const buildBilibiliTidPatch = mod.buildBilibiliTidPatch
  const existing = {
    content_format: 'long_video',
    copyright: '1',
    source: '',
    primary_video_media_asset_id: 'asset-video-1',
    primary_video_sha256: 'sha-abc',
    primary_video_file_name: 'cut.mp4',
  }
  const body = buildBilibiliTidPatch(existing, 188, '科学科普')

  assert.deepEqual(Object.keys(body), ['platform_fields'], 'PATCH 顶层只能有 platform_fields')
  assert.equal('title' in body, false, 'PATCH body 严禁携带 title（会 422）')
  assert.equal('title' in body.platform_fields, false, 'platform_fields 内也不应新增 title')
  assert.deepEqual(body.platform_fields, {
    ...existing,
    tid: '188',
    tid_label: '科学科普',
  })
  assert.equal(typeof body.platform_fields.tid, 'string', 'tid 必须按字符串发送')
  // 已有 platform_fields 的其它键不能被新 tid 覆盖掉。
  assert.equal(body.platform_fields.copyright, '1')
  assert.equal(body.platform_fields.primary_video_media_asset_id, 'asset-video-1')

  // 空/缺失旧 platform_fields 时也能构造。
  const empty = buildBilibiliTidPatch(undefined, '36', '知识')
  assert.deepEqual(empty, { platform_fields: { tid: '36', tid_label: '知识' } })

  // 分区表为字符串 tid + 中文名，且明确标注可按创作中心核对。
  const BILIBILI_PARTITIONS = mod.BILIBILI_PARTITIONS
  assert.ok(Array.isArray(BILIBILI_PARTITIONS) && BILIBILI_PARTITIONS.length > 0)
  for (const item of BILIBILI_PARTITIONS) {
    assert.equal(typeof item.tid, 'string')
    assert.equal(typeof item.label, 'string')
    assert.ok(item.tid.length > 0 && item.label.length > 0)
  }
  assert.ok(BILIBILI_PARTITIONS.some((item) => item.tid === '36'))
})

test('TP-F05：面板接线先 GET 最新 manifest 再合并 PATCH，并提示 validation 要求', () => {
  // 先 GET 最新 manifest 读取 platform_fields。
  assert.match(manifestSource, /const latest = await get<Manifest>\(`\/works\/\$\{work\.id\}\/publish-manifests\/bilibili`\)/)
  assert.match(manifestSource, /const oldPlatformFields = latest\?\.payload\?\.fields\?\.platform_fields \?\? \{\}/)
  assert.match(manifestSource, /const body = buildBilibiliTidPatch\(oldPlatformFields, tid, label\)/)
  assert.match(manifestSource, /await patch\(`\/works\/\$\{work\.id\}\/publish-manifests\/bilibili`, body\)/)
  assert.match(manifestSource, /await refresh\(\)/)
  // 明确提示。
  assert.ok(manifestSource.includes('常用分区，可按创作中心核对'))
  assert.ok(manifestSource.includes('选分区后 validation 才会变 valid 才能创建桌面任务'))
  assert.match(manifestSource, /data-testid="publish-bilibili-tid-select"/)
  // B站 copyright 只读提示与视频号标题/封面要求提示。
  assert.match(manifestSource, /data-testid="publish-bilibili-copyright"/)
  assert.ok(manifestSource.includes('原创（默认 1）'))
  assert.ok(manifestSource.includes('转载（需在平台填写来源 URL）'))
  assert.match(manifestSource, /data-testid="publish-wechat-channels-hint"/)
  assert.ok(manifestSource.includes('标题 6–16 字'))
  assert.ok(manifestSource.includes('封面来自资产库'))
  // 红线：发布面板不渲染任何立即提交/立即发布按钮。
  assert.doesNotMatch(manifestSource, /<Button[^>]*>\s*(立即提交|立即发布|直接发布|一键发布)/m)
  // PATCH 调用点只传合并后的 body，不把 title 拼进请求体。
  const patchCall = manifestSource.slice(manifestSource.indexOf('await patch(`/works/${work.id}/publish-manifests/bilibili`'))
  assert.equal(/title/.test(patchCall.slice(0, patchCall.indexOf('}'))), false)
})

test('TP-F05：platform-works 对新平台禁用绑定/转草稿；单作品指标刷新改由平台策略开关控制', () => {
  // 新平台判定覆盖 bilibili 与 wechat_channels。
  assert.match(worksSource, /const platformLimited = account\.platform === 'bilibili' \|\| account\.platform === 'wechat_channels'/)
  assert.ok(worksSource.includes('首期不支持：作品绑定与转本地草稿暂未开放。'))

  // 绑定已有作品按钮：新平台禁用并带 title + 可见说明。
  assert.match(worksSource, /<Button variant="secondary" disabled title=\{platformLimitedReason\}>关联现有作品<\/Button>/)
  assert.match(worksSource, /data-testid="mirror-platform-limited-link"/)

  // 转本地草稿按钮：新平台禁用并带 title + 可见说明。
  assert.ok(worksSource.includes('disabled={platformLimited || !!draftBlockReason} title={platformLimited ? platformLimitedReason : undefined} onClick={() => onCreateDraft(mirror)}>基于此作品创建草稿</Button>'))
  assert.match(worksSource, /data-testid=\{platformLimited \? 'mirror-platform-limited-draft' : undefined\}/)

  // 单作品指标刷新：不再按平台名硬编码禁用，交由 metrics_refresh_platforms 策略开关控制；
  // 保留既有禁用表达式与冷却逻辑。
  assert.doesNotMatch(worksSource, /account\.platform === 'bilibili' \|\| account\.platform === 'wechat_channels' \? '首期不支持单作品指标刷新/)
  assert.match(worksSource, /!policyQuery\.data\.metrics_refresh_platforms\?\.includes\(account\.platform\) \? '该平台的指标刷新能力尚未通过验收并启用。'/)
  assert.match(worksSource, /disabled=\{!!metricRefreshReason \|\| !!metricOperationID \|\| !mirror \|\| cooldownActive\}/)
  assert.match(worksSource, /title=\{metricRefreshReason \|\| \(cooldownActive \? '同一作品 15 分钟冷却中' : undefined\)\}/)
})
