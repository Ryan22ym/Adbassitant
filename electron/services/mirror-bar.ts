/*
 * 投屏窗口的悬浮功能栏 + pin（v1.1.22）。
 *
 * 需求（小杨 2026-11-04）：
 *   ① 投屏窗口右侧挂一条功能栏，第一个按钮是 pin —— 钉住后投屏窗口压在所有
 *      窗口之上、位置与大小都锁死；再点一次解除并**恢复原状**；
 *   ② 预留以后接别的功能（这一版不做，代码里留插槽）；
 *   ③ 断连 / 下次投屏记住窗口**位置尺寸**，按机型分开记；
 *   ④ 横屏、竖屏**各记一份**；
 *   ⑧ **pin 状态不跨投屏保留**（v1.1.30，小杨 2026-11-24 报的 bug）：钉住之后退出
 *      投屏、再投回来，以前会按记录把窗口重新置顶 + 锁死，而功能栏的 pinned 没跟着
 *      更新（restorePin 里漏了 emitChange）→ 界面显示未 pin、窗口实际还钉着。
 *      pin 是临时状态，每次重新投屏一律从「未 pin」开始，只还原位置尺寸；
 *   ⑤ 默认开，设置页能单独关（关掉 = 解除 pin + 清空全部记录）；
 *   ⑥ 功能栏只在**拖动投屏窗口时**或**鼠标靠近**时出现，静置后自己淡出。
 *   ⑦ 第二个按钮：一键开关手机飞行模式（v1.1.28）—— 点一次开，再点一次关。
 *      开着时按钮点亮，状态每 6s 从手机读一次（用户也可能在手机上手动改）。
 *   ⑨ **层级跟着投屏窗口的真实状态走**（v1.1.31，小杨 2026-11-26 报的 bug）：
 *      以前只有 `pinned` 才把功能栏抬到置顶层，而置顶是同一带里的**相对顺序** ——
 *      另一个置顶窗（全屏播放器/全屏网页/游戏）被激活就插到功能栏前面，
 *      投屏窗口那边代理每 30ms 自检重抬所以还好，功能栏只设过一次就被整条盖住。
 *      现在：want = 投屏窗口可见 &&（pin 过 || 代理上报的**真实** WS_EX_TOPMOST），
 *      并且置顶期间周期性重新抬 Z 序。
 *      真实的 WS_EX_TOPMOST 那一支同时兜住「别的程序/scrcpy 自己把投屏窗口置顶」。
 *      ⚠️ 实测本机 scrcpy 3.1 + SDL 2.30.10 的 `--always-on-top` 不生效（置顶位落在
 *      SDL 那个 0x0 的 IME 辅助窗上），所以投屏页那个「投屏窗口置顶」开关目前等于没开。
 *   ⑩ **普通层也要贴在投屏窗口正上方**（v1.1.32，小杨 2026-11-26 第二次报障，
 *      录屏里投屏窗口拖到 Chrome 上面，右边那条按钮整条不见了）：
 *      ⑨ 只解决了「投屏窗口置顶」这一种情况。投屏窗口没置顶时功能栏还是普通窗口，
 *      被任何普通窗口（浏览器、资源管理器）一盖就没了 —— 拖到别的窗口上面就点不到。
 *      现在把功能栏的窗口句柄交给 Win32 代理（mirror-win.ts 的 RaiseBar），
 *      代理每 30ms 用 `SetWindowPos(HWND_BAR, HWND_MIRROR)` 把功能栏插到投屏窗口
 *      **正上方一层**：投屏在前它就在前，投屏被别的窗口压住它也跟着沉下去。
 *      这比「可见就置顶」精确 —— 后者正是 v1.1.23 被投诉的「悬浮栏压在所有应用上」。
 *      功能栏自己已经在置顶层时代理跳过，那条路仍由 syncTopmost 的 moveTop 兜。
 *   ⑪ 最上面两个按钮：重进 / 强重进（v1.1.33，小杨 2026-12-03）——
 *      「重进」把当前前台应用切到后台再拉回来（HOME → monkey，热启动）；
 *      「强重进」先 force-stop 杀进程再拉起来（冷启动）。
 *      两者都复用设备行「快捷动作」的 homeReturn / restart，目标取当前前台应用。
 *
 * 🔴 为什么要单开一个 Electron 窗口：scrcpy 是别的进程的窗口，HTML 画不进去。
 *    功能栏只能是「一个透明无边框小窗，贴在它右边的空白处，跟着它走」。
 *    窗口的位置来自 services/mirror-win.ts 的 Win32 代理（30ms 上报一次）。
 *
 * 🔴 三个必须踩对的点：
 *   ① **坐标单位**：代理给的是**物理像素**，BrowserWindow 要 **DIP**。
 *      全程用 screen.screenToDipPoint 换算，不要自己乘除 scaleFactor ——
 *      多显示器混合缩放时按主屏算必然错位。
 *   ② **窗口不能抢焦点**：focusable:false。抢一下焦点，用户正在手机里打字的
 *      输入就会被断掉，这条比好看重要得多。
 *   ③ **隐藏时同时做两件事**：setOpacity(0) + setIgnoreMouseEvents(true)。
 *      只做透明度的话，一条看不见的条子会吃掉窗口右边那一片的鼠标点击。
 *
 * 🔴 只支持 Windows（Win32 代理是 PowerShell + user32）。非 Windows 直接整个不工作，
 *    投屏本身不受影响。
 */

