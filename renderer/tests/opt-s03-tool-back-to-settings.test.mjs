// S04T03 / S04F01：主窗口设置工具页必须保留「返回设置」入口。
// 设置窗内嵌时由 BackToSettings 自身隐藏；主窗显示，避免跳主窗后无法回到设置窗。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = process.cwd()
const read = (file) => readFileSync(join(root, file), 'utf8')

test('S04T03：Export 主窗工具页在 PageHeader 内保留 BackToSettings', () => {
  const source = read('pages/settings/Export.tsx')
  assert.match(source, /import \{ BackToSettings \} from '@\/components\/back-to-settings'/)
  assert.match(source, /<PageHeader[^>]*action=\{<BackToSettings \/>\}/)
})

test('S04F01：Plugins 主窗工具页头部保留 BackToSettings', () => {
  const source = read('pages/settings/Plugins.tsx')
  assert.match(source, /import \{ BackToSettings \} from '@\/components\/back-to-settings'/)
  const header = source.slice(source.indexOf('<header'), source.indexOf('</header>') + 9)
  assert.match(header, /<BackToSettings \/>/)
})
