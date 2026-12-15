import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const topics = read('../pages/Topics.tsx')
const inbox = read('../components/inbox-panel.tsx')
const css = read('../styles/desktop-creative.css')
const diagnosis = read('../pages/topic-diagnosis.tsx')
const score = read('../pages/topic-score.tsx')

test('P03-3 来源筛选补齐收件箱与运营大纲', () => {
  assert.match(topics, /<option value="inbox">收件箱<\/option>/)
  assert.match(topics, /<option value="plan">运营大纲<\/option>/)
})

test('P03-4 收件箱整理出口使用 tab=adopted，不再发无效 adopted=1', () => {
  assert.match(inbox, /topics\?tab=adopted/)
  assert.doesNotMatch(inbox, /topics\?adopted=1/)
})

test('P03-5 桌面页头有热点选题入口，且能打开热点抽屉', () => {
  const desktopBranch = topics.match(/desktopPresentation \? <>([\s\S]*?)<\/> : <>/)
  assert.ok(desktopBranch, '未找到桌面页头分支')
  assert.match(desktopBranch[1], /onClick=\{\(\) => setHotSuggest\(true\)\}>热点选题/)
})

test('P03-6 收件箱/系列右栏保留说明文案', () => {
  assert.match(topics, /灵感收件箱/)
  assert.match(topics, /逐条整理收件箱里的灵感/)
  assert.match(topics, /系列与选题/)
})

test('P03-1 P03 页面与样式不再使用 10/11/11.5px 小字号', () => {
  for (const [name, source] of [['Topics', topics], ['topic-diagnosis', diagnosis], ['topic-score', score]]) {
    assert.doesNotMatch(source, /text-\[(10|11|11\.5)px\]/, `${name} 仍有小字号`)
  }
  const topicFontLines = css.split('\n').filter((line) => line.includes('.desktop-topic') && /font-size:\s*(10|11|11\.5)px/.test(line))
  assert.deepEqual(topicFontLines, [], `P03 桌面样式仍有小字号：\n${topicFontLines.join('\n')}`)
})