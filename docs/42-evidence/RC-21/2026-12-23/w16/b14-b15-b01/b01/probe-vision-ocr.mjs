// B-01 网关 vision 模型 OCR 可行性本地核验（直连本机网关，不经业务库；不写密钥）。
// 目的：验证既有 vision 调用形态（image_url 数据 URL → 多模态模型）能否用于可见文字识别；
// 这不等同于隐私 OCR 入口已接通——隐私侧 VisibleTextCoverage 仍为 not_scanned 占位。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.dirname(fileURLToPath(import.meta.url));
const OUT = SCRIPT;
const GATEWAY = process.env.OPS_GATEWAY || 'http://127.0.0.1:3425/v1';
const imgPath = path.join(SCRIPT, 'test-image.png');
const dataUrl = `data:image/png;base64,${fs.readFileSync(imgPath).toString('base64')}`;

const EXPECTED = ['B-01 可见文字核验', '事实边界', '风格一致', '人工确认', '2026-1223'];

const MODELS = [
  'auto/deepseek-v4.1-flash',
  'auto/glm-5.3-flash',
  'zcode/GLM-5.4',
];

const results = [];
for (const model of MODELS) {
  const started = Date.now();
  const body = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: '请逐字识别图片中全部可见文字，原样输出，不要解释，不要补写。' },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    }],
    max_tokens: 256,
  };
  const entry = { model, status: null, elapsed_ms: null, content: null, expected_hits: [], expected_missing: [], error: null };
  try {
    const r = await fetch(`${GATEWAY}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    entry.status = r.status;
    const text = await r.text();
    entry.elapsed_ms = Date.now() - started;
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep raw */ }
    if (r.ok) {
      entry.content = json?.choices?.[0]?.message?.content ?? text.slice(0, 300);
      const plain = entry.content || '';
      entry.expected_hits = EXPECTED.filter((s) => plain.includes(s));
      entry.expected_missing = EXPECTED.filter((s) => !plain.includes(s));
    } else {
      entry.error = text.slice(0, 300);
    }
  } catch (e) {
    entry.elapsed_ms = Date.now() - started;
    entry.error = String(e?.message || e);
  }
  results.push(entry);
}

const out = {
  probed_at: new Date().toISOString(),
  gateway: GATEWAY,
  image: path.basename(imgPath),
  expected: EXPECTED,
  note: '直连本机网关 vision 可行性核验；业务隐私 OCR 入口未接通，结果不代表 B-01 UB-01-3 已验收。',
  results,
};
fs.writeFileSync(path.join(OUT, 'vision-ocr-probe.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(results.map((r) => ({ model: r.model, status: r.status, ms: r.elapsed_ms, hits: r.expected_hits.length, missing: r.expected_missing, error: r.error })), null, 2));
