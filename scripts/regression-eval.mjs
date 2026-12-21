#!/usr/bin/env node
// B-15 / UB-15-1 写作质量回归评测脚本（VERIFY-04 5+5 固定样本）。
//
// 边界：
// - 仅单篇评分：`--case <key>` 评一篇；`--summary` 只汇总已落盘的单篇 JSON。
// - 不发起任何 HTTP 请求；不含批量生成、定时、自动发布、“全部确认”入口。
// - 五维：结构合理性 / 去 AI 味 / 人设一致 / 事实数据克制 / 人工修改率（规则代理，非第三方盲签）。
// - 夹具与基线见 docs/42-evidence/RC-08/regression/fixtures/regression-cases.json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = path.join(root, 'docs/42-evidence/RC-08/regression/fixtures/regression-cases.json');
const defaultOutDir = path.join(root, 'docs/42-evidence/RC-08/regression/output');

// 开发侧 AI 套话词表（与 writing-real/blind-review-5x5.md 口径一致；命中即扣分，词表可在夹具维护）。
const AI_FLAVOR_WORDS = [
  '在当今快节奏的时代', '总而言之', '综上所述', '值得注意的是', '不仅如此',
  '赋能', '闭环', '抓手',
];
const PLACEHOLDER_RE = /【待核实|TODO|TBD/;
const EVIDENCE_MARKERS = ['把', '用', '选', '夹', '挂', '放', '记', '拍', '挑', '元', '块', '价格', '预算'];

const SKELETON_MIN_PARAGRAPHS = 3;
const SKELETON_SINGLE_RATIO = 0.6;
const SKELETON_MAX_CHARS = 400;
const SKELETON_NEGATION_LINES = 3;

function parseArgs(argv) {
  const args = { summary: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--summary') { args.summary = true; continue; }
    const eq = a.indexOf('=');
    if (eq > 0) { args[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    if (a.startsWith('--')) { args[a.slice(2)] = argv[i + 1]; i += 1; }
  }
  return args;
}

function loadFixtures() {
  const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const byKey = new Map();
  for (const c of raw.cases) byKey.set(c.key, c);
  return { raw, byKey };
}

function stripQuotedEnumerations(text) {
  let out = '';
  let inQuote = false;
  for (const r of text) {
    if (r === '“' || r === '「' || r === '‘') inQuote = true;
    else if (r === '”' || r === '」' || r === '’') inQuote = false;
    else if (r === '"') inQuote = !inQuote;
    else if (!inQuote) out += r;
  }
  return out;
}

function countSentences(body) {
  const trimmed = body.trim();
  if (!trimmed) return 0;
  const parts = trimmed.split(/[。！？!？\n]/).map((s) => s.trim()).filter(Boolean);
  return parts.length;
}

function mentions(plain, point) {
  if (plain.includes(point.key)) return true;
  return (point.aliases || []).some((a) => a && plain.includes(a));
}

function bodyMentions(body, point) {
  return mentions(stripQuotedEnumerations(body), point);
}

function hasEvidenceSlot(text, sentences) {
  if (sentences < 1) return false;
  return EVIDENCE_MARKERS.some((m) => text.includes(m)) || /[0-9]/.test(text);
}

function checkRequiredPoints(sections, points) {
  return points.map((point) => {
    const bodies = [];
    let sentences = 0;
    let matched = false;
    for (const sec of sections) {
      if (bodyMentions(sec.body, point)) {
        matched = true;
        bodies.push(sec.body);
        sentences += countSentences(sec.body);
      } else if (mentions(stripQuotedEnumerations(sec.heading), point)) {
        matched = true;
      }
    }
    const joined = bodies.join('\n');
    const covered = matched && sentences >= 1;
    const evidence = hasEvidenceSlot(joined, sentences);
    return {
      point: point.key,
      covered,
      sentences,
      has_evidence: evidence,
      shallow: covered && (sentences < 2 || !evidence),
      missing: !covered,
    };
  });
}

// 非正文小标题：归档稿件里的标题候选、话题建议属于元信息，不参与正文评分。
const NON_BODY_HEADINGS = ['真实生成标题候选', '真实生成话题建议'];

function splitSections(markdown) {
  const lines = markdown.split('\n');
  const sections = [];
  let cur = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (cur) sections.push(cur);
      cur = { heading: line.slice(3).trim(), body: '' };
    } else if (cur) {
      cur.body += (cur.body ? '\n' : '') + line;
    }
  }
  if (cur) sections.push(cur);
  const body = sections.filter((s) => !NON_BODY_HEADINGS.some((h) => s.heading.includes(h)));
  // 没有二级标题时，整段正文作为单段，保证要点核查仍可运行。
  if (body.length === 0 && markdown.trim()) {
    return [{ heading: '正文', body: markdown }];
  }
  return body;
}

