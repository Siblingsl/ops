// F-05 CI audit gate 单测（Node 内置 test，无第三方依赖）。
// 运行：node --test scripts/ci-audit-gate.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArgs, normalizeAudit, decide, KNOWN_ALLOWLIST } from './ci-audit-gate.mjs';

const PLIST_GHSA = 'GHSA-rwwr-mcmf-whxp';

function auditJson(advisories) {
  return { advisories, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } };
}

function adv({ ghsa, module, severity, version = '3.1.1', path = '.>pkg>plist' }) {
  return {
    id: String(Math.floor(Math.random() * 1e9)),
    github_advisory_id: ghsa,
    module_name: module,
    severity,
    vulnerable_versions: '<5.0.1',
    title: `${module} advisory`,
    findings: [{ version, paths: [path] }],
  };
}

test('parseArgs：默认值与 --prod / --allow-ghsa / --fail-on 解析', () => {
  const args = parseArgs(['--workspace', 'desktop', '--prod', '--allow-ghsa', `${PLIST_GHSA},GHSA-x`]);
  assert.equal(args.workspace, 'desktop');
  assert.equal(args.prod, true);
  assert.deepEqual(args.allowGhsa, [PLIST_GHSA, 'GHSA-x']);
  assert.deepEqual(args.failOn, ['high', 'critical']);
  assert.equal(args.registry, 'https://registry.npmjs.org');

  const custom = parseArgs(['--workspace', 'renderer', '--fail-on', 'critical']);
  assert.deepEqual(custom.failOn, ['critical']);

  assert.throws(() => parseArgs(['--bogus']), /未知参数/);
});

test('normalizeAudit：空审计与单条 advisory 归一化', () => {
  const empty = normalizeAudit(auditJson({}));
  assert.equal(empty.advisories.length, 0);

  const one = normalizeAudit(auditJson({ '1': adv({ ghsa: PLIST_GHSA, module: 'plist', severity: 'high' }) }));
  assert.equal(one.advisories.length, 1);
  const a = one.advisories[0];
  assert.equal(a.ghsa, PLIST_GHSA);
  assert.equal(a.module, 'plist');
  assert.equal(a.severity, 'high');
  assert.equal(a.findings[0].version, '3.1.1');
  assert.equal(a.findings[0].path, '.>pkg>plist');
});

test('decide：空审计通过', () => {
  const d = decide(normalizeAudit(auditJson({})));
  assert.equal(d.pass, true);
  assert.equal(d.blocking.length, 0);
  assert.equal(d.allowed.length, 0);
  assert.equal(d.stale.length, 0);
});

test('decide：已登记的 plist 高危可豁免通过', () => {
  const audit = normalizeAudit(auditJson({ '1': adv({ ghsa: PLIST_GHSA, module: 'plist', severity: 'high' }) }));
  const d = decide(audit, { allowGhsa: [PLIST_GHSA] });
  assert.equal(d.pass, true);
  assert.equal(d.blocking.length, 0);
  assert.equal(d.allowed.length, 1);
  assert.equal(d.stale.length, 0);
});

test('decide：新增未登记高危必须阻断（不能被宽泛忽略）', () => {
  const audit = normalizeAudit(
    auditJson({
      '1': adv({ ghsa: PLIST_GHSA, module: 'plist', severity: 'high' }),
      '2': adv({ ghsa: 'GHSA-new-0001', module: 'lodash', severity: 'critical', version: '4.17.21', path: '.>lodash' }),
    }),
  );
  const d = decide(audit, { allowGhsa: [PLIST_GHSA] });
  assert.equal(d.pass, false);
  assert.equal(d.blocking.length, 1);
  assert.equal(d.blocking[0].module, 'lodash');
  assert.equal(d.blocking[0].ghsa, 'GHSA-new-0001');
  assert.equal(d.allowed.length, 1);
});

test('decide：仅 moderate 属于信息项，不阻断', () => {
  const audit = normalizeAudit(auditJson({ '1': adv({ ghsa: 'GHSA-mod-0001', module: 'semver', severity: 'moderate' }) }));
  const d = decide(audit, { allowGhsa: [] });
  assert.equal(d.pass, true);
  assert.equal(d.informational.length, 1);
  assert.equal(d.blocking.length, 0);
});

test('decide：allowlist 中登记但本次未上报的 GHSA 判 stale 并失败', () => {
  const audit = normalizeAudit(auditJson({}));
  const d = decide(audit, { allowGhsa: [PLIST_GHSA] });
  assert.equal(d.pass, false);
  assert.deepEqual(d.stale, [PLIST_GHSA]);
});

test('decide：未在 KNOWN_ALLOWLIST 台账登记的 GHSA 禁止豁免并抛错', () => {
  const audit = normalizeAudit(auditJson({ '1': adv({ ghsa: 'GHSA-unknown-0001', module: 'foo', severity: 'high' }) }));
  assert.throws(() => decide(audit, { allowGhsa: ['GHSA-unknown-0001'] }), /未在 KNOWN_ALLOWLIST 台账登记/);
});

test('KNOWN_ALLOWLIST：plist 条目字段齐全（包、区间、日期、原因、文档）', () => {
  const entry = KNOWN_ALLOWLIST.find((e) => e.ghsa === PLIST_GHSA);
  assert.ok(entry);
  assert.equal(entry.module, 'plist');
  assert.match(entry.vulnerable, /<5\.0\.1/);
  assert.ok(entry.added, '缺少登记日期');
  assert.ok(entry.scope, '缺少遗留原因');
  assert.ok(entry.doc, '缺少文档引用');
});
