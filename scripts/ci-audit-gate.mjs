#!/usr/bin/env node
// F-05 CI 依赖审计门禁（docs/28 §8.4 / §8.11）。
//
// 设计口径（诚实、非假绿）：
//   1. 生产依赖审计（--prod）：high / critical 一律阻断，不做任何 advisory 豁免；
//   2. 全量审计：仅允许 KNOWN_ALLOWLIST 中登记的、明确追踪的 dev/工具链遗留 advisory
//      按 GHSA 精确匹配通过；其余 high / critical 一律阻断；
//   3. allowlist 过期校验：登记的 GHSA 若本次审计不再上报，判为 stale 并失败，
//      要求从 allowlist 移除，避免白名单长期漂移；
//   4. 审计输出无法解析 / 工具不可用 → 失败（不能用吞错或退出 0 假装清零）。
//
// 用法：
//   node scripts/ci-audit-gate.mjs --workspace renderer --prod
//   node scripts/ci-audit-gate.mjs --workspace desktop --prod
//   node scripts/ci-audit-gate.mjs --workspace desktop --allow-ghsa GHSA-rwwr-mcmf-whxp
//
// 退出码：0 = 通过；1 = 门禁失败（阻断级漏洞 / stale allowlist）；2 = 用法或配置错误。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_FAIL_ON = ['high', 'critical'];
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

// KNOWN_ALLOWLIST：dev / 构建工具链遗留 advisory 的显式登记台账。
// 仅当 `--allow-ghsa` 命中本台账条目时才允许豁免；CLI 传入未登记的 GHSA 直接拒绝。
// 每条必须写明：受影响包、脆弱区间、登记日期、遗留原因与对应文档。
export const KNOWN_ALLOWLIST = [
  {
    ghsa: 'GHSA-rwwr-mcmf-whxp',
    module: 'plist',
    vulnerable: '<5.0.1',
    added: '2026-12-23',
    scope:
      'dev / Electron Forge 工具链传递依赖，不随应用分发；当前 @electron/packager 20.3.0 ' +
      '与 plist >=5.0.1（5.2.2/6.0.1，纯 ESM、无 default 导出）ESM 默认导入不兼容，' +
      '无法在不升级 Forge 大版本前提下本地消除；待上游 @electron-forge/cli / ' +
      '@electron/packager 携带兼容 plist 版本后再 override。',
    doc: 'docs/28 §8.7.2、§8.10',
  },
];

