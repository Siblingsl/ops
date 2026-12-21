#!/usr/bin/env node
// D-232：读取 Go 注册表黄金文件，生成 shared/platform-registry.ts（唯一真源为 registry.go）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const goldenPath = path.join(repoRoot, 'server', 'internal', 'platformfmt', 'testdata', 'registry.golden.json')
const outputPath = path.join(repoRoot, 'shared', 'platform-registry.ts')

const registry = JSON.parse(fs.readFileSync(goldenPath, 'utf8'))

if (!Array.isArray(registry) || registry.length === 0) {
  throw new Error('registry.golden.json 必须是非空平台数组')
}

const header = `// AUTO-GENERATED FROM server/internal/platformfmt/registry.go — DO NOT EDIT.
// Regenerate: cd server && go run ./cmd/ops registry export > internal/platformfmt/testdata/registry.golden.json
//             && node ../renderer/scripts/gen-platform-registry.mjs
`

const types = `
export type PlatformStatus = 'available' | 'planned' | 'hidden'
export type FormatFamily = 'article' | 'note' | 'card' | 'comic' | 'script' | 'video' | 'dynamic' | 'audio'
export type DirectSubmitPolicy = 'forbidden' | 'private_draft_only' | 'explicit_once'
export interface PlatformCaps { publish: boolean; draft_write: boolean; collect: boolean; metrics: boolean; auto_collect: boolean; video: boolean }
export interface ChannelSpec { channel: string; supported: boolean; requires: string[]; why: string; default_on: boolean; adapter_version: string }
export interface MetricFieldDef { key: string; label: string; unit: string; family: string }
export interface MediaDef { video_required: boolean; video_min_seconds: number; video_max_seconds: number; aspect_ratios: string[]; cover_ratios: string[]; image_min: number; image_max: number; short_title_min: number; short_title_max: number; media_mode: string; subtitle_supported: boolean; chapters_required: boolean; dual_cover_required: boolean }
export interface FormatDef { key: string; label: string; family: FormatFamily; workflow: string; editor: string; publish_channel: string; checks: string[]; templates: boolean; import: boolean; media: MediaDef; metrics_bucket: string; derive_targets: string[]; ai_brief: string; status: PlatformStatus; version: string }
export interface PlatformDescriptor { key: string; label: string; short_label: string; tone: string; status: PlatformStatus; order: number; default_format: string; primary: boolean; experimental: boolean; login_mode: string; capabilities: PlatformCaps; formats: FormatDef[]; rule_pack_key: string; direct_submit_policy: DirectSubmitPolicy; external_key_prefix: string; supports_benchmark: boolean; supports_comment_inbox: boolean; channels: ChannelSpec[]; metrics_schema: MetricFieldDef[]; version: string }
`

const data = `\nexport const PLATFORM_REGISTRY: PlatformDescriptor[] = ${JSON.stringify(registry, null, 2)}\n`

const helpers = `
export function platformDescriptor(key: string): PlatformDescriptor | undefined {
  return PLATFORM_REGISTRY.find((p) => p.key === key)
}

export function availablePlatforms(): PlatformDescriptor[] {
  return PLATFORM_REGISTRY.filter((p) => p.status === 'available')
}

export function platformFormats(platform: string, includePlanned = false): FormatDef[] {
  const descriptor = platformDescriptor(platform)
  if (!descriptor) return []
  return descriptor.formats.filter((f) => f.status === 'available' || (includePlanned && f.status === 'planned'))
}

export function formatDef(platform: string, format: string): FormatDef | undefined {
  const descriptor = platformDescriptor(platform)
  if (!descriptor) return undefined
  return descriptor.formats.find((f) => f.key === format)
}

export function formatLabelOf(platform: string, format: string): string {
  return formatDef(platform, format)?.label ?? format
}

export function formatFamilyOf(platform: string, format: string): FormatFamily | '' {
  return formatDef(platform, format)?.family ?? ''
}

export function deriveTargets(platform: string, format: string): { platform: string; format: string; label: string }[] {
  const def = formatDef(platform, format)
  if (!def) return []
  return def.derive_targets.map((target) => {
    const index = target.indexOf(':')
    const targetPlatform = index >= 0 ? target.slice(0, index) : target
    const targetFormat = index >= 0 ? target.slice(index + 1) : ''
    return {
      platform: targetPlatform,
      format: targetFormat,
      label: formatDef(targetPlatform, targetFormat)?.label ?? targetFormat,
    }
  })
}

export function defaultFormat(platform: string): string {
  const descriptor = platformDescriptor(platform)
  if (!descriptor || descriptor.status !== 'available') return ''
  return descriptor.default_format
}
`

fs.writeFileSync(outputPath, `${header}${types}${data}${helpers}`, 'utf8')
console.log(`已生成 ${path.relative(repoRoot, outputPath)}（${registry.length} 个平台）`)
