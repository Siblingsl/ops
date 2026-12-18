/**
 * 临时探针：独立起一个真实 phonebeam Android 会话，GET /health 记录原始 JSON 形状。
 * 仅用于确定 health 字段名；不作为真机验收证据（验收主路径走 Electron 桥）。
 * 运行：cd renderer; node ..\docs\42-evidence\DEV-DC06-RT\dev\probe-health.cjs
 */
'use strict';
const path = require('node:path');
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const { startPhoneBeam } = require(path.join(REPO, 'desktop', 'node_modules', 'phonebeam'));

(async () => {
  const session = await startPhoneBeam('android', { fps: 60 });
  console.log('READY', JSON.stringify({ platform: session.platform, port: session.port, health: session.health, ws: session.ws, device: session.device }));
  await new Promise((r) => setTimeout(r, 4000));
  const res = await fetch(session.health);
  const body = await res.json().catch(() => null);
  console.log('HEALTH_STATUS', res.status);
  console.log('HEALTH_BODY', JSON.stringify(body, null, 2));
  session.stop();
  setTimeout(() => process.exit(0), 500);
})().catch((e) => { console.error('PROBE_ERR', e); process.exit(1); });