// parseArgs 解析 CLI 参数（无第三方依赖）。
export function parseArgs(argv) {
  const out = {
    workspace: null,
    prod: false,
    allowGhsa: [],
    registry: DEFAULT_REGISTRY,
    failOn: DEFAULT_FAIL_ON,
    rawJson: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--workspace':
        out.workspace = argv[++i];
        break;
      case '--prod':
        out.prod = true;
        break;
      case '--allow-ghsa':
        out.allowGhsa = (argv[++i] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      case '--registry':
        out.registry = argv[++i];
        break;
      case '--fail-on':
        out.failOn = (argv[++i] || '')
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        break;
      case '--json':
        out.rawJson = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return out;
}

// normalizeAdvisory 统一单条 advisory 结构（兼容 advisories 为对象或数组）。
function normalizeAdvisory(id, adv) {
  const findings = (adv.findings ?? []).flatMap((f) =>
    (f.paths ?? []).map((p) => ({ version: f.version ?? 'unknown', path: p })),
  );
  return {
    id: String(adv.id ?? id),
    ghsa: adv.github_advisory_id ?? null,
    module: adv.module_name ?? 'unknown',
    severity: String(adv.severity ?? 'unknown').toLowerCase(),
    vulnerable: adv.vulnerable_versions ?? adv.patched_versions ?? '',
    title: adv.title ?? '',
    findings,
  };
}

// normalizeAudit 把 `pnpm audit --json` 输出归一化为 { advisories, counts }。
export function normalizeAudit(json) {
  const raw = json.advisories ?? {};
  const advisories = Array.isArray(raw)
    ? raw.map((adv, idx) => normalizeAdvisory(String(idx), adv))
    : Object.entries(raw).map(([id, adv]) => normalizeAdvisory(id, adv));
  const counts = json.metadata?.vulnerabilities ?? {};
  return { advisories, counts };
}

// decide 按 allowlist 与 fail-on 阈值分类。
// 返回 { pass, blocking, allowed, stale, informational }。
export function decide(audit, { allowGhsa = [], failOn = DEFAULT_FAIL_ON } = {}) {
  const allowedSet = new Set(allowGhsa.filter(Boolean));
  const reportedGhsa = new Set(audit.advisories.map((a) => a.ghsa).filter(Boolean));

  // 校验：CLI 申请豁免的 GHSA 必须在 KNOWN_ALLOWLIST 台账内。
  const registry = new Set(KNOWN_ALLOWLIST.map((e) => e.ghsa));
  for (const ghsa of allowedSet) {
    if (!registry.has(ghsa)) {
      throw new Error(`GHSA ${ghsa} 未在 KNOWN_ALLOWLIST 台账登记，禁止豁免`);
    }
  }

  const blocking = [];
  const allowed = [];
  const informational = [];
  for (const a of audit.advisories) {
    if (a.ghsa && allowedSet.has(a.ghsa)) {
      allowed.push(a);
      continue;
    }
    if (failOn.includes(a.severity)) {
      blocking.push(a);
    } else {
      informational.push(a);
    }
  }

  // stale：登记的豁免项本次审计已不再上报（可能已修复），须从 allowlist 移除。
  const stale = [...allowedSet].filter((g) => !reportedGhsa.has(g));

  return {
    pass: blocking.length === 0 && stale.length === 0,
    blocking,
    allowed,
    stale,
    informational,
  };
}

function registryEntry(ghsa) {
  return KNOWN_ALLOWLIST.find((e) => e.ghsa === ghsa) ?? null;
}

function formatAdvisory(a, label) {
  const paths = a.findings.map((f) => `        ${f.module ?? a.module}@${f.version} → ${f.path}`).join('\n');
  const entry = registryEntry(a.ghsa);
  const lines = [
    `  [${label}] ${a.module}${a.vulnerable ? ` ${a.vulnerable}` : ''}`,
    `      severity: ${a.severity} | GHSA: ${a.ghsa ?? '—'}`,
    `      title: ${a.title}`,
  ];
  if (paths) lines.push(paths);
  if (entry) {
    lines.push(`      遗留原因: ${entry.scope}`);
    lines.push(`      文档: ${entry.doc}`);
  }
  return lines.join('\n');
}

// runGate 执行一次审计门禁；返回退出码。
export function runGate(args) {
  if (!args.workspace) {
    console.error('错误：必须指定 --workspace <目录>');
    return 2;
  }
  const workspace = path.resolve(args.workspace);
  if (!fs.existsSync(workspace)) {
    console.error(`错误：工作目录不存在：${workspace}`);
    return 2;
  }

  const auditArgs = ['audit', '--json', `--registry=${args.registry}`];
  if (args.prod) auditArgs.push('--prod');

  const run = spawnSync('pnpm', auditArgs, {
    cwd: workspace,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  if (run.error) {
    console.error(`错误：无法启动 pnpm：${run.error.message}`);
    return 1;
  }

  const stdout = (run.stdout ?? '').trim();
  const stderr = (run.stderr ?? '').trim();
  if (!stdout) {
    console.error('错误：pnpm audit 无 JSON 输出（stderr 如下）：');
    if (stderr) console.error(stderr);
    return 1;
  }

  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    console.error('错误：pnpm audit 输出无法解析为 JSON：');
    console.error(stdout.slice(0, 2000));
    return 1;
  }

  if (args.rawJson) console.log(JSON.stringify(json, null, 2));

  const audit = normalizeAudit(json);
  let decision;
  try {
    decision = decide(audit, { allowGhsa: args.allowGhsa, failOn: args.failOn });
  } catch (err) {
    console.error(`错误：${err.message}`);
    return 2;
  }

  const c = audit.counts;
  console.log(`== 审计门禁：${path.basename(workspace)}${args.prod ? '（生产依赖）' : '（全量）'} ==`);
  console.log(
    `  计数：info=${c.info ?? 0} low=${c.low ?? 0} moderate=${c.moderate ?? 0} high=${c.high ?? 0} critical=${c.critical ?? 0}`,
  );

  for (const a of decision.blocking) console.log(formatAdvisory(a, 'BLOCKING'));
  for (const a of decision.allowed) console.log(formatAdvisory(a, 'ALLOWED-KNOWN'));
  for (const g of decision.stale) {
    console.log(`  [STALE] GHSA ${g} 已不在本次审计上报中；请从 allowlist 移除（可能已修复）。`);
  }
  for (const a of decision.informational) {
    console.log(formatAdvisory(a, 'INFO（低于阻断阈值）'));
  }

  if (decision.pass) {
    console.log(
      decision.allowed.length > 0
        ? `  结果：通过（${decision.allowed.length} 条已知遗留豁免已显式登记，无新增阻断级漏洞）。`
        : '  结果：通过（无 high / critical 漏洞）。',
    );
    return 0;
  }

  console.error('  结果：失败（存在阻断级漏洞或 stale allowlist，详见上文）。');
  return 1;
}

// 直接执行（被 import 为模块时不自动跑）。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`错误：${err.message}`);
    process.exit(2);
  }
  process.exit(runGate(args));
}
