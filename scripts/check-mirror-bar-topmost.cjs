/**
 * 真机回归：功能栏的层级跟随投屏窗口（v1.1.31，2026-11-26）。
 *
 * 守的是小杨报的 bug：「桌面上开着全屏页时，投屏还在最上面，右侧那条功能按钮
 * 却被全屏页整条盖住，点不到」。根因是功能栏的置顶只在 `pinned` 变化那一拍设过一次：
 *   · 投屏窗口那边由 Win32 代理每 30ms 自检，被抹掉置顶就立刻补回来；
 *   · 置顶却是同一条带里的**相对顺序** —— 另一个置顶窗（全屏播放器/全屏网页/
 *     游戏/任务管理器）被激活就插到功能栏前面，功能栏不重抬就被盖住，
 *     而投屏窗口自己活得好好的。
 * 修法：层级判断改成「投屏窗口可见 &&（pin 过 || 代理上报的真实置顶）」，
 * 并在置顶期间周期性重新抬 Z 序（TOP_REASSERT_MS）。
 *
 * 断言：
 *   ① 投屏窗口**不**置顶时，功能栏也不许置顶（v1.1.23 的诉求，别改回去）
 *   ② pin → 功能栏置顶；被另一个置顶窗抢到前面 → 1.5s 内自己抬回来；解除 pin → 普通层
 *   ③ 投屏窗口自己置顶（未 pin）→ 功能栏跟着置顶（不信 pinned，信真实 WS_EX_TOPMOST）
 *   ④ 投屏窗口最小化 → 功能栏跟着隐藏且不再占置顶层；还原 → 重新显示且置顶
 *
 * ⚠️ 不用 `--always-on-top` 走 ③：实测 scrcpy 3.1 + SDL 2.30.10 在本机不生效
 *    （置顶位落在 SDL 那个 0x0 的 "Default IME" 辅助窗上，视频窗口 top=0）。
 *    这里直接在 Win32 层给投屏窗口置顶 —— 代理读到的状态完全相同，守的是同一条逻辑。
 *
 * 需要一台在线真机；没有就跳过（返回 0）。
 *
 * 跑法：
 *   python scripts/run-electron.py scripts/check-mirror-bar-topmost.cjs \
 *     --watch ui-shots/_mirror-bar-top.log --until "MIRROR BAR TOPMOST CHECK DONE" --timeout 300
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_mirror-bar-top.log');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(LOG, '');

function log(...a) {
  const line = a
    .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
    .join(' ');
  fs.appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
}

let failed = 0;
function ok(name, pass, detail) {
  if (pass) log(`  PASS  ${name}`);
  else {
    failed += 1;
    log(`  FAIL  ${name}  ${detail === undefined ? '' : JSON.stringify(detail)}`);
  }
}

const electronMain = require('electron');
if (typeof electronMain !== 'object' || !electronMain.app) process.exit(2);
const { app, BrowserWindow } = electronMain;

const DATA = path.join(os.tmpdir(), `adb-mirror-bar-top-${process.pid}`);
fs.mkdirSync(DATA, { recursive: true });
app.setPath('userData', DATA);

/* 🔴 窗口全关就自动退出会让脚本静悄悄消失（退出码还是 0），必须挡掉 */
app.on('window-all-closed', () => {
  /* 什么都不做 */
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Win32 小工具 ---------------- */

const CS = `
using System;
using System.Runtime.InteropServices;
public static class Wz {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RC { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RC r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

  public static IntPtr Find(int pid) {
    IntPtr best = IntPtr.Zero; long area = -1;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != (uint)pid) return true;
      if (GetWindowTextLength(h) == 0) return true;
      RC r; GetWindowRect(h, out r);
      long a = (long)(r.R - r.L) * (r.B - r.T);
      /* 太小的是 SDL 的辅助窗口，别选中（同 mirror-win.ts 的 FindTarget） */
      if (a < 80 * 80) return true;
      if (a > area) { area = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static string Info(int pid) {
    IntPtr h = Find(pid);
    if (h == IntPtr.Zero) return "0";
    RC r; GetWindowRect(h, out r);
    int st = GetWindowLongW(h, -16);
    int ex = GetWindowLongW(h, -20);
    return h.ToInt64() + "|" + r.L + "|" + r.T + "|" + r.R + "|" + r.B + "|" + st + "|" + ex;
  }
  /** 两个句柄在 Z 序里的名次（0 = 最上层，越大越靠下）；找不到给 -1 */
  public static string Z(long a, long b) {
    int ia = -1, ib = -1, i = 0;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      long v = h.ToInt64();
      if (v == a) ia = i;
      if (v == b) ib = i;
      i++;
      return true;
    }, IntPtr.Zero);
    return ia + "|" + ib;
  }
  public static void Min(int pid) { IntPtr h = Find(pid); if (h != IntPtr.Zero) ShowWindow(h, 6); }
  public static void Restore(int pid) { IntPtr h = Find(pid); if (h != IntPtr.Zero) ShowWindow(h, 9); }
  /** 把窗口抬到**普通层**的最上面（等价于用户点它一下 / 拖动它）——不置顶 */
  public static void Raise(int pid) {
    IntPtr h = Find(pid);
    if (h != IntPtr.Zero) SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }
  /** 外部把投屏窗口置顶 / 取消置顶（模拟别的程序干的，不经过本程序的代理） */
  public static void Top(int pid, int on) {
    IntPtr h = Find(pid);
    if (h == IntPtr.Zero) return;
    SetWindowPos(h, new IntPtr(on != 0 ? -1 : -2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }
}
`;

function ps(body) {
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CS}
'@
[Wz]::SetProcessDPIAware() | Out-Null
${body}
`;
  const tmp = path.join(os.tmpdir(), `adb-mbartop-${process.pid}.ps1`);
  fs.writeFileSync(tmp, '\uFEFF' + script, 'utf8');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 },
  ).trim();
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  return out;
}

function winInfo(pid) {
  const raw = ps(`[Wz]::Info(${pid})`);
  if (!raw || raw === '0') return null;
  const [h, L, T, R, B, st, ex] = raw.split('|').map((v) => Number(v));
  return {
    hwnd: h,
    x: L,
    y: T,
    width: R - L,
    height: B - T,
    style: st,
    topmost: (ex & 0x00000008) !== 0,
  };
}

/**
 * BrowserWindow → Win32 句柄。
 * getNativeWindowHandle() 在 x64 上是 8 字节小端指针，别按 4 字节读（会得到 0）。
 */
function hwndOf(w) {
  const buf = w.getNativeWindowHandle();
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
}

/** 谁在更上面：above=true 表示 a 比 b 靠前（更上层） */
function zOf(a, b) {
  const raw = ps(`[Wz]::Z(${a}, ${b})`);
  const [ia, ib] = raw.split('|').map((v) => Number(v));
  if (!Number.isFinite(ia) || !Number.isFinite(ib) || ia < 0 || ib < 0) return null;
  return { a: ia, b: ib, above: ia < ib };
}

/** 轮询到条件成立（用于等「功能栏自己抬回来」） */
async function waitFor(fn, ms = 2000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < ms) {
    last = await fn();
    if (last && last.ok) return { ...last, waited: Date.now() - t0 };
    await sleep(200);
  }
  return last ? { ...last, waited: Date.now() - t0 } : null;
}

/* ---------------- 主流程 ---------------- */

app.whenReady().then(async () => {
  try {
    await run();
  } catch (e) {
    failed += 1;
    log(`  FAIL  异常：${e && e.message}`);
  }
  log(`MIRROR BAR TOPMOST CHECK DONE  failed=${failed}`);
  await sleep(200);
  app.exit(failed ? 1 : 0);
});

async function run() {
  const mirror = require('../dist-electron/electron/services/mirror.js');
  const bar = require('../dist-electron/electron/services/mirror-bar.js');
  const adbSvc = require('../dist-electron/electron/services/adb.js');
  require('../dist-electron/electron/ipc.js').registerIpc();
  adbSvc.setLogSink(() => {
    /* 静音 */
  });

  const devs = await adbSvc.listDevices();
  /*
   * 默认挑一台在线真机；`ADBA_SERIAL=emulator-5556` 可以指定 —— 真机正被用户
   * 自己的程序投屏时，跑这条回归会 pkill 掉那台设备上的 scrcpy（用模拟器避开）。
   */
  const want = (process.env.ADBA_SERIAL || '').trim();
  const dev = want
    ? (devs || []).find((d) => d.serial === want && d.state === 'device')
    : (devs || []).find((d) => d.state === 'device' && !/emulator-/.test(d.serial));
  if (!dev) {
    log(`  没有可用的设备（${want || '在线真机'}），跳过`);
    return;
  }
  log(`设备：${dev.serial} ${dev.model || ''}`);

  const barWin = () => BrowserWindow.getAllWindows().find((w) => bar.isMirrorBarWindow(w)) || null;

  log('[1] 启动投屏');
  await mirror.startMirror({
    serial: dev.serial,
    maxSize: 720,
    bitRateMbps: 4,
    maxFps: 30,
    noAudio: true,
    keyboard: 'sdk',
    wakeOnDoubleClick: false,
    stayAwake: true,
  });

  let pid = 0;
  let bw = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(250);
    const st = mirror.getMirrorStatus();
    if (!st.running || !st.pid) continue;
    const wi = winInfo(st.pid);
    const w = barWin();
    if (wi && wi.width > 100 && w && w.getBounds().width > 0) {
      pid = st.pid;
      bw = w;
      break;
    }
  }
  if (!pid || !bw) {
    ok('投屏窗口与功能栏都起来了', false);
    await mirror.stopMirror();
    return;
  }
  await sleep(1500);

  /* ------------------------------------------------------------------ *
   * [2] 未 pin、投屏窗口也不置顶 → 功能栏必须是普通层级（v1.1.23 的诉求）
   * ------------------------------------------------------------------ */
  log('[2] 普通状态 → 功能栏不置顶');
  ok('投屏窗口未置顶', winInfo(pid)?.topmost === false, winInfo(pid));
  ok('功能栏为普通层级', bw.isAlwaysOnTop() === false, bw.isAlwaysOnTop());

  /* ------------------------------------------------------------------ *
   * [3] 投屏窗口被（别的程序）置顶、本程序没 pin → 功能栏要跟着置顶
   *     以前这里只看 pinned，功能栏会一直是普通层 → 全屏页一开就被盖住。
   * ------------------------------------------------------------------ */
  log('[3] 投屏窗口置顶（未 pin）→ 功能栏跟着置顶');
  ps(`[Wz]::Top(${pid}, 1)`);
  const followed = await waitFor(async () => ({
    ok: bw.isAlwaysOnTop() === true,
    alive: true,
  }));
  ok('代理能读到投屏窗口的置顶状态', winInfo(pid)?.topmost === true, winInfo(pid));
  ok('功能栏跟着置顶', followed?.ok === true, { alwaysOnTop: bw.isAlwaysOnTop() });
  log(`  · 用时 ${followed?.waited ?? -1}ms`);
  ok('这次依然没有 pin（判断不看 pinned）', bar.getMirrorBarState().pinned === false, bar.getMirrorBarState());

  ps(`[Wz]::Top(${pid}, 0)`);
  const demoted = await waitFor(async () => ({ ok: bw.isAlwaysOnTop() === false, alive: true }), 3000);
  ok('投屏窗口取消置顶后功能栏回到普通层级', demoted?.ok === true, {
    alwaysOnTop: bw.isAlwaysOnTop(),
  });

  /* ------------------------------------------------------------------ *
   * [4] pin → 再让另一个置顶窗抢到前面（= 桌面上开了个全屏页）
   *     功能栏必须自己抬回来，不然就是「投屏看得见、按钮被盖住」。
   * ------------------------------------------------------------------ */
  log('[4] pin 后被置顶窗抢到前面 → 功能栏自己抬回来');
  bar.setMirrorPin(true);
  await sleep(800);
  ok('pin 后功能栏置顶', bw.isAlwaysOnTop() === true, bw.isAlwaysOnTop());

  const bb = bw.getBounds();
  const rival = new BrowserWindow({
    width: Math.max(200, bb.width + 120),
    height: Math.max(200, bb.height + 120),
    x: bb.x - 60,
    y: bb.y - 60,
    frame: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
  });
  rival.show(); // show() 会激活它 → 插到功能栏前面
  rival.focus();
  const barH = hwndOf(bw);
  const rivH = hwndOf(rival);
  const z0 = zOf(barH, rivH);
  log(`  · 争抢前 Z 序 bar=${z0 && z0.a} rival=${z0 && z0.b}`);
  /*
   * 功能栏每 ≤400ms（TOP_REASSERT_MS）重新抬一次；1.5s 内必须回到上面。
   * 🔴 这里**不能**用 isAlwaysOnTop() 判：两边都是置顶窗口，那个 API 恒为 true，
   *    只有 Z 序名次能说明谁盖着谁。
   */
  const won = await waitFor(async () => {
    const z = zOf(barH, rivH);
    return { ok: !!z && z.above, z };
  }, 2500);
  ok('功能栏重新回到置顶窗上面（不被全屏页盖住）', won?.ok === true, won?.z);
  log(`  · Z 序 bar=${won?.z?.a} rival=${won?.z?.b}，用时 ${won?.waited ?? -1}ms`);
  rival.destroy();

  bar.setMirrorPin(false);
  /*
   * 等 1.5s：投屏窗口撤置顶后代理才上报，再加 400ms 抖动宽限（TOPMOST_HOLD_MS），
   * 功能栏不会在那一刻立刻掉下来 —— 但必须掉下来。
   */
  const back = await waitFor(async () => ({ ok: bw.isAlwaysOnTop() === false, alive: true }), 3000);
  ok('解除 pin 后功能栏回到普通层级', back?.ok === true, { alwaysOnTop: bw.isAlwaysOnTop() });

  /* ------------------------------------------------------------------ *
   * [5] 投屏窗口隐藏 → 功能栏跟着隐藏；还原 → 重新显示且置顶
   * ------------------------------------------------------------------ */
  log('[5] 投屏窗口隐藏 / 还原时功能栏跟着走');
  bar.setMirrorPin(true);
  await sleep(600);
  ps(`[Wz]::Min(${pid})`);
  const hidden = await waitFor(async () => ({ ok: !bw.isVisible(), alive: true }), 4000);
  ok('最小化后功能栏隐藏', hidden?.ok === true, { visible: bw.isVisible() });
  ok('隐藏后不再占着置顶层', bw.isAlwaysOnTop() === false, bw.isAlwaysOnTop());

  ps(`[Wz]::Restore(${pid})`);
  const shown = await waitFor(async () => ({ ok: bw.isVisible(), alive: true }), 4000);
  ok('还原后功能栏重新显示', shown?.ok === true, { visible: bw.isVisible() });
  const reTop = await waitFor(async () => ({ ok: bw.isAlwaysOnTop() === true, alive: true }), 3000);
  ok('还原后重新置顶（pin 期间）', reTop?.ok === true, { alwaysOnTop: bw.isAlwaysOnTop() });

  /* ------------------------------------------------------------------ *
   * [6] 普通层（未 pin）也要贴在投屏窗口正上方（v1.1.32）
   *     小杨 2026-11-26 的录屏：投屏窗口拖到 Chrome 上面，右边那条按钮整条不见 ——
   *     功能栏是普通窗口，被另一个普通窗口盖住就没了，跟置顶那一层完全无关。
   *     语义：功能栏永远插在投屏窗口**正上方一层**，不是「一律置顶」。
   * ------------------------------------------------------------------ */
  log('[6] 普通层：另一个普通窗口压过来，功能栏仍贴在投屏窗口正上方');
  bar.setMirrorPin(false);
  await waitFor(async () => ({ ok: bw.isAlwaysOnTop() === false, alive: true }), 3000);
  ok('前置：投屏窗口未置顶', winInfo(pid)?.topmost === false, winInfo(pid));

  const bb2 = bw.getBounds();
  const rival2 = new BrowserWindow({
    width: Math.max(260, bb2.width + 200),
    height: Math.max(260, bb2.height + 200),
    x: Math.max(0, bb2.x - 100),
    y: Math.max(0, bb2.y - 100),
    frame: false,
    show: false,
    alwaysOnTop: false, // 普通窗口 —— 正是压住功能栏的那一类
    skipTaskbar: true,
  });
  rival2.show();
  rival2.focus();
  await sleep(700);

  const mirH = winInfo(pid)?.hwnd;
  const barH2 = hwndOf(bw);
  const riv2H = hwndOf(rival2);
  const covered = zOf(barH2, riv2H);
  /*
   * 投屏窗口被那个普通窗口压住时，功能栏不许自己浮到它上面 ——
   * 这正是 v1.1.23 投诉的形态（悬浮栏压在所有应用上）。跟着投屏一起沉才对。
   */
  ok('投屏被普通窗口压住时功能栏不浮在上面', !!covered && !covered.above, covered);
  log(`  · 压住之后 Z 序 bar=${covered && covered.a} rival=${covered && covered.b}`);

  // 用户把投屏窗口点到前面（拖动 / 激活）—— 功能栏必须跟着上来
  ps(`[Wz]::Raise(${pid})`);
  const up = await waitFor(async () => {
    const z = zOf(barH2, mirH);
    // 「贴正上方一层」：名次紧挨着（差 1~2），不是被整体抬到最前面
    return { ok: !!z && z.above && z.b - z.a <= 2, z };
  }, 2500);
  ok('投屏窗口回到前面时功能栏贴在它正上方（不再被普通窗口盖住）', up?.ok === true, up?.z);
  log(`  · Z 序 bar=${up?.z?.a} mirror=${up?.z?.b}，用时 ${up?.waited ?? -1}ms`);

  rival2.destroy();

  await mirror.stopMirror();
  await sleep(1500);
  ok('停止投屏后功能栏窗口已销毁', !barWin(), !!barWin());
}
