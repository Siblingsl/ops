import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { MAX_SLICE_SLICES } from '../../shared/video-derive.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const serverRoot = path.resolve(rendererRoot, '..', 'server')

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8').then((text) => text.replace(/\r\n/g, '\n'))
}

async function readServer(relative) {
  return fs.readFile(path.join(serverRoot, relative), 'utf8').then((text) => text.replace(/\r\n/g, '\n'))
}

// D-05：视频形态跨平台派生（UD-05-1～UD-05-4）静态/守卫测试。

test('共享契约：切片上限常量与类型导出固定', () => {
  assert.equal(MAX_SLICE_SLICES, 12)
})

test('共享类型文件未侵入 types.ts，仅依赖 video-assets', async () => {
  const shared = await readSource('../shared/video-derive.ts')
  assert.match(shared, /export interface DeriveTargetsView/)
  assert.match(shared, /export interface SliceRecord/)
  assert.match(shared, /export interface TopicReviewResult/)
  assert.match(shared, /from '\.\/video-assets'/)
  assert.doesNotMatch(shared, /from '\.\/types'/)
})

test('面板：挂载点与分区完整，引用 shared 契约', async () => {
  const panel = await readSource('pages/work/VideoDerivePanel.tsx')
  assert.match(panel, /data-testid="video-derive-panel"/)
  assert.match(panel, /shared\/video-derive/)
  assert.match(panel, /shared\/video-assets/)
  assert.match(panel, /derive-targets/)
  assert.match(panel, /script-preview/)
  assert.match(panel, /slice-lists\/preview/)
  assert.match(panel, /topic-review/)
})

test('面板：逐篇确认，无批量/全部/一键入口与禁词路径', async () => {
  const panel = await readSource('pages/work/VideoDerivePanel.tsx')
  assert.doesNotMatch(panel, /全部转换|全部确认|全部执行|批量转换|批量确认|一键转换|一键生成/)
  assert.doesNotMatch(panel, /slice-lists\/(?:draft|batch|bulk|all|schedule|cron)/)
  // 保存按钮只保存显式勾选项，不接受数组批量造作品。
  assert.match(panel, /保存选中切片/)
  assert.match(panel, /selected\[c\.position\]/)
})

test('面板：planned 目标不可建作品，复盘表只读', async () => {
  const panel = await readSource('pages/work/VideoDerivePanel.tsx')
  assert.match(panel, /未开放，不可建作品/)
  assert.match(panel, /同题横向复盘（只读）/)
  // 复盘区域不提供写操作按钮。
  const reviewBlock = panel.slice(panel.indexOf('同题横向复盘'))
  assert.doesNotMatch(reviewBlock, /删除|保存选中/)
})

test('样式文件落地并定义面板类名', async () => {
  const css = await readSource('styles/video-derive.css')
  assert.match(css, /\.vd-panel/)
  assert.match(css, /\.vd-review-table/)
})

test('后端：路由注册函数导出，端点路径齐全且无禁词', async () => {
  const derive = await readServer('internal/app/video_derive.go')
  assert.match(derive, /func registerVideoDeriveRoutes\(r chi\.Router, s \*Server\)/)
  const routeLines = derive.split('\n').filter((line) => /r\.(Get|Post|Delete|Put|Patch)/.test(line))
  for (const route of [
    '/works/{id}/derive-targets',
    '/works/{id}/script-preview',
    '/works/{id}/slice-lists/preview',
    '/works/{id}/slice-lists',
    '/works/{id}/slice-lists/{sid}',
    '/works/{id}/topic-review',
  ]) {
    assert.match(derive, new RegExp(route.replace(/[{}]/g, '\\$&')))
  }
  for (const line of routeLines) {
    assert.doesNotMatch(line, /draft|batch|bulk|all|schedule|cron|publish-all|submit-all/)
  }
})

test('后端：切片保存有限额与工作区隔离，跨平台目标拒绝同平台', async () => {
  const slice = await readServer('internal/app/video_slice.go')
  assert.match(slice, /maxSliceCandidates/)
  assert.match(slice, /requireEditor/)
  assert.match(slice, /workspace_id=\$3/)

  const derive = await readServer('internal/app/video_derive.go')
  assert.match(derive, /platformfmt\.Valid\(pf, fmt\)/)
  // HC-09 不变量在注册表测试中强制；这里确认派生建议不绕过 planned 限制。
  assert.match(derive, /planned/)
})

test('迁移：00157 含 Up/Down 守卫与约束', async () => {
  const sql = await readServer('internal/db/migrations/00157_video_slice_list.sql')
  assert.match(sql, /CREATE TABLE work_video_slice/)
  assert.match(sql, /end_sec > start_sec/)
  assert.match(sql, /UNIQUE \(work_id, position\)/)
  assert.match(sql, /RAISE EXCEPTION/)
  assert.match(sql, /DROP TABLE work_video_slice/)
})
