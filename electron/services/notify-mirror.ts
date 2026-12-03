import { Notification } from 'electron';
import { runAdb, log } from './adb';
import { getSettings } from './settings';
import { parseNotifications, NOTIFY_SKIP_PKGS, type MirrorNotification } from '../../shared/notify-parse';
import type { DeviceInfo } from '../../shared/types';

/**
 * 手机通知 → Windows 通知（v1.1.29）
 *
 * 为什么走 `dumpsys notification` 而不是装端上 App：
 *   正经做法是设备端内置一个 NotificationListenerService，但那要单独编译一个 APK
 *   并让用户手动授予「通知使用权」，为一个辅助功能不值得。shell 用户本来就
 *   能看到 `dumpsys notification --noredact` 的全量内容，读它即可。
 *
 * 🔴 三条保命规则（改动前先读）：
 *  1. **过滤在设备端做**。完整 dumpsys 一次几百 KB，2 秒一轮会把电脑和设备都拖住；
 *     用 shell 侧的 grep 只留四类行，回来只有几十行。
 *  2. **第一次轮询只建基线、不弹**。否则一开开关就把手机里现存的十几条通知全轰一遍。
 *  3. **解析失败了就静默跳过**。不同 ROM 的字段顺序不一样（实测 ColorOS 没有
 *     `postTime` 行），不能因为少一个字段就整批丢弃。
 *
 * 去重口径：`key`（系统给的通知唯一键）作为身份，`title+text` 的哈希作为内容。
 * 同一 key 5 分钟内只弹一次 —— 进度条、播放器这类高频更新的通知否则会刷屏。
 */

/* ------------------------------------------------------------------ */
/* 轮询                                                                */
/* ------------------------------------------------------------------ */

interface SeenEntry {
  hash: string;
  /** 上次弹窗时间（ms） */
  at: number;
}

/** serial → (key → 上次状态)。按设备分开，切换设备不会互相当成「新通知」 */
const seen = new Map<string, Map<string, SeenEntry>>();
/** serial → 是否已经建过基线 */
const primed = new Set<string>();
let inFlight = false;
/** 每台设备独立轮询节奏：上一条命令还没回来就不再发 */
let lastRun = 0;

const POLL_MIN_MS = 1800;
const DEDUP_MS = 5 * 60 * 1000;

function pickDevice(devices: DeviceInfo[]): DeviceInfo | null {
  const usable = devices.filter((d) => d.state === 'device');
  if (!usable.length) return null;
  const want = getSettings().defaultSerial;
  return (want && usable.find((d) => d.serial === want)) || usable[0];
}

function showToast(n: MirrorNotification) {
  try {
    const notif = new Notification({
      title: n.title || n.pkg,
      body: n.text || '',
      silent: n.importance < 3,
      // 通知里的图标是设备侧的，拿不到；用应用图标避免空白方块
      timeoutType: 'default',
    });
    notif.show();
  } catch (e) {
    log('warn', '通知镜像', `弹窗失败：${(e as Error).message}`);
  }
}

/**
 * 由主进程的设备扫描节拍（2s）驱动。
 *
 * 不做自己的 setInterval：设备列表本来每 2 秒就取一次，复用同一节拍最省。
 * 返回 void，所有异常吞掉 —— 一个辅助功能不该影响主循环。
 */
export async function syncNotifyMirror(devices: DeviceInfo[]): Promise<void> {
  const on = getSettings().notifyMirror;
  if (!on) {
    seen.clear();
    primed.clear();
    return;
  }
  const dev = pickDevice(devices);
  if (!dev) return;

  const now = Date.now();
  if (inFlight || now - lastRun < POLL_MIN_MS) return;
  inFlight = true;
  lastRun = now;

  try {
    const res = await runAdb(
      [
        '-s',
        dev.serial,
        'shell',
        'dumpsys notification --noredact | grep -E "NotificationRecord|android.title=|android.text=" | head -400',
      ],
      { silent: true, source: '通知镜像', timeout: 8000 },
    );
    const list = parseNotifications(`${res.stdout}\n${res.stderr}`);

    // 首次只建基线
    if (!primed.has(dev.serial)) {
      const map = new Map<string, SeenEntry>();
      for (const n of list) map.set(n.key, { hash: `${n.title}\u0000${n.text}`, at: now });
      seen.set(dev.serial, map);
      primed.add(dev.serial);
      return;
    }

    const map = seen.get(dev.serial) ?? new Map<string, SeenEntry>();
    seen.set(dev.serial, map);

    for (const n of list) {
      if (NOTIFY_SKIP_PKGS.has(n.pkg)) continue;
      // importance < 2 = 无声通知（充电、常驻提示），不值得弹
      if (n.importance < 2) continue;
      const hash = `${n.title}\u0000${n.text}`;
      const prev = map.get(n.key);
      // 内容没变：只是被重新 dump 了一遍
      if (prev && prev.hash === hash) continue;
      // 同一通知 5 分钟内只弹一次（进度条类会不停改 text）
      if (prev && now - prev.at < DEDUP_MS) {
        map.set(n.key, { hash, at: prev.at });
        continue;
      }
      map.set(n.key, { hash, at: now });
      showToast(n);
    }

    // 已被清除的通知不再保留状态，避免 map 无限增长
    const alive = new Set(list.map((n) => n.key));
    for (const k of map.keys()) if (!alive.has(k)) map.delete(k);
  } catch {
    /* 设备掉线 / dumpsys 忙：下一拍再来 */
  } finally {
    inFlight = false;
  }
}

/** 关掉开关或换设备时清基线（导出给设置变更钩子用） */
export function resetNotifyMirror(): void {
  seen.clear();
  primed.clear();
}
