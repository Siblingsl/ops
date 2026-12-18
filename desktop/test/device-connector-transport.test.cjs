'use strict';

/**
 * DEV-DC01-D1 · PhoneBeamTransport 单测（docs/45 §7.1 / §7.2 / §7.10，§10.3）。
 *
 * 夹具，不是真机；不得用于真机验收。用 Q0 夹具 `mock-runtime.cjs` 注入适配器，
 * 不依赖真实手机；超时口径在测试中注入短毫秒数，验证分类与回调链路。
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');

const {
  PhoneBeamTransport,
  DeviceTransportError,
  EXPECTED_VERSION,
  packagedExePath,
  packagedExe,
  resolveRuntime,
  normalizeDeviceState,
} = require('../.build/device-connector/phonebeam-transport.js');

const mock = require(path.join(__dirname, 'fixtures', 'phonebeam-mock', 'mock-runtime.cjs'));

const FIXTURE_CMD = path.join(__dirname, 'fixtures', 'phonebeam-mock', 'phonebeam-mock.cmd');
const MISSING_EXE = path.join(__dirname, 'fixtures', 'phonebeam-mock', 'does-not-exist.exe');

/** 复刻 phonebeam 包装的 resolveExe 顺序：显式 exe → 环境变量 → PATH 兜底。 */
function makeAdapter(overrides = {}) {
  return {
    listPhoneDevices:
      overrides.listPhoneDevices || (() => Promise.resolve(mock.listDevices())),
    startPhoneBeam:
      overrides.startPhoneBeam ||
      ((platform, opts) => mock.startSession(platform, { serial: opts && opts.serial })),
    resolveExe: (exe) => exe || process.env.PHONEBEAM_EXE || process.env.PHONE_BRIDGE_EXE || 'phonebeam',
  };
}

