// AI-30（B07b，docs/53 §4.24 / docs/52 §4.11、§4.9-3、§5.2 B07、§5.5）：
// 旧入口（偏好设置 AI 档位 / 热点采集与日志 / 桌面 AI 策略）只做非阻断软引导与文案收尾：
// 1) 三处均含指向 /settings/models 的 <Link> 软引导，中文文案含「AI 接入」并保留旧词「模型配置」；
// 2) 不删除旧页面/旧表单、不把旧页面改造成重定向（无 <Navigate to="/settings/models">）；
// 3) Preferences 的 cost_tier 偏好保存逻辑、Crawl 的来源表单/接口、DesktopPolicy 的权限/策略保存与
//    d227 依赖的 navigate('/settings/local/ai')、navigate('/settings/admin') 代码行原样保留。
// 本测试只做源码静态契约断言，不启动浏览器；与 d227-model-execution-choice.test.mjs 的正则口径一致。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const preferencesSource = read('pages/settings/Preferences.tsx')
const crawlSource = read('pages/settings/Crawl.tsx')
const desktopPolicySource = read('pages/settings/DesktopPolicy.tsx')

test('AI-30 Preferences：AI 档位旧入口软引导到 /settings/models?focus=roles，文案新旧词兼容', () => {
  assert.match(preferencesSource, /data-testid="preferences-ai-access-guide"/, '缺少偏好设置软引导条')
  assert.match(preferencesSource, /<Link[^>]*to="\/settings\/models\?focus=roles"/, '必须有指向 AI 接入角色区的软链接')
  assert.ok(preferencesSource.includes('AI 接入'), '文案必须包含新名称「AI 接入」')
  assert.ok(preferencesSource.includes('模型配置'), '必须保留旧名称「模型配置」括注/关键词')
  assert.match(preferencesSource, /AI 接入（模型配置）/, '主名称应采用 Q1=A 口径「AI 接入（模型配置）」')
  // 软引导是 <Link> 而非重定向：Preferences 不得新增 Navigate 跳转。
  assert.doesNotMatch(preferencesSource, /<Navigate\b/, 'Preferences 不得引入重定向组件')
  assert.doesNotMatch(preferencesSource, /<Navigate[^>]*to=["']\/settings\/models/, '不得把偏好设置重定向到 AI 接入页')
})

test('AI-30 Preferences：cost_tier 偏好档位逻辑与本机设置直达行原样保留', () => {
  // 档位选择与保存载荷不得被软引导改造影响（F-? 个人 cost_tier 覆盖，agent_chat 不参与）。
  assert.match(preferencesSource, /const active = prefs\.cost_tier === option\.value/)
  assert.match(preferencesSource, /onClick=\{\(\) => set\(\{ cost_tier: option\.value \}\)\}/)
  assert.match(preferencesSource, /costTierOptions/)
  // OPT-U04 / POLISH-02 依赖的三个本机设置 navigate 行仍在。
  assert.match(preferencesSource, /navigate\('\/settings\/local\/connection'\)/)
  assert.match(preferencesSource, /navigate\('\/settings\/local\/account-device'\)/)
  assert.match(preferencesSource, /navigate\('\/settings\/local\/diagnostics'\)/)
  assert.match(preferencesSource, /data-testid="desktop-local-settings-shortcuts"/)
})

test('AI-30 Crawl：顶部软引导到 /settings/models，来源表单/接口/hot 搜索行为不动', () => {
  assert.match(crawlSource, /data-testid="crawl-ai-access-guide"/, '缺少热点采集页软引导条')
  assert.match(crawlSource, /<Link[^>]*to="\/settings\/models"/, '必须有指向 /settings/models 的软链接')
  assert.ok(crawlSource.includes('AI 接入'), '文案必须包含「AI 接入」')
  assert.ok(crawlSource.includes('模型配置'), '必须保留旧名称「模型配置」')
  assert.ok(crawlSource.includes('联网搜索状态与 AI 接入总览'), '软引导文案应含约定的联网搜索状态入口描述')
  // 仅加提示条：不得把采集页改造成重定向（既有非管理员跳转 /settings/accounts 是原有逻辑，保留）。
  assert.doesNotMatch(crawlSource, /<Navigate[^>]*to=["']\/settings\/models/, '不得把采集页重定向到 AI 接入页')
  assert.match(crawlSource, /<Navigate to="\/settings\/accounts" replace \/>/, '既有非系统管理员重定向必须保留')
  // 采集来源表单、接口与试采/搜索配置保持不变。
  assert.match(crawlSource, /get<\{ settings: CrawlSettings; sources: CrawlSource\[\]; platforms: Platform\[\] \}>\(['"]\/admin\/crawl['"]\)/)
  assert.match(crawlSource, /await put\('\/admin\/crawl', form\)/)
  assert.match(crawlSource, /\/admin\/crawl\/sources\/\$\{encodeURIComponent\(source\.key\)\}/)
  assert.match(crawlSource, /post<\{ items: \{ title: string; url: string \}\[\] \}>[\s\S]{0,120}\/admin\/crawl\/sources\/\$\{encodeURIComponent\(source\.key\)\}\/test/)
  assert.match(crawlSource, /data-testid="hot-source-presets"/)
  assert.match(crawlSource, /function SearchSourceForm\(/)
  assert.match(crawlSource, /post\('\/hot-sources\/search', \{/)
  assert.match(crawlSource, /useSettingsDraft\(!disabled && isDirty, busy\)/)
  // 四个搜索引擎选项与脱敏回显字段不丢。
  for (const engine of ['native', 'tavily', 'bocha', 'searxng']) {
    assert.match(crawlSource, new RegExp(`<option value="${engine}">`))
  }
  assert.match(crawlSource, /source\?\.config\.has_api_key === 'true'/)
})

test('AI-30 DesktopPolicy：软引导到 /settings/models?focus=overview，d227 navigate 行与权限保存逻辑原样保留', () => {
  assert.match(desktopPolicySource, /data-testid="desktop-policy-ai-access-guide"/, '缺少桌面策略页软引导条')
  assert.match(desktopPolicySource, /<Link[^>]*to="\/settings\/models\?focus=overview"/, '必须有指向 AI 接入总览的软链接')
  assert.ok(desktopPolicySource.includes('AI 接入'), '文案必须包含「AI 接入」')
  assert.ok(desktopPolicySource.includes('模型配置'), '必须保留旧名称「模型配置」')
  // d227-model-execution-choice.test.mjs 的精确正则依赖：两行必须原样存在（单引号、路径完全一致）。
  assert.match(desktopPolicySource, /navigate\('\/settings\/local\/ai'\)/)
  assert.match(desktopPolicySource, /navigate\('\/settings\/admin'\)/)
  // 权限判定、只读提示与策略保存逻辑不得被软引导改动。
  assert.match(desktopPolicySource, /const owner = me\?\.role === 'owner' && !me\.admin_override/)
  assert.match(desktopPolicySource, /await put\('\/desktop\/policy', draft\)/)
  assert.match(desktopPolicySource, /roleReadOnlyHint\.owner/)
  assert.match(desktopPolicySource, /me\?\.admin_override && <Notice/)
  assert.match(desktopPolicySource, /当前为只读模式，只有工作区所有者可以修改策略/)
  // 不新增重定向：DesktopPolicy 原本没有 Navigate。
  assert.doesNotMatch(desktopPolicySource, /<Navigate\b/, 'DesktopPolicy 不得引入重定向组件')
})

test('AI-30 三页均为页内软链接而非路由改造，旧页面文件保持可达', () => {
  for (const [name, source] of [
    ['Preferences', preferencesSource],
    ['Crawl', crawlSource],
    ['DesktopPolicy', desktopPolicySource],
  ]) {
    assert.match(source, /<Link[^>]*to="\/settings\/models[^"]*"/, `${name} 必须含 /settings/models 软链接`)
    assert.doesNotMatch(source, /Navigate\s+to=\{?["']\/settings\/models/, `${name} 不得重定向到 /settings/models`)
  }
})
