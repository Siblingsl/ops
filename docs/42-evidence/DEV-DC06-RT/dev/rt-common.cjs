/**
 * DEV-DC06-RT 真机验收 harness 公共辅助（docs/45 §10.6）。
 *
 * 仅做：路径解析、标识脱敏、证据落盘、phonebeam 进程枚举。
 * 不注入任何 mock 夹具；真实运行时由 desktop/node_modules/phonebeam 解析。
 *
 * 脱敏口径（§10.8）：serial/UDID 一律截断，证据中不得出现完整标识；
 * 8 位十六进制 adb serial：前 4 + … + 后 2；UUID/长标识：前 4 + … + 后 4。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const RENDERER = path.join(REPO_ROOT, 'renderer');
const DESKTOP = path.join(REPO_ROOT, 'desktop');
const EVID_ROOT = path.resolve(__dirname, '..', 'evidence');

/** 浏览器/API 基址；开发态固定指向已运行的 Vite 与本机 API。 */
const BASE_URL = process.env.OPS_DESKTOP_DEV_URL || 'http://localhost:5173';
const API_BASE = process.env.OPS_API_BASE || 'http://127.0.0.1:8080';

function maskShort(serial) {
  if (serial == null) return serial;
  const str = String(serial);
  if (str.length <= 6) return str.slice(0, 2) + '…';
  if (str.length === 8) return `${str.slice(0, 4)}…${str.slice(-2)}`;
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

function sanitizeText(text) {
  return String(text)
    // iOS UDID：8-16 位十六进制（渲染器卡片文本里可能紧贴中文/字母，无 \b 边界，必须先于 8 位片段规则处理）
    .replace(/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}/g, (m) => maskShort(m))
    // 8 位十六进制（adb serial / UDID 片段）
    .replace(/\b[0-9a-fA-F]{8}\b/g, (m) => maskShort(m))
    // UUID：8-4-4-4-12
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, (m) => maskShort(m));
}

/** 递归脱敏对象：deviceId/id/serial/udid/externalId 等键的值截断，文本走正则兜底。 */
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

/** 落盘 JSON 证据（自动脱敏）。 */
function writeJson(subdir, name, data) {
  const dir = path.join(EVID_ROOT, subdir);
  ensureDir(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(sanitize(data), null, 2) + '\n', 'utf8');
  return file;
}

/** 落盘文本证据（自动脱敏）。 */
function writeText(subdir, name, text) {
  const dir = path.join(EVID_ROOT, subdir);
  ensureDir(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, sanitizeText(text), 'utf8');
  return file;
}

/** 枚举 phonebeam.exe 进程（任务名 + PID；PID 属本机临时标识，保留便于对账，不出现在对外截图说明中）。 */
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
  BASE_URL,
  API_BASE,
  maskShort,
  sanitizeText,
  sanitize,
  writeJson,
  writeText,
  phonebeamProcesses,
  sleep,
  requirePlaywright,
};
