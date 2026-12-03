import { runAdb, ensureDevice } from './adb';
import type { PerfSample } from '../../shared/types';

/**
 * 设备性能采样（v1.1.29）
 *
 * 一次采样只发**一条** adb shell：把 6 个数据源用标记串起来跑，回来按标记切段解析。
 * 为什么不是 6 条命令：每条 adb 调用 40~80ms 的进程启动开销，1 秒一次会明显拖住设备
 * 和 ADB server，而且在低端机上采样本身就会把 CPU 拉高，测出来的数是假的。
 *
 * 数据源与口径：
 *   /proc/stat            整机 CPU（两次采样求差，第一次没有基准 → null）
 *   dumpsys cpuinfo       目标应用 CPU（它是「最近一段时间的平均值」，天然平滑）
 *   dumpsys meminfo       PSS（目标应用）；不选应用时给 MemAvailable
 *   dumpsys gfxinfo       累计帧数 / Janky 帧数（差分算 fps 与掉帧率）
 *   dumpsys battery       温度（0.1℃ 为单位）
 *   /proc/net/dev         各网卡收发字节（差分算速率）
 *
 * 🔴 gfxinfo 的计数是**开机以来累计**的，只有差分才有意义；重启应用会归零，
 *    归零时（新值 < 旧值）必须丢弃这一拍，否则会算出负的 fps / 夸张的掉帧率。
 */

interface PrevStat {
  total: number;
  idle: number;
  ts: number;
}

interface PrevCounter {
  frames: number;
  jank: number;
  ts: number;
}

interface PrevNet {
  rx: number;
  tx: number;
  ts: number;
}

const statCache = new Map<string, PrevStat>();
const gfxCache = new Map<string, PrevCounter>();
const netCache = new Map<string, PrevNet>();

/** 用标记切段：`@@KEY\n...body...\n@@NEXT` */
export function splitSegments(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /^@@([A-Z]+)\s*$/gm;
  const marks: { key: string; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    marks.push({ key: m[1], start: m.index + m[0].length, end: -1 });
  }
  for (let i = 0; i < marks.length; i++) {
    marks[i].end = i + 1 < marks.length ? text.lastIndexOf('\n', marks[i + 1].start - 1) : text.length;
    out[marks[i].key] = text.slice(marks[i].start, marks[i].end).trim();
  }
  return out;
}

/** `/proc/stat` 首行 → 总 ticks 与 idle ticks */
export function parseProcStat(line: string): { total: number; idle: number } | null {
  const m = line.match(/^cpu\s+([\d\s]+)$/);
  if (!m) return null;
  const nums = m[1].trim().split(/\s+/).map((x) => parseInt(x, 10) || 0);
  if (nums.length < 4) return null;
  // user nice system idle iowait irq softirq steal ...
  const total = nums.slice(0, 8).reduce((a, b) => a + b, 0);
  const idle = (nums[3] || 0) + (nums[4] || 0);
  return { total, idle };
}

/** 从 cpuinfo 里挑出目标包的占用率（形如 `  4.8% 1694/com.tencent.mm: ...`） */
export function parseAppCpu(text: string, pkg: string): number | null {
  if (!pkg) return null;
  const re = new RegExp(`^\\s*([\\d.]+)%\\s+\\d+/(${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?::|\\s|$)`, 'm');
  const m = text.match(re);
  return m ? parseFloat(m[1]) : null;
}

/** 从 meminfo 里取 TOTAL PSS（单位 KB） */
export function parsePssKb(text: string): number | null {
  const m = text.match(/TOTAL\s+PSS:\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

/** `/proc/meminfo` 的 MemAvailable（无目标应用时用） */
export function parseMemAvailableKb(text: string): number | null {
  const m = text.match(/MemAvailable:\s*(\d+)\s*kB/i);
  return m ? parseInt(m[1], 10) : null;
}

/** gfxinfo：累计帧数 + 掉帧数 */
export function parseGfx(text: string): { frames: number; jank: number } | null {
  const f = text.match(/Total frames rendered:\s*(\d+)/i);
  const j = text.match(/Janky frames:\s*(\d+)/i);
  if (!f) return null;
  return { frames: parseInt(f[1], 10), jank: j ? parseInt(j[1], 10) : 0 };
}

/** /proc/net/dev：除 lo 之外所有网卡的收发字节合计 */
export function parseNetDev(text: string): { rx: number; tx: number } | null {
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*([\w@.:-]+):\s*(.+)$/);
    if (!m) continue;
    if (m[1] === 'lo') continue;
    const nums = m[2].trim().split(/\s+/).map((x) => parseInt(x, 10) || 0);
    if (nums.length < 9) continue;
    rx += nums[0];
    tx += nums[8];
    seen = true;
  }
  return seen ? { rx, tx } : null;
}