import { app, BrowserWindow, screen } from 'electron';
import { join } from 'path';
import { log, runAdb } from './adb';
import { getSettings, saveSettings } from './settings';
import {
  onMirrorWinState,
  moveMirrorWin,
  pinMirrorWinHere,
  setMirrorBarHwnd,
  startMirrorWin,
  stopMirrorWin,
  unpinMirrorWin,
  isMirrorWinReady,
} from './mirror-win';
import type { MirrorWinRect } from './mirror-win';
import type {
  MirrorBarState,
  MirrorOrientation,
  MirrorPinRecord,
  MirrorPinRecordMap,
} from '../../shared/types';
import { QUICK_TARGET_FOREGROUND } from '../../shared/types';
import { runQuickAction } from './quick-actions';
import { isReplayRecording } from './replay';

/** 功能栏宽度（DIP）—— 44 的按钮 + 两侧各 6 的留白 */
const BAR_WIDTH_DIP = 56;
/**
 * 每个功能按钮占的高度（DIP）。
 * 现在六项（v1.2.2）：重进 + 强重进（上）+ 即时回放开关 + 保存回放 + 飞行模式 + pin（下），
 * 窗口高度和竖排布局自动跟着 BAR_SLOTS 走。
 * 以后再加别的功能：只改 BAR_SLOTS，窗口高度、CSS 的 gap 都不用动
 * （`.mbar` 是 flex column + justify-center，多一个按钮就往下排一格）。
 * ⚠️ 6 项时整条 336 DIP，投屏窗口很矮时 placeWindow 会把高度压到窗口高度-16，
 *    超出部分被 overflow:hidden 裁掉（那些按钮就暂时点不到）—— 和原来 4 项时同一个约定。
 */
const BAR_SLOT_DIP = 56;
const BAR_SLOTS = 6;
const BAR_HEIGHT_DIP = BAR_SLOT_DIP * BAR_SLOTS;

/** 飞行模式状态的轮询间隔（ms）—— 用户可能在手机上手动改，按钮得跟上 */
const AIRPLANE_POLL_MS = 6000;

/** 拖动/鼠标靠近之后，功能栏再停留这么久（ms）才淡出 */
const REVEAL_MS = 1400;
/** 跟随轮询间隔（ms）：只做显隐判断，位置由代理的状态推送驱动 */
const TICK_MS = 60;
/** pin 期间窗口几何变化的落盘防抖（ms） */
const SAVE_DEBOUNCE_MS = 700;
/**
 * 投屏窗口「刚还置顶着」的宽限窗口（ms）。
 * scrcpy/SDL 每次改窗口都会顺手抹掉 WS_EX_TOPMOST，代理 30ms 内补回来；
 * 没这层宽限的话，功能栏会跟着一掉一抬地闪。
 */
const TOPMOST_HOLD_MS = 400;
/**
 * 跟随置顶期间，最长隔这么久重新抬一次 Z 序（ms）。
 * 🔴 置顶不是一个绝对层，而是同一条带里的**相对顺序**：另一个置顶窗口被激活
 *    （全屏播放器、全屏网页、游戏）就会插到我们上面，把整条功能栏盖住。
 *    所以不能只在 pinned 变化的那一拍设一次，得周期性重新 SetWindowPos。
 */
const TOP_REASSERT_MS = 400;

let barWin: BrowserWindow | null = null;
/** 当前代理盯着的 scrcpy pid（0 = 没挂） */
let agentPid = 0;
let serial = '';
/** 机型（ro.product.model）；拿不到时退化成 serial 当 key */
let model: string | null = null;
let pinned = false;
let orientation: MirrorOrientation | null = null;
let lastRect: MirrorWinRect | null = null;
/** 投屏窗口当前是否真的显示着（隐藏期间不要去 pin，见 maybeApplyRecord） */
let lastVisible = false;
/**
 * 投屏窗口此刻是否**真的**置顶（代理上报的 WS_EX_TOPMOST，v1.1.31）。
 * 跟 `pinned` 不同：scrcpy 带 `--always-on-top` 时 pinned 是 false 但窗口在最上层。
 */
let mirrorTopmost = false;
/** 最近一次「看到投屏窗口置顶」的时刻（配合 TOPMOST_HOLD_MS 抹掉抖动） */
let mirrorTopmostAt = 0;
/** 手机当前飞行模式状态（按钮点亮态；真值以手机读回来的为准） */
let airplane = false;
/** 切换飞行模式时禁止并发（连点两下会互相打架） */
let airplaneBusy = false;
let airplaneTimer: NodeJS.Timeout | null = null;
/** 上一次「该露脸」的时刻：拖动窗口、鼠标靠近、点按钮都会刷新它 */
let revealedAt = 0;
/** 重进 / 强重进正在跑（连点两下会互相对打：一个刚 force-stop 完，另一个又去 monkey） */
let reenterBusy = false;
/** 功能栏当前是不是可见（避免每 tick 都调 setOpacity） */
let barVisible = false;
/** 功能栏窗口当前有没有被我们设成置顶（跟「投屏窗口的真实层级」同步，见 syncTopmost） */
let barTopmost = false;
/** 上一次把功能栏抬到置顶层的时刻（TOP_REASSERT_MS 节流用） */
let topRaisedAt = 0;
/** 本次投屏已经「自动露过一次脸」——只露这一次，用来告诉用户这里有东西 */
let revealedOnce = false;

