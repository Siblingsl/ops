// W14-D 一次性静态核对：列出 BE-03 入库清单与当前源码路由的差异及可疑标记。
// 只读分析，不写清单、不改业务代码；逻辑与 scripts/check-route-permissions.mjs 对齐。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const APP_DIR = path.join(ROOT, 'server', 'internal', 'app');
const OUT = path.join(ROOT, 'docs', 'acceptance', 'route-permissions.json');
const REGISTRY_FILES = ['routes_register.go', 'agent.go', 'server.go', 'checks.go'];

const files = fs.readdirSync(APP_DIR)
  .filter((n) => n.endsWith('.go') && !n.endsWith('_test.go'))
  .map((n) => ({ name: n, text: fs.readFileSync(path.join(APP_DIR, n), 'utf8') }));

const re = /r\.(Get|Post|Put|Patch|Delete)\("([^"]+)",\s*s\.h\((s\.[A-Za-z0-9_]+)\)\)/g;
const routes = [];
for (const f of files.filter((x) => REGISTRY_FILES.includes(x.name))) {
  for (const m of f.text.matchAll(re)) {
    routes.push({ method: m[1].toUpperCase(), path: m[2], handler: m[3], file: f.name });
  }
}

const GUARD = ['requireAdmin', 'requireEditor', 'requireAgentFeature', 'pluginGuard', 'computerGuard',
  'browserRoleGuard', 'desktopReadAndVerifyProof', 'desktopVerifyProof', 'browserPolicyGuard',
  'requireViewerKnown', 'accountFromPath', 'loadOwnedWork', 'workFromPath'];

function handlerBody(handler) {
  const marker = `func (s *Server) ${handler.replace(/^s\./, '')}(`;
  for (const f of files) {
    const idx = f.text.indexOf(marker);
    if (idx < 0) continue;
    let depth = 0;
    for (let i = idx; i < f.text.length; i += 1) {
      if (f.text[i] === '{') depth += 1;
      else if (f.text[i] === '}') { depth -= 1; if (depth === 0) return f.text.slice(idx, i + 1); }
    }
  }
  return null;
}

const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
const prevMap = new Map(prev.routes.map((e) => [`${e.method} ${e.path}`, e]));
const prevKeys = new Set(prevMap.keys());

const fresh = routes.filter((r) => !prevKeys.has(`${r.method} ${r.path}`));
const removed = [...prevKeys].filter((k) => !routes.some((r) => `${r.method} ${r.path}` === k));

console.log(`清单路由数=${prev.route_count} 现取=${routes.length} 新增=${fresh.length} 移除=${removed.length}`);
for (const r of fresh) {
  const b = handlerBody(r.handler);
  const g = b ? GUARD.filter((x) => b.includes(x)) : [];
  const ws = b ? /workspace_id\s*=|workspace_id=\$|workspace_id,|a\.WorkspaceID|id\.WorkspaceID/.test(b) : false;
  const au = b ? /auditTx\(|s\.audit\(/.test(b) : false;
  const sus = [];
  if (!b) sus.push('body_not_found');
  if (b && g.length === 0) sus.push('no_guard');
  if (b && !ws) sus.push('no_ws');
  if (b && !au) sus.push('no_audit');
  console.log(`${r.method} ${r.path} | ${r.handler} | guards=${g.join(',') || '-'} | ${sus.join(',') || '-'}`);
}
if (removed.length) console.log('移除: ' + removed.join('; '));
