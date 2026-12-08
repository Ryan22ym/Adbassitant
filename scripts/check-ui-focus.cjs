/**
 * 键盘焦点环覆盖校验（UI 2.0 · Step 1 验收第 6 项）。
 *
 * 计划书 §4.4 第 6 项要求：遍历 13 个页面的可聚焦元素，断言全部有 2px outline。
 *
 * 🔴 为什么不能靠 `el.focus()` 断言
 * ------------------------------------------------------------------
 * Chromium 130 下 `el.focus({ focusVisible: true })` **不会**让 `:focus-visible` 命中
 * （实测 matches(':focus-visible') === false），纯 `.focus()` 更不会 ——
 * 而 `:focus-visible` 只在「上一次交互是键盘」时才由 UA 判定。
 * 所以这里走 CDP 的 `CSS.forcePseudoState` 强制 ['focus','focus-visible']，
 * 再读 getComputedStyle。这条路实测可行（webContents.debugger.attach('1.3')）。
 *
 * 🔴 判据不是死等 '2px'
 * ------------------------------------------------------------------
 * 本机 scaleFactor=1.25，`outline: 2px` 的 getComputedStyle().outlineWidth
 * 实测读出 **1.6px**（2 ÷ 1.25，Chromium 按物理像素对齐后的值）。
 * 所以判据是：宽度 ≥ 1.5px 且 outlineStyle ≠ none 且颜色 alpha > 0。
 *
 * 🔴 只查活动页面
 * ------------------------------------------------------------------
 * 本项目页面是**常驻**的（切走只是 `.page.is-idle { visibility: hidden }`），
 * 不是 display:none —— 所以 document.querySelectorAll 会选到全部 12 个页面的元素，
 * 且 getClientRects().length 仍然 > 0。必须把作用域限定在 `.page.is-active`。
 *
 * 覆盖面（13 = 12 个路由 + AppsPage 的「安装包管理」tab）
 * ------------------------------------------------------------------
 * PackageManager 不是独立路由，是 AppsPage 里 `tab === 'packages'` 才挂载的组件，
 * 单独作为一个检查面（计划书说的「13 个页面」含它）。
 *
 * 跑法：
 *   python scripts/run-electron.py scripts/check-ui-focus.cjs \
 *     --watch ui-shots/_focus-check.log --until "FOCUS CHECK DONE" --timeout 600
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, '_focus-check.log');
fs.writeFileSync(LOG, '');

const log = (...a) =>
  fs.appendFileSync(LOG, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');

const electronMain = require('electron');
if (typeof electronMain !== 'object' || !electronMain.app) process.exit(2);
const { app, BrowserWindow } = electronMain;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 12 个路由（与 src/App.tsx 的 PAGES 一致） */
const ROUTES = [
  { hash: '/', name: '设备' },
  { hash: '/mirror', name: '投屏' },
  { hash: '/tools', name: '常用工具' },
  { hash: '/toolbox', name: '工具箱' },
  { hash: '/apps', name: '应用管理' },
  { hash: '/logcat', name: '实时 Logcat' },
  { hash: '/weaknet', name: '弱网模拟' },
  { hash: '/clicker', name: '自动连点器' },
  { hash: '/command', name: '命令终端' },
  { hash: '/logs', name: '日志' },
  { hash: '/ai', name: 'AI 助手' },
  { hash: '/settings', name: '设置' },
];

/** 可聚焦选择器（与 ui.css 的 :where() 兜底规则保持一致，排除 tabindex="-1"） */
const FOCUSABLE =
  'a,button,input,select,textarea,[tabindex]:not([tabindex="-1"])';

/** 判定阈值：2px 在 1.25 缩放下读出 1.6px */
const MIN_W = 1.5;

let win;
let dbg;
const rendererErrors = [];
const rows = [];

const ok = (cond, name, detail) =>
  rows.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);

/* ------------------------------------------------------------------ */
/* 渲染层辅助                                                          */
/* ------------------------------------------------------------------ */

/** 给活动页内的候选元素打编号，返回 [{i, tag, cls, skip, why}] */
const TAG_EXPR = `(() => {
  const SEL = ${JSON.stringify(FOCUSABLE)};
  const scope = document.querySelector('.page.is-active') || document.body;
  const list = [...scope.querySelectorAll(SEL)];
  const out = [];
  list.forEach((el, i) => {
    el.setAttribute('data-focus-probe', String(i));
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    let skip = '', why = '';
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') { skip = 'disabled'; }
    else if (cs.visibility === 'hidden' || cs.display === 'none') { skip = 'hidden'; }
    else if (r.width === 0 || r.height === 0) { skip = 'zero-size'; }
    else if (el.closest('[aria-hidden="true"]')) { skip = 'aria-hidden'; }
    out.push({
      i,
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === 'string' ? el.className : '').trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.'),
      skip, why,
    });
  });
  return { total: list.length, items: out, dpr: window.devicePixelRatio };
})()`;

