#!/usr/bin/env node
/**
 * DEV-DC00 打包自检（docs/45 §7.10 / §2.5 P0-11）。
 *
 * 校验 electron-forge 打包产物中 phonebeam 运行时是否随包解包：
 *   1. resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe 存在；
 *   2. 该 exe 的 SHA-256 与开发态 node_modules/phonebeam/npm/bin/phonebeam.exe 一致；
 *   3. LICENSE 随包存在（GPL-3.0-only 分发义务）；
 *   4. 附带校验 npm/index.js、package.json 随包存在。
 *
 * 任一检查失败 → 退出码 1；全部通过 → 退出码 0。
 * 用法：cd desktop; pnpm package; node scripts/verify-package.cjs
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const desktopRoot = path.join(__dirname, '..');
const outRoot = path.join(desktopRoot, 'out');
const productName = 'OPS Desktop';

/** 定位打包产物目录（out/<productName>-win32-x64）。 */
function locatePackageDir() {
  if (!fs.existsSync(outRoot)) {
    return { dir: null, reason: `打包产物目录不存在：${outRoot}（请先运行 pnpm package）` };
  }
  const candidates = fs.readdirSync(outRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((n) => n.endsWith('-win32-x64'));
  if (candidates.length === 0) {
    return { dir: null, reason: `out/ 下未找到 *-win32-x64 产物目录` };
  }
  if (candidates.length > 1) {
    return { dir: null, reason: `out/ 下存在多个 *-win32-x64 目录：${candidates.join(', ')}` };
  }
  return { dir: path.join(outRoot, candidates[0]), reason: null };
}

function sha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function main() {
  const failures = [];
  const notes = [];

  const { dir: pkgDir, reason } = locatePackageDir();
  if (!pkgDir) {
    console.error(`[verify-package] 失败：${reason}`);
    process.exit(1);
  }
  console.log(`[verify-package] 打包产物目录：${pkgDir}`);

  const unpackedRoot = path.join(
    pkgDir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'phonebeam'
  );
  const devRoot = path.join(desktopRoot, 'node_modules', 'phonebeam');

  const relFiles = [
    'npm/bin/phonebeam.exe',
    'npm/index.js',
    'npm/embed.js',
    'npm/embed.d.ts',
    'package.json',
    'LICENSE',
  ];

  for (const rel of relFiles) {
    const packed = path.join(unpackedRoot, rel);
    const dev = path.join(devRoot, rel);
    if (!fs.existsSync(packed)) {
      failures.push(`随包文件缺失：${rel}`);
      continue;
    }
    if (!fs.existsSync(dev)) {
      failures.push(`开发态文件缺失：${rel}（无法比对哈希）`);
      continue;
    }
    if (rel === 'npm/bin/phonebeam.exe') {
      const packedHash = sha256(packed);
      const devHash = sha256(dev);
      notes.push(`phonebeam.exe 大小：${fs.statSync(packed).size} 字节`);
      notes.push(`phonebeam.exe SHA-256（随包）：${packedHash}`);
      notes.push(`phonebeam.exe SHA-256（开发态）：${devHash}`);
      if (packedHash !== devHash) {
        failures.push(`exe SHA-256 不一致：随包 ${packedHash} != 开发态 ${devHash}`);
      }
    }
  }

  // LICENSE 必须是非空文本（GPL 全文义务）。
  const packedLicense = path.join(unpackedRoot, 'LICENSE');
  if (fs.existsSync(packedLicense)) {
    const stat = fs.statSync(packedLicense);
    if (stat.size < 100) {
      failures.push(`LICENSE 体积异常：${stat.size} 字节，疑似非许可证全文`);
    }
    notes.push(`LICENSE 大小：${stat.size} 字节`);
  }

  for (const note of notes) {
    console.log(`[verify-package] ${note}`);
  }

  if (failures.length > 0) {
    console.error('[verify-package] 校验未通过：');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log('[verify-package] 全部通过：phonebeam 0.1.17 运行时已随包解包，exe 哈希一致，LICENSE 随包。');
  process.exit(0);
}

main();
