/**
 * 诊断：真实 Electron 内设备投屏 iframe 加载状态、网络失败与控制台报错（不改业务源码）。
 * 运行：cd renderer; node ..\docs\42-evidence\DEV-DC06-RT\dev\diag-embed.cjs
 */
'use strict';
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, requirePlaywright, sleep } = C;

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-diag-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE;
  env.OPS_DESKTOP_DEV_URL = BASE_URL;
  const app = await _electron.launch({
    executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
    env, timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^https?:\/\//, { timeout: 30000 }).catch(() => undefined);

  const consoleLines = [];
  const requests = [];
  const failed = [];
  const responses = [];
  page.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => consoleLines.push(`[pageerror] ${String(e)}`));
  page.on('request', (r) => { if (/127\.0\.0\.1:\d+/.test(r.url())) requests.push(`${r.resourceType()} ${r.url()}`); });
  page.on('requestfailed', (r) => { if (/127\.0\.0\.1:\d+/.test(r.url())) failed.push(`${r.url()} :: ${r.failureText()}`); });
  page.on('response', (r) => { if (/127\.0\.0\.1:\d+/.test(r.url())) responses.push(`${r.status()} ${r.url()}`); });

  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('用户名', { exact: true }).fill('skyeder');
  await page.getByLabel('密码', { exact: true }).fill(process.env.OPS_RT_ADMIN_PASSWORD || '');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForFunction(async () => (await fetch('/api/v1/auth/me')).status === 200, { timeout: 20000 });
  await page.evaluate(async () => { await window.opsDesktopUI.deviceSetSettings({ enabled: true, aiConsent: true }); });
  await sleep(1500);

  await page.goto(BASE_URL + '/agent/devices', { waitUntil: 'domcontentloaded' });
  await sleep(2000);

  const list = await page.evaluate(async () => window.opsDesktopUI.deviceList());
  console.log('DEVICE LIST:', JSON.stringify(C.sanitize(list), null, 2));
  const rows = list.ok ? list.devices : [];
  const target = rows.find((r) => r.state !== 'offline' && r.state !== 'unknown');
  if (target) await page.getByTestId(`device-row-${target.maskedId}`).click();
  await sleep(12000);

  const dump = await page.evaluate(() => {
    const iframes = [...document.querySelectorAll('iframe')].map((f) => {
      let doc = null;
      try { doc = { url: f.contentDocument ? f.contentDocument.URL : '', readyState: f.contentDocument ? f.contentDocument.readyState : 'no-doc', title: f.contentDocument ? f.contentDocument.title : '' }; }
      catch (e) { doc = { access: 'SecurityError', msg: String(e) }; }
      return { src: f.getAttribute('src'), currentSrc: f.src, doc };
    });
    return { url: location.href, iframes, caption: document.querySelector('.device-stage-caption')?.textContent || null };
  });
  console.log('FRAMES:', JSON.stringify(page.frames().map((f) => f.url()), null, 2));
  console.log('DUMP:', JSON.stringify(dump, null, 2));
  console.log('REQUESTS:\n' + requests.join('\n'));
  console.log('FAILED:\n' + failed.join('\n'));
  console.log('RESPONSES:\n' + responses.join('\n'));
  console.log('CONSOLE:\n' + consoleLines.join('\n'));

  await page.screenshot({ path: path.join(C.EVID_ROOT, 'logs', 'diag-embed.png'), fullPage: true }).catch(() => undefined);
  await app.close().catch(() => undefined);
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
