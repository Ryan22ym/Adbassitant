import { app, BrowserWindow, nativeTheme, shell, Menu, nativeImage, Tray } from 'electron';
import type { NativeImage } from 'electron';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { registerIpc, setSettingsChangedHook } from './ipc';
import { cleanupLogs } from './services/logger';
import { getLogcatStats } from './services/logcat';
import {
  isMemoryProbeRequested,
  memoryProbeFileFromArgv,
  setMemoryProbeExtra,
  startMemoryProbe,
  stopMemoryProbe,
} from './services/memory-probe';
import { listDevices, log, binDir, initAdbServer, adbServerPort, adbServerDecision } from './services/adb';
import { getMirrorStatus, startMirror } from './services/mirror';
import { attachMirrorBar, detachMirrorBar, syncMirrorBarSetting } from './services/mirror-bar';
import { abortReplayOnQuit, recoverReplayCache } from './services/replay';
import { hideMirrorSplash } from './services/mirror-splash';
import { stopWakeWatch } from './services/wake-window';
import { getSettings } from './services/settings';
import { getUiConf, resolveUiConfDir } from './services/ui-conf';
import { pickAutoConnectTarget } from './services/auto-connect';
import { reconnectKnownWireless } from './services/wifi-pair';
import { hasActiveWeakNetSession, recoverStaleSession, stopWeakNet } from './services/weaknet';
import { shutdownCrashWatch, syncCrashWatch } from './services/crash';
import { syncNotifyMirror } from './services/notify-mirror';
import { refreshShortcutIcons } from './services/shortcuts';
import { syncAutoLaunch } from './services/auto-launch';
import { setMiniWinMainWindowProvider } from './services/mini-win';
import {
  centeredDefaultBounds,
  savedWindowState,
  trackWindowState,
} from './services/window-state';
import { IPC, TITLEBAR_HEIGHT } from '../shared/types';
import { MIRROR_DEFAULTS } from '../shared/mirror-defaults';

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;

/** 托盘图标：只在「插入自动投屏」开着的时候存在，见 trayEnabled() */
let tray: Tray | null = null;
/** 「已收进托盘」的气泡只提示一次，免得每次关窗都弹 */
let trayHintShown = false;
/** 应用是否正在退出 —— 退出流程中不能再把 close 拦成「收进托盘」 */
let appQuitting = false;

/** 与 electron-builder.json 的 appId 一致；任务栏分组与通知归属都靠它 */
const APP_USER_MODEL_ID = 'com.xiaoyang.adbassistant';

/**
 * 窗口 / 任务栏图标：**运行期从文件读**，不用 exe 内嵌的那份。
 *
 * 因为在线更新只替换 app.asar 与 resources/bin、从不替换 exe ——
 * 靠 exe 的话，老用户更新上来图标永远还是旧的。
 * 这个 png 在 asar 里（electron/assets/app-icon.png，由 scripts/make-icon.py 生成），
 * 每次更新都会跟着换。桌面快捷方式的图标另见 services/shortcuts.ts。
 */
let cachedIcon: NativeImage | null | undefined;
function appIcon(): NativeImage | undefined {
  if (cachedIcon !== undefined) return cachedIcon ?? undefined;
  try {
    // 走 createFromBuffer 而不是 createFromPath：asar 内的路径没必要赌绑定层认不认
    const png = join(__dirname, '..', 'assets', 'app-icon.png');
    cachedIcon = existsSync(png) ? nativeImage.createFromBuffer(readFileSync(png)) : null;
  } catch {
    cachedIcon = null;
  }
  return cachedIcon ?? undefined;
}

/* 单实例锁 */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

/* ------------------------------------------------------------------ */
/* 插入自动投屏（v1.1.9）：托盘 + 前台唤起                             */
/* ------------------------------------------------------------------ */

/**
 * 托盘只在「插入自动投屏」开启时存在。
 *
 * 这样开关没开的用户**完全感知不到程序多了一个托盘图标** —— 关闭窗口照旧退出，
 * 与以前一模一样。开了开关的用户等于接受了一个交换：程序常驻后台，
 * 换取「插上手机就自动打开并投屏」。
 */
function trayEnabled(): boolean {
  return !!getSettings().autoMirrorOnConnect;
}

