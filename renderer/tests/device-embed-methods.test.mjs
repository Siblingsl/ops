// DEV-DC02-R1（docs/45 §7.4 / §8.10 / §10.4）：内嵌组件方法白名单与文本输入契约。
// 守住：按键映射（home/back/recents/… → el.key）、文本 200 字上限与 IME 组合态不提交、
// keyframe、坐标/时长归一化、后备方案 deviceSendInput 动作类型白名单。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

async function withDeviceEmbed(run) {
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
  }
}

function makeFakeElement() {
  const calls = { key: [], tap: [], swipe: [], text: [], keyframe: [] }
  return {
    calls,
    key(name) { calls.key.push(name) },
    tap(x, y) { calls.tap.push([x, y]) },
    swipe(x1, y1, x2, y2, ms) { calls.swipe.push([x1, y1, x2, y2, ms]) },
    text(str) { calls.text.push(str) },
    keyframe() { calls.keyframe.push(true) },
  }
}

test('R1：按键映射白名单：15 个键名逐一 → el.key(name)，非法键名不下发', async () => {
  await withDeviceEmbed((mod) => {
    for (const name of mod.DEVICE_KEY_NAMES) {
      const el = makeFakeElement()
      assert.equal(mod.phoneBeamKey(el, name), true, `白名单键 ${name} 应放行`)
      assert.deepEqual(el.calls.key, [name])
    }
    const bad = makeFakeElement()
    assert.equal(mod.phoneBeamKey(bad, 'homebrew'), false)
    assert.deepEqual(bad.calls.key, [])
    assert.equal(mod.DEVICE_KEY_NAMES.length, 15)
  })
})

test('R1：文本上限 200 字；空串/空白/超长/IME 组合态/非 ASCII 不可提交；下发前截断', async () => {
  await withDeviceEmbed((mod) => {
    const long = 'a'.repeat(201)
    assert.equal(mod.clipDeviceText(long).length, 200)
    assert.equal(mod.isDeviceTextSubmittable('', false), false)
    assert.equal(mod.isDeviceTextSubmittable('   ', false), false)
    assert.equal(mod.isDeviceTextSubmittable(long, false), false)
    assert.equal(mod.isDeviceTextSubmittable('你好', true), false)
    // E-13R UE-13-1：非 ASCII（中文/emoji/全角标点）前置拦截，不可提交；ASCII 通过。
    assert.equal(mod.isDeviceTextSubmittable('你好', false), false)
    assert.equal(mod.isDeviceTextSubmittable('hello 🎉', false), false)
    assert.equal(mod.isDeviceTextSubmittable('你好，世界！', false), false)
    assert.equal(mod.isDeviceTextSubmittable('ＡＢＣ１２３', false), false)
    assert.equal(mod.isDeviceTextSubmittable('hello, World! 1234', false), true)
    assert.equal(mod.isDeviceASCIIOnly('hello, World! 1234'), true)
    assert.equal(mod.isDeviceASCIIOnly('你好'), false)
    assert.equal(mod.DEVICE_TEXT_MAX_LENGTH, 200)

    const el = makeFakeElement()
    mod.phoneBeamText(el, long)
    assert.equal(el.calls.text[0].length, 200)
  })
})

test('R1：刷新关键帧 → el.keyframe()', async () => {
  await withDeviceEmbed((mod) => {
    const el = makeFakeElement()
    mod.phoneBeamKeyframe(el)
    assert.deepEqual(el.calls.keyframe, [true])
  })
})

test('R1：tap/swipe 坐标归一化 0..1（4 位小数），滑动时长 clamp 120–1500ms', async () => {
  await withDeviceEmbed((mod) => {
    const tapEl = makeFakeElement()
    mod.phoneBeamTap(tapEl, 1.4, -0.2)
    assert.deepEqual(tapEl.calls.tap[0], [1, 0])

    const swipeEl = makeFakeElement()
    mod.phoneBeamSwipe(swipeEl, 0.2, 0.9, 0.8, 0.1, 4000)
    assert.deepEqual(swipeEl.calls.swipe[0], [0.2, 0.9, 0.8, 0.1, 1500])

    const shortEl = makeFakeElement()
    mod.phoneBeamSwipe(shortEl, 0.5, 0.5, 0.5, 0.5, 40)
    assert.deepEqual(shortEl.calls.swipe[0][4], 120)
  })
})

test('R1：后备方案动作类型白名单仅 tap/swipe/scroll/text/key/keyframe', async () => {
  await withDeviceEmbed((mod) => {
    assert.deepEqual([...mod.DEVICE_INPUT_ACTION_TYPES], ['tap', 'swipe', 'scroll', 'text', 'key', 'keyframe'])
    for (const type of mod.DEVICE_INPUT_ACTION_TYPES) {
      assert.equal(mod.isValidDeviceInputAction({ type }), true, `${type} 应在白名单内`)
    }
    assert.equal(mod.isValidDeviceInputAction({ type: 'mouse' }), false)
    assert.equal(mod.isValidDeviceInputAction({ type: 'touch' }), false)
    assert.equal(mod.isValidDeviceInputAction({ type: '' }), false)
  })
})

test('R1：平台差异：rotate/mute/notifications/quick_settings 为 Android 独占；keyboard/wake/paste 为 iOS 键', async () => {
  await withDeviceEmbed((mod) => {
    for (const name of mod.DEVICE_ANDROID_ONLY_KEYS) {
      assert.equal(mod.isAndroidOnlyKey(name), true, `${name} 应为 Android 独占`)
    }
    assert.deepEqual([...mod.DEVICE_ANDROID_ONLY_KEYS], ['mute', 'rotate', 'notifications', 'quick_settings'])
    assert.deepEqual([...mod.DEVICE_IOS_KEYS], ['keyboard', 'wake', 'paste'])
    assert.equal(mod.isAndroidOnlyKey('keyboard'), false)
    assert.equal(mod.isAndroidOnlyKey('wake'), false)
    assert.equal(mod.isAndroidOnlyKey('paste'), false)
    // rotate 仍在通用键白名单内（后端按平台拒绝 iOS rotate；UI 在 iOS 隐藏）。
    assert.equal(mod.DEVICE_KEY_NAMES.includes('rotate'), true)
  })
})

test('R1：DeviceTextInput 占位/Enter/Esc/IME/maxLength 契约', () => {
  const src = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceTextInput.tsx', import.meta.url)), 'utf8')
  assert.match(src, /data-testid="device-text-input"/)
  assert.match(src, /data-testid="device-text-send"/)
  assert.match(src, /data-testid="device-text-cancel"/)
  assert.match(src, /输入要发送到手机的文本（≤200 字）/)
  // DEV-DC06 第七轮：Android 与 iOS 真机均实测中文不落字（phonebeam 上游 HID 仅 US 键盘），提示必须双平台写明。
  assert.match(src, /Android\/iOS 仅支持 ASCII 文本，中文请人工粘贴/)
  assert.match(src, /maxLength=\{200\}/)
  assert.match(src, /onCompositionStart/)
  assert.match(src, /onCompositionEnd/)
  assert.match(src, /event.key === 'Escape'/)
  assert.match(src, /event.key === 'Enter' && !composingRef\.current/)
  assert.match(src, /isDeviceTextSubmittable\(value, composingRef\.current\)/)
  // E-13R UE-13-1：非 ASCII 前置拦截与提示。
  assert.match(src, /data-testid="device-text-hint"/)
  assert.match(src, /isDeviceASCIIOnly\(trimmed\)/)
  assert.match(src, /仅支持 ASCII 文本；中文、emoji、全角标点请人工粘贴到手机/)
})
