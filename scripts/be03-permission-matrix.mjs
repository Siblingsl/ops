'use strict';
// ============================================================================
// 【已退役 / DEPRECATED】scripts/be03-permission-matrix.mjs
//
// 本脚本是 BE-03 权限矩阵的旧版静态清单生成器：只解析 server.go 的路由注册与
// handler 体文本标记，其提交的清单长期漂移，PERMISSION_MARKERS 也不含新 helper
// 守卫；该脚本不在 CI 守卫中调用（CI 实际调用 check-route-permissions.mjs --check）。
//
// 自 W18 起退役：不要再用本脚本重生成 docs/acceptance/be03-permission-matrix.json/.md，
// 以免误用把权限清单回退到旧口径。
//
// 当前权威检查器（CI e2e job 实际调用）：
//   scripts/check-route-permissions.mjs
//     --check  与入库清单逐条 diff（默认；CI 守卫，漂移退出码 1）
//     --write  按 HEAD 源码全量重算并写 docs/acceptance/route-permissions.json
//
// 为兼容历史命令（`node scripts/be03-permission-matrix.mjs [--check]`），本文件
// 保留为薄委托层：不产出旧格式清单，直接把调用转发给当前权威检查器，退出码透传。
// 旧产物 docs/acceptance/be03-permission-matrix.json/.md 为历史残留，是否删除另立任务，
// 本脚本不再维护、不再覆盖它们。
// ============================================================================

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const checker = path.join(__dirname, 'check-route-permissions.mjs');

// 旧脚本只有 `--check` 与「无参=写旧格式产物」两种模式。退役后不再自动写任何旧格式
// 文件：无论是否带 `--check`，一律走只读 `--check` 核对，避免误用写出过期清单。
const mode = '--check';

console.error('[be03] 本旧版权限矩阵脚本已退役；权威检查器为 scripts/check-route-permissions.mjs。');
console.error('[be03] 详见本文件头注；旧格式产物 docs/acceptance/be03-permission-matrix.json/.md 不再维护。');

const res = spawnSync(process.execPath, [checker, mode], { stdio: 'inherit' });
process.exit(res.status === null ? 1 : res.status);