let offState: (() => void) | null = null;
let tickTimer: NodeJS.Timeout | null = null;
let saveTimer: NodeJS.Timeout | null = null;
/** 本次投屏里「已经处理过」的方向（恢复成功 / 记录不可用 / 放弃重试） */
const restored = new Set<string>();
/** 恢复时因为尺寸还没定而失败的次数（scrcpy 首帧前是占位尺寸，会自己变一次） */
const restoreTries = new Map<string, number>();
/** 恢复记录最多重试多少次：尺寸一直对不上就说明分辨率变了，别一直试 */
const RESTORE_MAX_TRIES = 20;

const listeners = new Set<(s: MirrorBarState) => void>();

/* ------------------------------------------------------------------ */
/* 对外状态                                                            */
/* ------------------------------------------------------------------ */

export function onMirrorBarChange(cb: (s: MirrorBarState) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function emitChange() {
  const s = getMirrorBarState();
  for (const cb of listeners) {
    try {
      cb(s);
    } catch {
      /* 监听方出错不影响主流程 */
    }
  }
}

export function getMirrorBarState(): MirrorBarState {
  return {
    enabled: !!getSettings().mirrorBarEnabled,
    running: agentPid > 0,
    pinned,
    orientation,
    model,
    serial: serial || null,
    airplane,
    replayOn: !!getSettings().replayEnabled,
    replayRecording: isReplayRecording(),
  };
}

/** 这个窗口是不是功能栏自己的窗口（ipc.ts 的 win() 必须把它排除掉） */
export function isMirrorBarWindow(w: BrowserWindow): boolean {
  return !!barWin && !barWin.isDestroyed() && w === barWin;
}

/* ------------------------------------------------------------------ */
/* 记录（按机型 + 方向）                                               */
/* ------------------------------------------------------------------ */

function keyOf(modelName: string | null, o: MirrorOrientation | null): string | null {
  if (!o) return null;
  const who = (modelName || serial || '').trim();
  if (!who) return null;
  return `${who}#${o}`;
}

function records(): MirrorPinRecordMap {
  const m = getSettings().mirrorPinRecords;
  return m && typeof m === 'object' ? m : {};
}

function recordFor(o: MirrorOrientation | null): MirrorPinRecord | null {
  const k = keyOf(model, o);
  if (!k) return null;
  const r = records()[k];
  return r && typeof r === 'object' ? r : null;
}

/** 一条记录是否还能用（尺寸合理 + 至少有一部分落在某块屏幕上） */
function usable(r: MirrorPinRecord): boolean {
  if (![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n))) return false;
  if (r.width < 200 || r.height < 200) return false;
  // 记录是物理像素，显示器 bounds 是 DIP —— 用 dipToScreenPoint 反推
  return screen.getAllDisplays().some((d) => {
    const p = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
    const scale = d.scaleFactor || 1;
    const w = d.bounds.width * scale;
    const h = d.bounds.height * scale;
    const ox = Math.min(r.x + r.width, p.x + w) - Math.max(r.x, p.x);
    const oy = Math.min(r.y + r.height, p.y + h) - Math.max(r.y, p.y);
    return ox >= 120 && oy >= 120;
  });
}

/**
 * 记一条「机型 + 方向」的窗口几何。
 *
 * 🔴 v1.1.30 起这条记录**只剩几何**：`pinned` 恒写 false，恢复端也不再读它
 *    （版本头 ③）。保留这个字段只是为了让老的 settings.json 还能原样通过类型检查。
 */
function saveRecord(
  rect: MirrorWinRect | null,
  /* 显式指定方向：旋转那一刻要写的是**旧**方向，不能读全局 orientation */
  ori: MirrorOrientation | null = orientation,
) {
  if (!rect) return;
  const k = keyOf(model, ori);
  if (!k) return;
  const map: MirrorPinRecordMap = { ...records() };
  map[k] = {
    pinned: false,
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    at: Date.now(),
  };
  saveSettings({ mirrorPinRecords: map });
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (pinned) saveRecord(lastRect);
  }, SAVE_DEBOUNCE_MS);
}

/* ------------------------------------------------------------------ */
/* 功能栏窗口                                                          */
/* ------------------------------------------------------------------ */

