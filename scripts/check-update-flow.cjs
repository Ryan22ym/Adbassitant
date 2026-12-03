/**
 * 「确认更新」对话框 + 两个入口一致性 界面验收（v1.1.31）。
 *
 * 验什么（对着需求逐条）：
 *   ① 更新面板里**不再**出现「更新源」「运行库指纹」两行，其余 kv 行原样保留；
 *   ② 左下角「检测到新版本」卡片的「更新」→ 就地弹确认框（不跳设置页）；
 *   ③ 设置页「更新」→ 弹**同一个**确认框（同版本提示、同按钮、同流程）；
 *   ④ 确认后直接跑：下载 → 交接（applyUpdate）→ 重启，中间不再问第二次；
 *   ⑤ 失败时对话框里给原样原因，可以返回重试 / 关闭，不会把界面卡死。
 *
 * 跑法（脚本自己当 Electron 主进程，读 dist/ 构建产物）：
 *   python scripts/run-electron.py scripts/check-update-flow.cjs \
 *     --watch ui-shots/_update-flow.log --until "UPDATE FLOW CHECK DONE" --timeout 300
 *   （改完 src/ 先 `npm run build:renderer`）
 *
 * 🔴 主进程侧的 update:context / update:check / update:download / update:apply 全部换成
 *    定值回包：真跑一遍 applyUpdate 会真的替换文件并重启，验收脚本绝不能碰。
 *    被验的 React 逻辑（确认框、版本提示、进度、错误态）都是真的。
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_update-flow.log');

function log(...a) {
  fs.appendFileSync(
    LOG,
    a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n',
  );
}

const electronMain = require('electron');
if (typeof electronMain !== 'object' || !electronMain.app) process.exit(2);
const { app, BrowserWindow, ipcMain } = electronMain;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 版本号带随机尾巴：本机 localStorage 里可能残留上次跑留下的「取消过 9.9.9」，
   同一个号会被直接吞掉（UpdateTip 按版本记忆），那样 tip 永远不出现 */
const FAKE_VERSION = `9.9.${100 + Math.floor(Math.random() * 800)}`;
const CUR_VERSION = '1.1.30';
const APPLY_FAIL = '验收脚本拦截：不真的替换文件';

let fails = 0;
const ok = (cond, name, detail) => {
  if (!cond) fails++;
  log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
};

const clickSel = (win, sel) =>
  win.webContents.executeJavaScript(
    `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`,
  );

const clickNav = (win, label) =>
  win.webContents.executeJavaScript(`(() => {
    const it = Array.from(document.querySelectorAll('.nav-item'))
      .find((a) => (a.textContent || '').replace(/\\s+/g, '').startsWith(${JSON.stringify(label)}));
    if (!it) return false;
    it.click();
    return true;
  })()`);

/* 对话框现状：一句话把要断言的都取回来 */
const DIALOG = `(() => {
  const d = document.querySelector('[data-update-dialog]');
  const q = (s) => document.querySelector(s);
  const vis = (el) => !!el && el.getClientRects().length > 0;
  const txt = (el) => (el ? (el.textContent || '').replace(/\\s+/g, ' ').trim() : '');
  if (!d) return { open: false, hash: location.hash };
  const confirm = q('[data-update-dialog-confirm]');
  const cancel = q('[data-update-dialog-cancel]');
  return {
    open: true,
    hash: location.hash,
    step: d.getAttribute('data-update-dialog-step'),
    title: txt(q('.upd-title')),
    sub: txt(q('.upd-sub')),
    version: txt(q('[data-update-dialog-version]')),
    notes: txt(q('[data-update-dialog-notes]')),
    progress: vis(q('[data-update-dialog-progress]')),
    error: txt(q('[data-update-dialog-error]')),
    confirmText: txt(confirm),
    cancelText: txt(cancel),
    confirmVisible: vis(confirm),
    cardW: Math.round((q('.upd-card') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width),
  };
})()`;

const snapDialog = (win) => win.webContents.executeJavaScript(DIALOG);

