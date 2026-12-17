#!/usr/bin/env node
'use strict';

/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * phonebeam-mock 自测 / smoke 脚本（零依赖）：
 *  1. `list --json` 固定设备输出；
 *  2. 启动会话 → ready 行 /health 计数递增 / WS 收发并记录到 /__log；
 *  3. /embed.js 夹具组件与 iframe 兜底占位页可用；
 *  4. 测试钩子：拒绝启动、embed.js 404、/ws 断开、延迟 ready、指定 fps；
 *  5. 可 require 的 mock-runtime API 契约自检。
 *
 * 运行（在 desktop/ 目录下，使用本机 Node ≥22）：
 *   node test/fixtures/phonebeam-mock/smoke.cjs
 */

const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CLI_PATH = path.join(__dirname, 'phonebeam-mock.cjs');
const { createClient } = require('./mock-ws.cjs');

const results = [];

function errDetail(err) {
  if (!err) return '';
  const parts = [err.message || String(err)];
  if (Array.isArray(err.errors)) {
    for (const e of err.errors) parts.push(e && (e.message || String(e)));
  }
  return parts.join('; ');
}

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok ? 'OK' : 'FAIL';
  process.stdout.write(`[smoke] ${name}: ${tag}${detail ? ` (${detail})` : ''}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const embedJsUrl = (ready) => new URL('/embed.js', ready.embed).href;
const logUrl = (ready) => new URL('/__log', ready.embed).href;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => { body += d.toString(); });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

function httpPost(url) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST' }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d.toString(); });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function spawnCli(args, env = {}) {
  const child = spawn(process.execPath, [CLI_PATH, ...args], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const collector = { stdout: '', stderr: '', lines: [], exitCode: null };
  child.stdout.on('data', (d) => {
    const text = d.toString();
    collector.stdout += text;
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) collector.lines.push(line);
    }
  });
  child.stderr.on('data', (d) => { collector.stderr += d.toString(); });
  child.on('close', (code) => { collector.exitCode = code; });
  return { child, collector };
}

function parseJsonLine(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function waitReady(collector, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const ready = collector.lines.map(parseJsonLine).find((j) => j && j.event === 'ready');
      if (ready) return resolve(ready);
      if (Date.now() - start > timeoutMs) return reject(new Error('ready 行未出现'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

function waitClose(child) {
  return new Promise((resolve) => child.on('close', () => resolve()));
}

async function main() {
  // 1. list --json
  try {
    const a = spawnCli(['list', '--json']);
    await waitClose(a.child);
    const parsed = JSON.parse(a.collector.stdout.trim());
    const android = parsed.devices.find((d) => d.platform === 'android');
    const ios = parsed.devices.find((d) => d.platform === 'ios');
    const ok = a.collector.exitCode === 0 && parsed.devices.length === 2 &&
      android && android.state === 'device' && ios && ios.state === 'unauthorized';
    record('list --json', ok, `devices=${parsed.devices.length}, android=${android && android.state}, ios=${ios && ios.state}`);
  } catch (err) {
    record('list --json', false, errDetail(err));
  }

  // 1b. list 模式：none → 空列表
  try {
    const a = spawnCli(['list', '--json'], { PB_MOCK_DEVICE_MODE: 'none' });
    await waitClose(a.child);
    const parsed = JSON.parse(a.collector.stdout.trim());
    record('list mode=none', parsed.devices.length === 0, `devices=${parsed.devices.length}`);
  } catch (err) {
    record('list mode=none', false, errDetail(err));
  }

  // 2. 拒绝启动钩子
  try {
    const b = spawnCli(['android', '--port', '0'], { PB_MOCK_REJECT: '1' });
    await waitClose(b.child);
    const ok = b.collector.exitCode === 2 && /reject-start hook/.test(b.collector.stderr);
    record('reject hook', ok, `exit=${b.collector.exitCode}`);
  } catch (err) {
    record('reject hook', false, errDetail(err));
  }

  // 3. 主会话：ready / health 递增 / WS 记录 / embed.js / 兜底页
  let mainChild = null;
  try {
    const c = spawnCli(
      ['android', '--port', '0', '--serial', 'MOCK-ANDROID-001', '--fps', '24'],
      { PB_MOCK_FPS: '24' },
    );
    mainChild = c.child;
    const ready = await waitReady(c.collector);

    const health1 = JSON.parse((await httpGet(ready.health)).body);
    await sleep(120);
    const health2 = JSON.parse((await httpGet(ready.health)).body);
    const healthOk = health2.frames > health1.frames && health2.fps === 24 &&
      !!health2.codec && health2.width > 0 && health2.height > 0;
    record('health 计数递增', healthOk, `frames ${health1.frames}→${health2.frames}, fps=${health2.fps}, ${health2.width}x${health2.height}`);

    const ws = await createClient(ready.ws);
    let config = null;
    ws.onMessage((payload) => {
      const msg = parseJsonLine(payload.toString('utf8'));
      if (msg && msg.type === 'config') config = msg;
    });
    await sleep(150);
    ws.send({ type: 'tap', x: 0.5, y: 0.3 });
    ws.send({ type: 'key', name: 'back' });
    ws.send({ type: 'text', text: '夹具-测试' });
    await sleep(150);
    const log = JSON.parse((await httpGet(logUrl(ready))).body);
    const types = log.inputs.map((i) => i.type);
    const wsOk = config && config.platform === 'android' &&
      types.join(',') === 'tap,key,text' &&
      log.inputs[0].x === 0.5 && log.inputs[1].name === 'back' &&
      log.inputs[2].text === '夹具-测试';
    record('WS 收发与 /__log 记录', wsOk, `inputs=[${types.join(',')}]`);

    const embedRes = await httpGet(embedJsUrl(ready));
    const embedOk = embedRes.status === 200 &&
      embedRes.body.includes("customElements.define('phone-beam'") &&
      embedRes.body.includes('keyframe') && embedRes.body.includes('swipe');
    record('/embed.js 夹具组件', embedOk, `status=${embedRes.status}, bytes=${embedRes.body.length}`);

    const pageRes = await httpGet(ready.embed);
    const pageOk = pageRes.status === 200 && pageRes.body.includes('夹具占位画面');
    record('iframe 兜底占位页', pageOk, `status=${pageRes.status}`);

    await httpPost(new URL('/__stop', ready.embed).href);
    await Promise.race([waitClose(c.child), sleep(300)]);
    const ended = c.collector.lines.map(parseJsonLine).some((j) => j && j.event === 'ended');
    record('停止（/__stop）并输出 ended', ended, '');
  } catch (err) {
    record('主会话流程', false, errDetail(err));
    if (mainChild) mainChild.kill();
  }

  // 4. 钩子：embed.js 404
  try {
    const d = spawnCli(['ios', '--port', '0'], { PB_MOCK_EMBED_404: '1' });
    const rd = await waitReady(d.collector);
    const ej = await httpGet(embedJsUrl(rd));
    record('embed.js 404 钩子', ej.status === 404, `status=${ej.status}`);
    d.child.kill();
    await sleep(120);
  } catch (err) {
    record('embed.js 404 钩子', false, errDetail(err));
  }

  // 5. 钩子：/ws 断开
  try {
    const e = spawnCli(['android', '--port', '0'], { PB_MOCK_WS_DROP: '1' });
    const re = await waitReady(e.collector);
    const ws2 = await createClient(re.ws);
    let closed = false;
    ws2.onClose(() => { closed = true; });
    await sleep(500);
    record('/ws 断开钩子', closed, `closed=${closed}`);
    e.child.kill();
    await sleep(120);
  } catch (err) {
    record('/ws 断开钩子', false, errDetail(err));
  }

  // 6. 钩子：延迟 ready
  try {
    const start = Date.now();
    const f = spawnCli(['android', '--port', '0'], { PB_MOCK_READY_DELAY_MS: '300' });
    await waitReady(f.collector);
    const elapsed = Date.now() - start;
    record('延迟 ready 钩子', elapsed >= 250, `elapsed=${elapsed}ms`);
    f.child.kill();
    await sleep(120);
  } catch (err) {
    record('延迟 ready 钩子', false, errDetail(err));
  }

  // 7. 可 require 的 mock-runtime API 契约
  try {
    const rt = require('./mock-runtime.cjs');
    const list = rt.listDevices();
    const sess = await rt.startSession('ios', { hooks: { fps: 30 } });
    const apiOk = list.devices.length === 2 &&
      sess.platform === 'ios' && sess.embedUrl && sess.wsUrl && sess.healthUrl &&
      sess.child && typeof sess.stop === 'function' && typeof sess.onEnded === 'function';
    sess.stop();
    record('mock-runtime API 契约', apiOk, `platform=${sess.platform}, ports=${sess.port}`);
  } catch (err) {
    record('mock-runtime API 契约', false, errDetail(err));
  }

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`\n[smoke] 汇总: ${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    process.stdout.write(`，失败: ${failed.map((r) => r.name).join(', ')}`);
    process.exit(1);
  }
  process.stdout.write('\n');
}

main().catch((err) => {
  process.stderr.write(`[smoke] 未捕获错误: ${errDetail(err)}\n`);
  process.exit(1);
});