/**
 * 把主窗口带到前台。
 *
 * ⚠️ Windows 有前台锁（Foreground Lock）：后台进程直接调 SetForegroundWindow
 * 会被系统**静默拒绝**，现象是「任务栏闪一下、窗口不弹出来」。
 * Electron 的 show() + focus() 走的正是这条链路，所以**不保证成功**。
 *
 * 实测成功率最高的组合是「临时置顶再撤掉」：置顶期间窗口必然可见，
 * 800ms 后撤掉，用户不会觉得有个窗口莫名其妙压在别人上面。
 * 若还是没抢到前台也不做更多挣扎 —— 托盘气泡已经给过提示了，够用。
 */
function bringToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false);
  }, 800);
}

function buildTray() {
  if (tray) return;
  try {
    tray = new Tray(appIcon() ?? nativeImage.createEmpty());
  } catch (e) {
    log('warn', '系统', `托盘创建失败：${(e as Error).message}`);
    return;
  }
  tray.setToolTip('ADB 桌面助手');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => bringToFront() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          appQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => bringToFront());
  log('info', '系统', '已启用托盘常驻（插入自动投屏开启期间）');
}

function destroyTray() {
  if (!tray) return;
  tray.destroy();
  tray = null;
  trayHintShown = false;
  log('info', '系统', '已退出托盘常驻');
}

/** 供回归脚本查询托盘是否存在（Tray 没有全局枚举 API，只能自己暴露一个） */
export function isTrayActive(): boolean {
  return !!tray;
}

/**
 * 设置变化后调用，让托盘状态跟上开关。由 ipc.ts 的 settingsChangedHook 触发。
 * 导出是为了能被 check-auto-mirror-tray.cjs 直接驱动（不必绕一圈去点界面）。
 */
export function syncTray() {
  if (trayEnabled()) {
    buildTray();
    return;
  }
  const wasHidden = !!mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible();
  destroyTray();
  // 开关关掉的瞬间如果窗口正被藏在托盘里，得把它放出来，否则用户找不到程序了
  if (wasHidden) mainWindow?.show();
}

/**
 * 「插入自动投屏」真正动手的地方：先把助手唤到前台，再起投屏。
 *
 * 顺序是先窗口后投屏 —— scrcpy 会自己抢焦点，于是最终停在用户眼前的是投屏窗口，
 * 这正是他要的；助手窗口在下面等着，切回去就能用。
 *
 * ⚠️ 全程静默失败：投屏起不来只记日志，不弹对话框。用户此刻多半不在电脑前，
 * 弹一个「投屏失败」只会在他回来时添乱（而且失败原因通常就是设备又被拔了）。
 */
async function fireAutoConnect(device: { serial: string; model?: string }) {
  const label = device.model ? `${device.model}（${device.serial}）` : device.serial;
  log('info', '投屏', `检测到 ${label} 插入，自动打开助手并开始投屏`);
  bringToFront();
  try {
    await startMirror({ serial: device.serial, ...MIRROR_DEFAULTS });
  } catch (e) {
    log('warn', '投屏', `自动投屏未启动：${(e as Error).message}`);
  }
}

