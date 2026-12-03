import type { LogcatLevel } from '@shared/types';

/**
 * Logcat 过滤方案（v1.1.29）
 *
 * 存的是一整套过滤条件（级别 / 关键字 / TAG / 缓冲区 / 进程 / 高亮），
 * 而不是单个关键字 —— 排查问题的姿势通常整组复用，例如「只看错误 + TAG=ActivityManager」。
 *
 * 为什么放 localStorage 而不是 settings.json：
 *   settings.json 是「用户偏好」的单一真相，由主进程写；方案是可以有很多条、
 *   随时增删的**数据**，走 IPC + 主进程落盘对这类高频小数据不划算。
 *   src/lib/mirror.ts 的投屏偏好也是同一个先例。
 *
 * 容错：localStorage 里的东西可能是旧版本写的、也可能被手改坏，
 * 读取时一律过一遍 normalize，坏条目直接丢掉，绝不让页面炸。
 */

export interface LogcatPreset {
  id: string;
  name: string;
  minLevel: LogcatLevel;
  keyword: string;
  tags: string;
  process: string;
  buffers: string[];
  highlight: string;
}

const KEY = 'adb-assistant:logcat-presets-v1';
const LEVELS: LogcatLevel[] = ['V', 'D', 'I', 'W', 'E', 'F'];
const MAX_PRESETS = 20;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 把任意输入规范化成合法方案；名字为空视为无效，返回 null */
export function normalizePreset(raw: unknown): LogcatPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = str(o.name).trim();
  if (!name) return null;
  const level = str(o.minLevel).toUpperCase();
  return {
    id: str(o.id) || `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.slice(0, 24),
    minLevel: (LEVELS.includes(level as LogcatLevel) ? level : 'V') as LogcatLevel,
    keyword: str(o.keyword),
    tags: str(o.tags),
    process: str(o.process),
    buffers: Array.isArray(o.buffers) ? o.buffers.filter((b): b is string => typeof b === 'string') : [],
    highlight: str(o.highlight),
  };
}

export function loadPresets(): LogcatPreset[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizePreset).filter((p): p is LogcatPreset => !!p);
  } catch {
    return [];
  }
}

export function savePresets(list: LogcatPreset[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX_PRESETS)));
  } catch {
    /* 配额满/隐私模式：静默失败，功能退化成「本次会话内可用」 */
  }
}
