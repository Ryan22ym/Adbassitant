import type { DeviceFileEntry } from './types';

/**
 * `adb shell ls -la` 输出解析（v1.1.29）。
 *
 * 放在 shared 里、不依赖 electron：字符串活，被 scripts/check-v1129.cjs 直接断言。
 *
 * 实测输出（OPPO CPH2579 / Android 13 / toybox）：
 * ```
 * total 73170
 * drwxrwx--- 4 root everybody     3452 2026-10-27 11:25 .csj
 * -rw-rw---- 1 root everybody 74838331 2026-09-20 17:10 v_0.1.5_1_20260920.apk
 * lrw-r--r-- 1 root root 21 2024-01-11 09:20 /sdcard -> /storage/self/primary
 * ```
 * 🔴 这版 toybox **不打印 . 和 ..**，但别的 ROM 会打印 —— 两种都要滤掉。
 * 🔴 文件名可能含空格、中文、括号，所以名字必须取「剩余整段」，不能按空白切。
 */

/** `-rw-rw---- 1 root everybody 74838331 2026-09-20 17:10 名字` */
const LINE_RE =
  /^([dlbcps-])([rwxsStT-]{9})[\s.@+]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+(.+)$/;

export function parseLsListing(text: string): DeviceFileEntry[] {
  const out: DeviceFileEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) continue;
    if (/^total\s/i.test(line)) continue;
    // 错误信息（Permission denied / No such file）不是条目
    if (/^(ls:|.*Permission denied|.*No such file)/i.test(line)) continue;

    const m = LINE_RE.exec(line);
    if (!m) continue;

    const [, type, perms, sizeStr, date, time, restRaw] = m;
    let name = restRaw;
    let linkTarget: string | undefined;
    const arrow = name.indexOf(' -> ');
    if (arrow > 0) {
      linkTarget = name.slice(arrow + 4).trim();
      name = name.slice(0, arrow).trim();
      // 有些 ROM 在链接行前面带上完整路径（实测 `/sdcard -> /storage/self/primary`）
      const slash = name.lastIndexOf('/');
      if (slash >= 0) name = name.slice(slash + 1);
    }
    if (!name || name === '.' || name === '..') continue;

    const isLink = type === 'l';
    out.push({
      name,
      // 指向目录的符号链接按目录处理：否则点进去还会再列一次，体验断层
      isDir: type === 'd' || (isLink && !!linkTarget && !/\.[a-z0-9]{1,5}$/i.test(linkTarget)),
      isLink,
      linkTarget,
      size: parseInt(sizeStr, 10) || 0,
      mtime: `${date} ${time}`,
      mode: `${type}${perms}`,
    });
  }
  return out;
}
