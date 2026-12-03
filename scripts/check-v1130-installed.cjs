/**
 * 安装版 v1.1.30 验收（CDP 连真跑起来的打包产物）
 *
 * 与本机安装版脚本 check-v1129-installed.cjs 的分工一样：验的是「打包产物装完之后
 * 界面里真有这些东西」，而 1.1.30 的重点是：
 *   · 设置页瘦身：窗口记忆 / 投屏功能栏 / 导航增强 变成三张无标题单行卡片，且排在最末；
 *   · 无线调试配对不再把 5555 当默认端口（页面上不该再出现 5555）；
 *   · 更新日志已经是 1.1.30 的三条。
 *
 * 跑法（默认找本机安装目录，可用 ADBA_EXE 覆盖）：
 *   node scripts/check-v1130-installed.cjs
 *   ADBA_EXE=D:\...\_verify-1130\ADB桌面助手.exe node scripts/check-v1130-installed.cjs
 * 结果：ui-shots/_v1130-installed.log
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const EXE =
  process.env.ADBA_EXE ||
  path.join(process.env.LOCALAPPDATA, 'Programs', 'ADBAssistant', 'ADB桌面助手.exe');
const PORT = 9359;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_v1130-installed.log');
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
  log('=== INSTALLED v1.1.30 CHECK ===');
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
    ok(ver === 'v1.1.30', 'A2 侧栏版本号 = v1.1.30', ver);

    /* B. 设备页：无线调试配对（1.1.30 修了 5555 误导） */
    await goto(page, '#/');
    const devText = await page.eval(`document.querySelector('.page.is-active')?.textContent || ''`);
    ok(devText.includes('无线调试配对'), 'B1 设备页有「无线调试配对」入口');
    ok(!devText.includes('5555'), 'B2 设备页不再出现 5555', devText.includes('5555') ? '仍有 5555' : '');
    ok(!devText.includes('默认端口'), 'B3 不再声称有默认端口');

    /* C. 设置页：三张单行卡片 + 排在最末 */
    await goto(page, '#/settings');
    const cards = await page.eval(`(() => {
      const page = document.querySelector('.page.is-active');
      const all = [...page.querySelectorAll('.card')];
      const pick = (sel) => {
        const el = page.querySelector(sel);
        const card = el ? el.closest('.card') : null;
        return card
          ? {
              exists: true,
              hasTitle: !!card.querySelector('.card-title, .card-head, .card-header'),
              lines: card.querySelectorAll('.setting-line').length,
              text: card.textContent.trim().replace(/\\s+/g, ' '),
              index: all.indexOf(card),
              total: all.length,
            }
          : { exists: false };
      };
      return {
        win: pick('[data-win-remember]'),
        bar: pick('[data-mirror-bar-line]'),
        nav: pick('[data-nav-adv-switch]'),
      };
    })()`);

    for (const [key, label] of [
      ['win', 'C1 「记住窗口大小和位置」'],
      ['bar', 'C2 「投屏窗口功能栏」'],
      ['nav', 'C3 「导航增强」'],
    ]) {
      const c = cards[key];
      ok(c.exists, label + ' 卡片存在');
      ok(c.exists && !c.hasTitle, label + ' 无标题栏', c.hasTitle ? '仍有标题' : '');
      ok(c.exists && c.lines === 1, label + ' 只有 1 行', String(c.lines));
      ok(c.exists && c.text.length <= 30, label + ' 无多余说明文字', c.text || '');
    }
    const tail = ['win', 'bar', 'nav'].every(
      (k) => cards[k].exists && cards[k].index >= cards[k].total - 3,
    );
    ok(tail, 'C4 三张卡片都在设置页最末');

    /* D. 更新日志 */
    const st = await page.eval(`document.querySelector('.page.is-active')?.textContent || ''`);
    ok(st.includes('1. 修复退出投屏后重新投屏时窗口仍被钉住'), 'D1 更新日志第一条是 pin 修复');
    ok(st.includes('2. 修复无线调试配对成功却连接失败'), 'D2 更新日志第二条是配对修复');
    ok(st.includes('3. 设置页瘦身'), 'D3 更新日志第三条是设置页瘦身');

    /* E. 快速回归：工具页标签没丢 */
    await goto(page, '#/tools');
    const tabs = await page.eval(
      `[...document.querySelectorAll('.page.is-active .tab')].map(x=>x.textContent.trim())`,
    );
    ok(tabs.length === 9, 'E1 常用工具 9 个标签', String(tabs.length));
  } finally {
    try {
      page && page.close();
    } catch {
      /* ignore */
    }
    killApp();
  }

  log(failed ? `汇总：失败 ${failed}` : '汇总：全部通过');
  log('V1130 INSTALLED CHECK DONE');
  process.exit(failed ? 1 : 0);
})();