function ensureWindow(): BrowserWindow | null {
  if (barWin && !barWin.isDestroyed()) return barWin;
  if (process.platform !== 'win32') return null;

  const win = new BrowserWindow({
    width: BAR_WIDTH_DIP,
    height: BAR_HEIGHT_DIP,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    /*
     * 🔴 不抢焦点：否则点一下 pin 就把手机里的输入法/键盘焦点抢走，
     *    用户正在投屏里打字时会直接断掉。
     */
    focusable: false,
    webPreferences: {
      preload: join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);

  /*
   * 🔴 建窗时**不置顶**（v1.1.23）。原来这里写的是 setAlwaysOnTop(true)，
   *    结果没 pin 的时候这条悬浮栏也压在所有应用上面 —— 别的窗口从旁边过
   *    都被它挡一块，像是程序粘在了最上层。层级改由 syncTopmost 跟着 pin 走。
   */
  barTopmost = false;
  topRaisedAt = 0;
  win.setAlwaysOnTop(false);

  /*
   * 加载同一份前端 bundle，只换 hash（见 src/main.tsx 的分流）。
   *
   * ⚠️ 只有 `npm run dev`（dev:electron 会带 NODE_ENV=development）才连 dev server；
   *    回归脚本是 `electron scripts/xxx.cjs` 直接起服务的，那时 isPackaged 也是 false
   *    但没有 dev server —— 按 isPackaged 判断会加载一个空白的 localhost，
   *    功能栏永远显示不出来（这个坑在主窗口那里也存在，只是主窗口有 dist 兜底需求）。
   */
  const useDevServer = !app.isPackaged && process.env.NODE_ENV === 'development';
  if (useDevServer) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5273';
    void win.loadURL(`${devUrl}#/mirror-bar`);
  } else {
    // __dirname = dist-electron/electron/services → 回退三级到项目根/dist
    void win.loadFile(join(__dirname, '..', '..', '..', 'dist', 'index.html'), {
      hash: '/mirror-bar',
    });
  }

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  barWin = win;
  barVisible = false;
  /*
   * 把句柄交给 Win32 代理，让它每 30ms 把功能栏插到投屏窗口正上方一层（v1.1.32）。
   * 拿不到句柄不影响主流程，只是少这一层跟随（退回成「只有置顶才跟」的老样子）。
   */
  try {
    const buf = win.getNativeWindowHandle();
    const hwnd = buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
    setMirrorBarHwnd(hwnd);
  } catch {
    /* ignore */
  }
  return win;
}

function destroyWindow() {
  if (!barWin) return;
  const w = barWin;
  barWin = null;
  barVisible = false;
  barTopmost = false;
  topRaisedAt = 0;
  setMirrorBarHwnd(0);
  try {
    if (!w.isDestroyed()) w.destroy();
  } catch {
    /* ignore */
  }
}

/** 把功能栏贴到投屏窗口右侧（垂直居中），全程 DIP */
function placeWindow(rect: MirrorWinRect) {
  const win = ensureWindow();
  if (!win) return;

  // 物理像素 → DIP：按「该点所在显示器」的缩放换算，别用主屏的
  const origin = screen.screenToDipPoint
    ? screen.screenToDipPoint({ x: rect.x, y: rect.y })
    : { x: rect.x, y: rect.y };

  const display = screen.getDisplayNearestPoint(origin);
  const scale = display.scaleFactor || 1;
  const widthDip = rect.width / scale;
  const heightDip = rect.height / scale;

  const barH = Math.min(
    BAR_HEIGHT_DIP,
    Math.max(44, Math.round(heightDip - 16)),
  );

  const x = Math.round(origin.x + widthDip);
  const y = Math.round(origin.y + Math.max(0, (heightDip - barH) / 2));

  const cur = win.getBounds();
  if (cur.x === x && cur.y === y && cur.width === BAR_WIDTH_DIP && cur.height === barH) return;
  win.setBounds({ x, y, width: BAR_WIDTH_DIP, height: barH }, false);
}

/**
 * 功能栏此刻**该不该**待在置顶层（v1.1.31）。
 *
 * 三件事必须同时成立：
 *   ① 投屏窗口**可见**（最小化了就不该有悬浮按钮飘在别人桌面）—— 需求「隐藏时正确隐藏」；
 *   ② 投屏窗口**在最上层**：pin 是我们自己钉的；`mirrorTopmost` 是代理读出来的
 *      WS_EX_TOPMOST（pin 期间由 Enforce 维持，也可能是别的程序把它置顶）。
 *      只看 `pinned` 正是这次 bug 的根：窗口明明在最上层，功能栏却还留在普通层
 *      → 被全屏页整条盖住；
 *   ③ 掉置顶要能容忍一两拍（TOPMOST_HOLD_MS）：SDL 改窗口时会把置顶位抹掉，
 *      代理 30ms 后补回来，没这层宽限会跟着闪。
 */
function wantTopmost(): boolean {
  if (!lastVisible) return false;
  if (pinned) return true;
  return mirrorTopmost || Date.now() - mirrorTopmostAt < TOPMOST_HOLD_MS;
}

/**
 * 功能栏窗口的置顶层级跟着**投屏窗口**的真实层级走（v1.1.23 起，v1.1.31 补全）。
 *
 * 语义：
 *   · 投屏窗口不在最上层 / 已隐藏：普通窗口层级 —— 别的应用盖上来它就跟着沉下去，
 *     pin 按钮不会永远浮在别人的窗口上面（v1.1.23 的诉求，别改回去）；
 *   · 投屏窗口在最上层（pin 过，或置顶位本来就在）：跟着浮到置顶层，
 *     并且**周期性重新抬一次**。置顶是同一条带内的相对顺序，别的置顶窗被激活
 *     就插到我们前面；投屏窗口那边代理每 30ms 自检重抬，功能栏不重抬的话就成了
 *     「投屏看得见、按钮被全屏页盖住」—— 这次报的 bug 就是这个。
 *
 * 调用点：每 60ms 的 tick（兜底）、状态里置顶/可见/方向变化处（立刻跟上，不等下一拍）。
 * 内部比对上次结果 + 节流，重复调用不会每帧都去调 Win32。
 */
function syncTopmost() {
  const win = barWin;
  if (!win || win.isDestroyed()) return;
  const now = Date.now();

  if (!wantTopmost()) {
    if (!barTopmost) return;
    barTopmost = false;
    topRaisedAt = 0;
    win.setAlwaysOnTop(false);
    return;
  }

  // 已经是置顶、且 OS 那边没被抹掉、又没过节流窗口 → 空转
  if (barTopmost && win.isAlwaysOnTop() && now - topRaisedAt < TOP_REASSERT_MS) return;
  const wasTopmost = barTopmost && win.isAlwaysOnTop();
  barTopmost = true;
  topRaisedAt = now;
  if (!wasTopmost) win.setAlwaysOnTop(true, 'pop-up-menu');
  /*
   * 🔴 已经置顶也要再抬一次 Z 序（moveTop 是 SetWindowPos(HWND_TOP) + NOACTIVATE）：
   *    setAlwaysOnTop 在「层级没变」时可能直接返回，而另一个置顶窗被激活已经插到
   *    我们前面了 —— 只调它等于什么都没做，功能栏仍旧被全屏页盖着。
   */
  win.moveTop();
}

/** 显隐判断：光标靠近 or 刚拖过/刚点过 → 显示；否则淡出 */
function tick() {
  syncTopmost();
  if (!barWin || barWin.isDestroyed() || !lastRect) return;
  if (!barWin.isVisible()) return;

  const b = barWin.getBounds();
  const c = screen.getCursorScreenPoint();
  const pad = 14;
  const near =
    c.x >= b.x - pad && c.x <= b.x + b.width + pad && c.y >= b.y - pad && c.y <= b.y + b.height + pad;
  const want = near || Date.now() - revealedAt < REVEAL_MS;

  if (want === barVisible) return;
  barVisible = want;
  barWin.setOpacity(want ? 1 : 0);
  barWin.setIgnoreMouseEvents(!want);
}

function show() {
  revealedAt = Date.now();
  const win = barWin;
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.showInactive();
}

/* ------------------------------------------------------------------ */
/* 状态机                                                              */
/* ------------------------------------------------------------------ */

function aspectClose(a: MirrorWinRect, b: MirrorWinRect): boolean {
  const ra = a.width / Math.max(1, a.height);
  const rb = b.width / Math.max(1, b.height);
  return Math.abs(ra - rb) / Math.max(ra, rb) < 0.12;
}

/** 按记录把窗口摆回去（**只还原位置尺寸，绝不 pin**） */
function restoreRect(rec: MirrorPinRecord) {
  if (!usable(rec)) return;
  const rect: MirrorWinRect = { x: rec.x, y: rec.y, width: rec.width, height: rec.height };
  /*
   * 🔴 这里以前是 pinMirrorWin（置顶 + 锁死），v1.1.30 改成 moveMirrorWin：
   *    · 需求变了 —— pin 是临时状态，每次重新投屏都从「未 pin」开始；
   *    · 而且旧实现漏了 emitChange：pinned 在本模块里被改成 true，功能栏/设置页
   *      却还显示未 pin，就是小杨报的「显示未 pin，实际还是 pin 的」。
   *    RECT 命令只挪窗口，不碰 Z 序、不进代理的锁定态（见 mirror-win.ts 的 DoRect）。
   */
  if (!moveMirrorWin(rect)) return;
  log('info', '投屏', `已恢复上次的投屏窗口位置尺寸（${model || serial} · ${orientation}）`);
}

function handleState(s: {
  hwnd: number;
  visible: boolean;
  minimized: boolean;
  pinned: boolean;
  topmost: boolean;
  rect: MirrorWinRect;
}) {
  if (!s.hwnd || s.rect.width < 80 || s.rect.height < 80) {
    // 窗口还没建好 / 已经销毁 —— 条子跟着藏起来
    lastRect = null;
    lastVisible = false;
    mirrorTopmost = false;
    mirrorTopmostAt = 0;
    if (barWin && !barWin.isDestroyed() && barWin.isVisible()) barWin.hide();
    syncTopmost();
    return;
  }

  const rect = s.rect;
  const moved = !lastRect || Math.abs(lastRect.x - rect.x) > 1 || Math.abs(lastRect.y - rect.y) > 1;
  const resized =
    !lastRect || Math.abs(lastRect.width - rect.width) > 1 || Math.abs(lastRect.height - rect.height) > 1;
  const prevOri = orientation;
  const nextOri: MirrorOrientation = rect.width >= rect.height ? 'landscape' : 'portrait';

  /*
   * 投屏窗口的真实层级（v1.1.31）：功能栏的置顶判断靠它，不能只看 pinned。
   * 置顶时刷新 topmostAt，给后面 wantTopmost 的宽限窗口用。
   */
  if (s.topmost) {
    mirrorTopmost = true;
    mirrorTopmostAt = Date.now();
  } else {
    mirrorTopmost = false;
  }
  lastVisible = s.visible && !s.minimized;

  if (s.pinned !== pinned) {
    pinned = s.pinned;
    emitChange();
  }

  if (prevOri !== nextOri) {
    /*
     * 🔴 只有「正钉着」才把旧方向那一刻的几何落盘。
     *    pin 期间几何是被锁死的，这个值才可信；没钉着时这一帧经常还是
     *    **首帧前的占位尺寸**（实测 274×303，正片 738×367），写下去会把
     *    上次真正记住的位置尺寸冲成一条 pinned=false 的垃圾记录 ——
     *    下次投屏就再也恢复不了位置了（v1.1.22 踩过）。
     *    另外要显式传 prevOri：`orientation` 已赋值成新方向，
     *    靠全局变量写会把旧方向的几何写进新方向的 key。
     */
    if (prevOri && pinned) saveRecord(lastRect, prevOri);
    orientation = nextOri;
    if (prevOri) restored.add(`${model || serial}#${prevOri}`);
  }
  lastRect = rect;

  if (moved || resized) {
    // 拖动 / 缩放：把条子露出来（需求 ⑥ 的「拖动时才显示」就靠这句）
    revealedAt = Date.now();
    show();
  }

  placeWindow(rect);
  const win = barWin;
  if (win && !win.isDestroyed()) {
    if (!s.visible || s.minimized) {
      if (win.isVisible()) win.hide();
    } else if (!win.isVisible()) {
      win.showInactive();
      tick();
      /*
       * 投屏刚起来时让条子露一下（约 1.4s 后自己淡出）。
       * 只露这一次：需求是「只在拖动/靠近时才显示」，但完全不给一眼的话
       * 用户根本不知道右边多了个东西 —— 这一下算提示，不算常驻。
       */
      if (!revealedOnce) {
        revealedOnce = true;
        show();
      }
    }
  }
  /*
   * 层级同步放在 placeWindow/showInactive 之后（v1.1.31）：
   * 窗口是这一刻才建出来/放出来的，ensureWindow 会把层级清成普通层，
   * 早一拍调 syncTopmost 等于白设，之后要等下一个 60ms tick 才跟上。
   */
  syncTopmost();

  if (pinned && (moved || resized)) scheduleSave();

  // 方向刚定下来 / 机型刚拿到 → 试着套用这个方向的记录（只还原几何，不 pin）
  maybeApplyRecord(rect, lastVisible);

  // 旋转到新方向且正 pin 着 → 换用该方向记录的位置尺寸（需求 ⑤）
  if (prevOri && prevOri !== nextOri && pinned) {
    const rec = recordFor(nextOri);
    if (rec && usable(rec) && aspectClose(rec, rect)) {
      moveMirrorWin({ x: rec.x, y: rec.y, width: rec.width, height: rec.height });
    }
    /*
     * 没有可用记录时**什么都不做**：代理发现横竖屏类别变了会先跟随、等尺寸稳定
     * 再自己上锁（mirror-win.ts 的 Settling）。这里再发一条 LOCK 等于把刚跳过的
     * 过渡尺寸钉死，旋转完 pin 住的会是个很小的窗。
     */
  }
}

/** 本次投屏里第一次知道「机型 + 方向」时，按记录还原窗口位置尺寸 */
function maybeApplyRecord(rect: MirrorWinRect, visible: boolean) {
  if (!orientation) return;
  if (!model && !serial) return;
  const k = `${model || serial}#${orientation}`;
  if (restored.has(k)) return;
  const rec = recordFor(orientation);
  if (!rec || !usable(rec)) {
    restored.add(k);
    return;
  }
  /*
   * 🔴 三条必须按顺序来的理由（v1.1.22 实测踩过）：
   *   ① **窗口还没真正显示出来时不要摆**：RECT 的 SetWindowPos 带 SWP_SHOWWINDOW，
   *      会抢在 win-reveal 前面把窗口放出来 —— 用户又看到那个黑屏占位窗口。
   *   ② **首帧之前窗口是占位尺寸**（实测 274×303，正片是 338×767），
   *      这时候拿记录去比宽高比永远对不上。所以「对不上」不能当成结论，
   *      要等它自己变一次再说（下面 restoreTries 计次，别无限试）。
   *   ③ 真还原了 / 记录不可用 / 试够了 —— 才标记这个方向处理完，避免反复套用。
   */
  if (!visible) return;
  if (!aspectClose(rec, rect)) {
    const n = (restoreTries.get(k) ?? 0) + 1;
    restoreTries.set(k, n);
    if (n >= RESTORE_MAX_TRIES) restored.add(k);
    return;
  }
  restoreRect(rec);
  restored.add(k);
}

/* ------------------------------------------------------------------ */
/* 对外动作                                                            */
/* ------------------------------------------------------------------ */

/**
 * 开始投屏时挂上（由 services/mirror.ts 调用）。
 * 关掉开关时什么都不做。
 */
export function attachMirrorBar(opts: { pid: number; serial: string }): void {
  if (process.platform !== 'win32') return;
  if (!getSettings().mirrorBarEnabled) return;
  if (!opts.pid) return;
  if (agentPid === opts.pid) return;

  detachMirrorBar(false);

  agentPid = opts.pid;
  serial = opts.serial || '';
  model = null;
  pinned = false;
  orientation = null;
  lastRect = null;
  lastVisible = false;
  mirrorTopmost = false;
  mirrorTopmostAt = 0;
  topRaisedAt = 0;
  revealedAt = 0;
  revealedOnce = false;
  airplane = false;
  airplaneBusy = false;
  reenterBusy = false;
  restored.clear();
  restoreTries.clear();

  startMirrorWin(opts.pid);
  offState = onMirrorWinState(handleState);
  tickTimer = setInterval(tick, TICK_MS);

  /*
   * 飞行模式状态：先立刻读一次（按钮别一上来就是灭的），之后每 6s 跟一次。
   * 只在投屏期间轮询 —— 没投屏就没有功能栏，也没有读它的必要。
   */
  void refreshAirplane();
  if (airplaneTimer) clearInterval(airplaneTimer);
  airplaneTimer = setInterval(() => void refreshAirplane(), AIRPLANE_POLL_MS);

  // 机型单独问一次（要按机型分开记，不能按 serial）；失败就退化成 serial
  void (async () => {
    try {
      const res = await runAdb(['-s', opts.serial, 'shell', 'getprop', 'ro.product.model'], {
        silent: true,
        timeout: 6000,
      });
      const name = (res?.stdout || '').trim();
      if (name && agentPid === opts.pid) {
        model = name;
        if (lastRect) maybeApplyRecord(lastRect, lastVisible);
        emitChange();
      }
    } catch {
      /* 拿不到机型不影响功能，只是记录粒度退化成 serial */
    }
  })();

  emitChange();
}

/**
 * 停止投屏 / 关闭功能栏时拆掉。
 * @param savePin true = 先把窗口几何落盘（正常停止投屏时用）
 */
export function detachMirrorBar(savePin = true): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  /*
   * 🔴 退出投屏时**一律记成未 pin**（v1.1.30）。
   *    以前这里写的是 saveRecord(lastRect, true)，下次投屏读到 pinned=true 就把窗口
   *    重新置顶锁死 —— 用户看到的是「重新投屏后显示未 pin，实际还钉着」。
   *    pin 不跨投屏，几何照存（位置尺寸还是好用的）。
   */
  if (savePin && lastRect && orientation) saveRecord(lastRect);

  if (pinned) unpinMirrorWin();

  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  if (airplaneTimer) {
    clearInterval(airplaneTimer);
    airplaneTimer = null;
  }
  offState?.();
  offState = null;
  stopMirrorWin();
  destroyWindow();

  agentPid = 0;
  serial = '';
  model = null;
  pinned = false;
  orientation = null;
  lastRect = null;
  lastVisible = false;
  mirrorTopmost = false;
  mirrorTopmostAt = 0;
  topRaisedAt = 0;
  airplane = false;
  airplaneBusy = false;
  reenterBusy = false;
  restored.clear();
  restoreTries.clear();
  emitChange();
}

