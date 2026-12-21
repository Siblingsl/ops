import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  conversationShareFilename,
  SHARE_PERMISSION_LABELS,
  EXPORT_FORMAT_LABELS,
} from '../../shared/conversation-share.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const componentSource = readFileSync(`${root}/pages/agent/ConversationShareExport.tsx`, 'utf8')

test('导出文件名：保留中文与字母数字，其余折叠为连字符', () => {
  assert.equal(conversationShareFilename('我的 对话!', 'markdown'), '我的-对话.md')
  assert.equal(conversationShareFilename('  ', 'json'), 'conversation-export.json')
  assert.equal(conversationShareFilename('review/2026 Q3', 'json'), 'review-2026-Q3.json')
})

test('权限与导出格式标签覆盖全部契约取值', () => {
  assert.deepEqual(Object.keys(SHARE_PERMISSION_LABELS).sort(), ['comment', 'readonly'])
  assert.deepEqual(Object.keys(EXPORT_FORMAT_LABELS).sort(), ['json', 'markdown'])
})

test('组件不提供批量/全部执行入口，PDF 桥缺失时优雅降级', () => {
  assert.match(componentSource, /canManage/)
  assert.doesNotMatch(componentSource, /全部确认|全部执行|批量确认|批量执行/)
  // PDF 仅桌面桥可用；Web/旧桌面不报错，仅提示。
  assert.match(componentSource, /getConversationShareBridge\(\)/)
  assert.match(componentSource, /PDF 导出仅桌面端可用/)
  // 导出格式只覆盖 markdown / json / pdf，不引入新的批量下载接口。
  assert.match(componentSource, /EXPORT_FORMAT_LABELS\.markdown/)
  assert.match(componentSource, /EXPORT_FORMAT_LABELS\.json/)
})

test('共享表单仅本人可管理渲染；撤销操作逐条执行', () => {
  assert.match(componentSource, /canManage && \(/)
  assert.match(componentSource, /revokeMutation\.mutate\(share\.id\)/)
  // 评论功能后置：comment 权限位保留但不开放评论写入。
  assert.match(componentSource, /评论功能后置/)
})