function detectOutlineSkeleton(markdown) {
  const reasons = [];
  const trimmed = markdown.trim();
  if (!trimmed) return { skeleton: true, reasons: ['空正文'] };

  const allLines = trimmed.split('\n');
  for (let i = 1; i < allLines.length; i += 1) {
    if (allLines[i].trim().startsWith('# ')) {
      reasons.push('一级标题（# 开头）被写进正文');
      break;
    }
  }

  const paragraphs = trimmed.split('\n\n').map((p) => p.trim()).filter(Boolean);
  let single = 0;
  for (const p of paragraphs) if (countSentences(p) <= 1) single += 1;
  const rhythm = paragraphs.length >= SKELETON_MIN_PARAGRAPHS &&
    single / paragraphs.length >= SKELETON_SINGLE_RATIO &&
    [...trimmed].length <= SKELETON_MAX_CHARS;
  if (rhythm) reasons.push('提纲式骨架：单句成段占比过高且篇幅偏短，缺开头钩子与收束');

  let negation = 0;
  for (const line of trimmed.split('\n')) {
    const t = line.trim();
    if (t && (t.startsWith('不') || t.startsWith('别'))) negation += 1;
  }
  if (negation >= SKELETON_NEGATION_LINES) reasons.push('连续否定短句复读（不展开／不补逻辑／不写一类）');

  const bodyLines = trimmed.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('## '));
  const first = bodyLines[0] || '';
  if ([...first].length <= 12 && paragraphs.length > 1) reasons.push('开头段落过短，缺场景或结论钩子');

  const skeleton = rhythm || negation >= SKELETON_NEGATION_LINES ||
    (reasons.length >= 2 && reasons.some((r) => r.includes('一级标题')));
  return { skeleton, reasons };
}

function scoreCase(fixture, markdown, source) {
  const sections = splitSections(markdown);
  const bodyText = sections.map((s) => `${s.heading}\n${s.body}`).join('\n');
  const chars = [...bodyText.replace(/\s/g, '')].length;

  const placeholderHits = (bodyText.match(PLACEHOLDER_RE) || []).length;
  const flavorHits = AI_FLAVOR_WORDS.filter((w) => bodyText.includes(w));
  const coverage = checkRequiredPoints(sections, fixture.required_points || []);
  const uncovered = coverage.filter((c) => c.missing).map((c) => c.point);
  const shallow = coverage.filter((c) => c.shallow).map((c) => c.point);

  const h1Lines = markdown.split('\n').slice(1).filter((l) => l.trim().startsWith('# '));
  const { skeleton, reasons } = detectOutlineSkeleton(markdown);

  const missingPersona = (fixture.persona?.keywords || [])
    .filter((k) => !bodyText.includes(k));

  const negation = markdown.split('\n').filter((l) => {
    const t = l.trim();
    return t && (t.startsWith('不') || t.startsWith('别'));
  }).length;

  const structure = Math.max(1, 5 - uncovered.length - (skeleton ? 2 : 0) - (h1Lines.length ? 1 : 0));
  const aiFlavor = Math.max(2, 5 - flavorHits.length - (negation >= SKELETON_NEGATION_LINES ? 1 : 0));
  const persona = Math.max(3, 5 - missingPersona.length);
  const factRestraint = Math.max(3, 5 - placeholderHits);

  const requiredCount = (fixture.required_points || []).length;
  const uncoveredShare = requiredCount ? uncovered.length / requiredCount : 0;
  const editRatio = uncoveredShare === 0 && placeholderHits === 0 ? 5 : uncoveredShare <= 1 / 3 ? 3 : 1;

  const scores = {
    structure,
    ai_flavor: aiFlavor,
    persona,
    fact_restraint: factRestraint,
    edit_ratio: editRatio,
    total: structure + aiFlavor + persona + factRestraint + editRatio,
  };
  const pass = scores.structure >= 4 && scores.edit_ratio === 5 && !skeleton;

  return {
    key: fixture.key,
    evaluated_at: new Date().toISOString(),
    model: process.env.OPS_REGRESSION_MODEL || 'unknown（未配置真实模型网关，结果不可作为真实模型效果）',
    source,
    source_archive: fixture.source_archive,
    checks: {
      chars,
      sections: sections.length,
      placeholder_hits: placeholderHits,
      flavor_hits: flavorHits.length,
      flavor_words: flavorHits,
      uncovered_points: uncovered,
      shallow_points: shallow,
      h1_leak: h1Lines.length > 0,
      outline_skeleton: skeleton,
      skeleton_reasons: reasons,
      missing_persona_keywords: missingPersona,
    },
    scores,
    pass,
    baseline: fixture.baseline,
    notes: [
      '人工修改率为规则代理估计，口径见 docs/42-evidence/RC-08/regression/README.md；不替代第三方盲签。',
    ],
  };
}

