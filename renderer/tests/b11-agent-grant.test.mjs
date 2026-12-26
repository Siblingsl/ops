import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

// B-11 / D-250.15：受限一次性授权（首批只读）前端契约守卫。
// 口径：逐项勾选、逐项执行、单项重试、撤销未执行项；不提供全选 / 全部执行 / 一键执行 /
// 批量执行入口；token 不落本机存储；不引入写入 / 草稿入库 / 外部发布路径。

const root = fileURLToPath(new URL('..', import.meta.url))
const panelSource = readFileSync(`${root}/components/agent-grant-panel.tsx`, 'utf8')
const libSource = readFileSync(`${root}/lib/agent-grant.ts`, 'utf8')

test('禁词扫描：面板与契约层不得出现全选 / 批量 / 全部执行文案', () => {
  const forbidden = ['全部执行', '一键执行', '全部确认', '全选执行', '批量执行全部', '全选当前页', '全选']
  for (const word of forbidden) {
    assert.doesNotMatch(panelSource, new RegExp(word), `面板出现禁词 ${word}`)
    assert.doesNotMatch(libSource, new RegExp(word), `契约层出现禁词 ${word}`)
  }
})

test('token 不落 localStorage / sessionStorage，不写日志', () => {
  assert.doesNotMatch(panelSource, /localStorage|sessionStorage/)
  assert.doesNotMatch(libSource, /localStorage|sessionStorage/)
  assert.doesNotMatch(panelSource, /console\.(log|info|warn|error)/)
})

test('契约常量：上限 20 项、有效期 15 分钟、flag 默认关登记名', () => {
  assert.match(libSource, /AGENT_GRANT_MAX_ITEMS\s*=\s*20/)
  assert.match(libSource, /AGENT_GRANT_TTL_MINUTES\s*=\s*15/)
  assert.match(libSource, /AGENT_GRANT_FEATURE_FLAG\s*=\s*'agent_batch_grant'/)
  assert.match(libSource, /AGENT_GRANT_ACTION_READONLY[^=]*=\s*'readonly'/)
  assert.match(libSource, /AGENT_GRANT_ACTION_SUMMARY[^=]*=\s*'summary'/)
})

test('动作选择：面板同时提供只读查询与本地确定性汇总，仍逐项手动执行', () => {
  assert.match(panelSource, /只读查询/)
  assert.match(panelSource, /本地确定性汇总/)
  assert.match(panelSource, /value="readonly"/)
  assert.match(panelSource, /value="summary"/)
  // 动作选择不改变逐项执行口径：executeItem 只接受单个 itemId，无整清单循环执行。
  assert.match(panelSource, /const executeItem = async \(itemId: string\)/)
  assert.doesNotMatch(panelSource, /applyAgentGrantItem\([^)]*\.map/)
})

test('接口只暴露创建 / 单项执行 / 撤销，无整份清单执行或批量路由', async () => {
  const previousFetch = globalThis.fetch
  const previousWindow = globalThis.window
  if (!globalThis.window) globalThis.window = globalThis
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    define: { __OPS_API_BASE__: JSON.stringify('') },
    resolve: {
      alias: [
        { find: /^@\//, replacement: '/' },
        ...Object.entries(sharedNpmAliases(import.meta.url)).map(([find, replacement]) => ({ find, replacement })),
      ],
    },
  })
  try {
    const mod = await server.ssrLoadModule('/lib/agent-grant.ts')
    const calls = []
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), method: opts?.method ?? 'GET', body: opts?.body })
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    await mod.createAgentGrant([{ item_id: 'work-1' }, { item_id: 'work-2' }], 'readonly')
    assert.equal(calls[0].method, 'POST')
    assert.match(calls[0].url, /\/agent\/grants$/)
    const createBody = JSON.parse(calls[0].body)
    assert.equal(createBody.action_type, 'readonly')
    assert.deepEqual(createBody.items, [{ item_id: 'work-1' }, { item_id: 'work-2' }])

    // summary（本地确定性汇总）动作显式传入；契约层默认仍为 readonly，保持旧调用兼容。
    await mod.createAgentGrant([{ item_id: 'work-3' }], 'summary')
    assert.equal(calls[1].method, 'POST')
    assert.match(calls[1].url, /\/agent\/grants$/)
    const summaryBody = JSON.parse(calls[1].body)
    assert.equal(summaryBody.action_type, 'summary')
    assert.deepEqual(summaryBody.items, [{ item_id: 'work-3' }])

    await mod.applyAgentGrantItem('grant-1', 'work-1', 'token-once', 'hash-1')
    assert.equal(calls[2].method, 'POST')
    assert.match(calls[2].url, /\/agent\/grants\/grant-1\/items\/work-1\/apply$/)
    const applyBody = JSON.parse(calls[2].body)
    assert.equal(applyBody.token, 'token-once')
    assert.equal(applyBody.item_hash, 'hash-1')

    await mod.revokeAgentGrant('grant-1')
    assert.equal(calls[3].method, 'POST')
    assert.match(calls[3].url, /\/agent\/grants\/grant-1\/revoke$/)

    // 契约层不得出现批量 / 全量执行或外发路径（flag 登记名、ES export 关键字除外）。
    assert.doesNotMatch(libSource, /apply-all|applyAll|publish|submit|send|push/)
  } finally {
    await server.close()
    globalThis.fetch = previousFetch
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('面板逐项执行：每项单独按钮触发，不存在循环自动执行整份清单的函数', () => {
  assert.match(panelSource, /执行此项/)
  assert.match(panelSource, /重试此项/)
  assert.match(panelSource, /撤销未执行项/)
  // 逐项调用：executeItem 只接受单个 itemId。
  assert.match(panelSource, /const executeItem = async \(itemId: string\)/)
  // 不得出现 forEach / for...of 循环内自动调用 applyAgentGrantItem。
  assert.doesNotMatch(panelSource, /applyAgentGrantItem\([^)]*\.map/)
  assert.doesNotMatch(panelSource, /for \(const .* of .*\) \{[\s\S]*applyAgentGrantItem/)
})

test('确认弹窗：确认按钮不默认聚焦，授权信息逐项列出', () => {
  // 描述段落携带 autofocus，确认按钮本身不挂 autoFocus。
  // UI 审计 T3：13px 档统一为 text-sm。
  assert.match(panelSource, /<p autoFocus className="text-sm leading-relaxed text-mist-600">/)
  assert.doesNotMatch(panelSource, /<Button[^>]*autoFocus/)
  assert.match(panelSource, /确认申请/)
  assert.match(panelSource, /selectedWorks\.map/)
})

test('fail-closed：清单绑定失效不是单次重试可恢复，提供重新发起授权入口', () => {
  // 与后端 409 grant_manifest_mismatch 对齐：明确告知重试无效并回到重新勾选/申请。
  assert.match(panelSource, /state\.errorCode === 'grant_manifest_mismatch'/)
  assert.match(panelSource, /重试不会通过/)
  assert.match(panelSource, /重新发起授权/)
  assert.match(panelSource, /const restartGrant = \(\) => \{\s*\/\/[^\n]*\n\s*setGrant\(null\)\s*setItems\(\{\}\)/)
  // 重新发起仍走逐项勾选+确认申请，不引入整清单执行。
  assert.doesNotMatch(panelSource, /restartGrant[^\n]*executeItem\(/)
})