/** 读某个元素的 outline（必须在 forcePseudoState 之后调用） */
const READ_EXPR = (i) => `(() => {
  const el = document.querySelector('[data-focus-probe="${i}"]');
  if (!el) return null;
  const s = getComputedStyle(el);
  const m = /^rgba?\\(([^)]+)\\)/.exec(s.outlineColor || '');
  let alpha = 1;
  if (m) { const p = m[1].split(/[,\\s/]+/).filter(Boolean); if (p.length >= 4) alpha = parseFloat(p[3]); }
  return {
    w: parseFloat(s.outlineWidth) || 0,
    st: s.outlineStyle,
    c: s.outlineColor,
    off: s.outlineOffset,
    alpha,
  };
})()`;

/**
 * 批量读：把一批元素**同时**置于 focus-visible，然后一次读回全部。
 *
 * 🔴 为什么能批量：forcePseudoState 是 per-node 的伪类强制，多个节点同时处于
 * :focus-visible 互不影响（各算各的样式），所以不必「force 一个读一个」。
 * 这样 CDP 往返从 3N 降到 2N + 1。
 */
const FORCE_BATCH = 12;
const READ_BATCH = (ids) => `(() => {
  const out = {};
  for (const i of ${JSON.stringify(ids)}) {
    const el = document.querySelector('[data-focus-probe="' + i + '"]');
    if (!el) { out[i] = null; continue; }
    const s = getComputedStyle(el);
    const m = /^rgba?\\(([^)]+)\\)/.exec(s.outlineColor || '');
    let alpha = 1;
    if (m) { const p = m[1].split(/[,\\s/]+/).filter(Boolean); if (p.length >= 4) alpha = parseFloat(p[3]); }
    out[i] = { w: parseFloat(s.outlineWidth) || 0, st: s.outlineStyle, c: s.outlineColor, off: s.outlineOffset, alpha };
  }
  return out;
})()`;

