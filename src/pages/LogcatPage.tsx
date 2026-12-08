import { useState, useRef, useEffect, useCallback, useMemo, memo } from 'react';
import type { ReactNode } from 'react';
import { Card, Button, Badge, Empty, Segmented, Input, Field, Select } from '@/components/ui';
import { useApp, useCurrentDevice } from '@/store/app';
import { usePanelOpen } from '@/lib/ui-conf';
import { call } from '@/lib/ipc';
import { LogcatStore, LOG_MAX_LINES } from '@/lib/logcat-store';
import { loadPresets, savePresets, type LogcatPreset } from '@/lib/logcat-presets';
import type {
  LogcatFilter,
  LogcatHistory,
  LogcatLevel,
  LogcatLine,
  LogcatStatus,
} from '@shared/types';

/**
 * 实时 Logcat。
 *
 * v1.1.15 的三处改动，都是围绕「日志一多、页面一切就变糊」这个问题：
 *
 * ① **虚拟滚动**（只画视口那几十行）
 *    以前是把最多 4000 行全部渲染成 DOM —— 每行 6 个 span，等于 2 万多个节点，
 *    主进程每 120ms 推一批就要整棵树 reconcile 一次，设备刷屏时界面直接卡死。
 *    现在按固定行高（ROW_H）算「当前该显示哪一段」，DOM 节点数与日志总量脱钩。
 *
 * ② **切页回来能接上**（logcat:history 回放）
 *    本页是路由组件，切到别的模块就卸载、lines 跟着销毁，而主进程那条 adb logcat
 *    还在跑 —— 回来一片空白，看着像抓取自己停了。现在挂载时把主进程环形缓冲里的
 *    最近 N 行取回来铺上，再接着收推送。
 *
 * ③ **后台保持抓取**开关（设置持久化，默认开）
 *    勾着：离开页面不停会话（配合 ② 就是「在别的页面操作设备 → 回来接着看」）；
 *    不勾：离开页面就停掉，省 CPU 与 USB 带宽。
 *
 * ④ **数据层增量更新**（性能优化 B3，见 lib/logcat-store.ts）
 *    页面不再把日志存进 React state：原始行、过滤结果、级别计数都在
 *    `LogcatStore` 里增量维护，state 只留一个自增版本号用来触发重绘。
 *    以前每批推送都要复制 4000 元素数组、重扫两遍全量（visible + counts），
 *    现在每次只处理这一批新行。
 */

/** 界面保留的最大行数（主进程回放缓冲同量级，见 services/logcat.ts 的 MAX_RECENT） */
const MAX_LINES = LOG_MAX_LINES;
/** 固定行高（px）。虚拟滚动靠它换算位置，改这里必须同步改 .logcat-line 的 height */
const ROW_H = 22;
/** 视口上下各多渲染几行，滚动时不会露白 */
const OVERSCAN = 10;

/**
 * 离开页面后延迟多久真正停掉会话。
 *
 * 🔴 不是随手加的：React 的 StrictMode 会「挂载 → 立刻卸载 → 再挂载」，
 *    同步就会跑一次 cleanup。若在 cleanup 里直接 stopLogcat()，开发模式下
 *    一切页面回来就把后台抓取杀了。延迟一小会儿，第二次挂载能把这个待停任务取消掉。
 */
let pendingStop: ReturnType<typeof setTimeout> | null = null;

const LEVELS: { value: LogcatLevel; label: string }[] = [
  { value: 'V', label: 'V' },
  { value: 'D', label: 'D' },
  { value: 'I', label: 'I' },
  { value: 'W', label: 'W' },
  { value: 'E', label: 'E' },
  { value: 'F', label: 'F' },
];

const LEVEL_CN: Record<string, string> = {
  V: 'Verbose',
  D: 'Debug',
  I: 'Info',
  W: 'Warn',
  E: 'Error',
  F: 'Fatal',
};

const BUFFERS = ['main', 'system', 'crash', 'events'];

interface ProcEntry {
  pid: number;
  name: string;
}

/** 只留最近 MAX_LINES 行（环形语义，与主进程一致） */
function trimLines(list: LogcatLine[]): LogcatLine[] {
  return list.length > MAX_LINES ? list.slice(list.length - MAX_LINES) : list;
}