/** 电池温度（`temperature: 305` → 30.5℃） */
export function parseBattery(text: string): { tempC: number | null; level: number | null } {
  const t = text.match(/temperature:\s*(-?\d+)/i);
  const l = text.match(/level:\s*(\d+)/i);
  return {
    tempC: t ? parseInt(t[1], 10) / 10 : null,
    level: l ? parseInt(l[1], 10) : null,
  };
}

/** 采一次 */
export async function samplePerf(
  serial: string | undefined,
  pkg?: string,
): Promise<PerfSample> {
  const s = await ensureDevice(serial);
  const target = (pkg || '').trim();

  const script = [
    'echo @@STAT',
    'head -1 /proc/stat',
    'echo @@CPUINFO',
    'dumpsys cpuinfo | grep -E "^ *[0-9.]+%" -m 20',
    'echo @@MEM',
    target
      ? `dumpsys meminfo ${target} | grep -E "TOTAL PSS|TOTAL:" -m 2`
      : 'cat /proc/meminfo | grep -E "MemTotal|MemAvailable" -m 2',
    'echo @@GFX',
    target ? `dumpsys gfxinfo ${target} | grep -E "Total frames|Janky frames" -m 2` : 'true',
    'echo @@BATT',
    'dumpsys battery | grep -E "temperature|level" -m 2',
    'echo @@NET',
    'cat /proc/net/dev',
  ].join('; ');

  const res = await runAdb(['-s', s, 'shell', script], {
    silent: true,
    source: '性能',
    timeout: 15000,
  });
  const seg = splitSegments(`${res.stdout}\n${res.stderr}`);
  const now = Date.now();

  /* --- 整机 CPU：两次求差 --- */
  const stat = parseProcStat(seg.STAT ?? '');
  const prevStat = statCache.get(s);
  let cpu: number | null = null;
  if (stat) {
    if (prevStat && stat.total > prevStat.total) {
      const dTotal = stat.total - prevStat.total;
      const dIdle = stat.idle - prevStat.idle;
      cpu = Math.max(0, Math.min(100, ((dTotal - dIdle) / dTotal) * 100));
    }
    statCache.set(s, { ...stat, ts: now });
  }

  /* --- 应用 CPU / 内存 --- */
  const appCpu = target ? parseAppCpu(seg.CPUINFO ?? '', target) : null;
  const pssKb = target ? parsePssKb(seg.MEM ?? '') : null;
  const availKb = target ? null : parseMemAvailableKb(seg.MEM ?? '');

  /* --- FPS / 掉帧：差分 --- */
  let fps: number | null = null;
  let jankPct: number | null = null;
  if (target) {
    const g = parseGfx(seg.GFX ?? '');
    const prev = gfxCache.get(`${s}|${target}`);
    if (g) {
      if (prev && g.frames > prev.frames) {
        const dt = (now - prev.ts) / 1000;
        const dFrames = g.frames - prev.frames;
        const dJank = g.jank - prev.jank;
        if (dt > 0.2) {
          fps = dFrames / dt;
          jankPct = dFrames > 0 ? (Math.max(0, dJank) / dFrames) * 100 : 0;
        }
      }
      gfxCache.set(`${s}|${target}`, { frames: g.frames, jank: g.jank, ts: now });
    }
  }

  /* --- 网络：差分 --- */
  const net = parseNetDev(seg.NET ?? '');
  const prevNet = netCache.get(s);
  let rxKBs: number | null = null;
  let txKBs: number | null = null;
  if (net) {
    if (prevNet && net.rx >= prevNet.rx && net.tx >= prevNet.tx) {
      const dt = (now - prevNet.ts) / 1000;
      if (dt > 0.2) {
        rxKBs = (net.rx - prevNet.rx) / 1024 / dt;
        txKBs = (net.tx - prevNet.tx) / 1024 / dt;
      }
    }
    netCache.set(s, { ...net, ts: now });
  }

  const batt = parseBattery(seg.BATT ?? '');

  return {
    ts: now,
    pkg: target || undefined,
    cpu,
    appCpu,
    memMB: pssKb != null ? pssKb / 1024 : availKb != null ? availKb / 1024 : null,
    memKind: target ? 'pss' : 'available',
    fps,
    jankPct,
    tempC: batt.tempC,
    battery: batt.level,
    rxKBs,
    txKBs,
  };
}

/** 换设备 / 重新开始时清掉差分基准，免得第一拍算出离谱值 */
export function resetPerfBaseline(serial?: string): void {
  if (serial) {
    statCache.delete(serial);
    netCache.delete(serial);
    for (const k of [...gfxCache.keys()]) if (k.startsWith(`${serial}|`)) gfxCache.delete(k);
    return;
  }
  statCache.clear();
  netCache.clear();
  gfxCache.clear();
}
