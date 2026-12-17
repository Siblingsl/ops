'use strict';

/**
 * DEV-DC01-D2 · 运行时自检 / 本地设置 schema / 许可读取 单测（docs/45 §7.2 / §7.7 / §7.8 / §7.10）。
 *
 * 夹具，不是真机；不依赖真实手机与本机 adb/AMDS：命令执行器、文件系统、平台均可注入。
 * 覆盖：设置默认值 / 非法值拒绝 / 损坏文件容错 / 原子写 / 未知字段忽略；
 * runtime 来源分类与脱敏；ADB 各分支；AMDS 各分支；许可读取与缺失兜底；路径脱敏与 stderr 裁剪。
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DeviceSettingsStore,
  defaultSettings,
  normalizeSettings,
  parseSettingsPatch,
  qualityParams,
  SETTINGS_SCHEMA_VERSION,
} = require('../.build/device-connector/settings-store.js');

const {
  runRuntimeCheck,
  getLicenseInfo,
  maskPath,
  tailLines,
  EXPECTED_PHONEBEAM_VERSION,
  RUNTIME_LICENSE,
  RUNTIME_SOURCE_URL,
} = require('../.build/device-connector/runtime-check.js');

const FIXTURE_CMD = path.join(__dirname, 'fixtures', 'phonebeam-mock', 'phonebeam-mock.cmd');
const MISSING_EXE = path.join(__dirname, 'fixtures', 'phonebeam-mock', 'does-not-exist.exe');
const REAL_LICENSE = path.join(__dirname, '..', 'node_modules', 'phonebeam', 'LICENSE');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-device-settings-'));
  return dir;
}

/** 伪命令执行器：按命令名返回预设结果；未登记的命令返回非零退出。 */
function makeRunner(handlers) {
  return {
    async run(command, args) {
      const handler = handlers[command];
      if (!handler) return { code: 1, stdout: '', stderr: `unknown command: ${command}`, timedOut: false };
      return handler(args);
    },
  };
}

// ---------------------------------------------------------------------------
// settings-store：默认值 / 往返 / 非法值 / 损坏 / 未知字段 / 原子写
// ---------------------------------------------------------------------------