export default function LogcatPage() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  /* 后台保持抓取（v1.1.15）：持久化在 settings.json */
  const keepBackground = useApp((s) => s.settings?.logcatKeepBackground ?? true);
  const setSettings = useApp((s) => s.setSettings);

  /* 运行状态 */
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<LogcatStatus | null>(null);

  /* 过滤条件 */
  const [minLevel, setMinLevel] = useState<LogcatLevel>('V');
  const [tagFilter, setTagFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [buffers, setBuffers] = useState<string[]>(['main', 'system', 'crash']);
  const [procFilter, setProcFilter] = useState('');
  const [procs, setProcs] = useState<ProcEntry[]>([]);
  const [loadingProcs, setLoadingProcs] = useState(false);

  /*
   * 高亮关键字（v1.1.29）：**只上色不过滤**。
   * 过滤关键字会把不匹配的行藏掉，排查时经常相反 —— 想看到全量、只把关注的词标出来。
   */
  const [highlight, setHighlight] = useState('');

  /* 过滤方案（v1.1.29）：整套过滤条件存 localStorage，见 lib/logcat-presets.ts */
  const [presets, setPresets] = useState<LogcatPreset[]>(() => loadPresets());
  const [presetName, setPresetName] = useState('');
  const [presetSel, setPresetSel] = useState('');

  /* 视图 */
  /*
   * 日志数据在 ref 里（LogcatStore），**不进 state** —— 见文件头 ④。
   * `rev` 只是一个自增版本号：数据变了就 +1，让 React 重绘一帧。
   * 这样每批推送不再产生一张 4000 元素的新数组，也不再触发两轮全量遍历。
   */
  const storeRef = useRef<LogcatStore | null>(null);
  if (!storeRef.current) storeRef.current = new LogcatStore();
  const store = storeRef.current;
  const [rev, setRev] = useState(0);
  const bump = useCallback(() => setRev((v) => v + 1), []);
  const [autoScroll, setAutoScroll] = useState(true);
  /*
   * 界面配置（Conf/panels.json 的 logcat.*）：
   *   stream —— 日志主体默认展开还是收起；
   *   filter —— 过滤面板默认展不展开。
   * 配置是启动后异步到位的，所以过滤面板这里要跟一次（useState 初值只取一次）。
   */
  const streamOpen = usePanelOpen('logcat', 'stream');
  const filterConfOpen = usePanelOpen('logcat', 'filter');
  const [showFilter, setShowFilter] = useState(filterConfOpen);
  useEffect(() => {
    setShowFilter(filterConfOpen);
  }, [filterConfOpen]);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);

  const viewRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  /* 暂停期间累计的行，恢复时一次性合并 */
  const heldRef = useRef<LogcatLine[]>([]);
  /* 上次生效的设备序列号，用来区分「首次挂载」与「真的切设备」 */
  const prevSerialRef = useRef<string | undefined>(undefined);
  /*
   * 回放是否已经铺好（v1.1.15）。
   * 挂载那一刻推送可能已经先到了 —— 那几批必须**先攒着**，等历史行铺完再按 seq
   * 去重合并，否则「先收到的新行」会被随后的「历史行」覆盖掉，或者重复出现。
   */
  const historyReadyRef = useRef(false);
  const earlyRef = useRef<LogcatLine[]>([]);
  /* 离页停抓要用最新值，不能靠闭包（cleanup 里读不到更新后的 props） */
  const keepRef = useRef(keepBackground);
  keepRef.current = keepBackground;

  /* ---------- 推送订阅 ---------- */
  useEffect(() => {
    const offLines = window.adbApi.on('push:logcatLines', (batch: LogcatLine[]) => {
      if (!Array.isArray(batch) || batch.length === 0) return;

      // 历史还没铺好：先攒着（上限按 MAX_LINES 兜住，别让极端刷屏把内存吃掉）
      if (!historyReadyRef.current) {
        earlyRef.current = trimLines(earlyRef.current.concat(batch));
        return;
      }

      if (pausedRef.current) {
        heldRef.current = trimLines(heldRef.current.concat(batch));
        return;
      }
      storeRef.current?.push(batch);
      setRev((v) => v + 1);
    });

    const offStatus = window.adbApi.on('push:logcatStatus', (s: LogcatStatus) => {
      setStatus(s);
      setRunning(!!s.running);
    });

    return () => {
      offLines();
      offStatus();
    };
  }, []);

  /* ---------- 回放：把切页期间抓到的行铺回来（v1.1.15） ---------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const h = await call<LogcatHistory>(() => window.adbApi.logcatHistory(MAX_LINES), {
        silent: true,
      });
      if (cancelled) return;

      const base = h?.lines ?? [];
      const lastSeq = base.length ? base[base.length - 1].seq : 0;
      // 只补「历史里没有的」新行（seq 单调递增，比按 raw 去重可靠）
      const extra = earlyRef.current.filter((l) => l.seq > lastSeq);
      earlyRef.current = [];
      historyReadyRef.current = true;

      if (base.length || extra.length) {
        storeRef.current?.reset(base.concat(extra));
        setRev((v) => v + 1);
      }
      if (h?.status) {
        setStatus(h.status);
        setRunning(!!h.status.running);
      } else {
        /*
         * 回放拿不到（IPC 出错 / 老版本主进程）：退回到「只读一次状态」。
         * 少了这一步，页面会显示「已停止」而主进程其实还在推 —— 比没有回放更误导。
         */
        const st = await call<LogcatStatus>(() => window.adbApi.logcatStatus(), { silent: true });
        if (!cancelled && st) {
          setStatus(st);
          setRunning(!!st.running);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------- 离开页面：按配置决定要不要停掉后台抓取 ---------- */
  useEffect(() => {
    // 回到本页就把待停任务取消掉（StrictMode 的立即重挂载 / 用户快速来回切）
    if (pendingStop) {
      clearTimeout(pendingStop);
      pendingStop = null;
    }
    return () => {
      if (keepRef.current) return;
      if (pendingStop) clearTimeout(pendingStop);
      pendingStop = setTimeout(() => {
        pendingStop = null;
        void window.adbApi.stopLogcat();
      }, 150);
    };
  }, []);

  /* ---------- 恢复时把暂存行并回去 ---------- */
  useEffect(() => {
    if (!paused && heldRef.current.length > 0) {
      const held = heldRef.current;
      heldRef.current = [];
      storeRef.current?.push(held);
      setRev((v) => v + 1);
    }
  }, [paused]);

  /* ---------- 虚拟滚动：视口高度 ---------- */
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(420);
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const sync = () => setViewH(el.clientHeight || 420);
    sync();
    // 窗口缩放 / 卡片展开收起都会改高度，用 ResizeObserver 跟着走
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ---------- 自动滚动 ---------- */
  useEffect(() => {
    const el = viewRef.current;
    if (autoScroll && el) {
      el.scrollTop = el.scrollHeight;
      setScrollTop(el.scrollTop);
    }
    /*
     * 依赖用 rev 而不是「行数」：缓冲满了以后行数恒定在 4000，
     * 按行数做依赖会在最需要跟随的时候（刷屏、缓冲已满）恰好不触发。
     * rev 只在数据真的变了才变，过滤条件变化不会让它动。
     */
  }, [rev, autoScroll]);

  const buildFilter = useCallback((): Partial<LogcatFilter> => ({
    minLevel,
    tags: tagFilter.trim() || undefined,
    keyword: keyword.trim() || undefined,
    buffers,
    process: procFilter || undefined,
  }), [minLevel, tagFilter, keyword, buffers, procFilter]);

  /*
   * 高亮正则：只在关键字串变化时重建一次，行渲染时按捕获组 split。
   * 用一个**稳定的对象引用**传进 memo 后的 LogcatRow —— 每帧新建 RegExp
   * 会让 memo 的浅比较失效，等于把虚拟滚动省下的 reconcile 全还回去。
   */
  const hlRe = useMemo(() => {
    const words = highlight
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean);
    if (!words.length) return null;
    const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    try {
      return new RegExp(`(${body})`, 'gi');
    } catch {
      return null;
    }
  }, [highlight]);

  const applyPreset = (id: string) => {
    setPresetSel(id);
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setMinLevel(p.minLevel);
    setKeyword(p.keyword);
    setTagFilter(p.tags);
    setProcFilter(p.process);
    setHighlight(p.highlight);
    if (p.buffers.length) setBuffers(p.buffers);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return toast('warn', '给方案起个名字再保存');
    const item = {
      id: `p-${Date.now().toString(36)}`,
      name: name.slice(0, 24),
      minLevel,
      keyword,
      tags: tagFilter,
      process: procFilter,
      buffers,
      highlight,
    };
    // 同名覆盖（用户反复微调同一套条件时不该堆出一串重名）
    const next = [item, ...presets.filter((p) => p.name !== name)];
    setPresets(next);
    savePresets(next);
    setPresetName('');
    setPresetSel(item.id);
    toast('success', `已保存方案「${name}」`);
  };

  const deletePreset = () => {
    if (!presetSel) return;
    const next = presets.filter((p) => p.id !== presetSel);
    setPresets(next);
    savePresets(next);
    setPresetSel('');
  };

  const start = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    store.reset([]);
    bump();
    heldRef.current = [];
    earlyRef.current = [];
    historyReadyRef.current = true;
    try {
      const s = await call<LogcatStatus>(
        () => window.adbApi.startLogcat(current.serial, buildFilter()),
        { silent: true },
      );
      setStatus(s);
      setRunning(!!s?.running);
      toast('success', '已开始抓取 Logcat');
    } catch (e) {
      toast('error', '启动失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await call(() => window.adbApi.stopLogcat(), { silent: true });
      setRunning(false);
      toast('info', '已停止抓取');
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    store.reset([]);
    bump();
    heldRef.current = [];
    await call(() => window.adbApi.clearLogcat(), { silent: true });
  };

  const save = async () => {
    if (store.total === 0) return toast('warn', '当前没有内容可保存');
    setSaving(true);
    try {
      const meta: Record<string, string> = {
        '设备': current ? `${current.brand || ''} ${current.model || ''} (${current.serial})` : '未知',
        '级别': `>=${minLevel} (${LEVEL_CN[minLevel]})`,
        '缓冲区': buffers.join(', '),
      };
      if (tagFilter.trim()) meta['TAG 过滤'] = tagFilter.trim();
      if (keyword.trim()) meta['关键字'] = keyword.trim();
      if (procFilter) meta['进程'] = procFilter;

      const r = await call<{ path: string; bytes: number; lines: number } | null>(
        () => window.adbApi.saveLogcat(meta),
        { silent: true },
      );
      if (r) {
        toast('success', `已保存 ${r.lines} 行`, r.path);
        window.adbApi.reveal(r.path);
      }
    } catch (e) {
      toast('error', '保存失败', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const loadProcs = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setLoadingProcs(true);
    try {
      const r = await call<ProcEntry[]>(() => window.adbApi.logcatProcesses(current.serial), {
        silent: true,
      });
      setProcs(r || []);
      toast('success', `已读取 ${r?.length || 0} 个进程`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setLoadingProcs(false);
    }
  };

  /* 设备切换时重置 */
  useEffect(() => {
    const serial = current?.serial;
    const prev = prevSerialRef.current;
    prevSerialRef.current = serial;

    setProcs([]);
    setProcFilter('');

    // 首次挂载（prev 未初始化）或设备没变时，不动抓取会话与界面日志。
    // 挂载时不动作很重要：离开页面再回来会重新挂载，此时主进程的抓取仍在跑，
    // 不能因为「重新挂载」就把后台的抓取停掉。
    if (prev === undefined || serial === prev) return;

    /*
     * 设备真的切走了：主进程里那个抓取会话还绑在旧设备上，会继续往这里推
     * 旧设备的行，而「保存为文件」导出的也是旧设备会话的 buffer —— 这就是
     * 用户看到的「切了设备导出还是旧设备日志」。必须先停掉旧会话再清空界面。
     *
     * 先停后清：stopLogcat 会把最后一波 pending 行 flush 过来，等它返回再清，
     * 才不会让那最后一波又把界面填回旧设备的内容。
     */
    let cancelled = false;
    (async () => {
      await call(() => window.adbApi.stopLogcat(), { silent: true });
      if (cancelled) return;
      store.reset([]);
      bump();
      heldRef.current = [];
      setRunning(false);
      setStatus(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [current?.serial]);

  /*
   * 前端二次过滤（关键字/TAG/进程变动时立即生效，不必重启抓取）。
   *
   * 🔴 这里是**在 render 期间**调 store.setFilter()，看着像副作用，但它只把
   *    「由当前 state 推导出来的过滤结果」写进 ref，且签名没变就立刻返回 ——
   *    对同一份输入重复调用（StrictMode 双渲染、并发渲染被丢弃）结果完全一样。
   *    放到 effect 里会晚一帧：spacer 高度和滚动条会先按旧结果闪一下。
   */
  store.setFilter({ keyword, tags: tagFilter, process: procFilter });
  const visibleCount = store.visibleCount;
  const totalCount = store.total;

  /*
   * 只算「该画哪一段」（v1.1.15）。DOM 节点数由此固定在
   * (视口高度 / 行高) + 2×OVERSCAN，跟日志总量没有关系 ——
   * 这就是以前「日志一多就卡死」的根治点。
   *
   * 只取视口那几十条，所以这里不需要 useMemo：slice 出来的数组本来就只有几十项。
   */
  const winStart = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const winEnd = Math.min(visibleCount, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);
  const winRows = store.slice(winStart, Math.max(winStart, winEnd));

  /* 级别计数由 store 增量维护，这里拿到的是同一个对象（每批只做加减，不重扫全量） */
  const counts = store.counts;

  const toggleBuffer = (b: string) => {
    setBuffers((prev) => {
      if (prev.includes(b)) {
        const next = prev.filter((x) => x !== b);
        return next.length ? next : prev;
      }
      return [...prev, b];
    });
  };

  /** 后台保持抓取：写 store + 落盘（settings.json） */
  const toggleKeep = (v: boolean) => {
    const st = useApp.getState();
    if (st.settings) setSettings({ ...st.settings, logcatKeepBackground: v });
    void window.adbApi.setSettings({ logcatKeepBackground: v });
  };

  return (
    <>
      <Card
        collapsible
        /* logcat-card：让整张卡片吃满可视高度，日志区自己伸缩，底栏按钮永远贴在卡片底部。
           见 LogcatPage.css 的「实时 Logcat —— 高度分配」一段。 */
        className="logcat-card"
        defaultOpen={streamOpen}
        padding={false}
        title="实时 Logcat"
        extra={
          <>
            {running ? (
              <Badge tone="success" dot>
                抓取中 {status?.lines ?? 0} 行
              </Badge>
            ) : (
              <Badge tone="default">已停止</Badge>
            )}
            <Button size="sm" variant="ghost" onClick={() => setShowFilter((v) => !v)}>
              {showFilter ? '收起过滤' : '过滤设置'}
            </Button>
          </>
        }
      >
        <div className="log-toolbar">
          <Segmented
            size="sm"
            value={minLevel}
            onChange={setMinLevel}
            /*
             * 🔴 计数放进**定宽槽**（.seg-count），不要拼成字符串。
             *    拼字符串时每项的宽度由数字位数决定（"V 9" ≈ 42px、"D 2734" ≈ 63px），
             *    抓取过程中计数一路涨，整条工具栏连同右边的输入框、两个勾选项
             *    就跟着左右漂移 —— 小杨 2026-11-06 报的「这一栏一直在动」。
             *    定宽之后分段控件宽度恒定，工具栏布局不随抓取变化。
             */
            options={LEVELS.map((l) => ({
              value: l.value,
              label: (
                <>
                  {l.label}
                  <span className="seg-count">{counts[l.value] || ''}</span>
                </>
              ),
            }))}
          />
          {/*
            两个输入框吃「剩余空间」（flex:1 1 0 + minWidth:0）：
            宽度由工具栏剩余量决定，不再由占位文字/浏览器固有宽度决定。
            以前是 maxWidth + 默认 flex-basis:auto，收缩时被 input 的 min-content
            （占位文字宽度）卡住 —— 分段控件一变宽，两个框缩不下去，右侧那两个
            勾选项就被挤到第二行（工具栏高度 52 → 86，看着像整条在跳）。
          */}
          {/*
            占位文字要短：这一行现在给输入框的只有 140 上下（级别分段占了定宽的那份），
            原来「关键字（逗号分隔）」在 1080 窗口就被截成「关键字（逗号分」。
            完整说明挪到 title 上，鼠标停一下就看得见。
          */}
          <Input
            placeholder="关键字"
            title="多个关键字用逗号分隔，任一命中即显示"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ flex: '1 1 0', minWidth: 0, maxWidth: 200, height: 28 }}
          />
          <Input
            placeholder="TAG 过滤"
            title="TAG 过滤，支持 * 通配"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            style={{ flex: '1 1 0', minWidth: 0, maxWidth: 180, height: 28 }}
          />
          {/*
            两个勾选项挤在右侧：自动滚动（看日志时最常用）在前，
            后台保持抓取紧随其后。后者是 v1.1.15 新增的持久化偏好，
            勾上之后切到别的模块，抓取不会中断，回来还能接着看。
          */}
          <div className="log-toolbar-toggles">
            <label className="auto-scroll" title="新日志到达时自动滚到底部">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
              />
              自动滚动
            </label>
            <label
              className="auto-scroll"
              title="勾选后切到别的模块仍继续抓取；取消勾选则离开本页即停止"
              data-logcat-keep="1"
            >
              <input
                type="checkbox"
                checked={keepBackground}
                onChange={(e) => toggleKeep(e.target.checked)}
              />
              后台保持抓取
            </label>
          </div>
        </div>

        {showFilter && (
          <div className="logcat-filter fade-in">
            <div className="grid-3">
              <Field label="缓冲区">
                <div className="row row-wrap" style={{ gap: 8 }}>
                  {BUFFERS.map((b) => (
                    <button
                      key={b}
                      className={`chip ${buffers.includes(b) ? 'on' : ''}`}
                      onClick={() => toggleBuffer(b)}
                      disabled={running}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              </Field>

              <Field label="进程过滤" hint="子串匹配">
                <div className="row">
                  <Select
                    value={procFilter}
                    onChange={(e) => setProcFilter(e.target.value)}
                    options={[
                      { value: '', label: procs.length ? '不限进程' : '点右侧读取进程' },
                      ...procs.map((p) => ({ value: p.name, label: `${p.name} (${p.pid})` })),
                    ]}
                  />
                  <Button
                    variant="default"
                    onClick={loadProcs}
                    loading={loadingProcs}
                    disabled={!current}
                    style={{ flex: 'none' }}
                  >
                    读取
                  </Button>
                </div>
              </Field>

              <Field label="快捷过滤">
                <div className="row row-wrap" style={{ gap: 6 }}>
                  <button className="chip" onClick={() => setMinLevel('E')}>
                    只看错误
                  </button>
                  <button
                    className="chip"
                    onClick={() => {
                      setKeyword('crash,FATAL,ANR,Exception');
                      setMinLevel('V');
                    }}
                  >
                    闪退/ANR
                  </button>
                  <button
                    className="chip"
                    onClick={() => {
                      setTagFilter('ActivityManager');
                      setMinLevel('I');
                    }}
                  >
                    Activity 启动
                  </button>
                  <button
                    className="chip"
                    onClick={() => {
                      setTagFilter('');
                      setKeyword('');
                      setProcFilter('');
                      setHighlight('');
                      setMinLevel('V');
                    }}
                  >
                    重置
                  </button>
                </div>
              </Field>
            </div>

            {/* 第二行：高亮（只上色不过滤）+ 过滤方案（v1.1.29） */}
            <div className="grid-3" style={{ marginTop: 12 }}>
              <Field label="高亮关键字" hint="只上色、不隐藏其它行，逗号分隔">
                <Input
                  placeholder="Exception, ANR, timeout"
                  value={highlight}
                  onChange={(e) => setHighlight(e.target.value)}
                />
              </Field>

              <Field label="过滤方案" hint="整套条件存本地，可随时切回">
                <div className="row">
                  <Select
                    value={presetSel}
                    onChange={(e) => applyPreset(e.target.value)}
                    options={[
                      { value: '', label: presets.length ? '选择已存方案' : '还没有保存的方案' },
                      ...presets.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                  />
                  <Button
                    variant="default"
                    onClick={deletePreset}
                    disabled={!presetSel}
                    style={{ flex: 'none' }}
                  >
                    删除
                  </Button>
                </div>
              </Field>

              <Field label="保存当前条件" hint="同名覆盖，最多 20 条">
                <div className="row">
                  <Input
                    placeholder="方案名，如：崩溃排查"
                    value={presetName}
                    maxLength={24}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && savePreset()}
                  />
                  <Button
                    variant="default"
                    onClick={savePreset}
                    disabled={!presetName.trim()}
                    style={{ flex: 'none' }}
                  >
                    保存
                  </Button>
                </div>
              </Field>
            </div>
          </div>
        )}

        <div
          className="log-view logcat-view"
          ref={viewRef}
          onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        >
          {visibleCount === 0 ? (
            <Empty
              title={running ? '等待日志输出…' : '还没有日志'}
              desc={
                running
                  ? '设备有日志产生时会实时出现在这里'
                  : '点击右上角「开始抓取」，可实时查看设备运行日志'
              }
            />
          ) : (
            /*
             * 虚拟滚动的两层：
             *   .log-spacer 撑出完整高度（滚动条长度才对）；
             *   .log-window 用 translateY 把自己挪到「这一段」应该在的位置。
             * 🔴 必须是 transform 而不是 padding-top：padding 会在每帧触发重排，
             *    滚动时肉眼可见地发涩。
             */
            <div className="log-spacer" style={{ height: visibleCount * ROW_H }}>
              <div className="log-window" style={{ transform: `translateY(${winStart * ROW_H}px)` }}>
                {winRows.map((l) => (
                  <LogcatRow key={l.seq} line={l} re={hlRe} />
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="logcat-foot">
          <Button
            variant={running ? 'default' : 'primary'}
            onClick={running ? stop : start}
            loading={busy}
            disabled={!current}
          >
            {running ? '停止抓取' : '开始抓取'}
          </Button>

          <Button variant="default" onClick={() => setPaused((v) => !v)} disabled={!running}>
            {paused ? '恢复刷新' : '暂停刷新'}
          </Button>

          <Button variant="ghost" onClick={clear} disabled={totalCount === 0}>
            清空
          </Button>

          <Button variant="primary" onClick={save} loading={saving} disabled={totalCount === 0}>
            保存为文件
          </Button>

          <div className="spacer" />
          <span className="text-dim">
            {visibleCount === totalCount
              ? `${totalCount} 行`
              : `${visibleCount} / ${totalCount} 行`}
            {paused && ' · 已暂停'}
          </span>
        </div>
      </Card>
    </>
  );
}

/*
 * memo 的理由：每批推送都会重算 winRows（新数组），但绝大多数行对象是**同一批引用**。
 * 没有 memo 时，50 行 × 6 个 span 每次都要整体 reconcile 一遍；
 * 有 memo 后只有真正新增/移出视口的行才会重渲染。
 */
const LogcatRow = memo(function LogcatRow({
  line,
  re,
}: {
  line: LogcatLine;
  /** 高亮正则（已带捕获组）；null = 不高亮。引用稳定，别每帧新建。 */
  re: RegExp | null;
}) {
  /*
   * 行高固定（ROW_H），超长内容靠 ellipsis 截断 + title 悬浮看全文。
   * 虚拟滚动要求每行等高，所以这里不能像以前那样自动换行 —— 换行了位置就算不准。
   */
  if (line.rawOnly || !line.level) {
    return (
      <div className="log-line logcat-line lv-info" title={line.raw}>
        <span className="log-msg">{markText(line.raw, re)}</span>
      </div>
    );
  }

  return (
    <div className={`log-line logcat-line lv-${levelTone(line.level)}`} title={line.raw}>
      <span className="log-time">{line.time}</span>
      <span className="logcat-pid">{line.pid}</span>
      <span className={`logcat-level lvl-${line.level}`}>{line.level}</span>
      <span className="logcat-tag" title={line.tag}>
        {markText(line.tag, re)}
      </span>
      <span className="log-msg">{markText(line.message, re)}</span>
    </div>
  );
});

/**
 * 把命中的片段包成 <mark>。
 *
 * 用带捕获组的正则 split：奇数下标就是命中的内容（String.split 保留捕获组）。
 * 比 `replace` + dangerouslySetInnerHTML 安全 —— 日志内容里什么字符都可能有。
 */
function markText(text: string | undefined, re: RegExp | null): ReactNode {
  if (!re || !text) return text;
  const parts = text.split(re);
  if (parts.length === 1) return text;
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="log-hl">
        {p}
      </mark>
    ) : (
      p
    ),
  );
}

function levelTone(l: LogcatLevel): string {
  switch (l) {
    case 'W':
      return 'warn';
    case 'E':
    case 'F':
      return 'error';
    case 'I':
      return 'success';
    case 'D':
      return 'command';
    default:
      return 'info';
  }
}