function createWindow() {
  /*
   * 标题栏改成自绘（v1.1.3）。
   *
   * 起因：Windows 原生标题栏那条只会跟着系统深浅色，**不跟主题色** ——
   * 选了「雾青 / 远山」之后，顶上永远杵着一条灰色（或白色）带，和下面的界面断层。
   *
   * 做法：titleBarStyle:'hidden' + titleBarOverlay。系统标题栏让位，
   * 窗口控制按钮（最小化/最大化/关闭）变成右上角的 overlay，
   * 而顶部那一条由渲染层的 .titlebar 自己画（整宽一条 --bg-titlebar，内部无竖线）。
   * overlay 的底色**只能从主进程给**，所以渲染层读到 CSS 变量后通过
   * IPC.WINDOW_SET_TITLEBAR 回传（见 ipc.ts 与 App.tsx 里的同步 effect）。
   *
   * ⚠️ height 必须和 CSS 的 --titlebar-h 一致（都取 TITLEBAR_HEIGHT），
   *    否则系统按钮会和自绘色带错位。
   * 🔴 而且它**不能小于系统标题栏高度**，否则按钮退回系统高度、在右上角糊出台阶 ——
   *    约束与实测数字见 shared/types.ts 里 TITLEBAR_HEIGHT 的注释。真要做更薄，
   *    得放弃系统按钮、改成自绘（那时 titleBarOverlay 整个去掉）。
   *
   * 🔴 UI 2.0 起只有这一套：玻璃主题已摘除，它那套「frame:false + 渲染层自绘
   *    交通灯 + SetWindowRgn 裁圆角」的分支、跨形态重建窗口、保险丝全部删除。
   *    主题切换不再影响窗口形态，也就不存在「切主题后右上角按钮消失」这类 bug。
   */
  const dark = nativeTheme.shouldUseDarkColors;

  /*
   * 窗口尺寸与位置（v1.1.16「记录窗口大小」）。
   *
   * 两级来源，优先级从高到低：
   *   ① settings.json 里的记录（services/window-state.ts）：正常启动路径；
   *   ② 居中的出厂尺寸 1280×860：新装、关过开关、记录被判失效（屏幕变了）时。
   *
   * 🔴 bounds 必须展开在**建窗参数**里，不能建完再 setBounds ——
   *    后者会先按出厂尺寸画一帧再跳，观感上窗口会抽一下。
   * 🔴 最大化状态另存（maximized），在 ready-to-show 里补一刀，
   *    见下面那个 handler 的注释。
   */
  const restored = savedWindowState();
  const startBounds = restored.bounds ?? centeredDefaultBounds();

  mainWindow = new BrowserWindow({
    ...startBounds,
    minWidth: 960,
    minHeight: 640,
    title: 'ADB 桌面助手',
    icon: appIcon(),
    // 首帧（页面还没画出来）的底色，尽量贴近默认主题色，避免闪一下别的颜色。
    backgroundColor: dark ? '#161b28' : '#f5f8fe',
    titleBarStyle: 'hidden' as const,
    titleBarOverlay: {
      color: dark ? '#161b28' : '#f5f8fe',
      symbolColor: dark ? '#e8ebf4' : '#1a1d29',
      height: TITLEBAR_HEIGHT,
    },
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    /*
     * 上次退出时是最大化 → 这次也最大化。
     * 为什么要等到 ready-to-show：最大化必须在窗口**显示之后**做才稳
     * （隐藏窗口上调 maximize 在 Windows 上偶发不生效，回来还是个普通窗）。
     * bounds 这时已经被建窗参数设成「还原后的大小」，所以用户点还原能回到上次的尺寸。
     */
    if (restored.maximized) mainWindow?.maximize();
  });

  /*
   * 「插入自动投屏」开启时，关闭窗口 = 收进托盘，而不是退出。
   *
   * 这是该功能能成立的前提：进程一退就没人监听 USB 插入了，
   * 所谓「插上手机自动打开」根本无从发生。所以这是一次**有代价的行为交换**，
   * 代价（关窗不退出）在设置页的说明里写明了，用户开了开关就等于接受它。
   *
   * 开关关着时这里直接放行 —— 行为与 v1.1.8 完全一致（关窗即退出）。
   */
  /*
   * 🔴 下面两个 handler 必须**捕获本窗口实例**（win），不能引用模块级 mainWindow：
   *    跨玻璃形态切换会先建新窗口（mainWindow 已指向新窗口）再销毁旧窗口 ——
   *    旧窗口的 closed 若无条件 `mainWindow = null`，会把**新窗口**的引用清掉，
   *    后面 bringToFront / syncTray 全部失灵。
   */
  const win = mainWindow;
  mainWindow.on('close', (e) => {
    if (appQuitting || !trayEnabled()) return;
    e.preventDefault();
    win.hide();
    if (!trayHintShown && tray) {
      trayHintShown = true;
      try {
        tray.displayBalloon({
          title: 'ADB 助手仍在后台运行',
          content: '插入手机将自动打开并投屏。双击托盘图标可重新打开窗口。',
        });
      } catch {
        /* 系统不支持气泡通知时忽略：托盘图标本身还在，用户能自己找到 */
      }
    }
  });

  mainWindow.on('closed', () => {
    /* 只有当挂掉的确实是「当前窗口」才清引用（重建场景下挂的是旧窗口） */
    if (mainWindow === win) mainWindow = null;
  });

  /*
   * 记录窗口大小（v1.1.16）：拖动结束 / 最大化状态变化时存盘，下次启动按这个尺寸打开。
   *
   * 挂的是**本窗口实例**（win），不是模块级 mainWindow —— 窗口重建时
   * mainWindow 已指向新窗口，旧窗口的事件如果还去操作新窗口的记录会把值写歪。
   */
  trackWindowState(win);

  // 外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    const url = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5273';
    mainWindow.loadURL(url);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    // __dirname 为 dist-electron/electron，需回退两级到项目根
    mainWindow.loadFile(join(__dirname, '..', '..', 'dist', 'index.html'));
  }
}