/** 设置页的开关 / 功能栏上的 pin 按钮都走这里 */
export function setMirrorPin(want: boolean): MirrorBarState {
  if (!isMirrorWinReady()) throw new Error('投屏窗口还没准备好');
  if (want) {
    if (!lastRect) throw new Error('投屏窗口还没准备好');
    /*
     * 显式点 pin 就钉**当前**这个位置 —— 不要套用记录里的旧矩形：
     * 用户可能刚把窗口拖到想要的地方再钉，套旧记录等于把他刚摆好的位置抢走。
     * （记录只在「下次投屏」和「旋转方向」这两种场景自动套用。）
     *
     * 🔴 这里用 PINHERE（就地钉），不是拿 lastRect 去 SetWindowPos：
     *    lastRect 是 30ms 上报的缓存，可能落后一帧，拿它去摆窗口就等于把窗口
     *    往回拽一下 —— 用户看到的就是「点 pin 抖一下」。
     */
    if (!pinMirrorWinHere()) throw new Error('窗口置顶失败');
    pinned = true;
    syncTopmost();
    saveRecord(lastRect);
    log('info', '投屏', '投屏窗口已钉住（置顶 + 固定位置尺寸）');
  } else {
    unpinMirrorWin();
    pinned = false;
    syncTopmost();
    saveRecord(lastRect);
    log('info', '投屏', '投屏窗口已解除钉住');
  }
  revealedAt = Date.now();
  show();
  emitChange();
  return getMirrorBarState();
}

