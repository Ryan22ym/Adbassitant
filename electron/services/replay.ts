/*
 * 即时回放（Instant Replay）主进程服务。
 *
 * 形态（方案一，2026-12-28 定稿）：
 *   · 投屏 scrcpy 启动时如果开关是开的，就挂 `--record <缓存>/replay_current.mkv
 *     --record-format mkv`，边投边写；手机端不额外编码（投屏本来就在编），电脑只多写一份盘。
 *   · 缓存目录里**只保留当前这一次投屏的一份文件**（replay_current.mkv）：
 *     新会话开始 / 正常停止时清掉旧的；意外中断时导出后也清掉。
 *   · 手动保存（功能栏「保存回放」）→ 把缓存裁成最近 N 分钟（N = 设置里的回放时长，
 *     1~60，默认 20）拷到正式保存目录，缓存继续滚动，不打断录制。
 *   · 意外中断（scrcpy exit 2 = 设备断开 / 非 0 崩溃 / 应用崩溃）→ 自动把最近的回放
 *     写进正式保存目录。scrcpy 退出码：0 正常、1 启动失败、2 运行中设备断开。
 *   · 应用崩溃/断电留下的 active.json 标记 → 下次启动时由 recoverReplayCache() 补存。
 *
 * 🔴 为什么用 mkv 当缓存：mp4 被强杀时 moov 还没写，整段报废；mkv 的 Cluster 是流式写的，
 *    断在半路也能把前面读出来（裁剪实现见 mkv-trim.ts）。
 * 🔴 临时文件一律先写 .part，成功再 rename——导到一半失败不会在正式目录里留半截文件。
 */

import { app } from 'electron';
import * as fs from 'fs';
import { dirname, join } from 'path';
import { ensureDir, log } from './adb';
import { getSettings } from './settings';
import { trimMkv } from './mkv-trim';
import type { ReplaySaveResult } from '../../shared/types';

const CACHE_FILE = 'replay_current.mkv';
const MARKER_FILE = 'active.json';

interface ActiveReplay {
  serial: string;
  file: string;
  startedAt: number;
}

let active: ActiveReplay | null = null;
let saving = false;
let cleanupTimer: NodeJS.Timeout | null = null;
/**
 * 正在被导出读取的文件：清缓存时必须跳过它们。
 * 场景：投屏意外中断 → 缓存改名成 pending_xxx.mkv 开始导出（可能要 1~2s），
 * 用户这时马上重新点投屏 → beginReplayRecording 清理旧缓存，不能把正在读的 pending 删掉。
 */
const busyFiles = new Set<string>();

/* ------------------------------------------------------------------ */
/* 配置解析                                                            */
/* ------------------------------------------------------------------ */

/** 回放时长（分钟）：限制在 1~60，非法值回落 20 */
export function clampReplayMinutes(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 20;
  return Math.max(1, Math.min(60, n));
}

export function resolveReplayCacheDir(): string {
  const v = (getSettings().replayCacheDir || '').trim();
  if (v) return v;
  return join(app.getPath('userData'), 'replay-cache');
}

export function resolveReplaySaveDir(): string {
  const v = (getSettings().replaySaveDir || '').trim();
  if (v) return v;
  return join(app.getPath('videos'), 'ADB助手');
}

