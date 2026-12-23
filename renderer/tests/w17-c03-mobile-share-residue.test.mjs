// W17-C03（D-250.2，owner 批准选 C）：放弃移动壳 / 伴侣 App / 深链 / 官方 SDK 方向，
// 保留公开只读预览 `/preview/{token}`。本守卫锁定：
//  1. 产品代码不再残留 `ops-xhs://` 自定义协议深链、伴侣深链按钮与旧 PWA share-target 落地页；
//  2. 公开只读预览链路（App 路由、PublicPreview、publicPreviewUrl、/public-previews/）仍然保留。
// 不约束：工作区邀请码、团队会话分享、作品/设置等既有深链（与本切片无关）。
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const rendererRoot = join(here, '..')
const repoRoot = join(rendererRoot, '..')

function read(rel) {
  return readFileSync(join(rendererRoot, rel), 'utf8')
}

const appSource = read('App.tsx')
const packSource = read('pages/work/Pack.tsx')
const publicPreviewSource = read('pages/PublicPreview.tsx')

test('C-03：旧 PWA share-target 落地页已删除，App 不再注册 /share 路由', () => {
  assert.equal(existsSync(join(rendererRoot, 'pages/Share.tsx')), false, 'pages/Share.tsx 应已退役删除')
  assert.doesNotMatch(appSource, /SharePage/, 'App.tsx 不应再引用 SharePage')
  assert.doesNotMatch(appSource, /path="share"/, 'App.tsx 不应再注册 /share 路由')
})

test('C-03：发布包页不再残留 ops-xhs:// 深链与伴侣文案', () => {
  assert.doesNotMatch(packSource, /ops-xhs:\/\//, 'Pack.tsx 不应再出现 ops-xhs:// 自定义协议')
  assert.doesNotMatch(packSource, /伴侣深链|分享伴侣|伴侣 App/, 'Pack.tsx 不应再出现伴侣/深链文案')
})

test('C-03：公开只读预览链路仍然保留', () => {
  assert.match(appSource, /preview\/:token/, 'App.tsx 应保留 /preview/:token 公开预览路由')
  assert.match(appSource, /PublicPreview/, 'App.tsx 应仍挂载 PublicPreview 页面')
  assert.match(publicPreviewSource, /\/api\/v1\/public-previews\//, 'PublicPreview 应仍调用 /public-previews/ 只读接口')
  const apiBase = readFileSync(join(repoRoot, 'shared/api-base.ts'), 'utf8')
  assert.match(apiBase, /export function publicPreviewUrl/, 'shared/api-base.ts 应仍导出 publicPreviewUrl')
})

/** 递归收集目录下指定扩展名的产品源码（排除测试文件与依赖目录）。 */
function collect(root, exts) {
  if (!existsSync(root)) return []
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.build') continue
        walk(abs)
      } else if (exts.some((ext) => entry.name.endsWith(ext))) {
        out.push(abs)
      }
    }
  }
  walk(root)
  return out
}

test('C-03：desktop/src、shared、server 产品代码无 ops-xhs:// 协议残留', () => {
  const roots = [
    join(repoRoot, 'desktop/src'),
    join(repoRoot, 'shared'),
    join(repoRoot, 'server/internal/app'),
  ]
  const files = roots.flatMap((root) => collect(root, ['.ts', '.tsx', '.go']))
  const hits = files.filter((file) => {
    const source = readFileSync(file, 'utf8')
    return /ops-xhs:\/\//.test(source)
  })
  assert.deepEqual(hits, [], '以下产品代码仍含 ops-xhs:// 协议：' + hits.join(', '))
})