/** 设置页「清除钉住记录」：解除 pin + 清空所有机型的记录 */
export function clearMirrorPins(): MirrorBarState {
  if (pinned) {
    unpinMirrorWin();
    pinned = false;
    syncTopmost();
  }
  saveSettings({ mirrorPinRecords: {} });
  restored.clear();
  restoreTries.clear();
  log('info', '投屏', '已清除全部投屏窗口钉住记录');
  emitChange();
  return getMirrorBarState();
}

/* ------------------------------------------------------------------ */
/* 重进 / 强重进（v1.1.33）                                            */
/* ------------------------------------------------------------------ */

/**
 * 功能栏上的「重进 / 强重进」—— 作用对象固定是**当前前台应用**。
 *
 * 直接复用设备行「快捷动作」的两条老路，不另写一套 adb 调用：
 *   · soft（重进）   = HOME → 唤起（热启动，进程与页面状态都还在）；
 *   · hard（强重进） = am force-stop → 唤起（冷启动，进程被杀后重新拉起）。
 * 前台恰是桌面时，runQuickAction 会回退到「最近一次的应用」，跟设备行一致。
 *
 * 失败直接把错误抛回渲染层（按钮闪红），这里不吞 —— 功能栏没有 toast，
 * 吞掉就变成「点了没反应」。
 */
