#!/usr/bin/env node
/**
 * 本机验收（开发态，正式保留）：真实启动 app，走 CDP 调 preload API 验证
 *   ① 启动时的 adb 端口决策   ② 设备枚举   ③ 环境自检数据   ④ 私有/共享端口下投屏
 *
 * 结果写控制台（[PASS]/[FAIL]）+ 最后一行 ADB PORT LOCAL CHECK DONE。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const UD = path.join(ROOT, '.tmp-userdata');
const PORT = 9334;
const TIMEOUT_START = 45000;
const FORCE_PRIVATE = process.argv.includes('--force-private');
const ADB_EXE = path.join(ROOT, 'bin', 'adb.exe');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' :: ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fetchPage() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/json/list', timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const list = JSON.parse(body);
          resolve(list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

let seq = 0;
const pending = new Map();

function evaluate(ws, expression, awaitPromise = true) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(
      JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise, returnByValue: true },
      }),
    );
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('evaluate timeout'));
      }
    }, 60000);
  });
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) return p.reject(new Error(msg.error.message || 'cdp error'));
      const r = msg.result;
      if (r && r.exceptionDetails) {
        return p.reject(new Error(r.exceptionDetails.exception?.description || 'eval threw'));
      }
      p.resolve(r && r.result ? r.result.value : undefined);
    };
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('ws connect failed'));
  });
}

function killTree(pid) {
  try {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } catch {}
}

function readLog() {
  const dir = path.join(UD, 'logs');
  if (!fs.existsSync(dir)) return '';
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.log'))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files.length ? fs.readFileSync(files[0], 'utf8') : '';
}

(async () => {
  if (!fs.existsSync(ELECTRON)) {
    console.log('FAIL 未找到 electron');
    process.exit(1);
  }
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch {}

  /* 强制私有端口模式：在 5037 上放一个「版本不同」的假 server，
     让 app 走隔离分支 —— 这是本次改动新增的那条路，必须单独验。 */
  let fake = null;
  if (FORCE_PRIVATE) {
    try {
      spawn(ADB_EXE, ['-P', '5037', 'kill-server'], { windowsHide: true });
      await sleep(900);
      fake = net.createServer((sock) => {
        sock.on('error', () => {});
        sock.once('data', () => sock.end('OKAY00040026'));
      });
      for (let i = 0; i < 6; i++) {
        const ok = await new Promise((res) => {
          const onErr = () => {
            fake.removeListener('listening', onOk);
            res(false);
          };
          const onOk = () => {
            fake.removeListener('error', onErr);
            res(true);
          };
          fake.once('error', onErr);
          fake.once('listening', onOk);
          fake.listen(5037, '127.0.0.1');
        });
        if (ok) break;
        await sleep(400);
      }
      console.log('[info] 已用假 server 占住 5037（协议 v38）');
    } catch (e) {
      console.log('[warn] 占住 5037 失败：' + e.message);
    }
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${UD}`], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  console.log(`[info] 启动开发态 app pid=${child.pid}`);

  let page = null;
  const t0 = Date.now();
  while (Date.now() - t0 < TIMEOUT_START) {
    page = await fetchPage();
    if (page) break;
    await sleep(500);
  }
  if (!page) {
    check('CDP 页面就绪', false, '超时');
    killTree(child.pid);
    console.log('ADB PORT LOCAL CHECK DONE');
    process.exit(1);
  }
  check('CDP 页面就绪', true, `${Date.now() - t0}ms`);

  const ws = await connect(page.webSocketDebuggerUrl);
  await evaluate(ws, '1+1', false);

  /* 等到主进程完成端口锁定 + 首轮设备扫描 */
  await sleep(3000);

  /* ── ① 环境自检 ── */
  const envRes = await evaluate(ws, 'window.adbApi.checkEnv()');
  const items = envRes?.data?.items || [];
  const serverItem = items.find((i) => i.name === 'adb-server');
  check('环境自检有 adb-server 项', !!serverItem, serverItem ? serverItem.message : '缺失');
  check('adb-server 正常', serverItem?.ok === true, serverItem?.message || '');
  check(
    '端口决策文案可读',
    !!serverItem && /(5037|私有端口|环境变量)/.test(serverItem.message || ''),
    serverItem?.message || '',
  );
  const names = items.map((i) => i.name).join(',');
  check('原有自检项没有被挤掉', /adb/.test(names) && /scrcpy/.test(names), names);

  /* ── ② 设备枚举 ── */
  let devices = [];
  for (let i = 0; i < 6; i++) {
    const r = await evaluate(ws, 'window.adbApi.listDevices()');
    devices = r?.data || [];
    if (devices.length) break;
    await sleep(1500);
  }
  check('能枚举到设备', devices.length > 0, devices.map((d) => `${d.serial}:${d.state}`).join(' ') || '空');

  /* ── ③ 投屏（走 app 真实链路）── */
  const target = devices.find((d) => d.state === 'device');
  let mirror = null;
  if (target) {
    const opts = {
      serial: target.serial,
      maxSize: 1024,
      bitRateMbps: 4,
      maxFps: 30,
      noAudio: true,
      stayAwake: false,
      wakeOnDoubleClick: false,
      alwaysOnTop: false,
      keyboard: 'sdk',
    };
    mirror = await evaluate(ws, `window.adbApi.startMirror(${JSON.stringify(opts)})`);
    const startedOk = mirror?.ok === true && mirror?.data?.running === true;
    check('startMirror 返回运行中', startedOk, JSON.stringify(mirror?.error || mirror?.data || {}).slice(0, 160));

    await sleep(12000);
    const log = readLog();
    const shown = /投屏窗口已显示/.test(log);
    const fps = /\b[1-9]\d* fps/.test(log);
    check('投屏首帧上屏（日志）', shown, shown ? '投屏窗口已显示' : '未见');
    check('收到 fps 行', fps, fps ? '有' : '无');
    const st = await evaluate(ws, 'window.adbApi.mirrorStatus()');
    check('投屏状态仍在运行', st?.data?.running === true, JSON.stringify(st?.data || {}).slice(0, 120));

    await evaluate(ws, 'window.adbApi.stopMirror()');
    await sleep(1200);
    const st2 = await evaluate(ws, 'window.adbApi.mirrorStatus()');
    check('能停止投屏', st2?.data?.running !== true, JSON.stringify(st2?.data || {}));
  } else {
    check('跳过投屏（无在线设备）', false);
  }

  /* ── ④ 日志核对 ── */
  const log = readLog();
  check('日志记录了端口决策', /ADB服务/.test(log), (log.match(/.*ADB服务.*/g) || []).slice(-2).join(' | ').slice(0, 200));
  check('日志无未捕获异常', !/未捕获异常|Unhandled|uncaught/i.test(log));

  const pass = results.filter((r) => r.ok).length;
  console.log(`\n[SUMMARY] ${pass}/${results.length} 通过`);
  results.filter((r) => !r.ok).forEach((r) => console.log(`  未通过：${r.name} ${r.detail}`));

  try {
    ws.close();
  } catch {}
  killTree(child.pid);
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch {}
  if (fake) {
    fake.close();
    await sleep(400);
    spawn(ADB_EXE, ['-P', '5037', 'devices'], { windowsHide: true });
    console.log('[info] 5037 已恢复');
  }
  console.log('ADB PORT LOCAL CHECK DONE');
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => {
  console.error('FAILED', e && e.message);
  console.log('ADB PORT LOCAL CHECK DONE');
  process.exit(1);
});