test('打包态 exe 按 asar.unpacked 路径拼接；开发态 packagedExe 返回 undefined', () => {
  const resources = 'C:\\Users\\test\\AppData\\Local\\ops\\resources';
  const exe = packagedExePath(resources);
  assert.equal(
    exe,
    path.join(resources, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe'),
  );
  // 纯 Node 测试环境下 Electron app 不存在，开发态返回 undefined。
  assert.equal(packagedExe(), undefined);
});

test('resolveRuntime 读取包版本 0.1.2、许可与来源地址', () => {
  const rt = resolveRuntime(FIXTURE_CMD);
  assert.equal(rt.version, EXPECTED_VERSION);
  assert.equal(rt.versionSupported, true);
  assert.equal(rt.license, 'GPL-3.0-only');
  assert.match(rt.sourceUrl, /github\.com\/Siblingsl\/phonebeam/);
  assert.equal(rt.ok, true);
});

test('exe 缺失分类为 missing，ok=false 且路径为空', () => {
  const rt = resolveRuntime(MISSING_EXE);
  assert.equal(rt.source, 'missing');
  assert.equal(rt.ok, false);
  assert.equal(rt.path, '');
});

test('显式覆盖 exe 存在时分类为 override', () => {
  const rt = resolveRuntime(FIXTURE_CMD);
  assert.equal(rt.source, 'override');
  assert.equal(rt.path, FIXTURE_CMD);
  assert.equal(rt.ok, true);
});

test('PHONEBEAM_EXE 指向夹具时分类为 env', () => {
  const prev = process.env.PHONEBEAM_EXE;
  process.env.PHONEBEAM_EXE = FIXTURE_CMD;
  try {
    const rt = resolveRuntime();
    assert.equal(rt.source, 'env');
    assert.equal(rt.path, FIXTURE_CMD);
  } finally {
    if (prev === undefined) delete process.env.PHONEBEAM_EXE;
    else process.env.PHONEBEAM_EXE = prev;
  }
});

test('runtimeStatus 返回 resolveRuntime 结果', async () => {
  const transport = new PhoneBeamTransport({ adapter: makeAdapter(), overrideExe: FIXTURE_CMD });
  const rt = await transport.runtimeStatus();
  assert.equal(rt.source, 'override');
  assert.equal(rt.version, EXPECTED_VERSION);
  assert.equal(transport.name, 'phonebeam');
});

test('listDevices 把夹具设备映射为 DeviceSummary', async () => {
  const transport = new PhoneBeamTransport({ adapter: makeAdapter(), overrideExe: FIXTURE_CMD });
  const devices = await transport.listDevices();
  assert.equal(devices.length, 2);

  const android = devices.find((d) => d.platform === 'android');
  assert.deepEqual(android, {
    platform: 'android',
    externalId: 'MOCK-ANDROID-001',
    name: 'Mock Android Device',
    state: 'device',
    connection: 'usb',
  });

  const ios = devices.find((d) => d.platform === 'ios');
  assert.equal(ios.externalId, 'MOCK-IOS-001');
  assert.equal(ios.state, 'unauthorized');
  assert.equal(ios.connection, 'usb');
});

test('DEV-DC06 D-3：phonebeam 外层状态归一化为契约枚举（iOS usb → device）', async () => {
  assert.equal(normalizeDeviceState('device'), 'device');
  assert.equal(normalizeDeviceState('usb'), 'device');
  assert.equal(normalizeDeviceState('USB'), 'device');
  assert.equal(normalizeDeviceState('unauthorized'), 'unauthorized');
  assert.equal(normalizeDeviceState('unpaired'), 'unpaired');
  assert.equal(normalizeDeviceState('offline'), 'offline');
  assert.equal(normalizeDeviceState('recovery'), 'unknown');
  assert.equal(normalizeDeviceState(undefined), 'unknown');

  const adapter = makeAdapter({
    listPhoneDevices: () => Promise.resolve({
      devices: [
        { platform: 'android', id: 'SERIAL-1', name: 'ONEPLUS A6000', state: 'device', connection: 'usb' },
        { platform: 'ios', id: 'UDID-2', name: 'iPhone', state: 'usb', connection: 'usb' },
      ],
    }),
  });
  const transport = new PhoneBeamTransport({ adapter, overrideExe: FIXTURE_CMD });
  const devices = await transport.listDevices();
  assert.equal(devices.find((d) => d.platform === 'ios').state, 'device');
  const allowed = new Set(['device', 'unauthorized', 'unpaired', 'offline', 'unknown']);
  for (const device of devices) assert.ok(allowed.has(device.state), `${device.platform} state 必须在契约枚举内`);
});

test('list 挂起时按列表超时口径拒绝（测试注入 30ms 短超时）', async () => {
  const adapter = makeAdapter({ listPhoneDevices: () => new Promise(() => {}) });
  const transport = new PhoneBeamTransport({ adapter, overrideExe: FIXTURE_CMD, listTimeoutMs: 30 });
  await assert.rejects(() => transport.listDevices(), (err) => {
    assert.ok(err instanceof DeviceTransportError);
    assert.equal(err.code, 'device_list_timeout');
    return true;
  });
});

test('startPhoneBeam reject 透传 stderr 尾部并归类 device_start_failed', async () => {
  const adapter = makeAdapter({
    startPhoneBeam: () => Promise.reject(new Error('stderr tail: adb: no such file or directory')),
  });
  const transport = new PhoneBeamTransport({ adapter, overrideExe: FIXTURE_CMD });
  await assert.rejects(
    () => transport.startSession({ platform: 'android', externalId: 'MOCK-ANDROID-001' }),
    (err) => {
      assert.ok(err instanceof DeviceTransportError);
      assert.equal(err.code, 'device_start_failed');
      assert.match(err.message, /stderr tail: adb/);
      return true;
    },
  );
});

test('startSession 映射 embed/ws/health；onExit 在停止后回调；stopSession 幂等清理句柄', async () => {
  const transport = new PhoneBeamTransport({ adapter: makeAdapter(), overrideExe: FIXTURE_CMD });
  const info = await transport.startSession({ platform: 'android', externalId: 'MOCK-ANDROID-001' });

  assert.equal(info.platform, 'android');
  assert.equal(info.externalId, 'MOCK-ANDROID-001');
  assert.equal(info.deviceName, 'Mock Android Device');
  assert.ok(info.port > 0);
  assert.match(info.embedUrl, /^http:\/\/127\.0\.0\.1:\d+\/\?embed=1$/);
  assert.match(info.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
  assert.match(info.healthUrl, /^http:\/\/127\.0\.0\.1:\d+\/health$/);

  let exitedReason = null;
  transport.onExit(info.sessionId, (reason) => {
    exitedReason = reason;
  });

  await transport.stopSession(info.sessionId);
  assert.equal(exitedReason, 'stopped');

  // 再次 stop 幂等，不抛错。
  await transport.stopSession(info.sessionId);
});

test('start 挂起时按启动超时口径拒绝（测试注入 30ms 短超时）', async () => {
  const adapter = makeAdapter({ startPhoneBeam: () => new Promise(() => {}) });
  const transport = new PhoneBeamTransport({ adapter, overrideExe: FIXTURE_CMD, startTimeoutMs: 30 });
  await assert.rejects(
    () => transport.startSession({ platform: 'ios', externalId: 'MOCK-IOS-001' }),
    (err) => {
      assert.ok(err instanceof DeviceTransportError);
      assert.equal(err.code, 'device_start_timeout');
      return true;
    },
  );
});

test('运行时 exe 缺失时 startSession 拒绝 device_exe_missing', async () => {
  const transport = new PhoneBeamTransport({ adapter: makeAdapter(), overrideExe: MISSING_EXE });
  await assert.rejects(
    () => transport.startSession({ platform: 'android', externalId: 'MOCK-ANDROID-001' }),
    (err) => {
      assert.ok(err instanceof DeviceTransportError);
      assert.equal(err.code, 'device_exe_missing');
      return true;
    },
  );
});
