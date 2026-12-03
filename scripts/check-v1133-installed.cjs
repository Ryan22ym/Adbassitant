/**
 * 安装版 v1.1.33 验收（CDP 连真跑起来的打包产物）
 *
 * 验的是「装完之后，用户看到的版本和更新说明是不是这一版」：
 *   · 侧栏版本号 = v1.1.33；
 *   · 设置页「软件更新」里的更新日志是 1.1.33 的两条（重进 / 强重进），
 *     而不是上一版残留 —— VERSION_NOTES 的 key 写错时这里会立刻红。
 *
 * 功能栏那两个按钮本身在 dev 版用真机回归过（check:mirror-reenter，同一份 bundle
 * 打进的 asar），安装版不再重复投屏：打包版的 adb 走私有端口，有别的 server
 * 占着 USB 时看不到设备，会把环境问题误报成功能坏了。
 *
 * 跑法（默认找本机安装目录，可用 ADBA_EXE 覆盖）：
 *   node scripts/check-v1133-installed.cjs
 * 结果：ui-shots/_v1133-installed.log
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const EXE =
  process.env.ADBA_EXE ||
  path.join(process.env.LOCALAPPDATA, 'Programs', 'ADBAssistant', 'ADB桌面助手.exe');
const PORT = 9361;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_v1133-installed.log');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(LOG, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) =>
  fs.appendFileSync(LOG, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
let failed = 0;
function ok(cond, name, detail) {
  if (!cond) failed++;
  log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ::  ' + detail : ''}`);
}

class Cdp {
  constructor(url) {
    this.id = 0;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('CDP 连接失败: ' + (e.message || '?'))));
    });
    this.ws.addEventListener('message', (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject, timer } = this.pending.get(m.id);
        clearTimeout(timer);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      }
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval 异常');
    return r.result ? r.result.value : undefined;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const listTarget = () =>
  new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/json/list`, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body).find((t) => t.type === 'page' && t.webSocketDebuggerUrl));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(null);
    });
  });

let child = null;
const launch = async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(EXE, [`--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], {
    env,
    detached: true,
    stdio: 'ignore',
    cwd: path.dirname(EXE),
  });
  child.unref();
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(1000);
    target = await listTarget();
  }
  if (!target) throw new Error('60s 内没开出调试端点');
  const page = new Cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  return page;
};

const goto = async (page, hash) => {
  await page.eval(
    `(() => { const a = document.querySelector('.nav-item[href="${hash}"]'); if (a) a.click(); return !!a; })()`,
  );
  await sleep(900);
};

const killApp = () => {
  if (!child) return;
  try {
    execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
  } catch {
    /* 已退出 */
  }
};

(async () => {
  log('=== INSTALLED v1.1.33 CHECK ===');
  log('exe: ' + EXE);
  ok(fs.existsSync(EXE), 'A0 exe 存在');

  let page;
  try {
    page = await launch();
  } catch (e) {
    ok(false, 'A1 启动失败', e.message);
    killApp();
    log(`汇总：失败 ${failed}`);
    process.exit(1);
  }

  try {
    await sleep(2500);

    /* A. 版本 */
    const ver = await page.eval(
      `document.querySelector('.sidebar')?.textContent.match(/v\\d+\\.\\d+\\.\\d+/)?.[0] || ''`,
    );
    ok(ver === 'v1.1.33', 'A2 侧栏版本号 = v1.1.33', ver);

    /* B. 主窗口没崩：设备页能正常渲染 */
    await goto(page, '#/');
    const devText = await page.eval(`document.querySelector('.page.is-active')?.textContent || ''`);
    ok(devText.length > 20, 'B1 设备页正常渲染', `${devText.length} 字`);

    /* C. 设置页更新日志 = 本版两条 */
    await goto(page, '#/settings');
    const notes = await page.eval(`(() => {
      const page = document.querySelector('.page.is-active');
      return page ? page.textContent.replace(/\\s+/g, ' ') : '';
    })()`);
    ok(notes.includes('功能栏新增「重进」'), 'C1 更新日志有「重进」条目');
    ok(notes.includes('「强重进」'), 'C2 更新日志有「强重进」条目');
    ok(!notes.includes('修复右侧功能栏被别的窗口盖住'), 'C3 没有混进上一版的更新日志');

    /* D. 功能栏开关仍在（新按钮挂在同一条栏上，开关不能掉） */
    ok(notes.includes('投屏窗口功能栏'), 'D1 设置页仍有「投屏窗口功能栏」开关');
  } catch (e) {
    ok(false, '异常', e.message);
  }

  killApp();
  await sleep(800);
  log(`汇总：失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})();
