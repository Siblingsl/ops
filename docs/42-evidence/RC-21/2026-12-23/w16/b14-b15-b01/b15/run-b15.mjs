// W16 B-15 写作质量规则代理回归：多轮稳定性 + 失败/边界样本分析。
// 边界：规则代理（纯函数，不调模型、不发 HTTP）；分数只作信号提示，不替代人工盲评，不冒充人工结论。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT, '..', '..', '..', '..', '..', '..', '..');
const OUT = SCRIPT;
const evalMod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'regression-eval.mjs')).href);
const { loadFixtures, scoreCase } = evalMod;

const { byKey } = loadFixtures();
const GEN_DIR = path.join(ROOT, 'docs', '42-evidence', 'RC-21', '2026-12-22', 'b15-w13', 'round1', 'generated');
const ROUNDS = 3;

function readArchive(fixture) {
  const abs = path.join(ROOT, fixture.source_archive);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
}

// 1) 多轮稳定性：同一批归档基线与 W13 固定生成稿，规则代理复跑 3 轮。
const rounds = { baseline: [], generated: [], variance: [] };
for (let r = 1; r <= ROUNDS; r += 1) {
  const baselineRow = [];
  const generatedRow = [];
  for (const fixture of byKey.values()) {
    const baseMd = readArchive(fixture);
    if (baseMd !== null) {
      const res = scoreCase(fixture, baseMd, 'archive_baseline');
      baselineRow.push({ key: fixture.key, total: res.scores.total, pass: res.pass, skeleton: res.checks.outline_skeleton });
    }
    const genPath = path.join(GEN_DIR, `${fixture.key}.md`);
    if (fs.existsSync(genPath)) {
      const res = scoreCase(fixture, fs.readFileSync(genPath, 'utf8'), 'generated');
      generatedRow.push({ key: fixture.key, total: res.scores.total, pass: res.pass, skeleton: res.checks.outline_skeleton, checks: res.checks });
    }
  }
  rounds.baseline.push({ round: r, cases: baselineRow });
  rounds.generated.push({ round: r, cases: generatedRow });
}

// 逐 key 跨轮方差（规则代理为确定性纯函数，预期 max-min=0）。
for (const set of ['baseline', 'generated']) {
  const byKeyMap = new Map();
  for (const row of rounds[set]) for (const c of row.cases) {
    if (!byKeyMap.has(c.key)) byKeyMap.set(c.key, []);
    byKeyMap.get(c.key).push(c.total);
  }
  for (const [key, totals] of byKeyMap) {
    const max = Math.max(...totals);
    const min = Math.min(...totals);
    rounds.variance.push({ set, key, totals, max_min_diff: max - min });
  }
}

// 2) 失败/边界样本：构造对抗夹具，记录规则代理命中了哪些检查、哪些漏判。
const edgeFixture = (key, requiredPoints, personaKeywords) => ({
  key,
  required_points: requiredPoints.map((p) => ({ key: p, aliases: [] })),
  persona: { keywords: personaKeywords || [] },
  baseline: null,
  source_archive: null,
});

