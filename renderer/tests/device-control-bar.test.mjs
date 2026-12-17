// DEV-DC02-R2（docs/45 §8.3.B / §8.3.F / §8.4 / §8.5 / §10.4）：
// 设备控制条纯函数 + 源码守卫。
// 守住：平台键差异（iOS 隐藏 Android 独占键）、WS 兜底动作白名单、无批量入口、testid 契约。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

async function withControlBridge(run) {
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
    const mod = await server.ssrLoadModule('/pages/agent/devices/control-bridge.ts')
    const embed = await server.ssrLoadModule('/lib/device-embed.ts')
    await run(mod, embed)
  } finally {
    await server.close()
  }
}

const controlBarSrc = readFileSync(
  fileURLToPath(new URL('../pages/agent/DeviceControlBar.tsx', import.meta.url)),
  'utf8',
)

test('R2：Android 可见键覆盖导航/音量/系统/辅助分组', async () => {
  await withControlBridge((mod) => {
    const keys = mod.visibleControlKeys('android').map((item) => item.key)
    for (const key of ['home', 'back', 'recents', 'power', 'volume_up', 'volume_down', 'mute', 'notifications', 'quick_settings', 'rotate', 'text', 'screenshot', 'fullscreen', 'keyframe']) {
      assert.ok(keys.includes(key), `Android 应包含 ${key}`)
    }
    // keyboard/wake/paste 为 iOS 辅助键，Android 不展示。
    for (const key of ['keyboard', 'wake', 'paste']) {
      assert.equal(keys.includes(key), false, `Android 不应显示 ${key}`)
    }
  })
})

test('R2：iOS 隐藏静音/旋转/通知栏/快捷设置，显示唤醒/粘贴/键盘', async () => {
  await withControlBridge((mod) => {
    const keys = mod.visibleControlKeys('ios').map((item) => item.key)
    for (const key of ['mute', 'rotate', 'notifications', 'quick_settings']) {
      assert.equal(keys.includes(key), false, `iOS 不应显示 ${key}`)
      assert.equal(mod.isAndroidOnlyControlKey(key), true)
    }
    for (const key of ['wake', 'keyboard', 'paste']) {
      assert.ok(keys.includes(key), `iOS 应显示 ${key}`)
    }
    // 主页/返回两端通用。
    for (const key of ['home', 'back']) {
      assert.ok(keys.includes(key), `iOS 应保留 ${key}`)
    }
  })
})

test('R2：系统键映射 WS `{type:"key", name}`；辅助动作（文本/截图/全屏/刷新）不走此映射', async () => {
  await withControlBridge((mod) => {
    for (const key of ['home', 'back', 'recents', 'power', 'volume_up', 'volume_down', 'mute', 'notifications', 'quick_settings', 'rotate', 'keyboard', 'wake', 'paste']) {
      assert.deepEqual(mod.controlSystemAction(key), { type: 'key', name: key }, `${key} 应映射为 key 动作`)
    }
    for (const key of ['text', 'screenshot', 'fullscreen', 'keyframe']) {
      assert.equal(mod.controlSystemAction(key), null, `${key} 不是系统键动作`)
    }
  })
})

test('R2：系统键全部在 R1 WS 动作白名单内；动作类型可被白名单校验通过', async () => {
  await withControlBridge((mod, embed) => {
    for (const item of mod.CONTROL_KEY_META) {
      if (!item.system) continue
      assert.ok(embed.DEVICE_KEY_NAMES.includes(item.key), `${item.key} 应在 R1 键名白名单`)
      const action = mod.controlSystemAction(item.key)
      assert.ok(action, '系统键动作非空')
      assert.equal(embed.isValidDeviceInputAction(action), true, `${item.key} 动作应通过白名单`)
    }
    assert.equal(embed.isValidDeviceInputAction({ type: 'mouse' }), false)
  })
})

test('R2：控制条 testid 与状态条契约齐全；无「全部/批量」入口', () => {
  for (const testid of ['device-control-bar', 'device-control-state', 'device-control-detail']) {
    assert.match(controlBarSrc, new RegExp(`data-testid="${testid}"`), `缺少 ${testid}`)
  }
  assert.match(controlBarSrc, /data-testid=\{`device-control-\$\{item\.key\}`\}/)
  assert.doesNotMatch(controlBarSrc, /全部确认|批量确认|全部执行|批量执行|自动确认|全部接管/)
})

test('R2：图标映射覆盖全部登记键位，无缺项', async () => {
  await withControlBridge((mod) => {
    const registered = new Set(mod.CONTROL_KEY_META.map((item) => item.key))
    const iconKeys = [...controlBarSrc.matchAll(/^\s{2}(\w+): \w+,/gm)].map((match) => match[1])
    for (const key of registered) {
      assert.ok(iconKeys.includes(key), `缺少 ${key} 图标`)
    }
  })
})
