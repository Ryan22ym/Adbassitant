/**
 * `dumpsys notification` 裁剪输出的解析（v1.1.29）。
 *
 * 放在 shared 而不是 electron/services：纯字符串处理，不碰 electron / adb，
 * 这样 scripts/check-*.cjs 能现场转译后直接对真实样本断言 ——
 * 这类解析的坏味道（ROM 之间字段顺序不同）只有靠样本对拍才看得出来。
 *
 * 输入是设备端 grep 过的三类行：
 * ```
 * NotificationRecord(0x080c22f3: pkg=com.xxx user=UserHandle{0} id=1006113 tag=null importance=3 key=0|com.xxx|1006113|null|10212: Notification(...))
 *     android.title=String (标题)
 *     android.text=String (正文)
 * ```
 * 🔴 实测 ColorOS（Android 13）**不打印 postTime 行**，所以「新旧」不能靠时间戳，
 *    只能用 key 作身份、内容哈希作变化判据（去重逻辑在 services/notify-mirror.ts）。
 */

export interface MirrorNotification {
  /** 包名 */
  pkg: string;
  /** 系统唯一键（0|pkg|id|tag|uid）；个别 ROM 缺 key 时退化为包名 */
  key: string;
  title: string;
  text: string;
  /** 重要性：1=静默、2=普通、3=高（响铃/横幅） */
  importance: number;
}

/** 这些包的通知一律不镜像：系统自己的充电 / USB 提示没有价值 */
export const NOTIFY_SKIP_PKGS = new Set([
  'android',
  'com.android.systemui',
  'com.android.settings',
  'com.android.providers.downloads',
  /* 自家弱网配套 App：状态提示已经在界面里了 */
  'com.xiaoyang.weaknetvpn',
]);

const REC_RE = /NotificationRecord\(0x[0-9a-f]+: pkg=([^\s]+).*?\bimportance=(\d+)/;
const KEY_RE = /\bkey=([^:\s]+)/;
const FIELD_RE = /android\.(title|text)=\s*(?:[A-Za-z]*String(?:Builder)?|CharSequence)?\s*\((.*)\)\s*$/;

export function parseNotifications(text: string): MirrorNotification[] {
  const out: MirrorNotification[] = [];
  let cur: MirrorNotification | null = null;

  const flush = () => {
    if (!cur) return;
    // 群组汇总卡（groupKey / tag=ranker_group）是「N 条通知」的聚合，不是具体某条
    if (/ranker_group|groupKey=/.test(cur.key)) {
      cur = null;
      return;
    }
    // 连标题都没有的通知（纯图标 / 媒体控件）没有可镜像的内容
    if (cur.title || cur.text) out.push(cur);
    cur = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    const m = REC_RE.exec(line);
    if (m) {
      flush();
      const key = KEY_RE.exec(line)?.[1] ?? '';
      cur = {
        pkg: m[1],
        key: key || m[1],
        title: '',
        text: '',
        importance: parseInt(m[2], 10) || 0,
      };
      continue;
    }

    if (!cur) continue;
    const f = FIELD_RE.exec(line);
    if (!f) continue;
    const val = f[2].trim();
    if (!val || val === 'null') continue;
    if (f[1] === 'title') cur.title = val;
    else cur.text = val;
  }
  flush();
  return out;
}