export function isReplayRecording(): boolean {
  return !!active;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function stamp(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function fileSize(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

function safeUnlink(p: string) {
  try {
    if (p && fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    /* ignore */
  }
}

/** 只清自己的文件：replay_current*.mkv / pending_*.mkv / *.part（cache 目录是用户可改的，别乱删别的） */
function cleanupStaleCache(dir: string, onlyOlderMs = 0) {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    const mine =
      name === CACHE_FILE || name.startsWith('pending_') || name.endsWith('.part');
    if (!mine) continue;
    const p = join(dir, name);
    if (busyFiles.has(p)) continue;
    try {
      if (onlyOlderMs > 0 && now - fs.statSync(p).mtimeMs < onlyOlderMs) continue;
      fs.unlinkSync(p);
    } catch {
      /* 被占用就留到下一轮 */
    }
  }
}

/* ------------------------------------------------------------------ */
/* 录制生命周期（由 mirror.ts 调用）                                     */
/* ------------------------------------------------------------------ */

/**
 * 开始一次投屏前调用：开关开着就返回缓存文件路径（mirror.ts 拿它拼 --record）。
 * 返回 null 表示这次投屏不录。
 */
export function beginReplayRecording(serial: string): string | null {
  if (!getSettings().replayEnabled) return null;
  const dir = resolveReplayCacheDir();
  try {
    ensureDir(dir);
    // 缓存只保留最近一次记录：上一次会话的文件（含异常残留）先清掉
    cleanupStaleCache(dir);
    const file = join(dir, CACHE_FILE);
    active = { serial, file, startedAt: Date.now() };
    fs.writeFileSync(join(dir, MARKER_FILE), JSON.stringify(active), 'utf8');
    log('info', '回放', `即时回放开始录制（缓存 ${file}）`);
    return file;
  } catch (e) {
    active = null;
    log('warn', '回放', `即时回放无法启动缓存录制：${(e as Error).message}`);
    return null;
  }
}

/**
 * 投屏进程结束后调用（mirror.ts 的 close / error 回调）。
 * @param expected true = 我们主动停的（手动停止 / 切换开关重启 / 更新前停止）→ 丢弃缓存
 * @param code     scrcpy 退出码（2 = 设备断开）
 */
export async function endReplayRecording(expected: boolean, code: number | null): Promise<void> {
  const a = active;
  if (!a) return;
  active = null;
  const dir = dirname(a.file);
  const marker = join(dir, MARKER_FILE);

  const cacheSize = fileSize(a.file);
  if (!expected && code !== 0 && cacheSize > 8 * 1024) {
    // 意外中断：先把缓存改名成 pending（新会话开始时才不会把它当旧缓存清掉），再导出
    const pending = join(dir, `pending_${Date.now()}.mkv`);
    let src = a.file;
    try {
      fs.renameSync(a.file, pending);
      src = pending;
    } catch {
      /* 改名失败就直接读原文件 */
    }
    log('info', '回放', `投屏意外中断（exit ${code ?? '?'}），正在保存最近回放…`);
    try {
      const r = await exportFile(src, 'interrupted');
      log('success', '回放', `已自动保存回放：${r.path}`);
    } catch (e) {
      log('error', '回放', `意外中断自动保存失败：${(e as Error).message}`);
    }
    safeUnlink(pending);
  } else if (!expected && code !== 0) {
    log('info', '回放', `投屏意外中断（exit ${code ?? '?'}），缓存尚无有效内容，已丢弃`);
  }

  safeUnlink(a.file);
  safeUnlink(marker);
}

/**
 * 应用正常退出时调用（main.ts before-quit）：清掉缓存与标记。
 * 崩溃 / 断电走不到这里，留下的标记由下次启动的 recoverReplayCache() 兜底保存。
 */
export function abortReplayOnQuit(): void {
  if (!active) return;
  const a = active;
  active = null;
  const dir = dirname(a.file);
  safeUnlink(a.file);
  safeUnlink(join(dir, MARKER_FILE));
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

async function exportFile(cacheFile: string, reason: 'manual' | 'interrupted' | 'recovery'): Promise<ReplaySaveResult> {
  const size = fileSize(cacheFile);
  if (size < 1024) throw new Error('回放缓存还没有内容');

  const keepMs = clampReplayMinutes(getSettings().replayMinutes) * 60000;
  const saveDir = resolveReplaySaveDir();
  ensureDir(saveDir);

  const base = `replay_${stamp()}`;
  let out = join(saveDir, `${base}.mkv`);
  let n = 2;
  while (fs.existsSync(out)) out = join(saveDir, `${base}_${n++}.mkv`);
  const part = `${out}.part`;
  busyFiles.add(cacheFile);

  try {
    const res = await trimMkv(cacheFile, part, keepMs);
    if (!fs.existsSync(part) || fileSize(part) < 1024) throw new Error('导出的文件为空');
    fs.renameSync(part, out);
    if (res.fallback) {
      log('warn', '回放', `缓存裁剪失败，已整段保存（${res.fallbackReason ?? '未知原因'}）`);
    }
    const sec = Math.round((res.keptMs || res.sourceDurationMs) / 1000);
    const label = reason === 'manual' ? '已保存回放' : reason === 'interrupted' ? '已保存回放' : '已补存回放';
    log('success', '回放', `${label}：${out}（${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}）`);
    return { path: out, durationSec: sec, trimmed: res.trimmed, fallback: !!res.fallback };
  } catch (e) {
    safeUnlink(part);
    throw e;
  } finally {
    busyFiles.delete(cacheFile);
  }
}

/** 功能栏「保存回放」：导出最近 N 分钟，不清缓存、不打断录制 */
export async function saveReplayNow(): Promise<ReplaySaveResult> {
  if (saving) throw new Error('正在保存回放，请稍候');
  const a = active;
  if (!a) throw new Error('即时回放未开启或还没有开始录制');
  saving = true;
  try {
    return await exportFile(a.file, 'manual');
  } finally {
    saving = false;
  }
}

/* ------------------------------------------------------------------ */
/* 启动恢复 / 定时清理                                                   */
/* ------------------------------------------------------------------ */

/**
 * 应用启动时调用（main.ts）。上次是崩溃 / 断电退出时：
 *   active.json 还在 → 缓存里那段录像就是「意外中断」的现场，补存最近 N 分钟后清空。
 * 同时起一个低频定时清理（未保存的旧缓存片段 10 分钟后清掉）。
 */
export async function recoverReplayCache(): Promise<void> {
  const dir = resolveReplayCacheDir();
  const marker = join(dir, MARKER_FILE);
  if (fs.existsSync(marker)) {
    let file = join(dir, CACHE_FILE);
    try {
      const j = JSON.parse(fs.readFileSync(marker, 'utf8')) as { file?: string };
      if (j && typeof j.file === 'string' && j.file) file = j.file;
    } catch {
      /* 标记写坏就用默认缓存路径 */
    }
    try {
      if (fileSize(file) > 8 * 1024) {
        const r = await exportFile(file, 'recovery');
        log('success', '回放', `检测到上次异常退出，已自动保存回放：${r.path}`);
      }
    } catch (e) {
      log('warn', '回放', `上次异常退出的回放缓存未能保存：${(e as Error).message}`);
    }
    safeUnlink(marker);
    cleanupStaleCache(dir);
  } else if (!active) {
    cleanupStaleCache(dir);
  }

  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      if (active || saving) return;
      // 10 分钟还留着的 pending / .part / 残留缓存 = 异常产物，清掉（「更早记录定时清空」）
      cleanupStaleCache(resolveReplayCacheDir(), 10 * 60 * 1000);
    }, 10 * 60 * 1000);
    cleanupTimer.unref?.();
  }
}