const UNTAG_EXPR = `document.querySelectorAll('[data-focus-probe]').forEach((e) => e.removeAttribute('data-focus-probe'))`;

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function goto(hash) {
  await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`);
  await sleep(520);
}

async function checkSurface(label) {
  const tagged = await win.webContents.executeJavaScript(TAG_EXPR);
  if (!tagged || !tagged.items) {
    ok(false, `${label} 收集可聚焦元素`, '活动页容器不存在');
    return { checked: 0, bad: 0 };
  }

  const live = tagged.items.filter((x) => !x.skip);
  if (live.length === 0) {
    /*
     * 🔴 候选 0 个必须判 FAIL，不能当「无断言」放过 ——
     * 实测脚本漏调 ipc.registerIpc() 时，渲染层全是
     * "No handler registered for 'conf:get'"，设置页整个渲染不出内容，
     * 于是「0 个可聚焦元素 → PASS」是彻底的假通过。
     */
    ok(false, `${label} 可聚焦元素 0 个（页面没渲染出来？）`,
      `候选 ${tagged.total}，全部跳过`);
    await win.webContents.executeJavaScript(UNTAG_EXPR);
    return { checked: 0, bad: 1 };
  }

  /* 一次性拿全部 nodeId（DOM.querySelectorAll 的顺序 = 文档序 = 编号顺序） */
  const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 1 });
  const { nodeIds } = await dbg.sendCommand('DOM.querySelectorAll', {
    nodeId: root.nodeId,
    selector: '[data-focus-probe]',
  });

  const bad = [];
  const widths = new Map();
  for (let start = 0; start < live.length; start += FORCE_BATCH) {
    const chunk = live.slice(start, start + FORCE_BATCH);
    const ids = chunk.map((x) => x.i);
    const nodeIdsOfChunk = [];
    for (const it of chunk) {
      const nodeId = nodeIds[it.i];
      if (nodeId === undefined) {
        bad.push({ ...it, reason: 'nodeId 缺失' });
        continue;
      }
      nodeIdsOfChunk.push(nodeId);
      await dbg.sendCommand('CSS.forcePseudoState', {
        nodeId,
        forcedPseudoClasses: ['focus', 'focus-visible'],
      });
    }
    const got = await win.webContents.executeJavaScript(READ_BATCH(ids));
    for (const nodeId of nodeIdsOfChunk) {
      await dbg.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
    }
    for (const it of chunk) {
      const s = got[it.i];
      if (!s) {
        if (!bad.some((b) => b.i === it.i)) bad.push({ ...it, reason: '读不到样式' });
        continue;
      }
      widths.set(s.w, (widths.get(s.w) || 0) + 1);
      if (!(s.w >= MIN_W && s.st !== 'none' && s.alpha > 0)) {
        bad.push({ ...it, reason: `${s.w}px ${s.st} ${s.c}` });
      }
    }
  }

  await win.webContents.executeJavaScript(UNTAG_EXPR);

  const wlist = [...widths.entries()].sort((a, b) => b[1] - a[1])
    .map(([w, n]) => `${w}px×${n}`).join(' ');
  if (bad.length === 0) {
    ok(true, `${label} ${live.length} 个可聚焦元素全部有焦点环`,
      `候选 ${tagged.total}；线宽分布 ${wlist}`);
  } else {
    ok(false, `${label} ${bad.length}/${live.length} 个缺焦点环`,
      bad.slice(0, 12).map((b) => `${b.tag}.${b.cls} → ${b.reason}`).join(' | ')
      + (bad.length > 12 ? ` …共 ${bad.length}` : ''));
  }
  return { checked: live.length, bad: bad.length };
}

app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({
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
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });

    log('[1] register IPC + attach debugger');
    /*
     * 🔴 必须先 registerIpc()：不注册的话渲染层每个 IPC 调用都报
     * "No handler registered"，页面拿不到配置/设备/日志，整页渲染不出内容，
     * 于是「可聚焦元素 0 个」会被误判成 PASS。
     */
    const ipc = require('../dist-electron/electron/ipc.js');
    ipc.registerIpc();

    win.webContents.debugger.attach('1.3');
    dbg = win.webContents.debugger;

    log('[2] loadFile');
    await win.loadFile(path.join(ROOT, 'dist', 'index.html'), { hash: '/' });
    await sleep(1400);

    /*
     * 🔴 DOM.enable / CSS.enable 必须放在 loadFile **之后** ——
     * 加载前启用会让 CSS agent 拿不到后续的 DOM 树（实测整个脚本静默卡死，
     * 日志一行都不出，600s 超时强杀）。
     */
    log('[3] enable DOM/CSS');
    await dbg.sendCommand('DOM.enable');
    await dbg.sendCommand('CSS.enable');

    const dpr = await win.webContents.executeJavaScript('window.devicePixelRatio');
    log(`环境：devicePixelRatio=${dpr}，判定阈值 outlineWidth ≥ ${MIN_W}px`);
    log(`焦点环规则：ui.css :where(${FOCUSABLE}):focus-visible { outline: 2px solid var(--focus-ring) }`);
    log('');

    let totalChecked = 0;
    let totalBad = 0;

    for (const r of ROUTES) {
      await goto(r.hash);
      const res = await checkSurface(`[${r.name}]`);
      totalChecked += res.checked;
      totalBad += res.bad;
      log(`  → ${r.name}：检查 ${res.checked}，缺环 ${res.bad}`);
    }

    /* 第 13 个面：AppsPage 的「安装包管理」tab（PackageManager 组件） */
    await goto('/apps');
    const switched = await win.webContents.executeJavaScript(`(() => {
      const seg = [...document.querySelectorAll('.page.is-active .apps-tabs button, .page.is-active .apps-tabs [role="radio"], .page.is-active .apps-tabs .seg-item')];
      const btn = seg.find((e) => /安装包管理/.test(e.textContent || ''));
      if (!btn) return { ok: false, found: seg.map((e) => (e.textContent || '').trim()).slice(0, 6) };
      btn.click();
      return { ok: true, label: (btn.textContent || '').trim() };
    })()`);
    if (switched.ok) {
      await sleep(700);
      const res = await checkSurface('[应用管理 · 安装包管理]');
      totalChecked += res.checked;
      totalBad += res.bad;
    } else {
      ok(false, '[应用管理 · 安装包管理] 切换 tab',
        `找不到「安装包管理」入口，现有候选：${JSON.stringify(switched.found)}`);
    }

    log(`合计：检查 ${totalChecked} 个可聚焦元素，缺焦点环 ${totalBad} 个`);
  } catch (e) {
    log('=== 脚本异常 ===');
    log(String((e && e.stack) || e));
  }

  log('=== FOCUS CHECK ===');
  for (const r of rows) log(r);
  log(rendererErrors.length ? `=== 渲染层错误 ===\n${rendererErrors.join('\n')}` : '渲染层无错误');
  log('FOCUS CHECK DONE');

  try { win && win.webContents.debugger.detach(); } catch { /* 已断开 */ }
  if (win) win.hide();
  app.exit(rows.some((r) => r.startsWith('FAIL')) ? 1 : 0);
});
