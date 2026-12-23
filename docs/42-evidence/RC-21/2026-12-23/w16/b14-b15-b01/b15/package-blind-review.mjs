// B-15 人工盲评一键材料打包：固定夹具快照 + 匿名化 + 评分表 + 分发/回收/统计步骤。
// 不生成任何人工结论；匿名映射表由组织者后台保管，不随评审包分发。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT, '..', '..', '..', '..', '..', '..', '..');
const evalMod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'regression-eval.mjs')).href);
const { byKey } = evalMod.loadFixtures();

const GEN_DIR = path.join(ROOT, 'docs', '42-evidence', 'RC-21', '2026-12-22', 'b15-w13', 'round1', 'generated');
const PKG = path.join(SCRIPT, 'blind-review');
const DOCS = path.join(PKG, 'docs');
fs.mkdirSync(DOCS, { recursive: true });

const META_LINE_RE = /^-\s*(平台|作品\s*ID|模型|来源|档案)\s*[：:]/;

function anonymize(markdown) {
  const lines = markdown.split('\n').filter((l) => !META_LINE_RE.test(l.trim()));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const keys = [...byKey.keys()];
const mapping = [['blind_id', 'source_key', 'source_path', 'frozen_baseline_total', 'frozen_baseline_pass']];
keys.forEach((key, i) => {
  const fixture = byKey.get(key);
  const src = path.join(GEN_DIR, `${key}.md`);
  if (!fs.existsSync(src)) throw new Error(`缺少生成稿：${src}`);
  const blind = `blind-${String(i + 1).padStart(2, '0')}`;
  fs.writeFileSync(path.join(DOCS, `${blind}.md`), anonymize(fs.readFileSync(src, 'utf8')), 'utf8');
  mapping.push([
    blind,
    key,
    path.relative(ROOT, src),
    fixture.baseline?.total ?? '',
    fixture.baseline?.pass ? 'true' : 'false',
  ]);
});

fs.writeFileSync(
  path.join(PKG, 'mapping.csv'),
  mapping.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n',
  'utf8',
);

const scoringSheet = `# B-15 人工盲评评分表（每篇一份）

> 本包为固定夹具快照；评审时只看正文，不看模型、账号、来源或规则代理分数。
> 五个维度各 1–5 分（1=很差，3=可用，5=很好）；“人工修改率”由评审员估计初稿需要改动的比例（见口径）。

## 篇目：__________（盲评编号）

| 维度 | 评分要点 | 1–5 | 备注 |
| --- | --- | --- | --- |
| 结构合理性 | 开头钩子、段落切分、条目顺序、收束完整；无提纲式骨架 |  |  |
| 去 AI 味 | 无套话空话；口吻具体、像人写的；无连续否定短句复读 |  |  |
| 人设一致 | 口吻、用词、立场与账号定位一致；无错位语气 |  |  |
| 事实数据克制 | 无来源外数字/案例/引语；待核实信息已标注；无占位块 |  |  |
| 人工修改率 | 估计需人工改动的比例：≤20%=5，21–40%=3，>40%=1 |  |  |

## 结论口径（与冻结基线一致）

- 单篇通过：结构 ≥4、人工修改率 =5、且非提纲式骨架。
- 本篇通过：□ 是　□ 否
- 主要问题（必填，不通过时）：

____________________________________________________________________

评审员：__________　日期：__________
`;

const runbook = `# B-15 人工盲评分发 / 回收 / 统计步骤（一键材料）

## 0. 边界声明

- 本目录只提供**固定夹具、匿名稿件、评分表与流程**；当前**不含任何人工盲评结论**，禁止预填、代填或用规则代理分数冒充人工结论。
- 规则代理（scripts/regression-eval.mjs）分数只作信号提示，不替代人工评审，不作为 ≥8/10 达标依据。

## 1. 固定夹具快照

- 稿件：\`docs/\` 下 10 篇，编号 blind-01 … blind-10，来源为 2026-12-22 W13 第一轮固定生成稿（快照时间见 mapping.csv 对应路径）。
- 匿名化：已剥离“平台 / 作品 ID / 模型 / 来源”等元信息行；正文内容未改写。
- 映射表：\`mapping.csv\`（blind_id ↔ source_key ↔ 冻结基线总分/通过），由组织者后台保管，**不随评审包分发**。

## 2. 评审员与分发

1. 评审员 ≥3 名，相互独立评分；评审员不接触 mapping.csv 与规则代理分数。
2. 分发前将 \`docs/\` 内稿件顺序随机打乱（可另编盲号），避免固定顺序暗示；随机顺序记录在组织者侧。
3. 每份评分表只填盲号，不填来源 key、模型或账号信息。

## 3. 回收

1. 回收全部评分表；核对盲号齐全、五个维度与结论均已填写，无效表（缺维度/缺结论）单独登记并不计入统计。
2. 回收后再用 mapping.csv 把盲号还原为 source_key；还原过程在组织者侧完成。

## 4. 统计

1. 每篇各维度取评审员中位数；人工修改率按评分表口径换算。
2. 单篇通过口径：结构 ≥4、人工修改率 =5、非提纲式骨架（与冻结基线一致）。
3. 批次结果：通过篇数 / 总篇数；与冻结基线（mapping.csv）逐篇比对，列出一致/不一致项。
4. 规则代理分数仅作对照列，不得并入人工结论；不一致项进入下一轮人工复核。

## 5. 复跑方式（如需新快照）

在仓库根目录执行：

\`\`\`powershell
node docs/42-evidence/RC-21/2026-12-23/w16/b14-b15-b01/b15/package-blind-review.mjs
\`\`\`

脚本只重新打包本目录材料；不调用模型、不写业务库、不生成评审结论。
`;

fs.writeFileSync(path.join(PKG, 'scoring-sheet.md'), scoringSheet, 'utf8');
fs.writeFileSync(path.join(PKG, 'runbook.md'), runbook, 'utf8');
console.log(JSON.stringify({ docs: keys.length, package: path.relative(ROOT, PKG) }, null, 2));