app.whenReady().then(async () => {
  /*
   * 先锁定 adb 私有端口（v1.1.33），再干任何会调 adb 的活。
   *
   * 必须在建窗口、开设备扫描之前完成：端口一旦在运行中漂移，旧的 server 就成
   * 孤儿，等于又多一份设备状态。正常路径只有一次本地 socket 探测，耗时毫秒级。
   */
  await initAdbServer();

  /*
   * 无线连接只活在 adb server 的内存里：私有端口新起一个 server 之后，
   * 上次投屏过的无线设备会从列表里消失。这里静默接回来 —— 不 await，
   * 连不上（手机重开过无线调试、端口变了）也不该拖慢启动。
   */
  void reconnectKnownWireless();

  // 移除默认菜单（保持界面简洁）
  Menu.setApplicationMenu(null);

  /*
   * 任务栏图标 / 分组依赖 AppUserModelID，且必须在建窗口之前设好，
   * 否则 Windows 会把窗口归到 electron 默认的组里，任务栏图标也不受我们控制。
   */
  app.setAppUserModelId(APP_USER_MODEL_ID);

  /*
   * 刷新桌面 / 开始菜单 / 任务栏固定项的图标。
   * 同步执行、耗时只有几次文件读；放在建窗口前，避免窗口先出现时任务栏还挂着旧图标。
   * 内部已吞掉所有异常，不会影响启动。
   */
  try {
    refreshShortcutIcons(__dirname);
  } catch {
    /* 兜底：这个函数自己已经 try/catch 过，这里只是不让它有任何机会拖垮启动 */
  }

  /*
   * 按设置对齐开机自启动项（v1.1.7）。
   * 幂等：开启就重写一遍注册表路径（重装换过目录的老条目靠这一步修回来），
   * 关闭就删掉那条。内部吞掉所有异常，不影响启动。
   */
  try {
    const on = syncAutoLaunch();
    log('info', '系统', `开机自启动：${on ? '已开启' : '未开启'}`);
  } catch {
    /* 对齐失败不影响启动 */
  }

  /*
   * 运行日志只保留 24 小时：启动时清一次（删掉过期文件 + 裁掉文件内的过期行）。
   * 放在 registerIpc 之前，这样界面拿到的第一份日志里就带着清理记录。
   */
  try {
    const { removed } = cleanupLogs();
    if (removed.length) {
      log('info', '日志', `已清理 ${removed.length} 个超过 24 小时的日志文件`);
    }
  } catch {
    /* 清理失败不影响启动 */
  }

  /*
   * 浮动小窗（v1.1.28）要能找回主窗口：小窗标题栏上的「打开完整页面」
   * 会聚焦主窗口并导航。用回调而不是直接传引用 —— 玻璃主题切换时
   * 主窗口会被重建，闭包每次读到的必须是最新那一个。
   */
  setMiniWinMainWindowProvider(() => mainWindow);

  registerIpc();

  /*
   * 界面配置（Conf/*.json）启动时读一次并预热缓存。
   *
   * 放在 registerIpc 之后、建窗口之前：渲染层一挂载就会来取，
   * 这里先读一次能把「配置目录在哪 / 哪份文件没读进来」写进运行日志 ——
   * 用户找不到 Conf 文件夹时，日志里那一行就是答案。
   */
  try {
    const conf = getUiConf();
    log(
      'info',
      '配置',
      `界面配置目录：${resolveUiConfDir()}（导航 ${conf.layout.sidebar.order.length} 项，` +
        `工具标签 ${conf.layout.toolTabs.order.length} 项）`,
    );
  } catch (e) {
    log('warn', '配置', `界面配置读取异常，已按出厂默认运行：${(e as Error).message}`);
  }

  // 设置一变就同步托盘：开关就是「程序要不要常驻」的开关，必须立刻生效
  setSettingsChangedHook((next) => {
    syncTray();
    /*
     * 崩溃自动分析（v1.1.14）跟着同一个钩子走。
     * 它不另开一条「设置监听」：设置落盘的唯一出口就是 ipc.ts 的 SETTINGS_SET，
     * 而那个出口只调这一个钩子 —— 两处各监听一次必然有一处会漏。
     * 监听器内部自己判断「开关开没开 + 投屏在不在跑」，这里无脑调即可（幂等）。
     */
    syncCrashWatch();

    /*
     * 投屏窗口功能栏（v1.1.22）。
     * 关掉时：立刻解除 pin + 清空全部记录 + 拆掉那条悬浮条（内部实现）。
     * 重新打开时：如果此刻正在投屏，要当场补挂 —— 否则要等下一次投屏才出现，
     * 用户会以为开关没生效。
     */
    syncMirrorBarSetting(!!next.mirrorBarEnabled);
    if (next.mirrorBarEnabled) {
      const st = getMirrorStatus();
      if (st.running && st.pid) attachMirrorBar({ pid: st.pid, serial: st.serial || '' });
    }
  });

  createWindow();

  /*
   * 内存探针（性能优化 B11）：只有带 `--memory-probe` 启动才生效，平时零开销。
   *
   * 放在建窗之后：第一个样本就能带上 renderer / GPU 进程的数字，
   * 否则只能看到主进程，看不出「涨的到底是谁」。
   */
  if (isMemoryProbeRequested()) {
    try {
      setMemoryProbeExtra(() => ({ logcat: getLogcatStats() }));
      startMemoryProbe({ file: memoryProbeFileFromArgv() });
    } catch (e) {
      log('warn', '内存', `探针启动失败：${(e as Error).message}`);
    }
  }

  // 开机时开关可能已经是开的（上次开过），托盘要在窗口出现之前就位
  syncTray();
  /* 崩溃监听器同样对齐一次（此时投屏没跑，等价于「不监听」，幂等） */
  syncCrashWatch();

  // 首屏之后做一次设备扫描，让 UI 快速有数据
  mainWindow?.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      /*
       * 端口决策在这里补一条落盘日志：initAdbServer() 跑在 whenReady 最前面，
       * 那时日志接收端（ipc.ts 里的 setLogSink）还没注册，log() 直接丢掉了。
       * 用户导日志排查"为什么用了 5038"时，必须有这一行。
       */
      log('info', 'ADB服务', `端口 ${adbServerPort()}｜${adbServerDecision()}`);

      try {
        const ds = await listDevices(true);
        mainWindow?.webContents.send(IPC.PUSH_DEVICE_CHANGED, ds);
        log('info', '设备', ds.length ? `检测到 ${ds.length} 台设备` : '未检测到设备');
      } catch (e) {
        log('warn', '设备', `设备扫描失败：${(e as Error).message}`);
      }

      // 弱网模拟会改动设备状态（全局代理 / 网络开关），若上次进程被强杀，
      // 这里按落盘的标记把设备恢复干净，避免用户遇到「手机莫名上不了网」。
      try {
        const msg = await recoverStaleSession();
        if (msg) log('warn', '弱网', msg);
      } catch (e) {
        log('warn', '弱网', `残留会话恢复失败：${(e as Error).message}`);
      }

      /*
       * 即时回放残留恢复（v1.2.2）：上次应用崩溃 / 断电时缓存里可能还留着正在录的回放
       * （active.json 标记还在），这里补存到正式保存目录并清空缓存。
       */
      try {
        await recoverReplayCache();
      } catch (e) {
        log('warn', '回放', `回放缓存恢复失败：${(e as Error).message}`);
      }
    }, 300);
  });

  /*
   * 周期扫描设备变化 —— 同时是「插入自动投屏」的触发源（v1.1.9）。
   *
   * 相比 v1.1.8 的两处调整：
   *   · 不再以「窗口存在」为前提。收进托盘时窗口只是 hide（对象还在），
   *     这条其实照跑；但去掉这个前置判断，语义上也就不会和托盘状态耦合。
   *   · 间隔 5s → 2s。插上线最多等 2 秒就弹投屏，体感差别很明显。
   *     `adb devices -l` 是本地 adb server 调用，开销毫秒级，2 秒一次可以忽略；
   *     加 in-flight 保护，避免 adb 卡住时请求越堆越多。
   */
  let scanning = false;
  /* 崩溃监听器的自愈节拍：每 5 次设备扫描（约 10 秒）对齐一次 */
  let healTick = 0;
  setInterval(async () => {
    if (scanning) return;
    scanning = true;
    try {
      const ds = await listDevices(false);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.PUSH_DEVICE_CHANGED, ds);
      }
      /*
       * 手机通知镜像（v1.1.29）：复用这条 2 秒的设备扫描节拍，自己不另起定时器。
       * 内部会自行判断开关、设备、上一次命令是否还在跑，这里只管叫它。
       */
      void syncNotifyMirror(ds);

      const target = pickAutoConnectTarget(ds);
      if (target) await fireAutoConnect(target);

      /*
       * 崩溃监听器的自愈（v1.1.14）。
       *
       * 正常路径下它由「投屏状态推送 / 设置变化」驱动，但有两种情况会让它悄悄停摆：
       *   · 设备掉线导致 logcat 子进程退出（watch 被清空，但投屏状态没变，不会再有推送）；
       *   · 投屏进程被外部强杀，状态推送没来得及发出。
       * 这类「监听器死了但没人知道」的静默失效最难查 —— 用户以为在守着，
       * 实际崩溃了什么都没发生。所以定期无脑对齐一次（幂等，代价是一次布尔判断）。
       */
      healTick += 1;
      if (healTick >= 5) {
        healTick = 0;
        syncCrashWatch();
      }
    } catch {
      /* ignore */
    } finally {
      scanning = false;
    }
  }, 2000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/**
 * 退出前先把弱网模拟恢复掉。
 *
 * 三种实现留下的东西不同，但都必须清：
 *   · 代理模式：设备上的代理设置 + reverse 通道 —— 不清会**持续断网**
 *   · 断网模式：关掉的 WiFi / 移动数据 —— 不清用户就一直没网
 *   · VPN 模式：设备上还开着的 tun —— 不清会一直走整形链路
 *     （设备侧有 15s 心跳超时兜底，但正常退出没理由让用户等那 15s）
 *
 * 这里阻塞一次退出，等清理完成再真正退出。
 */
