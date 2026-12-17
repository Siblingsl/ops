// DEV-DC02-R1（docs/45 §7.4 / §10.4）：内嵌显示面运行时封装契约。
// 守住：embed.js 按 origin 去重、onerror/8s 超时 reject embed_script_failed、脚本 URL 正确；
// createPhoneBeamElement 挂 ws 属性与尺寸；事件转发与卸载清理；iframe 兜底分支。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

async function withDeviceEmbed(run) {
  const previousDocument = globalThis.document
  const previousSetTimeout = globalThis.setTimeout
  const previousClearTimeout = globalThis.clearTimeout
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
    const mod = await server.ssrLoadModule('/lib/device-embed.ts')
    await run(mod)
  } finally {
    await server.close()
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    globalThis.setTimeout = previousSetTimeout
    globalThis.clearTimeout = previousClearTimeout
  }
}

function makeFakeDocument() {
  const scripts = []
  return {
    scripts,
    createElement(tag) {
      return { tagName: tag, src: '', async: true, onload: null, onerror: null }
    },
    head: { appendChild(script) { scripts.push(script) } },
  }
}

function makeFakePhoneBeamElement() {
  const listeners = {}
  return {
    tagName: 'phone-beam',
    attrs: {},
    style: {},
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return this.attrs[key] ?? null },
    addEventListener(type, handler) { (listeners[type] ??= []).push(handler) },
    removeEventListener(type, handler) {
      listeners[type] = (listeners[type] ?? []).filter((item) => item !== handler)
    },
    listeners,
  }
}

test('R1：embed.js 按 origin 去重加载，重复调用只注入一次 script，URL = ${origin}/embed.js', async () => {
  await withDeviceEmbed(async (mod) => {
    const doc = makeFakeDocument()
    globalThis.document = doc

    const first = mod.loadEmbedScript('http://127.0.0.1:8123/?embed=1')
    const second = mod.loadEmbedScript('http://127.0.0.1:8123/?embed=1')
    assert.equal(first, second, '同 origin 必须复用同一份 Promise')
    assert.equal(doc.scripts.length, 1)
    doc.scripts[0].onload()
    await first

    const third = mod.loadEmbedScript('http://127.0.0.1:8124/?embed=1')
    assert.equal(doc.scripts.length, 2, '不同 origin 必须各自注入')
    doc.scripts[1].onload()
    await third

    assert.equal(doc.scripts[0].src, 'http://127.0.0.1:8123/embed.js')
    assert.equal(doc.scripts[1].src, 'http://127.0.0.1:8124/embed.js')
  })
})

test('R1：script onerror 拒绝 embed_script_failed，失败后清缓存允许重试', async () => {
  await withDeviceEmbed(async (mod) => {
    const doc = makeFakeDocument()
    globalThis.document = doc

    const failed = mod.loadEmbedScript('http://127.0.0.1:9001/?embed=1')
    doc.scripts[0].onerror()
    await assert.rejects(failed, (error) => error.code === 'embed_script_failed')

    // 失败清缓存：再调一次会重新注入 script。
    const retry = mod.loadEmbedScript('http://127.0.0.1:9001/?embed=1')
    assert.equal(doc.scripts.length, 2)
    doc.scripts[1].onload()
    await retry
  })
})

test('R1：8s 超时拒绝 embed_script_failed（不依赖真实定时器等待）', async () => {
  await withDeviceEmbed(async (mod) => {
    const doc = makeFakeDocument()
    globalThis.document = doc
    globalThis.setTimeout = (cb) => { cb(); return 0 }
    globalThis.clearTimeout = () => {}

    const timedOut = mod.loadEmbedScript('http://127.0.0.1:9002/?embed=1')
    await assert.rejects(timedOut, (error) => error.code === 'embed_script_failed')
    assert.equal(mod.DEVICE_EMBED_SCRIPT_TIMEOUT_MS, 8_000)
  })
})

test('R1：createPhoneBeamElement 挂 ws 属性、尺寸 100%、display block', async () => {
  await withDeviceEmbed(async (mod) => {
    globalThis.document = {
      createElement: () => makeFakePhoneBeamElement(),
    }
    const el = mod.createPhoneBeamElement('ws://127.0.0.1:8123/ws')
    assert.equal(el.tagName, 'phone-beam')
    assert.equal(el.getAttribute('ws'), 'ws://127.0.0.1:8123/ws')
    assert.equal(el.style.width, '100%')
    assert.equal(el.style.height, '100%')
    assert.equal(el.style.display, 'block')
  })
})

test('R1：DeviceEmbed 转发 ready/stats/ended/error 事件，卸载移除监听与元素', () => {
  const src = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceEmbed.tsx', import.meta.url)), 'utf8')
  for (const type of ['ready', 'stats', 'ended', 'error']) {
    assert.match(src, new RegExp(`handlers\\.${type} =`), `缺 ${type} 事件监听`)
  }
  assert.match(src, /addEventListener\(type, handler\)/, '事件必须挂到元素上')
  assert.match(src, /removeEventListener\(type, handler\)/, '卸载必须移除监听')
  assert.match(src, /removeChild\(el\)/, '卸载必须移除元素')
  assert.match(src, /onReady\?\.\(\(event as CustomEvent<PhoneBeamConfig>\)\.detail\)/, 'ready detail 必须转发给 onReady')
  assert.match(src, /onStats\?\.\(\(event as CustomEvent<PhoneBeamStats>\)\.detail\)/, 'stats detail 必须转发给 onStats')
})

test('R1：iframe 兜底模式渲染 <iframe src={embedUrl} allow="fullscreen">，不挂 <phone-beam>', () => {
  const src = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceEmbed.tsx', import.meta.url)), 'utf8')
  assert.match(src, /embedMode === 'iframe'/)
  assert.match(src, /<iframe/)
  assert.match(src, /src=\{embedUrl\}/)
  assert.match(src, /allow="fullscreen"/)
})

test('R1：DeviceScreen 宿主容器/占位/AI 遮罩契约（不穿透 Shadow DOM）', () => {
  const src = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceScreen.tsx', import.meta.url)), 'utf8')
  assert.match(src, /device-screen-shell--\$\{variant\}/)
  assert.match(src, /DeviceScreenVariant = 'workspace' \| 'dock'/)
  assert.match(src, /device-screen-placeholder/)
  assert.match(src, /device-screen-ai-mask/)
  assert.match(src, /AI 操作中 · 点击人工接管后可手动操作/, '遮罩文案逐字契约')
  assert.match(src, /data-testid="device-screen-shell"/)
  assert.match(src, /embedMode = 'iframe'/, 'P0 口径：默认 iframe，不依赖 `<phone-beam>` 实例')
  // 兜底路径不直接依赖组件实例方法（el.status/key/tap/...）。
  assert.doesNotMatch(src, /el\.(status|key|tap|swipe|text|keyframe|send)/)
})

test('R1：DeviceEmbed 默认 iframe；component 为保留可配置项', () => {
  const src = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceEmbed.tsx', import.meta.url)), 'utf8')
  assert.match(src, /embedMode = 'iframe'/)
  assert.match(src, /embedMode === 'iframe'/)
})