export async function reenterMirrorApp(mode: 'soft' | 'hard'): Promise<void> {
  const s = serial;
  if (!agentPid) throw new Error('投屏没有在运行');
  if (!s) throw new Error('还没有设备在投屏');
  if (reenterBusy) return;

  reenterBusy = true;
  revealedAt = Date.now();
  show();
  const hard = mode === 'hard';
  try {
    const r = await runQuickAction(s, {
      id: hard ? 'mbar-restart' : 'mbar-reenter',
      label: hard ? '强重进' : '重进',
      kind: hard ? 'restart' : 'homeReturn',
      target: QUICK_TARGET_FOREGROUND,
      enabled: true,
    });
    log(
      'success',
      '投屏',
      `${hard ? '强重进' : '重进'}完成`,
      `${r.packageName || '前台应用'}（${s}）`,
    );
  } finally {
    reenterBusy = false;
  }
}

/* ------------------------------------------------------------------ */
/* 飞行模式（v1.1.28）                                                 */
/* ------------------------------------------------------------------ */

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * serial 是不是网络连接（`192.168.1.7:5555` / `adb-xxx._adb-tls-connect._tcp`）。
 *
 * 🔴 网络连接的设备**不能**开飞行模式：飞行模式会关掉 Wi-Fi，adb 立刻断，
 *    投屏跟着黑掉，而且用户再也没法通过这条功能栏点回来（连接都没了）。
 *    USB 连接不受影响 —— adb 走 USB，跟手机的 radio 状态无关。
 */