const waitDialog = async (win, pred, timeout = 6000, step = 120) => {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    last = await snapDialog(win);
    if (last && pred(last)) return last;
    await sleep(step);
  }
  return last;
};

/* 更新面板现状 */
const PANEL = `(() => {
  const p = document.querySelector('[data-update-panel]');
  if (!p) return { found: false };
  const kv = {};
  p.querySelectorAll('.kv').forEach((r) => {
    const k = r.querySelector('.kv-key');
    const v = r.querySelector('.kv-value');
    if (k && v) kv[(k.textContent || '').trim()] = (v.textContent || '').trim();
  });
  const start = p.querySelector('[data-update-download]');
  return {
    found: true,
    checkState: p.getAttribute('data-update-check'),
    kv,
    startText: start ? (start.textContent || '').trim() : '',
    hasStart: !!start,
  };
})()`;

const snapPanel = (win) => win.webContents.executeJavaScript(PANEL);

const waitPanel = async (win, pred, timeout = 8000, step = 150) => {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    last = await snapPanel(win);
    if (last && pred(last)) return last;
    await sleep(step);
  }
  return last;
};

/* ------------------------------------------------------------------ */

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(LOG, '');

  const { registerIpc } = require(path.join(ROOT, 'dist-electron', 'electron', 'ipc.js'));
  registerIpc();

  const ctx = {
    version: CUR_VERSION,
    kind: 'asar',
    packaged: true,
    electronVersion: '33.4.11',
    runtimeHash: 'deadbeefdeadbeefdeadbeefdeadbeef',
    targetPath: 'C:/fake/app.asar',
    targetWritable: true,
    canUpdate: true,
    hasBackup: true,
    backupVersion: '1.1.29',
    updateDir: 'C:/fake/update',
  };
  ipcMain.removeHandler('update:context');
  ipcMain.handle('update:context', async () => ({ ok: true, data: ctx }));

  ipcMain.removeHandler('update:check');
  ipcMain.handle('update:check', async () => ({
    ok: true,
    data: {
      ok: true,
      reason: '发现新版本',
      sourceDesc: '本机假更新源（验收脚本）',
      configured: true,
      hasUpdate: true,
      currentVersion: CUR_VERSION,
      checkedAt: '2026-11-25 14:00',
      latest: {
        version: FAKE_VERSION,
        publishedAt: '2026-11-25T13:00:00+08:00',
        notes: '这是验收脚本注入的更新说明。\n第二条用于验证换行。',
        critical: false,
        pkg: { url: 'http://127.0.0.1:1/pkg.zip', size: 1258291, sha256: 'deadbeef' },
        pkgForm: 'asar',
      },
    },
  }));

  /* 拖 500ms：好观察「确认之后确实是下载态，而不是一闪而过」 */
  ipcMain.removeHandler('update:download');
  ipcMain.handle('update:download', async () => {
    await sleep(500);
    return {
      ok: true,
      data: { ok: true, reason: '', warning: '', manifest: { version: FAKE_VERSION }, zipSize: 1258291, fileCount: 12 },
    };
  });

  /* 🔴 永远失败：真正的 applyUpdate 会拉起更新助手替换文件并重启 */
  ipcMain.removeHandler('update:apply');
  ipcMain.handle('update:apply', async () => ({ ok: false, error: APPLY_FAIL }));

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'dist-electron', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  const rendererErrors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) rendererErrors.push(msg);
  });

  try {
    await win.loadFile(path.join(ROOT, 'dist', 'index.html'), { hash: '/' });
    win.show();
    await sleep(1200);

    /* ---------------- 段一：设置页面板的信息行 ---------------- */

    ok((await clickNav(win, '设置')) === true, '能切到设置页');
    let panel = await waitPanel(win, (p) => p.found && p.checkState === 'available', 9000);
    ok(!!panel.found, '设置页渲染出「软件更新」面板');
    if (!panel.found) throw new Error('面板没渲染出来，先 npm run build:renderer 再跑');
    ok(panel.checkState === 'available', '注入「有新版本 + 有包」后进入 available 态', panel.checkState);

    const keys = Object.keys(panel.kv);
    log('  · kv 行：' + keys.join(' | '));
    ok(!keys.includes('更新源'), '🔴 面板里不再有「更新源」这一行', keys.join('|'));
    ok(!keys.includes('运行库指纹'), '🔴 面板里不再有「运行库指纹」这一行', keys.join('|'));
    ok(
      ['当前版本', '程序形态', '最近检查', '运行时'].every((k) => keys.includes(k)),
      '其余四行原样保留（当前版本 / 程序形态 / 最近检查 / 运行时）',
      keys.join('|'),
    );
    ok(panel.hasStart && panel.startText === '更新', '主按钮文案简化为「更新」', panel.startText);

    /* 展开面板留一张图（信息行的排版要靠眼睛看：4 行会不会掉一个到第二行） */
    /* 卡片默认展开（Conf/panels.json 的 settings.update=true），别再多点一下把它收起来 */
    await win.webContents.executeJavaScript(
      `(() => { const p = document.querySelector('[data-update-panel]'); if (p) p.scrollIntoView({ block: 'center' }); return true; })()`,
    );
    await sleep(400);
    const panelImg = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'update-panel.png'), panelImg.toPNG());
    log('  · 截图 -> ui-shots/update-panel.png');

    /* ---------------- 段二：入口 A —— 设置页点「更新」 ---------------- */

    ok((await clickSel(win, '[data-update-download]')) === true, '能点到设置页的「更新」');
    const d1 = await waitDialog(win, (d) => d.open && d.step === 'ask', 5000);
    ok(d1.open && d1.step === 'ask', '弹出确认框，停在「确认」态', String(d1.step));
    ok(
      new RegExp(`v${CUR_VERSION.replace(/\./g, '\\.')}\\s*→\\s*v${FAKE_VERSION.replace(/\./g, '\\.')}`).test(d1.version),
      '确认框写明「从哪个版本到哪个版本」',
      d1.version,
    );
    ok(/确认更新/.test(d1.title), '标题是「确认更新」', d1.title);
    ok(/重启/.test(d1.sub), '副标题说清「会重启」', d1.sub);
    ok(d1.confirmText === '立即更新', '有「立即更新」主按钮', d1.confirmText);
    ok(d1.cancelText === '取消', '有「取消」按钮', d1.cancelText);
    ok(/验收脚本注入的更新说明/.test(d1.notes), '确认框里带上了更新说明', d1.notes.slice(0, 40));
    ok(d1.cardW > 300 && d1.cardW <= 460, '对话框宽度在合理区间（不是挤成一条）', `${d1.cardW}px`);
    const versionLineA = d1.version;

    /* 取消能干净地关掉，且不会留下半截状态 */
    ok((await clickSel(win, '[data-update-dialog-cancel]')) === true, '能点「取消」');
    const closed = await waitDialog(win, (d) => !d.open, 3000);
    ok(!closed.open, '取消后对话框关闭');

    /* ---------------- 段三：入口 B —— 左下角卡片点「更新」 ---------------- */

    ok((await clickNav(win, '设备')) === true, '切回设备页（离开设置页）');
    await sleep(600);

    /* 卡片是 store 驱动的：设置页那次检查已经把 updateInfo 写进 store，切页后仍在 */
    let tip = await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('[data-update-tip]');
      const go = document.querySelector('[data-update-tip-go]');
      const sb = document.querySelector('.sidebar');
      return {
        found: !!t,
        visible: !!t && t.getClientRects().length > 0,
        collapsed: !!sb && sb.classList.contains('collapsed'),
        goText: go ? (go.textContent || '').trim() : '',
        ver: t ? t.getAttribute('data-update-tip') : '',
      };
    })()`);
    if (!tip.found || tip.collapsed) {
      /* 侧栏收起时不渲染卡片（设计如此），展开再看一次 */
      await clickSel(win, '.sidebar-toggle');
      await sleep(500);
      tip = await win.webContents.executeJavaScript(`(() => {
        const t = document.querySelector('[data-update-tip]');
        const go = document.querySelector('[data-update-tip-go]');
        const sb = document.querySelector('.sidebar');
        return {
          found: !!t, visible: !!t && t.getClientRects().length > 0,
          collapsed: !!sb && sb.classList.contains('collapsed'),
          goText: go ? (go.textContent || '').trim() : '',
          ver: t ? t.getAttribute('data-update-tip') : '',
        };
      })()`);
    }
    ok(tip.found && tip.visible, '左下角出现「检测到新版本」卡片', JSON.stringify(tip));
    ok(tip.ver === FAKE_VERSION, '卡片挂在目标版本上', String(tip.ver));
    ok(tip.goText === '更新', '卡片上的按钮是「更新」', tip.goText);

    ok((await clickSel(win, '[data-update-tip-go]')) === true, '能点卡片上的「更新」');
    const d2 = await waitDialog(win, (d) => d.open && d.step === 'ask', 5000);
    ok(d2.open, '卡片入口也弹出确认框');
    ok(d2.hash === '#/', '🔴 没有跳去设置页（就地弹框）', String(d2.hash));
    ok(
      d2.version === versionLineA,
      '🔴 两个入口的版本提示逐字一致',
      `${versionLineA} ≠ ${d2.version}`,
    );
    ok(
      d2.title === d1.title && d2.confirmText === d1.confirmText && d2.cancelText === d1.cancelText,
      '🔴 两个入口的标题与按钮文案一致',
      `${d2.title}/${d2.confirmText}/${d2.cancelText}`,
    );

    /* ---------------- 段四：确认后直接跑（下载 → 交接 → 失败回到错误态） ---------------- */

    ok((await clickSel(win, '[data-update-dialog-confirm]')) === true, '能点「立即更新」');
    const d3 = await waitDialog(win, (d) => d.step === 'download' || d.step === 'error', 4000, 60);
    ok(d3.step === 'download', '确认后立刻进入下载态（不再问第二次）', String(d3.step));
    ok(d3.progress, '下载态里有进度条');
    ok(!d3.confirmVisible, '下载中不再显示「立即更新」（防重复点）');

    const d4 = await waitDialog(win, (d) => d.step === 'error', 6000);
    ok(d4.step === 'error', '交接失败时停在错误态', String(d4.step));
    ok(d4.error.includes(APPLY_FAIL), '错误原因原样展示（来自主进程）', d4.error.slice(0, 60));

    /* 返回重试 / 关闭两条出口都要通 */
    ok((await clickSel(win, '[data-update-dialog-retry]')) === true, '错误态能「返回重试」');
    const d5 = await waitDialog(win, (d) => d.step === 'ask', 3000);
    ok(d5.step === 'ask' && !d5.error, '返回后回到确认态，错误文案清掉', String(d5.step));
    ok((await clickSel(win, '[data-update-dialog-cancel]')) === true, '能关掉');
    const d6 = await waitDialog(win, (d) => !d.open, 3000);
    ok(!d6.open, '关闭后对话框消失');

    /* ---------------- 段五：截图 + 渲染错误 ---------------- */

    await clickNav(win, '设置');
    await sleep(500);
    await clickSel(win, '[data-update-download]');
    await waitDialog(win, (d) => d.open, 3000);
    await sleep(300);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'update-dialog.png'), img.toPNG());
    log('  · 截图 -> ui-shots/update-dialog.png');
    await clickSel(win, '[data-update-dialog-cancel]');

    ok(rendererErrors.length === 0, '渲染层没有报错', rendererErrors.slice(0, 3).join(' | '));
  } catch (e) {
    fails++;
    log('[FAIL] 运行异常 :: ' + (e && e.message ? e.message : String(e)));
  } finally {
    /* 收尾：把可能残留的「此版本别再提醒我」清掉，免得影响下次跑 */
    try {
      await win.webContents.executeJavaScript(
        `localStorage.removeItem('adb-update-tip-dismissed'), true`,
      );
    } catch {
      /* ignore */
    }
    await sleep(200);
  }

  log(fails === 0 ? '\nUPDATE FLOW CHECK: 全部通过' : `\nUPDATE FLOW CHECK: ${fails} 项失败`);
  log('UPDATE FLOW CHECK DONE');
  app.exit(fails === 0 ? 0 : 1);
});
