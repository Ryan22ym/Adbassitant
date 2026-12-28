/**
 * 真机回归：功能栏的「重进 / 强重进」（v1.1.33，2026-12-03）。
 *
 * 走的是**真实链路**：DOM 里点按钮 → preload → IPC → mirror-bar → quick-actions → adb。
 * 守的四件事：
 *   ① 功能栏 DOM 里四个按钮，最上面两个是 重进(soft) / 强重进(hard)；
 *   ② 点「重进」= HOME → 唤起（热启动）：前台应用的 **pid 不变**；
 *   ③ 点「强重进」= force-stop → 唤起（冷启动）：前台应用的 **pid 变了**；
 *   ④ 两次点完，前台仍然是被操作的那个应用（没有被停在桌面上）。
 *
 * 🔴 会真的把手机上的一个应用切到后台 / 杀掉进程。
 *    默认拿 `com.android.settings`（无状态，杀了也不心疼）当靶子。
 *    需要一台 USB 真机；没有就跳过（返回 0）。
 *
 * 跑法：
 *   python scripts/run-electron.py scripts/check-mirror-reenter.cjs \
 *     --watch ui-shots/_mirror-reenter.log --until "MIRROR REENTER CHECK DONE" --timeout 300
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ui-shots');
const LOG = path.join(OUT, '_mirror-reenter.log');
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

const DATA = path.join(os.tmpdir(), `adb-mirror-reenter-${process.pid}`);
fs.mkdirSync(DATA, { recursive: true });
app.setPath('userData', DATA);

/* 🔴 停投屏会 destroy 功能栏小窗，进程里可能一个窗口都不剩 —— 别让 Electron 自动退出 */
app.on('window-all-closed', () => {
  /* 什么都不做 */
});