export function isWirelessSerial(s: string): boolean {
  const v = (s || '').trim();
  return v.includes(':') || v.includes('_adb-tls') || v.includes('._tcp');
}

/**
 * 读手机当前飞行模式；读不到返回 null（老机型 / 命令被拒），别当成 false。
 *
 * 两条查询路：
 *   ① Android 11+ 的 `cmd connectivity airplane-mode` —— 不带参数即查询，
 *      输出 `enabled` / `disabled`，问的是 ConnectivityService 的真实状态
 *      （2026-11-20 在 OPPO CPH2579 / Android 13 上实测可用）；
 *   ② 回退读 global 设置，4.2 起都有。
 */
async function readAirplane(s: string): Promise<boolean | null> {
  try {
    const res = await runAdb(['-s', s, 'shell', 'cmd', 'connectivity', 'airplane-mode'], {
      silent: true,
      timeout: 6000,
    });
    const v = (res?.stdout || '').trim().toLowerCase();
    if (v === 'enabled') return true;
    if (v === 'disabled') return false;
  } catch {
    /* 老系统没有这个子命令，往下走 */
  }
  try {
    const res = await runAdb(
      ['-s', s, 'shell', 'settings', 'get', 'global', 'airplane_mode_on'],
      { silent: true, timeout: 6000 },
    );
    const v = (res?.stdout || '').trim();
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    /* 读不到就当未知 */
  }
  return null;
}

/**
 * 把手机切到目标状态，并**核对**有没有真的切过去。
 *
 * ① 先走 Android 11+ 的官方 shell 命令 —— 它直接改 ConnectivityService 的状态，
 *    顺带把 global 设置同步好，实测 Android 13 上立即可用；
 * ② 不生效（老系统没这个子命令、或被策略挡了）再回退：
 *    `settings put global airplane_mode_on` + `am broadcast AIRPLANE_MODE`。
 *    system_server 的 AirplaneModeObserver 监听那个键，值变了就切 radio；
 *    4.x~7.x 还得靠广播补刀，state 相同时广播幂等，多发一次没副作用。
 */
async function applyAirplane(s: string, on: boolean): Promise<void> {
  const cmd = await runAdb(
    ['-s', s, 'shell', 'cmd', 'connectivity', 'airplane-mode', on ? 'enable' : 'disable'],
    { silent: true, timeout: 8000 },
  );
  if (cmd.ok) {
    // 开/关 radio 要几百毫秒，等它落下来再核对
    await sleep(600);
    if ((await readAirplane(s)) === on) return;
  }

  const put = await runAdb(
    ['-s', s, 'shell', 'settings', 'put', 'global', 'airplane_mode_on', on ? '1' : '0'],
    { silent: true, timeout: 8000 },
  );
  if (!put.ok) throw new Error((put.stderr || '').trim() || '设备拒绝了飞行模式设置');

  await runAdb(
    [
      '-s',
      s,
      'shell',
      'am',
      'broadcast',
      '-a',
      'android.intent.action.AIRPLANE_MODE',
      '--ez',
      'state',
      on ? 'true' : 'false',
    ],
    { silent: true, timeout: 8000 },
  );

  await sleep(700);
  if ((await readAirplane(s)) !== on) {
    throw new Error('手机没有接受飞行模式切换（可能被系统策略拦住）');
  }
}

/** 从手机读一次状态，跟缓存不一致才推送（轮询用，别每 6s 白推一次） */
async function refreshAirplane(): Promise<void> {
  const s = serial;
  if (!s || airplaneBusy) return;
  const v = await readAirplane(s);
  if (v === null) return;
  // 读的这 100ms 里可能换了设备 / 用户点了按钮 —— 读数作废
  if (s !== serial || airplaneBusy) return;
  if (v !== airplane) {
    airplane = v;
    emitChange();
  }
}

/**
 * 功能栏上的飞行模式按钮（一键开 / 再点关）。
 * 切换期间按钮 disabled（渲染层 busy），这里再加一道 airplaneBusy 兜底。
 */
export async function setMirrorAirplane(on: boolean): Promise<MirrorBarState> {
  const s = serial;
  if (!s) throw new Error('还没有设备在投屏');
  if (isWirelessSerial(s)) throw new Error('无线连接的设备不能开飞行模式（会直接断开投屏）');
  if (airplaneBusy) return getMirrorBarState();

  airplaneBusy = true;
  revealedAt = Date.now();
  show();
  try {
    await applyAirplane(s, !!on);
    airplane = !!on;
    log('info', '投屏', `手机飞行模式已${on ? '打开' : '关闭'}`);
  } finally {
    airplaneBusy = false;
  }
  emitChange();
  return getMirrorBarState();
}

/**
 * 设置开关同步（main.ts 的 settingsChangedHook 调）。
 * 关闭 = 立刻解除 pin + 清空全部记录 + 拆掉功能栏。
 */export function syncMirrorBarSetting(enabled: boolean): void {
  if (enabled) return;
  if (agentPid) {
    if (pinned) unpinMirrorWin();
    pinned = false;
    saveSettings({ mirrorPinRecords: {} });
    detachMirrorBar(false);
    log('info', '投屏', '投屏窗口功能栏已关闭（已解除钉住并清空记录）');
  } else if (Object.keys(records()).length > 0) {
    saveSettings({ mirrorPinRecords: {} });
  }
}