function readArchive(fixture) {
  const abs = path.join(root, fixture.source_archive);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function runCase(args) {
  const { byKey } = loadFixtures();
  const fixture = byKey.get(args.case);
  if (!fixture) {
    console.error(`未知用例：${args.case}；可选：${[...byKey.keys()].join(', ')}`);
    process.exit(2);
  }
  let markdown = null;
  let source = 'archive_baseline';
  if (args.markdown) {
    markdown = fs.readFileSync(path.resolve(root, args.markdown), 'utf8');
    source = 'generated';
  } else {
    markdown = readArchive(fixture);
    if (markdown === null) {
      console.error(`归档基线不存在：${fixture.source_archive}`);
      process.exit(2);
    }
  }
  const result = scoreCase(fixture, markdown, source);
  const outDir = args.out ? path.resolve(root, args.out) : defaultOutDir;
  ensureDir(outDir);
  fs.writeFileSync(path.join(outDir, `${fixture.key}.json`), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`${fixture.key}: total=${result.scores.total} pass=${result.pass} skeleton=${result.checks.outline_skeleton}`);
  return result;
}

// baselinePass 直接取归档人工盲评冻结结论（fixture.baseline.pass），不从五维分数反推。
function baselinePass(baseline) {
  return !!baseline && !!baseline.pass;
}

function runSummary(args) {
  const outDir = args.out ? path.resolve(root, args.out) : defaultOutDir;
  const { byKey } = loadFixtures();
  const files = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => f.endsWith('.json') && f !== 'summary.json' && f !== 'baseline-summary.json') : [];
  const perCase = [];
  for (const file of files) {
    const r = JSON.parse(fs.readFileSync(path.join(outDir, file), 'utf8'));
    const baseline = byKey.get(r.key)?.baseline || {};
    perCase.push({
      key: r.key,
      baseline_total: baseline.total ?? null,
      baseline_pass: baselinePass(baseline),
      rule_total: r.scores.total,
      rule_pass: r.pass,
      skeleton: r.checks.outline_skeleton,
      source: r.source,
    });
  }
  const totals = perCase.map((p) => p.rule_total).sort((a, b) => a - b);
  const median = totals.length ? (totals.length % 2 ? totals[(totals.length - 1) / 2] : (totals[totals.length / 2 - 1] + totals[totals.length / 2]) / 2) : null;
  const generated = perCase.filter((p) => p.source === 'generated');
  const summary = {
    generated_at: new Date().toISOString(),
    model: process.env.OPS_REGRESSION_MODEL || 'unknown',
    cases_total: byKey.size,
    evaluated: perCase.length,
    baseline_pass_count: perCase.filter((p) => p.baseline_pass).length,
    rule_pass_count: perCase.filter((p) => p.rule_pass).length,
    skeleton_count: perCase.filter((p) => p.skeleton).length,
    median_rule_total: median,
    scoring_note: 'baseline_* 为归档人工盲评（冻结口径）；rule_* 为本脚本规则代理复算，只作信号提示，不替代人工/真实模型评审，不作为 ≥8/10 达标依据。',
    threshold: { edit_ratio: '≤20%', skeleton: 0, target_pass: '≥8/10' },
    per_case: perCase,
    blocked: generated.length === 0 ? {
      status: 'blocked_no_gateway',
      reason: '本批未接入真实模型网关，output 中仅归档基线的规则复算；未生成新稿件，不得把基线分数当作修复后效果。',
      steps: [
        '启动隔离库与后端（见 docs/46 §2 与 AGENTS.md 本地开发段）。',
        '在产品供应商配置中持有真实模型网关密钥（密钥不入库、不写日志）。',
        '逐篇运行写作链路生成稿件，再用 `node scripts/regression-eval.mjs --case <key> --markdown <稿件路径>` 评分。',
        '同口径复跑 3 次取中位数，全部结果落 output/ 后再生成 summary。',
      ],
    } : null,
  };
  ensureDir(outDir);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`summary: baseline=${summary.baseline_pass_count}/${summary.evaluated} rule=${summary.rule_pass_count}/${summary.evaluated} skeleton=${summary.skeleton_count} median_rule=${summary.median_rule_total}`);
  return summary;
}

export {
  loadFixtures, scoreCase, checkRequiredPoints, detectOutlineSkeleton,
  splitSections, stripQuotedEnumerations, AI_FLAVOR_WORDS,
};

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = parseArgs(process.argv.slice(2));
  if (args.summary) {
    runSummary(args);
  } else if (args.case) {
    runCase(args);
  } else {
    console.error('用法：node scripts/regression-eval.mjs --case <key> [--markdown <file>] [--out <dir>] | --summary');
    process.exit(2);
  }
}
