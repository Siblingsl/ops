/**
 * DEV-DC06-RT 打包态真机验收 harness 公共辅助（docs/45 §10.6 R-12）。
 *
 * 与 dev/rt-common.cjs 同源：路径解析、标识脱敏、证据落盘、phonebeam 进程枚举。
 * 不注入任何 mock 夹具；打包态真实运行时从 resources/app.asar.unpacked 启动。
 *
 * 脱敏口径：serial/UDID 截断，证据中不得出现完整标识。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const RENDERER = path.join(REPO_ROOT, 'renderer');
const DESKTOP = path.join(REPO_ROOT, 'desktop');
const EVID_ROOT = path.resolve(__dirname, 'evidence');

/** 打包产物（pnpm package / electron-forge package 输出）。 */
const PACKAGED_DIR = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64');
const PACKAGED_EXE = path.join(PACKAGED_DIR, 'OPS Desktop.exe');
const PACKAGED_PHONEBEAM_EXE = path.join(
  PACKAGED_DIR,
  'resources',
  'app.asar.unpacked',
  'node_modules',
  'phonebeam',
  'npm',
  'bin',
  'phonebeam.exe',
);

const BUSINESS_ORIGIN = 'ops-desktop://business';
const API_BASE = 'http://localhost:8080';

function maskShort(serial) {
  if (serial == null) return serial;
  const str = String(serial);
  if (str.length <= 6) return str.slice(0, 2) + '…';
  if (str.length === 8) return `${str.slice(0, 4)}…${str.slice(-2)}`;
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

function sanitizeText(text) {
  return String(text)
    .replace(/\b[0-9a-fA-F]{8}\b/g, (m) => maskShort(m))
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, (m) => maskShort(m));
}

function sanitize(value) {
  if (value == null) return value;
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/serial|udid|externalid|deviceid|^id$|device$|device_name/i.test(k) && v != null && typeof v !== 'object') {
        out[k] = maskShort(String(v));
      } else {
        out[k] = sanitize(v);
      }
    }
    return out;
  }
  return value;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(subdir, name, data) {
  const dir = path.join(EVID_ROOT, subdir);
  ensureDir(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(sanitize(data), null, 2) + '\n', 'utf8');
  return file;
}

function writeText(subdir, name, text) {
  const dir = path.join(EVID_ROOT, subdir);
  ensureDir(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, sanitizeText(text), 'utf8');
  return file;
}

/** 枚举 phonebeam.exe 进程（任务名 + PID；PID 属本机临时标识，保留便于对账）。 */
function phonebeamProcesses() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq phonebeam.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    const lines = out.split(/\r?\n/).filter((l) => l.includes('phonebeam.exe'));
    const pids = lines.map((l) => {
      const m = l.match(/"phonebeam\.exe","(\d+)"/);
      return m ? Number(m[1]) : null;
    }).filter(Boolean);
    return { count: pids.length, pids };
  } catch (error) {
    return { count: -1, error: String(error && error.message || error) };
  }
}

function sha256File(file) {
  if (!fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 打包产物基线快照（exe / asar.unpacked phonebeam.exe 是否存在、字节数、sha256、自报版本）。 */
function packagedProductSnapshot() {
  const exeStat = fs.existsSync(PACKAGED_EXE) ? fs.statSync(PACKAGED_EXE) : null;
  const pbStat = fs.existsSync(PACKAGED_PHONEBEAM_EXE) ? fs.statSync(PACKAGED_PHONEBEAM_EXE) : null;
  let phonebeamSelfReport = null;
  if (pbStat) {
    try {
      phonebeamSelfReport = execFileSync(PACKAGED_PHONEBEAM_EXE, ['--version'], { encoding: 'utf8', timeout: 8000 }).trim();
    } catch (error) {
      phonebeamSelfReport = `exe 调用失败：${error && error.message || error}`;
    }
  }
  return {
    packaged_dir: PACKAGED_DIR,
    packaged_exe: {
      exists: !!exeStat,
      bytes: exeStat ? exeStat.size : 0,
      sha256: sha256File(PACKAGED_EXE),
    },
    unpacked_phonebeam_exe: {
      exists: !!pbStat,
      bytes: pbStat ? pbStat.size : 0,
      sha256: sha256File(PACKAGED_PHONEBEAM_EXE),
      self_report: phonebeamSelfReport,
      path: PACKAGED_PHONEBEAM_EXE,
    },
    built_with_api_base: API_BASE,
    business_origin: BUSINESS_ORIGIN,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 解析 @playwright/test（pnpm 布局下 renderer/node_modules 为入口）。 */
function requirePlaywright() {
  return require(path.join(RENDERER, 'node_modules', '@playwright/test'));
}

module.exports = {
  REPO_ROOT,
  RENDERER,
  DESKTOP,
  EVID_ROOT,
  PACKAGED_DIR,
  PACKAGED_EXE,
  PACKAGED_PHONEBEAM_EXE,
  BUSINESS_ORIGIN,
  API_BASE,
  maskShort,
  sanitizeText,
  sanitize,
  writeJson,
  writeText,
  phonebeamProcesses,
  sha256File,
  packagedProductSnapshot,
  sleep,
  requirePlaywright,
};