const edgeCases = [
  {
    id: 'empty',
    desc: '空正文',
    fixture: edgeFixture('empty', ['事实边界']),
    markdown: '',
  },
  {
    id: 'placeholder',
    desc: '内联待核实/TODO 占位块密集',
    fixture: edgeFixture('placeholder', ['事实边界', '风格一致']),
    markdown: '## 限制一\n\n材料不全，【待核实：具体案例来源未提供】，TODO 后续补齐，TBD 再核。\n\n## 限制二\n\n口吻问题先记一下，【待核实：原作者表达习惯未采集】。',
  },
  {
    id: 'ai_flavor',
    desc: 'AI 套话与空泛词密集',
    fixture: edgeFixture('ai_flavor', ['事实边界']),
    markdown: '## 结论\n\n综上所述，在当今快节奏的时代，值得注意的是，本工具不仅如此，更要赋能内容团队形成闭环、抓住抓手。总而言之，效果可期。',
  },
  {
    id: 'skeleton',
    desc: '提纲式骨架：单句成段、短句否定复读、篇幅偏短',
    fixture: edgeFixture('skeleton', ['事实边界', '风格一致', '人工确认']),
    markdown: '## 要点一\n\n不补材料外的数据。\n\n不展开。\n\n## 要点二\n\n不替换作者口吻。\n\n不写满。\n\n## 要点三\n\n不替作者确认。\n\n不绕过。',
  },
  {
    id: 'missing_points',
    desc: '要求要点全部未覆盖',
    fixture: edgeFixture('missing_points', ['事实边界', '风格一致', '人工确认']),
    markdown: '## 随便聊聊\n\n今天讲了讲工具使用的一些感受，整体上还可以，大家按需取用。',
  },
  {
    id: 'shallow',
    desc: '要点命中但一句话带过、无例证位',
    fixture: edgeFixture('shallow', ['事实边界', '风格一致']),
    markdown: '## 事实边界\n\n事实边界很重要。\n\n## 风格一致\n\n风格一致也要注意。',
  },
  {
    id: 'h1_leak',
    desc: '一级标题泄漏进正文',
    fixture: edgeFixture('h1_leak', ['事实边界']),
    markdown: '## 开头\n\n正文先写一段铺垫，把背景交代清楚。\n\n# 不应出现的一级标题\n\n这段后面又补了两句。',
  },
  {
    id: 'clean_control',
    desc: '对照：结构完整、要点有例证位的短稿',
    fixture: edgeFixture('clean_control', ['事实边界', '风格一致', '人工确认'], ['确认']),
    markdown: '## 事实边界\n\n模型只依据给定材料组织表达；材料里没有的数字、案例、引语不能凭空补写，遇到缺口先记下来再补材料。\n\n## 风格一致\n\n保留作者原本更短、更具体的表达习惯，工具只给候选和提示，不替作者把句子写满。\n\n## 人工确认\n\n每次写入都要回到作者逐段确认；只读采集和建议可以自动化，外部发布必须由人确认。',
  },
];

const edgeResults = edgeCases.map((ec) => {
  const res = scoreCase(ec.fixture, ec.markdown, 'edge_case');
  return {
    id: ec.id,
    desc: ec.desc,
    scores: res.scores,
    pass: res.pass,
    checks: res.checks,
    proxy_note: res.checks.outline_skeleton || res.checks.placeholder_hits > 0 || res.checks.uncovered_points.length > 0
      ? '规则代理命中相应检查'
      : '规则代理未标记明显问题（需人工复核是否漏判）',
  };
});

const summary = {
  generated_at: new Date().toISOString(),
  proxy: 'scripts/regression-eval.mjs 规则代理（纯函数；不调模型、不发 HTTP）',
  rounds: ROUNDS,
  stability: {
    baseline_case_count: rounds.baseline[0].cases.length,
    generated_case_count: rounds.generated[0].cases.length,
    max_variance: Math.max(...rounds.variance.map((v) => v.max_min_diff)),
    variance: rounds.variance,
  },
  baseline_rule_pass: rounds.baseline.map((r) => ({ round: r.round, pass: r.cases.filter((c) => c.pass).length, total: r.cases.length })),
  generated_rule_pass: rounds.generated.map((r) => ({ round: r.round, pass: r.cases.filter((c) => c.pass).length, total: r.cases.length })),
  edge_cases: edgeResults,
  note: 'rule_* 分数为规则代理复算，只作信号提示；baseline_* 为归档人工盲评冻结口径。两者不一致不代表规则代理更准，需人工盲评复核。本批未产出任何人工盲评结论。',
};

fs.writeFileSync(path.join(OUT, 'rule-proxy-rounds.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  baseline_pass: summary.baseline_rule_pass,
  generated_pass: summary.generated_rule_pass,
  max_variance: summary.stability.max_variance,
  edge: edgeResults.map((e) => ({ id: e.id, pass: e.pass, total: e.scores.total })),
}, null, 2));