const ADB = path.join(ROOT, 'bin', 'adb.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 直接问手机（不信应用内部缓存） */
function shell(serial, ...args) {
  try {
    return execFileSync(ADB, ['-s', serial, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    }).trim();
  } catch (e) {
    return `ERR:${e.message}`;
  }
}

/** 当前前台包名（mCurrentFocus 那行最准，实测 OPPO A13 可用） */
function foregroundPkg(serial) {
  const text = shell(serial, 'shell', 'dumpsys', 'window');
  const m = text.match(/mCurrentFocus=\S*\s+([A-Za-z0-9_.]+)\/[A-Za-z0-9_.$]+/);
  if (m) return m[1];
  const m2 = text.match(/mCurrentFocus=[^\n]*?([A-Za-z0-9_.]+\.[A-Za-z0-9_.]+)\//);
  return m2 ? m2[1] : '';
}

function pidOf(serial, pkg) {
  const out = shell(serial, 'shell', 'pidof', pkg);
  return /^\d+$/.test(out) ? out : '';
}

app.whenReady().then(async () => {
  try {
    await run();
  } catch (e) {
    failed += 1;
    log(`  FAIL  异常：${e && e.message}`);
  }
  log(`MIRROR REENTER CHECK DONE  failed=${failed}`);
  await sleep(200);
  app.exit(failed ? 1 : 0);
});

async function run() {
  const mirror = require('../dist-electron/electron/services/mirror.js');
  const bar = require('../dist-electron/electron/services/mirror-bar.js');
  const adbSvc = require('../dist-electron/electron/services/adb.js');
  const settings = require('../dist-electron/electron/services/settings.js');
  require('../dist-electron/electron/ipc.js').registerIpc();
  adbSvc.setLogSink(() => {});

  settings.saveSettings({ mirrorBarEnabled: true });

  const devs = await adbSvc.listDevices();
  const dev = (devs || []).find((d) => d.state === 'device' && !/emulator-/.test(d.serial));
  if (!dev) {
    log('  没有在线真机，跳过');
    return;
  }

  const TARGET = 'com.android.settings';
  const hasTarget = shell(dev.serial, 'shell', 'pm', 'list', 'packages', TARGET).includes(TARGET);
  if (!hasTarget) {
    log(`  设备上没有 ${TARGET}，跳过真机部分`);
    return;
  }
  log(`设备：${dev.serial} ${dev.model || ''}  靶子=${TARGET}`);

  log('[1] 启动投屏（建功能栏小窗）');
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

  const barWin = () => BrowserWindow.getAllWindows().find((w) => bar.isMirrorBarWindow(w)) || null;
  let bw = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(250);
    bw = barWin();
    if (bw && !bw.isDestroyed()) break;
  }
  ok('功能栏窗口已创建', !!bw && !bw.isDestroyed());
  if (!bw) {
    await mirror.stopMirror();
    return;
  }

  for (let i = 0; i < 40; i += 1) {
    await sleep(200);
    const n = await bw.webContents
      .executeJavaScript(`document.querySelectorAll('.mbar-btn').length`)
      .catch(() => 0);
    if (n >= 6) break;
  }

  log('[2] DOM：六个按钮，最上面两个是 重进 / 强重进');
  const dom = await bw.webContents.executeJavaScript(`(() => {
    const btns = [...document.querySelectorAll('.mbar-btn')];
    const order = btns.map((el) =>
      el.hasAttribute('data-mbar-reenter')
        ? el.getAttribute('data-mbar-reenter')
        : el.hasAttribute('data-mbar-replay')
          ? 'replay'
          : el.hasAttribute('data-mbar-replay-save')
            ? 'save'
            : el.hasAttribute('data-mbar-plane')
              ? 'plane'
              : el.hasAttribute('data-mbar-pin')
                ? 'pin'
                : '?',
    );
    return { count: btns.length, order: order.join(',') };
  })()`);
  ok('功能栏有 6 个按钮', dom.count === 6, dom);
  ok('顺序：重进 → 强重进 → 回放 → 保存回放 → 飞行 → pin', dom.order === 'soft,hard,replay,save,plane,pin', dom);

  log('[3] 把靶子应用切到前台');
  shell(dev.serial, 'shell', 'monkey', '-p', TARGET, '-c', 'android.intent.category.LAUNCHER', '1');
  let fg = '';
  for (let i = 0; i < 20; i += 1) {
    await sleep(400);
    fg = foregroundPkg(dev.serial);
    if (fg === TARGET) break;
  }
  ok('靶子应用已在前台', fg === TARGET, fg);
  if (fg !== TARGET) {
    await mirror.stopMirror();
    return;
  }

  const pid1 = pidOf(dev.serial, TARGET);
  ok('拿到靶子进程 pid（初始）', !!pid1, pid1);

  log('[4] 点「重进」：热启动，pid 不该变');
  const clickedSoft = await bw.webContents.executeJavaScript(`(() => {
    const b = document.querySelector('.mbar-btn[data-mbar-reenter="soft"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  ok('重进按钮点击已派发', clickedSoft === true);

  await sleep(5000);
  const fgSoft = foregroundPkg(dev.serial);
  const pidSoft = pidOf(dev.serial, TARGET);
  ok('重进后前台仍是靶子应用', fgSoft === TARGET, fgSoft);
  ok('重进没有杀掉进程（pid 不变）', !!pidSoft && pidSoft === pid1, { pid1, pidSoft });

  log('[5] 点「强重进」：冷启动，pid 必须变');
  const pidBeforeHard = pidOf(dev.serial, TARGET);
  const clickedHard = await bw.webContents.executeJavaScript(`(() => {
    const b = document.querySelector('.mbar-btn[data-mbar-reenter="hard"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  ok('强重进按钮点击已派发', clickedHard === true);

  await sleep(6500);
  const fgHard = foregroundPkg(dev.serial);
  const pidHard = pidOf(dev.serial, TARGET);
  ok('强重进后前台仍是靶子应用', fgHard === TARGET, fgHard);
  ok('强重进真的换了进程（pid 变了）', !!pidHard && !!pidBeforeHard && pidHard !== pidBeforeHard, {
    pidBeforeHard,
    pidHard,
  });

  log('[6] 收尾：停投屏');
  await mirror.stopMirror();
  await sleep(1200);
  ok('停投屏后功能栏已销毁', !barWin() || barWin().isDestroyed());
}
