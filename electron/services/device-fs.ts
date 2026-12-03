import { runAdb, ensureDevice, log } from './adb';
import { parseLsListing } from '../../shared/ls-parse';
import type { DeviceDirListing, DeviceFileEntry } from '../../shared/types';

/**
 * 设备文件管理器（v1.1.29）
 *
 * 只依赖 `adb shell` 的 toybox 命令，不往设备推任何东西：
 *   ls -la / mkdir -p / mv / rm -rf
 *
 * 🔴 两件事必须先搞清楚：
 *
 * 1) `/sdcard` 是**符号链接**，指向 `/storage/self/primary`。
 *    直接 `ls -la /sdcard` 只会吐出一行 `lrw-r--r-- ... /sdcard -> /storage/self/primary`，
 *    看起来像「目录是空的」。所以入口统一解析成真实路径，父目录也基于真实路径算。
 *
 * 2) `rm -rf` 是不可撤销的。这里做了白名单式的护栏（关键路径直接拒绝），
 *    但真正拦住误删的是界面上的二次确认 —— 服务层只负责挡住「手滑点到根目录」。
 */

/** 不允许删除 / 重命名的关键路径（连它们的直接子级也拦，例如 /storage/emulated） */
const PROTECTED = new Set([
  '/',
  '/sdcard',
  '/storage',
  '/storage/emulated',
  '/storage/emulated/0',
  '/storage/self',
  '/system',
  '/data',
  '/data/data',
  '/vendor',
  '/proc',
  '/sys',
]);

/** 常见的「内部存储」入口 → 真实路径 */
const PATH_ALIASES: Record<string, string> = {
  '/sdcard': '/storage/emulated/0',
  '/storage/self/primary': '/storage/emulated/0',
  '/mnt/sdcard': '/storage/emulated/0',
  '': '/storage/emulated/0',
};

export function normalizeDevicePath(input: string): string {
  const raw = (input || '').trim();
  // 🔴 根目录要先挡住：下面 strip 尾斜杠会把 '/' 变成空串，正好命中「空路径」别名，
  //    于是 parentOf('/') 会返回内部存储 —— 真机上表现为「上级」按钮在根目录反而往下钻。
  if (raw === '/' || raw === '') {
    return raw === '/' ? '/' : '/storage/emulated/0';
  }
  const alias = PATH_ALIASES[raw.replace(/\/+$/, '')];
  if (alias) return alias;
  if (!raw.startsWith('/')) return `/${raw}`;
  // 去掉尾斜杠（根目录除外）
  return raw.replace(/\/+$/, '') || '/';
}

export function parentOf(path: string): string | null {
  const p = normalizeDevicePath(path);
  if (p === '/') return null;
  const idx = p.lastIndexOf('/');
  return idx <= 0 ? '/' : p.slice(0, idx);
}

function assertWritable(path: string, action: string) {
  const p = normalizeDevicePath(path);
  if (PROTECTED.has(p)) throw new Error(`${action}被拒绝：${p} 是关键目录`);
  if (p.split('/').filter(Boolean).length < 2) {
    throw new Error(`${action}被拒绝：路径层级太浅（${p}）`);
  }
}

function shellQuote(p: string): string {
  // 路径里可能有空格 / 中文 / 括号，整体单引号包裹，内部单引号转义
  return `'${p.replace(/'/g, `'\\''`)}'`;
}

/** 列目录 */
export async function listDeviceDir(
  serial: string | undefined,
  path: string,
): Promise<DeviceDirListing> {
  const s = await ensureDevice(serial);
  const target = normalizeDevicePath(path);

  const run = (p: string) =>
    runAdb(['-s', s, 'shell', `ls -la ${shellQuote(p)} 2>&1`], {
      silent: true,
      source: '文件',
      timeout: 20000,
    });

  let res = await run(target);
  let text = `${res.stdout}${res.stderr}`;

  /*
   * 目标本身是个符号链接（如 /storage/self/primary）：ls -la 只会回一行链接。
   * 解析出来再跳一次 —— 但只跳一跳，避免环路。
   */
  const entries = parseLsListing(text);
  if (entries.length === 1 && entries[0].isLink && entries[0].linkTarget?.startsWith('/')) {
    const real = entries[0].linkTarget;
    res = await run(real);
    text = `${res.stdout}${res.stderr}`;
    const second = parseLsListing(text);
    return {
      path: real,
      parent: parentOf(real),
      entries: sortEntries(second),
    };
  }

  if (/No such file|Not a directory|Permission denied/i.test(text) && entries.length === 0) {
    const first = text.split(/\r?\n/).find(Boolean) ?? '';
    throw new Error(first.trim() || `无法读取 ${target}`);
  }

  return { path: target, parent: parentOf(target), entries: sortEntries(entries) };
}

/** 目录在前、同类按名称排（界面不另做排序） */
function sortEntries(list: DeviceFileEntry[]): DeviceFileEntry[] {
  return list.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
}

/** 新建文件夹 */
export async function mkdirDevice(serial: string | undefined, path: string): Promise<string> {
  const s = await ensureDevice(serial);
  const p = normalizeDevicePath(path);
  assertWritable(p, '新建目录');
  const res = await runAdb(['-s', s, 'shell', `mkdir -p ${shellQuote(p)} 2>&1`], {
    silent: true,
    source: '文件',
  });
  const text = `${res.stdout}${res.stderr}`.trim();
  if (/Permission denied|Read-only|No such/i.test(text)) throw new Error(text);
  log('success', '文件', `已新建目录 ${p}`);
  return p;
}

/** 重命名 / 移动（同一目录内改名就是 mv） */
export async function renameDevice(
  serial: string | undefined,
  from: string,
  to: string,
): Promise<void> {
  const s = await ensureDevice(serial);
  const a = normalizeDevicePath(from);
  const b = normalizeDevicePath(to);
  assertWritable(a, '重命名');
  assertWritable(b, '重命名');
  const res = await runAdb(['-s', s, 'shell', `mv -f ${shellQuote(a)} ${shellQuote(b)} 2>&1`], {
    silent: true,
    source: '文件',
  });
  const text = `${res.stdout}${res.stderr}`.trim();
  if (/Permission denied|No such|Read-only/i.test(text)) throw new Error(text);
  log('success', '文件', `已重命名 ${a} → ${b}`);
}

/**
 * 删除。
 *
 * 🔴 目录用 `rm -rf`（用户明确点了确认才会走到这里），单个文件用 `rm -f`。
 *    路径必须由调用方拼成绝对路径，拼错一层就可能是别的东西 —— 所以护栏在
 *    assertWritable，二次确认在界面。
 */
export async function deleteDevice(
  serial: string | undefined,
  paths: string[],
): Promise<{ deleted: number; failures: string[] }> {
  const s = await ensureDevice(serial);
  let deleted = 0;
  const failures: string[] = [];

  for (const raw of paths) {
    const p = normalizeDevicePath(raw);
    try {
      assertWritable(p, '删除');
      const res = await runAdb(['-s', s, 'shell', `rm -rf ${shellQuote(p)} 2>&1`], {
        silent: true,
        source: '文件',
        timeout: 30000,
      });
      const text = `${res.stdout}${res.stderr}`.trim();
      if (/Permission denied|Read-only|No such file/i.test(text)) {
        failures.push(`${p.split('/').pop()}：${text}`);
      } else {
        deleted += 1;
      }
    } catch (e) {
      failures.push(`${p.split('/').pop()}：${(e as Error).message}`);
    }
  }

  if (deleted) log('success', '文件', `已删除 ${deleted} 项`);
  return { deleted, failures };
}