/*
 * 标记「正在退出」。
 *
 * 窗口的 close 拦截（见 createWindow）靠它放行，否则「退出」会被自己拦成「收进托盘」，
 * 程序永远退不掉。刻意用 before-quit 而不是复用下面 will-quit 的 `quitting` ——
 * 那个是弱网清理的哨兵，要到更晚才会置位，而 close 在它之前就发生了。
 */
app.on('before-quit', () => {
  appQuitting = true;
  /* 内存探针的定时器已 unref，这里显式停一次是为了让「退出前的最后一个样本」不再落盘 */
  stopMemoryProbe();
  /* 崩溃监听挂着一条 adb logcat 子进程，退出时收干净（否则它会变成孤儿进程） */
  shutdownCrashWatch();
  /* 投屏窗口的鼠标钩子同理：拆掉，别留一个进程在后台吃全局鼠标事件 */
  stopWakeWatch();
  /*
   * 功能栏（v1.1.22）：先落盘 pin 记录，再拆掉那个悬浮小窗与 Win32 代理。
   * 退出时窗口马上就没了，但记录要留着 —— 下次投屏靠它把位置尺寸摆回去。
   */
  detachMirrorBar(true);
  /* 「正在投屏」提示牌（v1.1.23）：退出时若还在等首帧，顺手收掉 */
  hideMirrorSplash();
  /*
   * 即时回放（v1.2.2）：正常退出不保存未导出的缓存（要保存得手动点「保存回放」）。
   * 清掉标记后下次启动就不会把这次正常退出误判成「意外中断」补存。
   * 真正的崩溃/断电走不到这里，标记还在，由启动时的 recoverReplayCache() 补存。
   */
  abortReplayOnQuit();
});

let quitting = false;
app.on('will-quit', (e) => {
  if (quitting || !hasActiveWeakNetSession()) return;
  e.preventDefault();
  quitting = true;
  void stopWeakNet()
    .catch(() => undefined)
    .finally(() => app.quit());
});

/* 确保用户数据目录存在 */
app.whenReady().then(() => {
  const dir = app.getPath('userData');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
});

/* 未捕获异常兜底，避免进程静默退出 */
process.on('uncaughtException', (err) => {
  log('error', '系统', `未捕获异常：${err.message}`);
});
process.on('unhandledRejection', (reason) => {
  log('error', '系统', `未处理的 Promise 拒绝：${String(reason)}`);
});
