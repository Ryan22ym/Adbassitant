/**
 * 安装版 v1.1.29 验收（连本机装好的 exe，CDP）
 *
 * 与三个 check-v1129*.cjs 的分工：
 *   那三个验源码 / 解析逻辑；这个验「装完之后界面上真有这些入口」——
 *   asar 里有字符串不代表打包配置、Conf 模板、渲染层都对得上，
 *   只有真开一次装好的程序看 DOM 才算数。
 *
 * 只读不写：不碰 Conf / settings，验完把自己拉起的实例关掉。
 *
 * 跑法：node scripts/check-v1129-installed.cjs
 * 结果：ui-shots/_v1129-installed.log
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const EXE = path.join(process.env.LOCALAPPDATA, 'Programs', 'ADBAssistant', 'ADB桌面助手.exe');
const PORT = 9358;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_v1129-installed.log');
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

const launch = async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], {
    env,
    detached: true,
    stdio: 'ignore',
    cwd: os.tmpdir(),
  });
  child.unref();
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(1000);
    target = await listTarget();
  }
  if (!target) throw new Error('安装版 60s 内没开出调试端点');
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
  try {
    execSync('taskkill /IM "ADB桌面助手.exe" /F', { stdio: 'ignore' });
  } catch {
    /* 本来就没在跑 */
  }
};

(async () => {
  log('=== INSTALLED v1.1.29 CHECK ===');
  ok(fs.existsSync(EXE), 'A0 安装版 exe 存在', EXE);
  killApp();
  await sleep(800);

  let page;
  try {
    page = await launch();
  } catch (e) {
    ok(false, 'A1 启动安装版失败', e.message);
    killApp();
    log(`汇总：失败 ${failed}`);
    process.exit(1);
  }

  try {
    await sleep(2500);

    const ver = await page.eval(
      `document.querySelector('.sidebar')?.textContent.match(/v\\d+\\.\\d+\\.\\d+/)?.[0] || ''`,
    );
    ok(ver === 'v1.1.29', 'A2 侧栏版本号 = v1.1.29', ver);

    /* 设备页：无线配对三选一 */
    await goto(page, '#/');
    const seg = await page.eval(
      `[...document.querySelectorAll('.page.is-active .seg-item, .page.is-active .segmented button, .page.is-active button')].map(b=>b.textContent.trim())`,
    );
    ok(seg.includes('无线调试配对'), 'B1 设备页有「无线调试配对」入口');
    ok(seg.includes('USB 一键转无线'), 'B2 老的 USB 一键转无线还在');
    const batch = await page.eval(`document.querySelectorAll('.page.is-active .dev-check').length`);
    ok(batch >= 1, 'B3 设备行有批量勾选框', `${batch} 个`);

    /* 常用工具：9 个标签 */
    await goto(page, '#/tools');
    const tabs = await page.eval(
      `[...document.querySelectorAll('.page.is-active .tab')].map(x=>x.textContent.trim())`,
    );
    ok(tabs.length === 9, 'C1 常用工具 9 个标签', String(tabs.length));
    ok(tabs.includes('文件管理'), 'C2 文件管理标签');
    ok(tabs.includes('性能监控'), 'C3 性能监控标签');
    ok(tabs.includes('UI 检查器'), 'C4 UI 检查器标签');

    /* 文件管理面板真的能列目录（真机在场时） */
    await page.eval(
      `[...document.querySelectorAll('.page.is-active .tab')].find(x=>x.textContent.trim()==='文件管理')?.click()`,
    );
    await sleep(2500);
    const fsRows = await page.eval(`document.querySelectorAll('.page.is-active .devfs-row').length`);
    ok(fsRows > 0, 'C5 文件管理能列出设备目录', `${fsRows} 项`);

    /* 性能监控面板 */
    await page.eval(
      `[...document.querySelectorAll('.page.is-active .tab')].find(x=>x.textContent.trim()==='性能监控')?.click()`,
    );
    await sleep(800);
    const perfCards = await page.eval(`document.querySelectorAll('.page.is-active .perf-card').length`);
    ok(perfCards === 4, 'C6 性能监控 4 张指标卡', String(perfCards));

    /* Logcat：高亮 + 方案 */
    await goto(page, '#/logcat');
    const lc = await page.eval(
      `[...document.querySelectorAll('.page.is-active input')].map(i=>i.placeholder||'')`,
    );
    ok(lc.some((p) => p.includes('Exception, ANR')), 'D1 Logcat 高亮输入框在');
    const lcText = await page.eval(`document.querySelector('.page.is-active')?.textContent || ''`);
    ok(lcText.includes('过滤方案') && lcText.includes('保存当前条件'), 'D2 过滤方案入口在');

    /* 设置页：通知镜像开关 */
    await goto(page, '#/settings');
    const st = await page.eval(`document.querySelector('.page.is-active')?.textContent || ''`);
    ok(st.includes('手机通知镜像到 Windows'), 'E1 通知镜像开关在');
    ok(st.includes('1. 设备页新增「无线调试配对」'), 'E2 更新日志已是 1.1.29');
  } finally {
    try {
      page && page.close();
    } catch {
      /* ignore */
    }
    killApp();
  }

  log(failed ? `汇总：失败 ${failed}` : '汇总：全部通过');
  log('V1129 INSTALLED CHECK DONE');
  process.exit(failed ? 1 : 0);
})();
