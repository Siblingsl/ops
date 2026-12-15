import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// D-232：前端共享层与形态选择组件源码契约守卫。
// 只锁组件导出、props、文案、无障碍与 Token 用法，不重跑界面。
const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const repoRoot = path.resolve(rendererRoot, '..')

function read(relative) {
  // 工作区是 CRLF；断言跨行匹配前统一成 LF。
  return fs.readFileSync(path.join(repoRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const pickerSource = read('renderer/components/format-picker.tsx')
const uiSource = read('renderer/components/ui.tsx')
const typesSource = read('shared/types.ts')
const skillsSource = read('shared/skills.ts')

test('FormatPicker 导出与 props 契约完整，选项来自平台注册表', () => {
  assert.match(pickerSource, /export type FormatPickerProps = \{/)
  for (const prop of [
    'platform: string', 'value?: string', 'values?: string[]', "mode?: 'single' | 'multi'",
    'onChange?: (key: string) => void', 'onChangeMulti?: (keys: string[]) => void',
    'showPlanned?: boolean', 'aiSuggested?: string', 'disabled?: boolean',
    'columns?: 1 | 2', 'testId?: string',
  ]) {
    assert.ok(pickerSource.includes(prop), `FormatPickerProps 缺少 ${prop}`)
  }
  assert.match(pickerSource, /export function FormatPicker\(/)
  // 必须用 platformFormatDefs（返回 FormatDef[]），不得误用兼容对象 platformFormats。
  assert.match(pickerSource, /import \{[^}]*platformFormatDefs[^}]*\} from '\.\/ui'/)
  assert.match(pickerSource, /const defs = platformFormatDefs\(platform, showPlanned\)/)
  assert.match(pickerSource, /showPlanned = false/)
  assert.doesNotMatch(pickerSource, /platformFormats\[/)
})

test('FormatPicker 支持单选/多选、AI 建议徽标、禁用态与空态文案', () => {
  assert.match(pickerSource, /role=\{mode === 'single' \? 'radio' : 'checkbox'\}/)
  assert.match(pickerSource, /aria-checked=\{selected\}/)
  assert.match(pickerSource, /aiSuggested === f\.key && <Badge tone="ink">AI 建议<\/Badge>/)
  assert.match(pickerSource, /该平台暂无可选形态/)
  assert.match(pickerSource, /<Notice tone="gray">该平台暂无可选形态<\/Notice>/)
  assert.match(pickerSource, /disabled && 'opacity-45 pointer-events-none'/)
  // 选中/未选卡片态使用既有 Token 类。
  assert.match(pickerSource, /selected \? 'border-ink-400 bg-ink-50\/60 ring-3 ring-ink-100' : 'border-mist-200 bg-white hover:border-mist-300'/)
  // multi 模式展示勾选图标。
  assert.match(pickerSource, /<Check className="mt-0\.5 size-3\.5 shrink-0 text-ink-600" aria-hidden \/>/)
})

test('FormatPicker 历史失效值只读展示与键盘操作', () => {
  assert.match(pickerSource, /已失效形态：\{key\}/)
  assert.match(pickerSource, /已失效形态：/)
  assert.match(pickerSource, /该形态已不在当前平台可选范围内，请重新选择。/)
  assert.match(pickerSource, /event\.key === 'ArrowUp' \|\| event\.key === 'ArrowLeft'/)
  assert.match(pickerSource, /event\.key === 'ArrowDown' \|\| event\.key === 'ArrowRight'/)
  assert.match(pickerSource, /event\.key === ' '/)
  assert.match(pickerSource, /focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-400/)
})

test('PreferredFormatsField 导出、L1 文案、chips 移除、清空与上限 8', () => {
  assert.match(pickerSource, /export type PreferredFormatsFieldProps = \{/)
  for (const prop of [
    'platform: string', 'value: string[]', 'onChange: (v: string[]) => void',
    'disabled?: boolean', 'error?: string', 'max?: number',
  ]) {
    assert.ok(pickerSource.includes(prop), `PreferredFormatsFieldProps 缺少 ${prop}`)
  }
  assert.match(pickerSource, /export function PreferredFormatsField\(/)
  assert.match(pickerSource, /<Field[\s\S]{0,200}label="常用形态偏好（可选）"/)
  assert.match(pickerSource, /常用形态偏好，可多选、可留空；只用于默认推荐和 AI 上下文，不限制这个账号能创建哪些形态。/)
  assert.match(pickerSource, /max = 8/)
  assert.match(pickerSource, /keys\.length > max/)
  assert.match(pickerSource, /<FormatPicker[\s\S]{0,160}mode="multi"/)
  assert.match(pickerSource, /<Badge tone="ink">/)
  assert.match(pickerSource, /<X className="size-3" aria-hidden \/>/)
  assert.match(pickerSource, /<Button variant="ghost" size="sm" disabled=\{disabled\} onClick=\{\(\) => onChange\(\[\]\)\} className="ml-auto">/)
  assert.match(pickerSource, /清空/)
  assert.match(pickerSource, /aria-label=\{`移除 \$\{platformFormatLabel\(platform, key\)\}`\}/)
})

test('format-picker.tsx 不新增十六进制色值/紫色糖果色/新 CSS', () => {
  assert.doesNotMatch(pickerSource, /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(pickerSource, /\b(?:bg|text|border|ring|from|to|via)-(?:purple|violet|fuchsia|pink)-/)
  assert.doesNotMatch(pickerSource, /<style|\.css['"]/)
  assert.equal(fs.existsSync(path.join(rendererRoot, 'components', 'format-picker.css')), false)
})

test('ui.tsx 兼容包装：platformLabelOf / platformFormatDefs / FormatBadge 与注册表派生', () => {
  assert.match(uiSource, /import \{[^}]*availablePlatforms[^}]*formatDef[^}]*platformDescriptor[^}]*platformFormats as registryPlatformFormats[^}]*\} from '\.\.\/\.\.\/shared\/platform-registry'/)
  assert.match(uiSource, /export const platformLabel: Record<Platform, string> = \{ wechat_mp: '公众号', xhs: '小红书', toutiao: '今日头条' \}/)
  assert.match(uiSource, /export function platformLabelOf\(key: string\): string/)
  assert.match(uiSource, /platformDescriptor\(key\)\?\.label \?\? key/)
  assert.match(uiSource, /export const platformFormats: Record<string, string\[\]> = Object\.fromEntries\(/)
  assert.match(uiSource, /availablePlatforms\(\)\.map\(\(p\) => \[p\.key, registryPlatformFormats\(p\.key\)\.map\(\(f\) => f\.key\)\]\)/)
  assert.match(uiSource, /export function platformFormatDefs\(platform: string, includePlanned = false\): FormatDef\[\]/)
  assert.match(uiSource, /return registryPlatformFormats\(platform, includePlanned\)/)
  // formatLabel / formatBriefHint 兼容对象由注册表 available 形态派生。
  assert.match(uiSource, /export const formatLabel: Record<string, string> = \(\(\) => \{/)
  assert.match(uiSource, /export const formatBriefHint: Record<string, string> = \(\(\) => \{/)
  assert.match(uiSource, /out\[f\.key\] = f\.ai_brief/)
})

test('platformFormatLabel 查注册表并删除头条特判；FormatBadge 用 gray 徽标', () => {
  assert.match(uiSource, /return formatDef\(platform, format\)\?\.label \?\? formatLabel\[format\] \?\? format/)
  assert.doesNotMatch(uiSource, /platform === 'toutiao' && format === 'long_article'/)
  assert.match(uiSource, /export function FormatBadge\(\{ platform, format, className \}: \{ platform: string; format: string; family\?: string; className\?: string \}\)/)
  assert.match(uiSource, /<Badge tone="gray" className=\{className\}>\{platformFormatLabel\(platform, format\)\}<\/Badge>/)
})

test('PlatformMark 读注册表 short_label 与 tone，旧三平台像素等价', () => {
  assert.match(uiSource, /const desc = platformDescriptor\(platform\)/)
  assert.match(uiSource, /legacyPlatformToneClass\[platform\] \?\? platformToneClass\[desc\?\.tone \?\? ''\] \?\? 'bg-ink-700'/)
  assert.match(uiSource, /const label = desc\?\.short_label \|\| \(platform \? platform\.charAt\(0\)\.toUpperCase\(\) : '\?'\)/)
  for (const pair of [
    "success: 'bg-emerald-600'", "danger: 'bg-xhs'", "ink: 'bg-ink-700'",
    "accent: 'bg-ink-600'", "confirm: 'bg-gamboge-500'",
  ]) {
    assert.ok(uiSource.includes(pair), `PlatformMark tone 映射缺少 ${pair}`)
  }
  for (const legacy of ["wechat_mp: 'bg-wechat'", "xhs: 'bg-xhs'", "toutiao: 'bg-ink-700'"]) {
    assert.ok(uiSource.includes(legacy), `PlatformMark 旧平台像素等价缺少 ${legacy}`)
  }
  assert.match(uiSource, /export function PlatformMark\(\{ platform, size = 'md' \}: \{ platform: Platform; size\?: 'sm' \| 'md' \| 'lg' \}\)/)
})

test('shared/types.ts：Platform 开放、ContentFormat 字符串、新增偏好与家族字段', () => {
  assert.match(typesSource, /import type \{ FormatFamily \} from '\.\/platform-registry'/)
  assert.match(typesSource, /export type Platform = 'wechat_mp' \| 'xhs' \| 'toutiao' \| \(string & \{\}\)/)
  assert.match(typesSource, /export type ContentFormat = string/)
  assert.match(typesSource, /preferred_formats\?: string\[\]/)
  assert.match(typesSource, /format_family\?: FormatFamily \| ''/)
})

test('shared/skills.ts：skillPlatforms/skillFormats 由注册表派生，无手抄清单', () => {
  assert.match(skillsSource, /import \{ availablePlatforms \} from '\.\/platform-registry'/)
  assert.match(skillsSource, /export const skillPlatforms = availablePlatforms\(\)\.map\(\(p\) => \(\{ value: p\.key, label: p\.label \}\)\)/)
  assert.match(skillsSource, /export const skillFormats = \(\(\) => \{/)
  assert.match(skillsSource, /for \(const p of availablePlatforms\(\)\)/)
  assert.match(skillsSource, /if \(f\.status !== 'available' \|\| seen\.has\(f\.key\)\) continue/)
  assert.match(skillsSource, /out\.push\(\{ value: f\.key, label: f\.label \}\)/)
  assert.doesNotMatch(skillsSource, /\{ value: 'wechat_mp', label: '公众号' \}/)
  assert.doesNotMatch(skillsSource, /\{ value: 'long_article', label: '长图文' \}/)
})