test('新设置仓返回 §7.7 默认值（embedMode 默认 iframe，aiConsent/关闭/空闲轮询均 false）', () => {
  const dir = makeTempDir();
  try {
    const store = new DeviceSettingsStore({ dir });
    assert.deepEqual(store.getSettings(), defaultSettings());
    const s = store.getSettings();
    assert.equal(s.enabled, false);
    assert.equal(s.aiConsent, false);
    assert.equal(s.pollWhileIdle, false);
    assert.equal(s.quality, 'balanced');
    assert.equal(s.embedMode, 'iframe');
    assert.equal(s.exePath, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('合法 patch 合并后原子落盘，重新加载往返一致', () => {
  const dir = makeTempDir();
  try {
    const store = new DeviceSettingsStore({ dir });
    const result = store.updateSettings({
      enabled: true,
      quality: 'sharp',
      embedMode: 'component',
      aiConsent: true,
      pollWhileIdle: true,
      exePath: FIXTURE_CMD,
    });
    assert.deepEqual(result.rejected, []);
    assert.equal(result.settings.enabled, true);
    assert.equal(result.settings.quality, 'sharp');
    assert.equal(result.settings.embedMode, 'component');

    const reloaded = new DeviceSettingsStore({ dir });
    assert.deepEqual(reloaded.getSettings(), result.settings);

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.equal(onDisk.schemaVersion, SETTINGS_SCHEMA_VERSION);
    assert.equal(onDisk.quality, 'sharp');
    assert.equal(onDisk.embedMode, 'component');
    assert.ok(!fs.existsSync(`${path.join(dir, 'settings.json')}.tmp`), '临时文件应已 rename 清理');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('非法枚举/类型与未知键被拒绝，不落盘、不污染当前配置', () => {
  const dir = makeTempDir();
  try {
    const store = new DeviceSettingsStore({ dir });
    const result = store.updateSettings({
      quality: 'ultra-hd',
      aiConsent: 'yes',
      enabled: 1,
      pollWhileIdle: null,
      unknownKey: 'x',
      exePath: 123,
    });
    assert.ok(result.rejected.includes('quality'));
    assert.ok(result.rejected.includes('aiConsent'));
    assert.ok(result.rejected.includes('enabled'));
    assert.ok(result.rejected.includes('pollWhileIdle'));
    assert.ok(result.rejected.includes('unknownKey'));
    assert.ok(result.rejected.includes('exePath'));
    assert.deepEqual(Object.keys(result.patch), []);
    assert.deepEqual(result.settings, defaultSettings());

    const patch = parseSettingsPatch({ quality: 'balanced', embedMode: 'iframe', bogus: true });
    assert.deepEqual(patch.patch, { quality: 'balanced', embedMode: 'iframe' });
    assert.deepEqual(patch.rejected, ['bogus']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('损坏的设置文件回默认值，不抛错；schema 版本不匹配也回默认', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, '{ this is not json ', 'utf8');
    const store = new DeviceSettingsStore({ dir });
    assert.deepEqual(store.getSettings(), defaultSettings());

    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 999, enabled: true }), 'utf8');
    assert.deepEqual(new DeviceSettingsStore({ dir }).getSettings(), defaultSettings());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('未知字段读取时忽略，合法字段保留；normalize 容错非对象输入', () => {
  const normalized = normalizeSettings({
    enabled: true,
    quality: 'smooth',
    extraField: 'drop-me',
    aiConsent: false,
    pollWhileIdle: false,
    embedMode: 'iframe',
    exePath: '',
  });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.quality, 'smooth');
  assert.deepEqual(normalizeSettings(null), defaultSettings());
  assert.deepEqual(normalizeSettings([1, 2]), defaultSettings());
  assert.deepEqual(normalizeSettings('oops'), defaultSettings());
});

test('非对象 patch 整份拒绝，不写临时文件', () => {
  const dir = makeTempDir();
  try {
    const store = new DeviceSettingsStore({ dir });
    const result = store.updateSettings('not-an-object');
    assert.deepEqual(result.rejected, ['settings_invalid']);
    assert.deepEqual(result.patch, {});
    assert.deepEqual(result.settings, defaultSettings());
    assert.ok(!fs.existsSync(path.join(dir, 'settings.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('画质预设映射 §7.4 §6 三档参数', () => {
  assert.deepEqual(qualityParams('smooth'), { maxSize: 960, fps: 30, bitRate: 4_000_000 });
  assert.deepEqual(qualityParams('balanced'), { maxSize: 1280, fps: 60, bitRate: 8_000_000 });
  assert.deepEqual(qualityParams('sharp'), { maxSize: 1600, fps: 60, bitRate: 12_000_000 });
});

// ---------------------------------------------------------------------------
// runtime-check：runtime / ADB / AMDS / 许可 / 脱敏
// ---------------------------------------------------------------------------

test('runtime 引用 D1 resolveRuntime：覆盖 exe 分类 override，路径脱敏，许可确认回显', async () => {
  const result = await runRuntimeCheck({
    overrideExe: FIXTURE_CMD,
    licenseAcknowledged: true,
    runner: makeRunner({}),
    platform: 'win32',
  });
  assert.equal(result.runtime.source, 'override');
  assert.equal(result.runtime.ok, true);
  assert.equal(result.runtime.version, EXPECTED_PHONEBEAM_VERSION);
  assert.equal(result.runtime.license, RUNTIME_LICENSE);
  assert.match(result.runtime.sourceUrl, /github\.com\/Siblingsl\/phonebeam/);
  assert.equal(result.runtime.override, true);
  assert.equal(result.runtime.licenseAcknowledged, true);
  assert.notEqual(result.runtime.path, result.runtime.pathMasked);
  assert.ok(result.runtime.pathMasked.includes('…'), '路径中间段应被脱敏');
});

test('runtime exe 缺失分类 missing，路径与脱敏均为空', async () => {
  const result = await runRuntimeCheck({
    overrideExe: MISSING_EXE,
    runner: makeRunner({}),
    platform: 'win32',
  });
  assert.equal(result.runtime.source, 'missing');
  assert.equal(result.runtime.ok, false);
  assert.equal(result.runtime.path, '');
  assert.equal(result.runtime.pathMasked, '');
});

test('ADB 未找到时 state=missing、ok=false，不抛错', async () => {
  const runner = makeRunner({
    where: () => ({ code: 1, stdout: '', stderr: 'INFO: Could not find files for the given pattern(s).', timedOut: false }),
  });
  const result = await runRuntimeCheck({ runner, platform: 'win32' });
  assert.equal(result.adb.state, 'missing');
  assert.equal(result.adb.ok, false);
  assert.equal(result.adb.path, '');
  assert.equal(result.adb.version, '');
  assert.ok(result.adb.detail.length > 0);
});

test('ADB 定位与版本查询成功时 ok=true，版本号解析、路径脱敏', async () => {
  const adbPath = 'C:\\Users\\tester\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe';
  const runner = makeRunner({
    where: () => ({ code: 0, stdout: `${adbPath}\r\n`, stderr: '', timedOut: false }),
    [adbPath]: () => ({
      code: 0,
      stdout: 'Android Debug Bridge version 1.0.41\nVersion 34.0.5-11335855',
      stderr: '',
      timedOut: false,
    }),
  });
  const result = await runRuntimeCheck({ runner, platform: 'win32' });
  assert.equal(result.adb.ok, true);
  assert.equal(result.adb.state, 'ok');
  assert.equal(result.adb.path, adbPath);
  assert.equal(result.adb.version, '1.0.41');
  assert.notEqual(result.adb.path, result.adb.pathMasked);
  assert.ok(result.adb.pathMasked.includes('…'));
});

test('ADB 版本命令失败归入 missing 并附 stderr 尾部', async () => {
  const adbPath = 'C:\\tools\\adb.exe';
  const runner = makeRunner({
    where: () => ({ code: 0, stdout: `${adbPath}\r\n`, stderr: '', timedOut: false }),
    [adbPath]: () => ({ code: 1, stdout: '', stderr: 'adb: cannot connect to daemon', timedOut: false }),
  });
  const result = await runRuntimeCheck({ runner, platform: 'win32' });
  assert.equal(result.adb.ok, false);
  assert.equal(result.adb.state, 'missing');
  assert.deepEqual(result.adb.stderrTail, ['adb: cannot connect to daemon']);
});

test('AMDS 非 Windows 返回 not_applicable', async () => {
  const result = await runRuntimeCheck({ runner: makeRunner({}), platform: 'darwin' });
  assert.equal(result.amds.state, 'not_applicable');
  assert.equal(result.amds.ok, false);
});

test('AMDS 服务运行中返回 ok；服务缺失但目录存在返回 missing；均无返回 not_installed', async () => {
  const supportDir = 'C:\\Program Files\\Common Files\\Apple\\Mobile Device Support';
  const fsExists = (p) => p === supportDir;

  const running = makeRunner({
    sc: () => ({ code: 0, stdout: 'STATE : 4 RUNNING\n', stderr: '', timedOut: false }),
  });
  const okResult = await runRuntimeCheck({ runner: running, platform: 'win32', fsExists, programFiles: 'C:\\Program Files' });
  assert.equal(okResult.amds.state, 'ok');
  assert.equal(okResult.amds.ok, true);

  const noService = makeRunner({
    sc: () => ({ code: 1060, stdout: '', stderr: 'The specified service does not exist.', timedOut: false }),
  });
  const missingResult = await runRuntimeCheck({ runner: noService, platform: 'win32', fsExists, programFiles: 'C:\\Program Files' });
  assert.equal(missingResult.amds.state, 'missing');
  assert.equal(missingResult.amds.ok, false);

  const absentResult = await runRuntimeCheck({
    runner: noService,
    platform: 'win32',
    fsExists: () => false,
    programFiles: 'C:\\Program Files',
  });
  assert.equal(absentResult.amds.state, 'not_installed');
  assert.equal(absentResult.amds.ok, false);
});

test('许可读取随包 LICENSE：found=true、全文非空、GPL-3.0-only、源码 URL、未修改声明', () => {
  const info = getLicenseInfo({ candidates: [REAL_LICENSE] });
  assert.equal(info.found, true);
  assert.equal(info.name, 'PhoneBeam');
  assert.equal(info.version, EXPECTED_PHONEBEAM_VERSION);
  assert.equal(info.license, RUNTIME_LICENSE);
  assert.equal(info.sourceUrl, RUNTIME_SOURCE_URL);
  assert.equal(info.modified, false);
  assert.ok(info.text.length > 0);
  assert.match(info.text, /GNU GENERAL PUBLIC LICENSE/);
});

test('许可文件缺失返回 found=false 与可用说明，不抛错', () => {
  const missing = getLicenseInfo({ candidates: [path.join(os.tmpdir(), 'no-such-phonebeam-LICENSE')] });
  assert.equal(missing.found, false);
  assert.equal(missing.text, '');
  assert.ok(missing.message && missing.message.length > 0);
  assert.equal(missing.license, RUNTIME_LICENSE);
});

test('maskPath 空路径与短路径保持原样，长路径中间段脱敏', () => {
  assert.equal(maskPath(''), '');
  assert.equal(maskPath('C:\\phonebeam.exe'), 'C:\\phonebeam.exe');
  const long = 'C:\\Users\\tester\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe';
  const masked = maskPath(long);
  assert.notEqual(masked, long);
  assert.ok(masked.includes('…'));
  assert.ok(masked.endsWith('platform-tools/adb.exe'));
});

test('tailLines 限制行数与每行长度', () => {
  const longLine = 'x'.repeat(300);
  const input = [longLine, 'second line', 'third', 'fourth'].join('\n');
  const lines = tailLines(input, 2, 200);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'third');
  assert.ok(lines[1].length <= 201);
});
