import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Card,
  Button,
  Field,
  Input,
  Select,
  Switch,
  Notice,
  Badge,
  Segmented,
  Empty,
  Spinner,
} from '@/components/ui';
import { useApp, useCurrentDevice, type InstallSigningOverride } from '@/store/app';
import { usePanelOpen, useUiConf } from '@/lib/ui-conf';
import { featureOnOf } from '@shared/ui-conf';
import { call } from '@/lib/ipc';
import { collectApks, installApkFiles, kindOf } from '@/lib/install';
import { formatBytes, fileName } from '@/lib/format';
import { deviceLabel } from '@/components/layout';
import type {
  ScreenResolution,
  AppInfo,
  InstallMode,
  InstallKind,
  AabEnv,
  AabSigningInfo,
  SigningMode,
  LogcatLevel,
  LogcatExportOptions,
  LogcatExportResult,
  LogcatExportDirInfo,
  DeviceDirListing,
  DeviceFileEntry,
  PerfSample,
} from '@shared/types';
import { selectorFor, type UiDump, type UiNode } from '@shared/ui-dump';

type Tab =
  | 'screenshot'
  | 'record'
  | 'resolution'
  | 'monkey'
  | 'apk'
  | 'file'
  | 'logcat'
  | 'perf'
  | 'inspector';

/**
 * 「常用工具」页各标签的名称表。
 *
 * ⚠️ 这里只有「这个标签叫什么」；**顺序与显隐由 Conf 决定** ——
 *    Conf/layout.json 的 `toolTabs.order` 管顺序，Conf/features.json 的 `tools.*` 管显隐。
 *    id 白名单见 shared/ui-conf.ts 的 TOOL_TAB_IDS（三处必须同名）。
 */
const TAB_DEFS: Record<Tab, string> = {
  screenshot: '截图',
  record: '录屏',
  resolution: '分辨率',
  monkey: 'Monkey 测试',
  apk: '安装安装包',
  file: '文件管理',
  logcat: 'Logcat 导出',
  perf: '性能监控',
  inspector: 'UI 检查器',
};

/** 三种安装方式的说明（界面提示 + 让用户明白数据会不会被清） */
const MODE_HINT: Record<InstallMode, string> = {
  overwrite: '保留应用数据，直接覆盖升级；与原包签名不一致时会失败。',
  clean: '先卸载旧版本（数据一起清掉）再全新安装，适合覆盖装不上或想从干净状态开始。',
  fresh: '不做覆盖：设备上已有该应用时直接报错，不会动到旧数据。',
};

/** AAB / APKS 的提示略有不同：它们走 bundletool，签名与已装版本不一致时只能清洁安装 */
const AAB_MODE_HINT: Record<InstallMode, string> = {
  overwrite: '保留应用数据，直接覆盖升级。拆包时用的签名必须与设备上已装版本一致，否则会失败。',
  clean: '先卸载旧版本（数据一起清掉）再安装。签名换了、覆盖装不上时用这个。',
  fresh: '不做覆盖：设备上已有该应用时直接报错，不会动到旧数据。',
};

const APKS_MODE_HINT: Record<InstallMode, string> = {
  overwrite: '保留应用数据，直接覆盖升级。产物里的签名必须与设备上已装版本一致，否则会失败。',
  clean: '先卸载旧版本（数据一起清掉）再安装。覆盖装不上时用这个。',
  fresh: '不做覆盖：设备上已有该应用时直接报错，不会动到旧数据。',
};

export default function ToolsPage() {
  const current = useCurrentDevice();
  const conf = useUiConf();

  /* 可见标签 = 配置里的顺序 ∩ 定义表 ∩ 未被 features 关掉 */
  const tabs = conf.layout.toolTabs.order.filter(
    (k): k is Tab => k in TAB_DEFS && featureOnOf(conf, 'tools', k),
  );
  const firstTab = tabs[0];
  const tabKey = tabs.join(',');

  /*
   * 当前标签必须始终落在 tabs 里。
   * 用户改 Conf 重启后（某个标签被关掉、或第一个标签换了）不该停在空白页上。
   */
  const [tab, setTab] = useState<Tab | undefined>(firstTab);
  useEffect(() => {
    if (!tab || !tabs.includes(tab)) setTab(firstTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKey, tab]);

  return (
    <>
      {!current && (
        <Notice tone="warn">
          当前没有可用设备，请先在「设备」页面连接手机并授权 USB 调试。
        </Notice>
      )}

      {tabs.length === 0 ? (
        <Notice tone="warn">
          「常用工具」的所有入口都被关闭了。打开程序目录下的
          <span className="mono"> Conf\features.json</span>，把 <span className="mono">tools</span>
          里对应项改回 <span className="mono">true</span> 后重启即可。
        </Notice>
      ) : (
        <>
          <Card padding={false}>
            <div className="tabs">
              {tabs.map((k) => (
                <button
                  key={k}
                  className={`tab ${tab === k ? 'active' : ''}`}
                  onClick={() => setTab(k)}
                >
                  {TAB_DEFS[k]}
                </button>
              ))}
            </div>
          </Card>

          {tab === 'screenshot' && <ScreenshotPanel />}
          {tab === 'record' && <RecordPanel />}
          {tab === 'resolution' && <ResolutionPanel />}
          {tab === 'monkey' && <MonkeyPanel />}
          {tab === 'apk' && <ApkPanel />}
          {tab === 'file' && <FilePanel />}
          {tab === 'logcat' && <LogcatExportPanel />}
          {tab === 'perf' && <PerfPanel />}
          {tab === 'inspector' && <InspectorPanel />}
        </>
      )}
    </>
  );
}

/* ================================================================== */
/* 截图                                                                */
/* ================================================================== */

interface ShotResult {
  localPath: string;
  size: number;
  duration: number;
}

function ScreenshotPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<ShotResult[]>([]);

  const capture = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    try {
      const r = await call<ShotResult>(() => window.adbApi.captureScreenshot(current.serial), {
        successMessage: '截图已保存',
      });
      setHistory((h) => [r, ...h].slice(0, 12));
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = usePanelOpen('tools', 'screenshot');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="屏幕截图"
      subtitle="直接从设备读取画面，自动保存为 PNG"
      extra={
        <Button variant="primary" onClick={capture} loading={busy} disabled={!current}>
          立即截图
        </Button>
      }
    >
      {history.length === 0 ? (
        <Empty title="还没有截图" desc="点击右上角「立即截图」，保存后这里会显示预览" />
      ) : (
        <div className="shot-grid">
          {history.map((s) => (
            <div key={s.localPath} className="shot-card fade-in">
              <div className="shot-thumb">
                <img src={`file://${s.localPath.replace(/\\/g, '/')}`} alt="截图预览" />
              </div>
              <div className="shot-meta">
                <span className="shot-name" title={s.localPath}>
                  {fileName(s.localPath)}
                </span>
                <span className="text-dim">
                  {formatBytes(s.size)} · {s.duration}ms
                </span>
              </div>
              <div className="shot-actions">
                <Button size="sm" variant="ghost" onClick={() => window.adbApi.reveal(s.localPath)}>
                  打开文件夹
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/* ================================================================== */
/* 录屏                                                                */
/* ================================================================== */

function RecordPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const record = useApp((s) => s.record);
  const setRecord = useApp((s) => s.setRecord);

  const [duration, setDuration] = useState(30);
  const [bitRate, setBitRate] = useState(8);
  const [sizePx, setSizePx] = useState<number | ''>('');
  const [audio, setAudio] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const tickRef = useRef<number | null>(null);

  /* 状态变化时刷新已用时 */
  useEffect(() => {
    if (record) {
      const id = window.setInterval(() => {
        setElapsed(Math.floor((Date.now() - record.startedAt) / 1000));
      }, 500);
      tickRef.current = id;
      return () => window.clearInterval(id);
    }
    setElapsed(0);
    return undefined;
  }, [record]);

  const start = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    try {
      const r = await call<any>(
        () =>
          window.adbApi.startRecord(
            current.serial,
            duration,
            bitRate,
            typeof sizePx === 'number' ? sizePx : undefined,
            audio,
          ),
        { successMessage: `开始录屏，最长 ${duration} 秒` },
      );
      setRecord({
        id: r.id,
        serial: r.serial,
        outputPath: r.outputPath,
        startedAt: r.startedAt,
        duration: r.duration,
        devicePath: '',
        status: 'recording',
      });
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!record) return;
    setBusy(true);
    try {
      await call(() => window.adbApi.stopRecord(record.id), {
        successMessage: '录制已结束，视频已保存',
      });
      setRecord(null);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = usePanelOpen('tools', 'record');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="屏幕录制"
      subtitle="在设备端录制，结束后自动拉取到电脑"
      extra={record ? <Badge tone="danger" dot>录制中</Badge> : undefined}
    >
      <div className="col">
        {record ? (
          <div className="col">
            <Notice tone="danger">
              <strong>正在录制中</strong>：已录制 {elapsed} 秒 / 最长 {record.duration} 秒。
              到达时长上限会自动停止并保存，也可点击下方按钮提前结束。
            </Notice>
            <div className="record-out">
              <span className="text-dim">输出文件</span>
              <span className="mono">{record.outputPath}</span>
            </div>
            <div className="row">
              <Button variant="danger" onClick={stop} loading={busy}>
                停止并保存
              </Button>
            </div>
          </div>
        ) : (
          <div className="col">
            <div className="grid-3">
              <Field label="录制时长" hint="秒">
                <Input
                  type="number"
                  min={5}
                  max={180}
                  value={duration}
                  onChange={(e) => setDuration(parseInt(e.target.value, 10) || 30)}
                />
              </Field>
              <Field label="码率" hint="Mbps">
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={bitRate}
                  onChange={(e) => setBitRate(parseInt(e.target.value, 10) || 8)}
                />
              </Field>
              <Field label="分辨率缩放" hint="留空=原始">
                <Input
                  type="number"
                  placeholder="原始"
                  min={240}
                  max={2160}
                  value={sizePx}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSizePx(v === '' ? '' : parseInt(v, 10) || '');
                  }}
                />
              </Field>
            </div>

            <Switch
              checked={audio}
              onChange={setAudio}
              label="录制音频（部分设备 Android 10+ 支持，可能失败）"
            />

            <div className="row">
              <Button variant="primary" onClick={start} loading={busy} disabled={!current}>
                开始录屏
              </Button>
              <span className="text-dim">
                单次最长 180 秒（系统 screenrecord 限制）。录制期间可继续使用其他功能。
              </span>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

/* ================================================================== */
/* 分辨率                                                              */
/* ================================================================== */

const RES_PRESETS = [
  { label: '1080 × 2400（FHD+）', size: '1080x2400', dpi: 420 },
  { label: '1080 × 1920（FHD）', size: '1080x1920', dpi: 420 },
  { label: '720 × 1280（HD）', size: '720x1280', dpi: 320 },
  { label: '540 × 960（省电）', size: '540x960', dpi: 240 },
  { label: '480 × 800（极简）', size: '480x800', dpi: 200 },
];

function ResolutionPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const [info, setInfo] = useState<ScreenResolution | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'preset' | 'custom'>('preset');
  const [preset, setPreset] = useState('0');
  const [customSize, setCustomSize] = useState('');
  const [customDpi, setCustomDpi] = useState('');

  const load = async () => {
    if (!current) return;
    setLoading(true);
    try {
      const r = await call<ScreenResolution>(() => window.adbApi.getResolution(current.serial), {
        silent: true,
      });
      setInfo(r);
    } catch {
      setInfo(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [current?.serial]);

  const apply = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    try {
      let size: string | undefined;
      let dpi: number | undefined;

      if (mode === 'preset') {
        const p = RES_PRESETS[parseInt(preset, 10)];
        size = p?.size;
        dpi = p?.dpi;
      } else {
        size = customSize.trim() || undefined;
        const d = parseInt(customDpi.trim(), 10);
        dpi = Number.isFinite(d) ? d : undefined;
      }

      if (!size && !dpi) throw new Error('请选择预设或填写自定义值');

      await call(() => window.adbApi.setSize(current.serial, size, dpi), {
        successMessage: '分辨率已修改',
      });
      await load();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!current) return;
    setBusy(true);
    try {
      await call(() => window.adbApi.resetSize(current.serial), {
        successMessage: '已恢复默认分辨率',
      });
      await load();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = usePanelOpen('tools', 'resolution');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="分辨率与 DPI"
      subtitle="通过 wm size / wm density 修改，可随时恢复默认"
      extra={
        <Button size="sm" variant="ghost" onClick={load} loading={loading}>
          刷新
        </Button>
      }
    >
      <div className="col">
        <div className="res-current">
          <div className="res-item">
            <span className="res-label">物理分辨率</span>
            <strong className="res-value">{info?.physical || (loading ? '读取中…' : '—')}</strong>
          </div>
          <div className="res-item">
            <span className="res-label">当前分辨率</span>
            <strong className="res-value accent">
              {info?.current || (loading ? '读取中…' : '—')}
              {info?.override && <Badge tone="accent">已修改</Badge>}
            </strong>
          </div>
          <div className="res-item">
            <span className="res-label">当前密度</span>
            <strong className="res-value">
              {info?.densityOverride ?? info?.density ?? (loading ? '读取中…' : '—')}
              {(info?.densityOverride || info?.density) && ' dpi'}
              {info?.densityOverride && <Badge tone="accent">已修改</Badge>}
            </strong>
          </div>
        </div>

        <div className="divider" />

        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'preset', label: '常用预设' },
            { value: 'custom', label: '自定义' },
          ]}
        />

        {mode === 'preset' ? (
          <Field label="选择预设" hint="同时修改分辨率与密度">
            <Select
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              options={RES_PRESETS.map((p, i) => ({ value: String(i), label: p.label }))}
            />
          </Field>
        ) : (
          <div className="grid-2">
            <Field label="分辨率" hint="格式：宽x高">
              <Input
                placeholder="1080x2340"
                value={customSize}
                onChange={(e) => setCustomSize(e.target.value)}
              />
            </Field>
            <Field label="密度" hint="dpi">
              <Input
                type="number"
                placeholder="420"
                value={customDpi}
                onChange={(e) => setCustomDpi(e.target.value)}
              />
            </Field>
          </div>
        )}

        <div className="row">
          <Button variant="primary" onClick={apply} loading={busy} disabled={!current}>
            应用修改
          </Button>
          <Button variant="ghost" onClick={reset} disabled={!current || busy}>
            恢复默认
          </Button>
        </div>

        <Notice tone="accent">
          修改分辨率常用于测试应用在不同屏幕下的适配，或降低分辨率提升投屏流畅度。
          部分应用会在启动时读取分辨率，修改后建议重启应用。
        </Notice>
      </div>
    </Card>
  );
}

/* ================================================================== */
/* Monkey                                                              */
/* ================================================================== */

function MonkeyPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [pkg, setPkg] = useState('');
  const [events, setEvents] = useState(1000);
  const [throttle, setThrottle] = useState(100);
  const [seed, setSeed] = useState('');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string[]>([]);
  const outRef = useRef<HTMLDivElement>(null);

  /* 订阅 monkey 输出 */
  useEffect(() => {
    const off = window.adbApi.on('push:monkeyOutput', (payload: any) => {
      if (payload.type === 'line') {
        setOutput((o) => [...o.slice(-600), payload.line]);
      } else if (payload.type === 'exit') {
        setRunning(false);
        setOutput((o) => [...o, `——— 测试结束（exit ${payload.code}）———`]);
      } else if (payload.type === 'start') {
        setRunning(true);
      }
    });
    return off;
  }, []);

  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
  }, [output]);

  const loadApps = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setLoadingApps(true);
    try {
      const r = await call<AppInfo[]>(() => window.adbApi.listApps(current.serial, false), {
        silent: true,
      });
      setApps(r || []);
      if (!pkg && r?.length) setPkg(r[0].packageName);
      toast('success', `已读取 ${r?.length || 0} 个第三方应用`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setLoadingApps(false);
    }
  };

  useEffect(() => {
    setApps([]);
    setPkg('');
  }, [current?.serial]);

  const start = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setOutput([]);
    setRunning(true);
    try {
      await call(
        () =>
          window.adbApi.runMonkey(
            current.serial,
            pkg || undefined,
            events,
            throttle,
            seed.trim() ? parseInt(seed, 10) : undefined,
          ),
        { silent: true },
      );
    } catch (e) {
      setRunning(false);
      toast('error', (e as Error).message);
    }
  };

  const stop = async () => {
    try {
      await call(() => window.adbApi.stopMonkey(), { successMessage: '已停止 Monkey 测试' });
      setRunning(false);
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };

  const open = usePanelOpen('tools', 'monkey');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="Monkey 稳定性测试"
      subtitle="向应用发送伪随机事件流，用于发现崩溃与 ANR"
      extra={running ? <Badge tone="warn" dot>运行中</Badge> : undefined}
    >
      <div className="col">
        <div className="grid-2">
          <Field label="目标应用" hint="留空 = 全部应用">
            <div className="row">
              <Select
                value={pkg}
                onChange={(e) => setPkg(e.target.value)}
                options={[
                  { value: '', label: apps.length ? '全部应用（不限包名）' : '请先读取应用列表' },
                  ...apps.map((a) => ({ value: a.packageName, label: a.packageName })),
                ]}
                disabled={running}
              />
              <Button
                variant="default"
                onClick={loadApps}
                loading={loadingApps}
                disabled={!current || running}
                style={{ flex: 'none' }}
              >
                读取应用
              </Button>
            </div>
          </Field>

          <div className="grid-3">
            <Field label="事件数">
              <Input
                type="number"
                min={10}
                max={1000000}
                step={100}
                value={events}
                disabled={running}
                onChange={(e) => setEvents(parseInt(e.target.value, 10) || 1000)}
              />
            </Field>
            <Field label="节流" hint="ms">
              <Input
                type="number"
                min={0}
                max={2000}
                step={10}
                value={throttle}
                disabled={running}
                onChange={(e) => setThrottle(parseInt(e.target.value, 10) || 0)}
              />
            </Field>
            <Field label="Seed" hint="留空随机">
              <Input
                placeholder="随机"
                value={seed}
                disabled={running}
                onChange={(e) => setSeed(e.target.value)}
              />
            </Field>
          </div>
        </div>

        <div className="row">
          <Button variant="primary" onClick={start} disabled={!current || running}>
            开始测试
          </Button>
          <Button variant="danger" onClick={stop} disabled={!running}>
            停止
          </Button>
          {running && <Spinner />}
        </div>

        <Notice tone="accent">
          节流值越小事件发送越快、压力越大；设为 0 可进行极限压力测试。
          已自动启用 --ignore-crashes 与 --ignore-timeouts，单个应用崩溃不会中断测试。
        </Notice>

        {output.length > 0 && (
          <div className="output-block" ref={outRef} style={{ maxHeight: 300 }}>
            {output.join('\n')}
          </div>
        )}
      </div>
    </Card>
  );
}

/* ================================================================== */
/* 安装安装包（APK / AAB）                                              */
/* ================================================================== */

function ApkPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const install = useApp((s) => s.install);
  const pendingInstall = useApp((s) => s.pendingInstall);
  const installing = install?.phase === 'installing';
  /** 「占用中」= 正在装 或 正等用户选定目标设备；两者都不允许再开新任务 */
  const busy = installing || pendingInstall !== null;

  const [apkPath, setApkPath] = useState('');
  const [apkSize, setApkSize] = useState<number | undefined>(undefined);
  /** 安装方式放 store：整窗拖放与页面按钮/拖放区共用同一个值 */
  const mode = useApp((s) => s.installMode);
  const setMode = useApp((s) => s.setInstallMode);
  /** 拆包签名也放 store（SigningPanel 里改），拆包/安装共用同一份 */
  const installSigning = useApp((s) => s.installSigning);
  const [grantAll, setGrantAll] = useState(false);
  const [over, setOver] = useState(false);
  /** 上一次安装结果，弹窗自动关闭后仍留在页面上供回看 */
  const [lastResult, setLastResult] = useState('');

  /** 当前选中的包类型（按扩展名），决定文案、安装方式和是否需要 AAB 环境 */
  const kind: InstallKind = kindOf(apkPath) ?? 'apk';
  const isAab = kind === 'aab';
  const isApks = kind === 'apks';
  /** AAB 与 APKS 都要 bundletool（拆包 / install-apks），环境要求一样 */
  const needsBundleTool = isAab || isApks;

  /** 「另存 .apks」进行中 —— 与安装互斥，避免同时跑两个 bundletool */
  const [converting, setConverting] = useState(false);
  const [convertMsg, setConvertMsg] = useState('');
  /** 「导出通用 APK」进行中 —— 同样要独占 bundletool */
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

  /**
   * AAB 环境（Java 11+ 与 bundletool）。
   * 选中的是 APK 时不必探测 —— 探测要跑 java -version，是个真实进程开销。
   */
  const [aabEnv, setAabEnv] = useState<AabEnv | null>(null);
  const aabReady = aabEnv?.ready ?? false;
  const aabReason = aabEnv?.reason;

  const refreshAabEnv = async (force = false) => {
    try {
      const r = await call<AabEnv>(() => window.adbApi.aabEnv(force), { silent: true });
      setAabEnv(r ?? null);
    } catch {
      setAabEnv(null);
    }
  };

  useEffect(() => {
    if (needsBundleTool) void refreshAabEnv();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsBundleTool]);

  useEffect(() => {
    if (!install || install.phase === 'installing') return;
    setLastResult(
      install.phase === 'success'
        ? `安装成功：${install.fileName}\n` +
            (install.device ? `目标设备：${install.device}\n` : '') +
            (install.message ?? '')
        : `安装失败：${install.message ?? ''}`,
    );
  }, [install]);

  const pick = async () => {
    if (busy) return;
    const files = await call<string[]>(
      () =>
        window.adbApi.pickFiles(false, [
          { name: 'Android 安装包', extensions: ['apk', 'aab', 'apks'] },
          { name: 'APK 安装包', extensions: ['apk'] },
          { name: 'AAB 应用束', extensions: ['aab'] },
          { name: 'APKS 拆包产物', extensions: ['apks'] },
        ]),
      { silent: true },
    );
    if (files?.[0]) {
      setApkPath(files[0]);
      setApkSize(undefined);
      setConvertMsg('');
      setExportMsg('');
    }
  };

  const installSelected = () => {
    if (busy) {
      return toast(
        'warn',
        installing ? '正在安装中，请稍候' : '请先选择安装到哪台设备',
      );
    }
    if (!apkPath) return toast('warn', '请先选择安装包文件');
    if (needsBundleTool && !aabReady) {
      return toast('warn', isApks ? 'APKS 安装环境未就绪' : 'AAB 安装环境未就绪', aabReason);
    }
    void installApkFiles(
      [{ path: apkPath, name: fileName(apkPath), size: apkSize, kind }],
      { mode, grantAll },
    );
  };

  /**
   * 仅拆包：按当前设备的配置把 AAB 拆成 .apks 并另存。
   *
   * 这是「拆包与安装分开」的那一半：产物落成磁盘上的一个文件后，
   * 之后想装几次、装到哪台（同型号）设备，都不用再跑一遍拆包。
   * 拆包不改设备状态，所以这里不占用安装流程（但两者不能同时跑）。
   */
  const convertAndSave = async () => {
    if (!apkPath || busy || converting) return;
    if (!current) return toast('warn', '请先选择设备', '拆包要按目标设备的配置挑 split');
    if (!aabReady) return toast('warn', 'AAB 拆包环境未就绪', aabReason);

    setConverting(true);
    setConvertMsg('正在按设备配置拆包…');
    try {
      const r = await call<{ apksPath: string; fromCache: boolean } | null>(
        () =>
          window.adbApi.saveApks(
            current.serial,
            apkPath,
            undefined,
            installSigning as unknown as Record<string, unknown>,
          ),
        { silent: true },
      );
      // null = 用户在保存框里点了取消，不是错误
      if (!r) {
        setConvertMsg('');
      } else {
        setConvertMsg(
          `${r.fromCache ? '复用了已有拆包产物' : '拆包完成'}，已导出到：\n${r.apksPath}`,
        );
        toast('success', '拆包产物已导出', r.apksPath);
      }
    } catch (e) {
      const msg = (e as Error).message || '拆包失败';
      setConvertMsg(`拆包失败：${msg}`);
      toast('error', '拆包失败', msg);
    } finally {
      setConverting(false);
    }
  };

  /**
   * 导出通用 APK：AAB → 一个不挑设备的 .apk（可直接发给别人）。
   *
   * 与「仅拆包并另存为 .apks」的关键差别：这一步**不需要选设备**，也不碰 adb。
   * universal 把全部 ABI 与屏幕资源打进同一个包，谁都能装，代价是体积更大。
   */
  const exportUniversal = async () => {
    if (!apkPath || busy || exporting || converting) return;
    if (!aabReady) return toast('warn', 'AAB 环境未就绪', aabReason);

    setExporting(true);
    setExportMsg('正在生成通用 APK…');
    try {
      const r = await call<{ apkPath: string; fromCache: boolean; apkBytes: number } | null>(
        () =>
          window.adbApi.exportUniversalApk(
            apkPath,
            undefined,
            installSigning as unknown as Record<string, unknown>,
          ),
        { silent: true },
      );
      // null = 用户在保存框里点了取消，不是错误
      if (!r) {
        setExportMsg('');
      } else {
        setExportMsg(
          `${r.fromCache ? '复用了已有通用产物' : '生成完成'}（${formatBytes(r.apkBytes)}），` +
            `已导出到：\n${r.apkPath}`,
        );
        toast('success', '通用 APK 已导出', r.apkPath);
      }
    } catch (e) {
      const msg = (e as Error).message || '导出失败';
      setExportMsg(`导出失败：${msg}`);
      toast('error', '导出通用 APK 失败', msg);
    } finally {
      setExporting(false);
    }
  };

  /**
   * 拖入的安装包直接开装（与「拖动安装」语义一致），
   * 页面上的「安装方式 / 自动授权」开关只当默认值用 —— 真正开装前还会让用户
   * 确认一次安装方式（单设备也一样），所以这里必须传 fromDrop。
   */
  const handleDroppedFiles = async (files: File[]) => {
    if (busy) {
      toast(
        'warn',
        installing ? '正在安装中，请稍候' : '请先选择安装到哪台设备',
        '同一时间只允许一个安装任务',
      );
      return;
    }
    if (files.length === 0) return;

    const { apks, skipped } = collectApks(files);
    if (apks.length === 0) {
      toast(
        'warn',
        '请拖入 .apk、.aab 或 .apks 文件',
        skipped > 0 ? `已忽略 ${skipped} 个非安装包文件` : undefined,
      );
      return;
    }
    if (skipped > 0) toast('info', `已忽略 ${skipped} 个非安装包文件`);

    setApkPath(apks[0].path);
    setApkSize(apks[0].size);
    setLastResult('');
    await installApkFiles(apks, { mode, grantAll, fromDrop: true });
  };

  const open = usePanelOpen('tools', 'apk');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="安装安装包"
      subtitle="支持 APK、AAB 与 APKS；选择或直接拖入，安装过程会显示进度"
    >
      <div className="col">
        {needsBundleTool && <AabEnvNotice />}

        <Field label="安装包文件" hint="APK / AAB / APKS，拖进来即开始安装">
          <div
            data-dropzone="apk"
            className={`apk-drop ${over ? 'over' : ''} ${busy ? 'is-busy' : ''}`}
            onClick={pick}
            onDragOver={(e) => {
              // 占用中不 preventDefault → 光标显示禁止，drop 事件也不会触发
              if (busy) return;
              e.preventDefault();
              e.stopPropagation();
              if (!over) setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOver(false);
              void handleDroppedFiles(Array.from(e.dataTransfer?.files ?? []));
            }}
          >
            <p className="apk-drop-title">
              {installing
                ? isAab
                  ? '正在安装 AAB…'
                  : isApks
                    ? '正在安装 APKS…'
                    : '正在安装…'
                : pendingInstall
                  ? pendingInstall.single
                    ? '请先在上面确认安装方式'
                    : '请先选择安装到哪台设备'
                  : '把 APK / AAB / APKS 拖到这里，或点击选择文件'}
            </p>
            <p className="apk-drop-hint">
              {busy
                ? '完成当前任务后才能开始下一个'
                : '松手后先确认安装方式，再开始安装'}
            </p>

            {apkPath && (
              <div className="apk-drop-file">
                <span className={`install-kind-chip ${isAab ? 'aab' : isApks ? 'apks' : 'apk'}`}>
                  {isAab ? 'AAB' : isApks ? 'APKS' : 'APK'}
                </span>
                <span className="apk-drop-file-name" title={apkPath}>
                  {fileName(apkPath)}
                </span>
                {apkSize ? (
                  <span className="apk-drop-file-size">{formatBytes(apkSize)}</span>
                ) : null}
              </div>
            )}
          </div>
        </Field>

        <div className="row">
          <Button variant="default" size="sm" onClick={pick} disabled={busy}>
            浏览…
          </Button>
          {/*
            仅拆包：AAB → .apks，产物另存到磁盘。
            这是「拆包与安装分开」的入口 —— 同一份包要反复装时才值得先导出。
          */}
          {isAab && (
            <Button
              variant="default"
              size="sm"
              data-convert-apks="1"
              onClick={() => void convertAndSave()}
              loading={converting}
              disabled={busy || converting || exporting || !current || !aabReady}
            >
              仅拆包并另存为 .apks
            </Button>
          )}
          {/*
            通用 APK：唯一一个不需要设备的 AAB 出口 —— universal 不按设备
            挑 split，产物任何机器都能装，适合分发给别人。
          */}
          {isAab && (
            <Button
              variant="default"
              size="sm"
              data-export-universal="1"
              onClick={() => void exportUniversal()}
              loading={exporting}
              disabled={busy || exporting || converting || !aabReady}
            >
              导出通用 APK（.apk）
            </Button>
          )}
          {apkPath && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || converting || exporting}
              onClick={() => {
                setApkPath('');
                setApkSize(undefined);
                setConvertMsg('');
                setExportMsg('');
              }}
            >
              清除
            </Button>
          )}
        </div>

        {convertMsg && (
          <pre className="output-block" data-convert-result="1" style={{ maxHeight: 120 }}>
            {convertMsg}
          </pre>
        )}

        {exportMsg && (
          <pre className="output-block" data-export-result="1" style={{ maxHeight: 120 }}>
            {exportMsg}
          </pre>
        )}

        <Field label="安装方式" hint={isAab ? AAB_MODE_HINT[mode] : isApks ? APKS_MODE_HINT[mode] : MODE_HINT[mode]}>
          {/* data-install-mode 供验收脚本定位（页面里可能还有别的 Segmented） */}
          <div data-install-mode={mode}>
            <Segmented<InstallMode>
              value={mode}
              onChange={setMode}
              options={[
                { value: 'overwrite', label: '覆盖安装' },
                { value: 'clean', label: '清洁安装' },
                { value: 'fresh', label: '全新安装' },
              ]}
            />
          </div>
        </Field>

        <div className="row row-wrap" style={{ gap: 20 }}>
          <Switch
            checked={grantAll}
            onChange={setGrantAll}
            label="自动授予全部权限（-g，Android 6+）"
            disabled={busy}
          />
        </div>

        {mode === 'clean' && (
          <Notice tone="warn">
            清洁安装会先卸载设备上的旧版本，<b>应用数据（登录状态、本地缓存）会一并清除</b>，
            且需要从安装包里读出包名。
          </Notice>
        )}

        {isAab && <SigningPanel busy={busy || converting || exporting} />}

        {isAab && mode === 'overwrite' && (
          <Notice tone="accent">
            AAB 里的模块是未签名的，<b>必须由本程序重新签名后才能安装</b>。
            签名会决定应用的 key hash —— 换签名后 Facebook / 微信 / Google 登录、
            推送、地图 key 都会失配，<b>想保持三方能力请改用该应用自己的正式签名</b>。
          </Notice>
        )}

        {isApks && (
          <Notice tone="accent">
            这是<b>已经拆好的产物</b>（bundletool build-apks 的输出），安装时不会再拆包，
            所以装得比 AAB 快。但它<b>是按特定设备（ABI / 屏幕 / SDK）挑好 split 的</b> ——
            本工具拆出来的会直接匹配，从别处拿来的若无对应来源记录，装后无法按包名复核。
          </Notice>
        )}

        <div className="row">
          <Button
            variant="primary"
            onClick={installSelected}
            loading={installing}
            disabled={
              !current || !apkPath || busy || converting || exporting || (needsBundleTool && !aabReady)
            }
          >
            开始安装
          </Button>
          {installing && <span className="text-dim">正在安装中，请勿重复操作…</span>}
          {converting && <span className="text-dim">正在拆包，请勿重复操作…</span>}
          {exporting && <span className="text-dim">正在生成通用 APK，请勿重复操作…</span>}
          {pendingInstall && (
            <span className="text-dim">
              {pendingInstall.single
                ? '请先在上方弹窗里确认安装方式…'
                : '请先在上方弹窗里选择装到哪台设备…'}
            </span>
          )}
        </div>

        {/*
          目标设备必须写出来。多台设备在线时，装错机器光看「安装成功」是发现不了的，
          所以这一行是常驻信息；真正开装前还会再问一次（见下方提示）。
        */}
        <div className="apk-target">
          {current ? (
            <>
              将安装到：<b>{deviceLabel(current)}</b>
              <span className="apk-target-serial"> · {current.serial}</span>
            </>
          ) : (
            <span className="text-dim">未选择设备</span>
          )}
        </div>

        {lastResult && (
          <div className="output-block" style={{ maxHeight: 180 }}>
            {lastResult}
          </div>
        )}

        <Notice tone="accent">
          AAB 需先按目标设备拆包：同一份包要反复装时，可先点
          <b>「仅拆包并另存为 .apks」</b>导出产物，之后直接拖 .apks 进来装。
          <br />
          <b>「导出通用 APK」</b>不挑设备、不需连手机，任何机型都能装，代价是体积更大。
          <br />
          安装完成后会按包名在设备上复核；多台设备在线时，开装前会先确认装到哪台。
          安装包拖到本程序窗口任意位置也能安装；拖到投屏窗口则由 scrcpy 直接安装（仅支持 APK）。
        </Notice>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* AAB 环境提示                                                        */
/* ------------------------------------------------------------------ */

/**
 * AAB 安装依赖两样外部工具：Java 11+ 与 bundletool。
 *
 * 这两样现在都随包（bin/jre、bin/bundletool），正常安装完就该看到「已就绪」。
 * 所以这段提示只在**随包资源缺失或损坏**时出现，措辞要指向「随包的那份出了问题」，
 * 而不是含糊地让用户自己去装 Java —— 后者会让人以为我们没带。
 */
function AabEnvNotice() {
  const toast = useApp((s) => s.toast);
  const [env, setEnv] = useState<AabEnv | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; received: number } | null>(null);

  const load = async (force = false) => {
    try {
      const r = await call<AabEnv>(() => window.adbApi.aabEnv(force), { silent: true });
      setEnv(r ?? null);
    } catch {
      /* 探测失败不打扰用户 */
    }
  };

  useEffect(() => {
    void load();
  }, []);

  /* 下载进度由主进程推过来 */
  useEffect(() => {
    const off = window.adbApi.on('push:aabDownload', (p: any) => {
      if (p && typeof p.percent === 'number') setProgress(p);
    });
    return off;
  }, []);

  const download = async () => {
    setBusy(true);
    setProgress({ percent: 0, received: 0 });
    try {
      await call(() => window.adbApi.downloadBundletool(), { silent: true });
      toast('success', 'bundletool 已下载完成');
      await load(true);
    } catch (e) {
      toast('error', '下载失败', (e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  if (!env) return <Notice tone="accent">正在检测 AAB 安装环境…</Notice>;

  if (env.ready) {
    return (
      <div data-aab-env="ready">
        <Notice tone="success">
          <b>AAB 安装环境已就绪</b>：{env.javaDesc}，bundletool {env.bundletoolVersion}。
          AAB 会先按目标设备的配置拆包，再以 install-multiple 安装（同一台设备第二次起复用缓存）；
          想只拆包不安装，可用下方的「仅拆包并另存为 .apks」；
          想导出一个能发给别人的通用 APK，用「导出通用 APK（.apk）」（这一步不需要连设备）。
        </Notice>
      </div>
    );
  }

  return (
    <div data-aab-env="incomplete">
      <Notice tone="warn">
        <b>AAB 安装环境不完整</b>
        <div style={{ marginTop: 6 }}>{env.reason}</div>
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {!env.bundletoolReady && (
            <Button variant="primary" size="sm" onClick={download} loading={busy}>
              下载 bundletool（约 31 MB）
            </Button>
          )}
          {env.bundletoolReady && (
            <span className="text-dim">
              bundletool 已就位：<span className="mono">{env.bundletoolPath}</span>
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => window.adbApi.openBundletoolDir()}
            title="在资源管理器中打开，可手动放入 bundletool 或 JRE"
          >
            打开工具目录
          </Button>
          <Button variant="ghost" size="sm" onClick={() => load(true)}>
            重新检测
          </Button>
        </div>
        {progress && (
          <div className="aab-dl">
            <div className="aab-dl-bar">
              <i style={{ width: `${progress.percent}%` }} />
            </div>
            <span className="text-dim">
              {progress.percent}%（{(progress.received / 1024 / 1024).toFixed(1)} MB）
            </span>
          </div>
        )}
        {!env.javaOk && (
          <div className="text-dim" style={{ marginTop: 8 }}>
            {env.javaBundled ? (
              <>
                随包 Java 运行时（<span className="mono">bin\jre</span>）存在但无法启动，
                建议重新安装本程序。
              </>
            ) : (
              <>随包 Java 运行时缺失，建议重新安装本程序。</>
            )}{' '}
            也可自行安装 Java 11 及以上后点「重新检测」，
            或把便携版 JRE 解压到 <span className="mono">bin\jre</span>（免安装 Java）。
          </div>
        )}
      </Notice>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* AAB 签名                                                            */
/* ------------------------------------------------------------------ */

/**
 * AAB 拆包签名选择 + key hash 展示。
 *
 * 为什么要做成界面可改：签名决定应用的 key hash，而 Facebook / 微信 /
 * Google 登录、推送全都按「包名 + 签名」校验。默认的调试密钥库只适合
 * 「反正是本地随便测一下」的场景；一旦要验证三方登录，就必须换成
 * 这个应用自己的正式签名。之前这一点是写死的，装了 AAB 的人会撞上
 * 「Invalid key hash」而完全不知道是安装器改了签名。
 */
function SigningPanel({ busy }: { busy: boolean }) {
  const toast = useApp((s) => s.toast);
  const signing = useApp((s) => s.installSigning);
  const setSigning = useApp((s) => s.setInstallSigning);

  const [info, setInfo] = useState<AabSigningInfo | null>(null);
  const [probing, setProbing] = useState(false);
  const [showHash, setShowHash] = useState(false);
  /** 自定义签名时的表单（与 store 里的值同步回写） */
  const [ksPath, setKsPath] = useState('');
  const [storePass, setStorePass] = useState('');
  const [keyPass, setKeyPass] = useState('');
  const [alias, setAlias] = useState('');

  /* 第一次进入时把主进程持久化的配置读回来 */
  useEffect(() => {
    void (async () => {
      try {
        const r = await call<AabSigningInfo>(() => window.adbApi.aabSigning(), { silent: true });
        if (!r) return;
        setInfo(r);
        setSigning({
          mode: r.config.mode,
          keystorePath: r.config.keystorePath,
          storePass: r.config.storePass,
          keyPass: r.config.keyPass,
          keyAlias: r.config.keyAlias,
        });
        setKsPath(r.config.keystorePath ?? '');
        setStorePass(r.config.storePass ?? '');
        setKeyPass(r.config.keyPass ?? '');
        setAlias(r.config.keyAlias ?? '');
      } catch {
        /* 探测失败不打扰 */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 把表单写回主进程并刷新展示 */
  const apply = async (patch: Partial<InstallSigningOverride>, tip?: string) => {
    setProbing(true);
    try {
      const r = await call<AabSigningInfo>(
        () =>
          window.adbApi.setAabSigning({
            mode: patch.mode ?? signing.mode,
            keystorePath: patch.keystorePath ?? ksPath,
            storePass: patch.storePass ?? storePass,
            keyPass: patch.keyPass ?? keyPass,
            keyAlias: patch.keyAlias ?? alias,
          } as Record<string, unknown>),
        { silent: true },
      );
      setInfo(r ?? null);
      if (r) {
        setSigning({
          mode: r.config.mode,
          keystorePath: r.config.keystorePath,
          storePass: r.config.storePass,
          keyPass: r.config.keyPass,
          keyAlias: r.config.keyAlias,
        });
      }
      if (r?.ok) toast('success', tip ?? '签名已生效', r.desc);
      else if (r?.reason) toast('warn', '签名配置未生效', r.reason);
    } catch (e) {
      toast('error', '设置签名失败', (e as Error).message);
    } finally {
      setProbing(false);
    }
  };

  const pickKeystore = async () => {
    try {
      const p = await call<string | null>(() => window.adbApi.pickKeystore(), { silent: true });
      if (!p) return;
      setKsPath(p);
      toast('info', '已选择密钥库', p);
    } catch (e) {
      toast('error', '选择密钥库失败', (e as Error).message);
    }
  };

  const hash = info?.keyHash;

  return (
    <Field
      label="拆包签名"
      hint="AAB 的模块是未签名的，必须重新签。签名决定应用 key hash —— 三方登录/推送靠它校验。"
    >
      <div data-aab-signing={signing.mode} className="aab-signing">
        <Segmented<SigningMode>
          value={signing.mode}
          onChange={(m) => {
            if (m === signing.mode) return;
            if (m === 'custom') {
              // 切到自定义：先把表单值带过去，用户填完密码再点「应用」
              setSigning({ ...signing, mode: 'custom', keystorePath: ksPath });
            } else {
              void apply({ mode: m });
            }
          }}
          options={[
            { value: 'bundled-debug', label: '随包调试密钥' },
            { value: 'custom', label: '我的密钥库' },
            { value: 'none', label: '不签名' },
          ]}
        />

        {signing.mode === 'bundled-debug' && (
          <div className="text-dim" style={{ marginTop: 8 }}>
            用程序自带的 <span className="mono">debug.keystore</span> 签名，开箱即用。
            <b>但签名是调试 key，应用原来的 key hash 会被替换</b> ——
            想验证三方登录请改用「我的密钥库」。
          </div>
        )}

        {signing.mode === 'custom' && (
          <div className="col" style={{ marginTop: 10, gap: 8 }}>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Field label="密钥库文件">
                  <Input
                    value={ksPath}
                    onChange={(e) => setKsPath(e.target.value)}
                    placeholder="例如 D:\\keys\\myapp.jks（.jks / .keystore / .p12）"
                  />
                </Field>
              </div>
              <Button variant="default" size="sm" onClick={pickKeystore} disabled={busy}>
                浏览…
              </Button>
            </div>

            <div className="row row-wrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 140 }}>
                <Field label="密钥库密码">
                  <Input value={storePass} onChange={(e) => setStorePass(e.target.value)} type="password" placeholder="storepass" />
                </Field>
              </div>
              <div style={{ flex: 1, minWidth: 140 }}>
                <Field label="私钥密码" hint="留空则与密钥库密码相同">
                  <Input value={keyPass} onChange={(e) => setKeyPass(e.target.value)} type="password" placeholder="keypass（可留空）" />
                </Field>
              </div>
              <div style={{ flex: 1, minWidth: 140 }}>
                <Field label="别名" hint="留空则自动取库里唯一那个">
                  <Input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="例如 release" />
                </Field>
              </div>
            </div>

            <div className="row" style={{ gap: 8 }}>
              <Button
                variant="primary"
                size="sm"
                loading={probing}
                disabled={busy || !ksPath || !storePass}
                onClick={() => void apply({ mode: 'custom' })}
              >
                应用并测试
              </Button>
              {info?.aliases?.length ? (
                <span className="text-dim">
                  库内别名：<span className="mono">{info.aliases.join('、')}</span>
                </span>
              ) : null}
            </div>

            {info && info.config.mode === 'custom' && !info.ok && info.reason && (
              <Notice tone="warn">{info.reason}</Notice>
            )}
          </div>
        )}

        {signing.mode === 'none' && (
          <Notice tone="warn">
            不给 bundletool 任何签名参数。找不到默认调试密钥库时它会只打一行 WARNING，
            然后产出<b>未签名 APK</b>，设备会拒绝安装 —— 仅用于排查问题。
          </Notice>
        )}

        {/* 当前生效的签名状态 */}
        {info && (
          <div style={{ marginTop: 8 }}>
            {info.ok ? (
              <span className="text-dim">当前签名：{info.desc}</span>
            ) : (
              <span className="text-dim">签名不可用：{info.reason}</span>
            )}
          </div>
        )}

        {/*
          key hash 是用户去三方后台登记时要复制的东西。
          默认折叠 —— 平时用不上，需要时展开一次就够。
        */}
        {hash && (
          <div style={{ marginTop: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <Button variant="ghost" size="sm" onClick={() => setShowHash((v) => !v)}>
                {showHash ? '收起 key hash' : '查看 key hash'}
              </Button>
              {showHash && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const txt = [
                      `Facebook：${hash.facebook}`,
                      `微信/QQ：${hash.wechat}`,
                      `SHA1：${hash.sha1}`,
                      `SHA256：${hash.sha256}`,
                    ].join('\n');
                    void navigator.clipboard?.writeText(txt);
                    toast('success', 'key hash 已复制');
                  }}
                >
                  复制全部
                </Button>
              )}
            </div>
            {showHash && (
              <div className="aab-hash">
                <div>
                  <span className="aab-hash-k">Facebook</span>
                  <span className="mono aab-hash-v">{hash.facebook || '（未读到）'}</span>
                </div>
                <div>
                  <span className="aab-hash-k">微信/QQ</span>
                  <span className="mono aab-hash-v">{hash.wechat || '（需要 JDK 才能算）'}</span>
                </div>
                <div>
                  <span className="aab-hash-k">SHA1</span>
                  <span className="mono aab-hash-v">{hash.sha1 || '（未读到）'}</span>
                </div>
                <div>
                  <span className="aab-hash-k">SHA256</span>
                  <span className="mono aab-hash-v">{hash.sha256 || '（未读到）'}</span>
                </div>
                <div className="text-dim" style={{ marginTop: 6 }}>
                  拿 Facebook 那行去 <span className="mono">开发者后台 → 设置 → 基本 → 密钥散列</span> 登记，
                  即可解决「Invalid key hash」。改签名后这行会变，别忘了重新登记。
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Field>
  );
}

/* ================================================================== */
/* 文件传输                                                            */
/* ================================================================== */

function FilePanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const open = usePanelOpen('tools', 'file');

  const HOME = '/storage/emulated/0';
  const [path, setPath] = useState(`${HOME}/Download`);
  const [pathInput, setPathInput] = useState(`${HOME}/Download`);
  const [listing, setListing] = useState<DeviceDirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  /* 新建 / 重命名：共用一个输入框，靠 editing 区分 */
  const [editing, setEditing] = useState<'none' | 'mkdir' | 'rename'>('none');
  const [editName, setEditName] = useState('');
  /* 删除的二次确认（不弹模态框，按钮就地变成「确认删除 N 项」） */
  const [confirmDel, setConfirmDel] = useState(false);

  const load = useCallback(
    async (target: string) => {
      if (!current) return;
      setLoading(true);
      setConfirmDel(false);
      try {
        const r = await call<DeviceDirListing>(() => window.adbApi.devfsList(current.serial, target), {
          silent: true,
        });
        setListing(r);
        setPath(r.path);
        setPathInput(r.path);
        setSel([]);
      } catch (e) {
        toast('error', '打不开目录', (e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [current, toast],
  );

  /* 首次进入 / 换设备自动列一次；换设备时回到默认目录 */
  useEffect(() => {
    if (!current) {
      setListing(null);
      return;
    }
    void load(path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.serial]);

  const selPaths = () => sel.map((n) => joinPath(path, n));

  const toggle = (name: string) =>
    setSel((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));

  const enter = (e: DeviceFileEntry) => {
    if (!e.isDir) return;
    void load(joinPath(path, e.name));
  };

  const doUpload = async () => {
    if (!current) return;
    const files = await call<string[]>(() => window.adbApi.pickFiles(true), { silent: true });
    if (!files?.length) return;
    setBusy(true);
    try {
      const r = await call<{ message: string }>(
        () => window.adbApi.pushFiles(current.serial, files, path),
        { silent: true },
      );
      toast('success', r.message);
      await load(path);
    } catch (e) {
      toast('error', '上传失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doDownload = async () => {
    if (!current || !sel.length) return;
    const dir = await call<string | null>(() => window.adbApi.pickDir(), { silent: true });
    if (!dir) return;
    setBusy(true);
    try {
      const r = await call<{ message: string }>(
        () => window.adbApi.pullFiles(current.serial, selPaths(), dir),
        { silent: true },
      );
      toast('success', r.message);
    } catch (e) {
      toast('error', '下载失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doMkdir = async () => {
    if (!current) return;
    const name = editName.trim();
    if (!name) return toast('warn', '请输入文件夹名');
    setBusy(true);
    try {
      await call(() => window.adbApi.devfsMkdir(current.serial, joinPath(path, name)), {
        silent: true,
      });
      setEditing('none');
      setEditName('');
      await load(path);
    } catch (e) {
      toast('error', '新建失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doRename = async () => {
    if (!current || sel.length !== 1) return;
    const name = editName.trim();
    if (!name) return toast('warn', '请输入新名字');
    setBusy(true);
    try {
      await call(
        () => window.adbApi.devfsRename(current.serial, joinPath(path, sel[0]), joinPath(path, name)),
        { silent: true },
      );
      setEditing('none');
      setEditName('');
      await load(path);
    } catch (e) {
      toast('error', '重命名失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    if (!current || !sel.length) return;
    setBusy(true);
    try {
      const r = await call<{ deleted: number; failures: string[] }>(
        () => window.adbApi.devfsDelete(current.serial, selPaths()),
        { silent: true },
      );
      if (r.failures.length) toast('warn', `删除 ${r.deleted} 项，${r.failures.length} 项失败`, r.failures[0]);
      else toast('success', `已删除 ${r.deleted} 项`);
      setConfirmDel(false);
      await load(path);
    } catch (e) {
      toast('error', '删除失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const up = () => listing?.parent && void load(listing.parent);
  const selEntry = listing?.entries.find((e) => e.name === sel[0]);

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="文件管理"
      subtitle="浏览设备文件，与电脑双向传输"
    >
      <div className="col">
        {/* 路径栏：可编辑 + 上级 + 快捷入口 */}
        <div className="row">
          <Button variant="default" onClick={up} disabled={!listing?.parent || loading}>
            上级
          </Button>
          <Input
            className="mono"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load(pathInput)}
            style={{ flex: 1 }}
          />
          <Button variant="default" onClick={() => void load(pathInput)} loading={loading} style={{ flex: 'none' }}>
            打开
          </Button>
        </div>

        <div className="row row-wrap" style={{ gap: 6 }}>
          {[
            { label: '内部存储', p: HOME },
            { label: 'Download', p: `${HOME}/Download` },
            { label: 'DCIM', p: `${HOME}/DCIM` },
            { label: 'Pictures', p: `${HOME}/Pictures` },
            { label: 'Android/data', p: `${HOME}/Android/data` },
          ].map((q) => (
            <button key={q.p} className={`chip ${path === q.p ? 'on' : ''}`} onClick={() => void load(q.p)}>
              {q.label}
            </button>
          ))}
        </div>

        {/* 列表 */}
        <div className="devfs-list">
          {listing && listing.entries.length > 0 && (
            <div className="devfs-head">
              <span style={{ width: 15, flex: 'none' }} />
              <span style={{ flex: 1 }}>名称</span>
              <span style={{ width: 76, textAlign: 'right' }}>大小</span>
              <span style={{ width: 84, textAlign: 'right' }}>修改时间</span>
            </div>
          )}
          {loading && !listing ? (
            <div className="text-dim" style={{ padding: 16 }}>正在读取…</div>
          ) : !listing || listing.entries.length === 0 ? (
            <div className="text-dim" style={{ padding: 16 }}>
              {current ? '这个目录是空的' : '请先连接设备'}
            </div>
          ) : (
            listing.entries.map((e) => {
              const on = sel.includes(e.name);
              return (
                <div
                  key={e.name}
                  className={`devfs-row${e.isDir ? ' is-dir' : ''}${on ? ' is-sel' : ''}`}
                  onClick={() => toggle(e.name)}
                  onDoubleClick={() => enter(e)}
                  title={e.linkTarget ? `${e.name} → ${e.linkTarget}` : e.name}
                >
                  <span className="devfs-ico" aria-hidden>
                    {e.isDir ? (
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                        <path d="M1.5 4.2c0-.6.5-1.1 1.1-1.1h3.1l1.3 1.5h6.4c.6 0 1.1.5 1.1 1.1v5.9c0 .6-.5 1.1-1.1 1.1H2.6c-.6 0-1.1-.5-1.1-1.1V4.2Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
                      </svg>
                    ) : (
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                        <path d="M3.5 2.5h6l3 3v8h-9v-11Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
                        <path d="M9.5 2.5v3h3" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
                      </svg>
                    )}
                  </span>
                  <span className="devfs-name">{e.name}</span>
                  {e.isLink && <span className="devfs-tag">链接</span>}
                  <span className="devfs-size mono">{e.isDir ? '—' : formatBytes(e.size)}</span>
                  <span className="devfs-time mono">{e.mtime.slice(5)}</span>
                </div>
              );
            })
          )}
        </div>

        {/* 新建 / 重命名的就地输入 */}
        {editing !== 'none' && (
          <div className="row">
            <Input
              autoFocus
              placeholder={editing === 'mkdir' ? '新文件夹名' : '新名字'}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') editing === 'mkdir' ? void doMkdir() : void doRename();
                if (e.key === 'Escape') setEditing('none');
              }}
              style={{ flex: 1 }}
            />
            <Button
              variant="primary"
              onClick={() => (editing === 'mkdir' ? void doMkdir() : void doRename())}
              loading={busy}
              style={{ flex: 'none' }}
            >
              {editing === 'mkdir' ? '创建' : '重命名'}
            </Button>
            <Button variant="ghost" onClick={() => setEditing('none')} style={{ flex: 'none' }}>
              取消
            </Button>
          </div>
        )}

        {/* 操作栏 */}
        <div className="row row-wrap">
          <Button variant="default" onClick={doUpload} loading={busy} disabled={!current}>
            上传到当前目录
          </Button>
          <Button
            variant="default"
            onClick={doDownload}
            disabled={!current || sel.length === 0 || busy}
          >
            下载选中{sel.length > 1 ? `（${sel.length}）` : ''}
          </Button>
          <Button
            variant="default"
            onClick={() => {
              setEditing('mkdir');
              setEditName('');
            }}
            disabled={!current || editing === 'mkdir'}
          >
            新建文件夹
          </Button>
          <Button
            variant="default"
            onClick={() => {
              if (!selEntry) return;
              setEditing('rename');
              setEditName(selEntry.name);
            }}
            disabled={sel.length !== 1 || editing === 'rename'}
          >
            重命名
          </Button>
          <Button
            variant={confirmDel ? 'danger' : 'default'}
            onClick={() => (confirmDel ? void doDelete() : setConfirmDel(true))}
            disabled={!current || sel.length === 0 || busy}
          >
            {confirmDel ? `确认删除 ${sel.length} 项` : '删除'}
          </Button>
          <span className="spacer" />
          <span className="text-dim">
            {listing ? `${listing.entries.length} 项` : ''}
            {sel.length > 0 && ` · 选中 ${sel.length}`}
          </span>
        </div>
      </div>
    </Card>
  );
}

/** 拼接设备路径（/ 结尾时不再补斜杠） */
function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}

/* ================================================================== */
/* Logcat 导出                                                         */
/* ================================================================== */

const LOGX_LEVELS: { value: LogcatLevel; label: string; cn: string }[] = [
  { value: 'V', label: 'V', cn: 'Verbose（全部）' },
  { value: 'D', label: 'D', cn: 'Debug' },
  { value: 'I', label: 'I', cn: 'Info' },
  { value: 'W', label: 'W', cn: 'Warn' },
  { value: 'E', label: 'E', cn: 'Error' },
  { value: 'F', label: 'F', cn: 'Fatal' },
];

const LOGX_BUFFERS = ['main', 'system', 'crash', 'events'];

/**
 * 导出 Logcat 日志（一次性 dump）。
 *
 * 与「实时 Logcat」页的分工：
 * - 那边是「先抓、边看边存」，拿到的是点了开始之后产生的日志；
 * - 这里是「把设备缓冲区里已有的日志读出来导成文件」，不用先开抓取，
 *   适合复现完问题之后回头把刚才那段日志导走。
 */
function LogcatExportPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);

  const [minLevel, setMinLevel] = useState<LogcatLevel>('V');
  const [tags, setTags] = useState('');
  const [keyword, setKeyword] = useState('');
  const [buffers, setBuffers] = useState<string[]>(['main', 'system', 'crash']);

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LogcatExportResult | null>(null);

  /*
   * 导出目录：默认是「根\<设备>\<日期>\」（主进程算，避免两边各写一套拼接逻辑）。
   * dirInfo 拿的是**将要写入**的目录；用户没改过根目录时 showDefaultHint 显示「默认」标记。
   */
  const [dirInfo, setDirInfo] = useState<LogcatExportDirInfo | null>(null);
  const [customRoot, setCustomRoot] = useState(false);

  const label = current
    ? `${current.brand || ''} ${current.model || ''} (${current.serial})`.trim()
    : '';

  const refreshDir = async (serial?: string, devLabel?: string) => {
    try {
      const info = await call<LogcatExportDirInfo>(
        () => window.adbApi.logcatExportDirInfo(serial, devLabel),
        { silent: true },
      );
      setDirInfo(info);
      setCustomRoot(!info.isDefault);
    } catch {
      setDirInfo(null);
    }
  };

  // 设备变了（换机型 / 插拔）→ 目标目录跟着变，得重算
  useEffect(() => {
    void refreshDir(current?.serial, label);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.serial, current?.model, current?.brand]);

  const pickDir = async () => {
    try {
      const picked = await call<string | null>(
        () => window.adbApi.pickLogcatExportDir(dirInfo?.root),
        { silent: true },
      );
      if (!picked) return;
      await refreshDir(current?.serial, label);
      toast('success', '导出目录已更新', picked);
    } catch (e) {
      toast('error', '选择目录失败', (e as Error).message);
    }
  };

  const resetDir = async () => {
    try {
      await call<string>(() => window.adbApi.resetLogcatExportDir(), { silent: true });
      await refreshDir(current?.serial, label);
      toast('info', '已恢复默认目录', 'D:\\adblogs');
    } catch (e) {
      toast('error', '恢复默认失败', (e as Error).message);
    }
  };

  const toggleBuffer = (b: string) => {
    setBuffers((prev) => {
      if (prev.includes(b)) {
        const next = prev.filter((x) => x !== b);
        return next.length ? next : prev;
      }
      return [...prev, b];
    });
  };

  const doExport = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    setResult(null);
    try {
      const options: LogcatExportOptions = {
        serial: current.serial,
        minLevel,
        tags: tags.trim() || undefined,
        keyword: keyword.trim() || undefined,
        buffers,
        deviceLabel: label,
        // 目录模式：主进程会自动建目录并起文件名，不再弹保存框
        dir: dirInfo?.root,
        splitByDevice: true,
      };
      const r = await call<LogcatExportResult | null>(() => window.adbApi.exportLogcat(options), {
        silent: true,
      });
      // 用户在保存框点了取消（只有无 dir 的旧路径才会走到）
      if (!r) return;
      setResult(r);
      toast(
        'success',
        `已导出 ${r.lines} 行`,
        r.filtered > 0 ? `${r.path}（过滤掉 ${r.filtered} 行）` : r.path,
      );
      // 导出完成后直接把目录打开 —— 小杨要的「立即跳转」
      void window.adbApi.openPath(r.dir);
      // 目录可能是这次刚建出来的，刷新一下「已存在」状态
      void refreshDir(current.serial, label);
    } catch (e) {
      toast('error', '导出失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const targetDir = dirInfo?.dir || '';
  const shortName = (v: string) => {
    const parts = v.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || v;
  };

  const open = usePanelOpen('tools', 'logcat');

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="导出 Logcat 日志"
      subtitle="直接读取设备当前日志缓冲区并导出到文件，无需先开始抓取"
      extra={
        <Button variant="primary" onClick={doExport} loading={busy} disabled={!current}>
          导出到文件…
        </Button>
      }
    >
      <div className="col" data-logcat-export="1">
        <Field label="日志级别" hint={LOGX_LEVELS.find((l) => l.value === minLevel)?.cn}>
          <div data-logx-level={minLevel}>
            <Segmented<LogcatLevel>
              value={minLevel}
              onChange={setMinLevel}
              options={LOGX_LEVELS.map((l) => ({ value: l.value, label: l.label }))}
            />
          </div>
        </Field>

        <div className="grid-3">
          <Field label="缓冲区">
            <div className="row row-wrap" style={{ gap: 8 }}>
              {LOGX_BUFFERS.map((b) => (
                <button
                  key={b}
                  className={`chip ${buffers.includes(b) ? 'on' : ''}`}
                  onClick={() => toggleBuffer(b)}
                  disabled={busy}
                >
                  {b}
                </button>
              ))}
            </div>
          </Field>

          <Field label="TAG 过滤" hint="支持 * 通配，逗号分隔">
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="例如 ActivityManager,MyApp*"
              disabled={busy}
            />
          </Field>

          <Field label="关键字" hint="逗号分隔，任一命中即保留">
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="例如 crash,ANR,Exception"
              disabled={busy}
            />
          </Field>
        </div>

        {/* 导出目录：默认 根\设备\日期\，不存在自动创建 */}
        <Field
          label="导出目录"
          hint="按「设备 → 日期」自动分目录；目录不存在会自动创建，导出后自动打开"
        >
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div
              className="mono"
              data-logx-dir="1"
              data-logx-root={dirInfo?.root || ''}
              data-logx-custom={customRoot ? '1' : '0'}
              title={targetDir || '正在读取…'}
              style={{
                flex: '1 1 320px',
                minWidth: 0,
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--bg-sunken, rgba(127,127,127,0.08))',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: 12.5,
                opacity: targetDir ? 1 : 0.6,
              }}
            >
              {targetDir || '（连接设备后显示）'}
            </div>
            <Button size="sm" variant="default" onClick={pickDir} disabled={busy}>
              选择…
            </Button>
            <Button size="sm" variant="ghost" onClick={resetDir} disabled={busy || !customRoot}>
              恢复默认
            </Button>
            <span className="text-dim" style={{ fontSize: 12 }}>
              根目录：<span className="mono">{dirInfo?.root || 'D:\\adblogs'}</span>
              {!customRoot && '（默认）'}
            </span>
          </div>
        </Field>

        <div className="row row-wrap" style={{ gap: 6 }}>
          <span className="text-dim" style={{ marginRight: 2 }}>快捷：</span>
          <button className="chip" disabled={busy} onClick={() => setMinLevel('E')}>
            只看错误
          </button>
          <button
            className="chip"
            disabled={busy}
            onClick={() => {
              setKeyword('crash,FATAL,ANR,Exception');
              setMinLevel('V');
            }}
          >
            闪退/ANR
          </button>
          <button
            className="chip"
            disabled={busy}
            onClick={() => {
              setTags('ActivityManager');
              setMinLevel('I');
            }}
          >
            Activity 启动
          </button>
          <button
            className="chip"
            disabled={busy}
            onClick={() => {
              setMinLevel('V');
              setTags('');
              setKeyword('');
              setBuffers(['main', 'system', 'crash']);
            }}
          >
            重置
          </button>
        </div>

        {result && (
          <div className="output-block" data-logx-result="1" style={{ maxHeight: 160 }}>
            <div>
              已导出 <b>{result.lines}</b> 行（设备原始 {result.rawLines} 行，过滤掉 {result.filtered} 行）
              ，共 {formatBytes(result.bytes)}
            </div>
            <div className="mono" style={{ marginTop: 4 }}>
              {result.path}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <Button size="sm" variant="default" onClick={() => window.adbApi.reveal(result.path)}>
                在文件夹中显示
              </Button>
              <Button size="sm" variant="ghost" onClick={() => justOpen(result.dir)}>
                打开目录
              </Button>
              <Button size="sm" variant="ghost" onClick={() => justOpen(result.path)}>
                打开文件
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

function justOpen(path: string) {
  void window.adbApi.openPath(path);
}

/* ================================================================== */
/* 性能监控（v1.1.29）                                                 */
/* ================================================================== */

/**
 * 一条指标的折线。
 *
 * 没有引图表库：只需要「最近 N 拍的走势 + 当前值」，用一条 polyline 就够，
 * 引一个几万行的库反而要跟主题变量、窗口缩放、虚拟化打架。
 * null 的点直接断线（差分型指标第一拍是 null），不做插值 —— 插值会让人以为
 * 那段时间有数据。
 */
function Spark({
  values,
  color,
  max,
  unit,
  format,
}: {
  values: (number | null)[];
  color: string;
  max?: number;
  unit: string;
  format?: (v: number) => string;
}) {
  const W = 240;
  const H = 46;
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  const top = max ?? Math.max(1, ...nums);
  const n = Math.max(values.length, 2);
  const x = (i: number) => (i / (n - 1)) * W;
  const y = (v: number) => H - (Math.min(v, top) / top) * (H - 4) - 2;

  /* 连续非空段各画一条线：断点就该断开 */
  const segs: string[] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      if (cur.length > 1) segs.push(cur.join(' '));
      cur = [];
      return;
    }
    cur.push(`${cur.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (cur.length > 1) segs.push(cur.join(' '));

  const last = nums.length ? nums[nums.length - 1] : null;

  return (
    <div className="spark">
      <div className="spark-top">
        <span className="spark-v" style={{ color: last == null ? 'var(--text-tertiary)' : color }}>
          {last == null ? '—' : (format ? format(last) : last.toFixed(1))}
          {last != null && <em>{unit}</em>}
        </span>
      </div>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <line x1="0" y1={H - 1} x2={W} y2={H - 1} stroke="var(--border)" strokeWidth="1" />
        {segs.map((d, i) => (
          <path key={i} d={d} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
        ))}
      </svg>
    </div>
  );
}

const PERF_MAX = 120;

function PerfPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const open = usePanelOpen('tools', 'perf');

  const [apps, setApps] = useState<AppInfo[]>([]);
  const [pkg, setPkg] = useState('');
  const [intervalMs, setIntervalMs] = useState(1000);
  const [running, setRunning] = useState(false);
  const [samples, setSamples] = useState<PerfSample[]>([]);
  const [error, setError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  /* 正在采样时不要再叠一次请求（1s 一拍，慢设备上单拍可能超过 1s） */
  const inFlight = useRef(false);

  useEffect(() => {
    void (async () => {
      const r = await window.adbApi.listApps(undefined, false);
      if (r.ok && r.data) setApps(r.data as AppInfo[]);
    })();
  }, []);

  useEffect(() => {
    if (!running) return;
    let alive = true;

    const tick = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const s = await window.adbApi.perfSample(current?.serial, pkg || undefined);
        if (!alive) return;
        const res = s as { ok: boolean; data?: PerfSample; error?: string };
        if (res.ok && res.data) {
          setError('');
          setSamples((prev) => [...prev, res.data as PerfSample].slice(-PERF_MAX));
        } else if (res.error) {
          setError(res.error);
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        inFlight.current = false;
      }
    };

    void tick();
    timer.current = window.setInterval(tick, intervalMs);
    return () => {
      alive = false;
      if (timer.current) window.clearInterval(timer.current);
      timer.current = undefined;
    };
  }, [running, intervalMs, pkg, current?.serial]);

  const start = async () => {
    if (!current) return toast('warn', '请先连接设备');
    await window.adbApi.perfReset(current.serial);
    setSamples([]);
    setError('');
    setRunning(true);
  };

  const stop = () => setRunning(false);

  const copyCsv = async () => {
    if (!samples.length) return toast('warn', '还没有采样数据');
    const head = 'time,cpu,appCpu,memMB,fps,jankPct,tempC,battery,rxKBs,txKBs';
    const body = samples.map((s) =>
      [
        new Date(s.ts).toLocaleTimeString('zh-CN', { hour12: false }),
        s.cpu?.toFixed(1) ?? '',
        s.appCpu?.toFixed(1) ?? '',
        s.memMB?.toFixed(1) ?? '',
        s.fps?.toFixed(1) ?? '',
        s.jankPct?.toFixed(1) ?? '',
        s.tempC?.toFixed(1) ?? '',
        s.battery ?? '',
        s.rxKBs?.toFixed(1) ?? '',
        s.txKBs?.toFixed(1) ?? '',
      ].join(','),
    );
    await window.adbApi.clipboardWrite([head, ...body].join('\n'));
    toast('success', `已复制 ${samples.length} 条采样到剪贴板`, '可直接粘进 Excel');
  };

  const last = samples[samples.length - 1];
  const avg = (pick: (s: PerfSample) => number | null) => {
    const nums = samples.map(pick).filter((v): v is number => v != null);
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  };

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="性能监控"
      subtitle="按固定节奏采样 CPU / 内存 / 帧率 / 温度 / 流量"
      extra={
        <div className="row" style={{ gap: 8 }}>
          <Segmented
            value={String(intervalMs)}
            onChange={(v) => setIntervalMs(Number(v))}
            options={[
              { value: '1000', label: '1s' },
              { value: '2000', label: '2s' },
              { value: '5000', label: '5s' },
            ]}
          />
          <Button variant={running ? 'default' : 'primary'} onClick={running ? stop : start}>
            {running ? '停止' : '开始采样'}
          </Button>
        </div>
      }
    >
      <div className="col">
        <div className="row">
          <Field label="目标应用" hint="选了才能看到应用 CPU / 内存 / 帧率">
            <Select
              value={pkg}
              onChange={(e) => setPkg(e.target.value)}
              options={[
                { value: '', label: '只看整机' },
                ...apps.map((a) => ({ value: a.packageName, label: a.label || a.packageName })),
              ]}
            />
          </Field>
          <div style={{ flex: 'none', alignSelf: 'flex-end', paddingBottom: 2 }}>
            <Button variant="ghost" onClick={copyCsv} disabled={!samples.length}>
              复制 CSV（{samples.length}）
            </Button>
          </div>
        </div>

        {error && <Notice tone="warn">{error}</Notice>}

        <div className="perf-grid">
          <div className="perf-card">
            <div className="perf-label">CPU{pkg ? ' · 应用' : ' · 整机'}</div>
            <Spark
              values={samples.map((s) => (pkg ? s.appCpu : s.cpu))}
              color="var(--accent)"
              max={100}
              unit="%"
            />
            <div className="perf-sub">
              整机 {last?.cpu?.toFixed(1) ?? '—'}% · 均值 {avg((s) => s.cpu)?.toFixed(1) ?? '—'}%
            </div>
          </div>

          <div className="perf-card">
            <div className="perf-label">{last?.memKind === 'pss' ? 'PSS 内存' : '可用内存'}</div>
            <Spark
              values={samples.map((s) => s.memMB)}
              color="#2f9e6f"
              unit="MB"
              format={(v) => v.toFixed(0)}
            />
            <div className="perf-sub">
              均值 {avg((s) => s.memMB)?.toFixed(0) ?? '—'} MB · 电池 {last?.battery ?? '—'}%
            </div>
          </div>

          <div className="perf-card">
            <div className="perf-label">帧率</div>
            <Spark values={samples.map((s) => s.fps)} color="#c98a00" max={120} unit="fps" />
            <div className="perf-sub">
              掉帧率 {last?.jankPct?.toFixed(1) ?? '—'}% · 均值 {avg((s) => s.fps)?.toFixed(1) ?? '—'}
            </div>
          </div>

          <div className="perf-card">
            <div className="perf-label">温度</div>
            <Spark values={samples.map((s) => s.tempC)} color="#d24b45" max={60} unit="℃" />
            <div className="perf-sub">
              网络 ↓{last?.rxKBs?.toFixed(0) ?? '—'} / ↑{last?.txKBs?.toFixed(0) ?? '—'} KB/s
            </div>
          </div>
        </div>

        <p className="text-dim">
          {pkg
            ? '帧率来自 gfxinfo 的累计计数差分，应用没在绘制时会停在 0。'
            : '不选目标应用时只采整机 CPU、可用内存、温度与流量。'}
        </p>
      </div>
    </Card>
  );
}

/* ================================================================== */
/* UI 检查器（v1.1.29）                                                */
/* ================================================================== */

/**
 * 控件树 + 截图叠加。
 *
 * 用法：抓取一次 → 左侧截图上看控件框，右侧点节点看属性 → 复制定位代码。
 * 与「自动连点器」的关系：连点器记的是 0~1 比例坐标，换分辨率就错位；
 * 这里给出的 resourceId / text 定位才是跨设备稳定的写法，可以直接贴进脚本。
 */
function InspectorPanel() {
  const current = useCurrentDevice();
  const toast = useApp((s) => s.toast);
  const open = usePanelOpen('tools', 'inspector');

  const [dump, setDump] = useState<(UiDump & { at: number; compressed: boolean }) | null>(null);
  const [shot, setShot] = useState<{ dataUrl: string; width: number; height: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [selId, setSelId] = useState<number | null>(null);
  /* 只显示有内容/可点击的节点，否则满屏 android.view.View 没法看 */
  const [onlyKey, setOnlyKey] = useState(true);

  const sel = dump?.nodes.find((n) => n.id === selId) ?? null;

  const capture = async () => {
    if (!current) return toast('warn', '请先连接设备');
    setBusy(true);
    try {
      const d = await call<UiDump & { at: number; compressed: boolean }>(
        () => window.adbApi.dumpUi(current.serial),
        { silent: true },
      );
      setDump(d);
      // 别默认选 root（覆盖全屏，高亮框看不出效果）：优先带文字/描述的可点击节点
      const first =
        d.nodes.find((n) => (n.text || n.desc) && n.bounds.w > 0) ??
        d.nodes.find((n) => n.resourceId && n.bounds.w > 0 && n.bounds.w < d.width) ??
        d.nodes[0] ??
        null;
      setSelId(first ? first.id : null);
      const p = await call<{ dataUrl: string; width: number; height: number }>(
        () => window.adbApi.clickerPreview(current.serial),
        { silent: true },
      );
      setShot(p);
      if (d.compressed) toast('warn', '界面在动，已用 compressed 模式抓取');
    } catch (e) {
      toast('error', '抓取失败', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copySelector = async (n: UiNode) => {
    const { code, stable } = selectorFor(n);
    await window.adbApi.clipboardWrite(code);
    toast(stable ? 'success' : 'warn', '已复制定位代码', stable ? code : `${code}（坐标定位，换设备会失效）`);
  };

  const shown = dump?.nodes.filter((n) => !onlyKey || n.resourceId || n.text || n.desc || n.clickable) ?? [];

  return (
    <Card
      collapsible
      defaultOpen={open}
      title="UI 检查器"
      subtitle="抓取当前界面的控件树，复制定位代码"
      extra={
        <div className="row" style={{ gap: 8 }}>
          <label className="auto-scroll" title="只列出有文字/id 或可点击的控件">
            <input type="checkbox" checked={onlyKey} onChange={(e) => setOnlyKey(e.target.checked)} />
            只看关键控件
          </label>
          <Button variant="primary" onClick={capture} loading={busy} disabled={!current}>
            抓取
          </Button>
        </div>
      }
    >
      {!dump ? (
        <div className="col">
          <p className="text-dim">
            点「抓取」读取当前界面的控件树。界面在播放动画/视频时可能抓不到，切到静态页再试。
          </p>
        </div>
      ) : (
        <div className="insp-grid">
          {/* 左：截图 + 高亮框 */}
          <div className="insp-view">
            {shot ? (
              <div className="insp-shot">
                <img src={shot.dataUrl} alt="设备截图" />
                {sel && dump.width > 0 && (
                  <div
                    className="insp-box"
                    style={{
                      left: `${(sel.bounds.x / dump.width) * 100}%`,
                      top: `${(sel.bounds.y / dump.height) * 100}%`,
                      width: `${(sel.bounds.w / dump.width) * 100}%`,
                      height: `${(sel.bounds.h / dump.height) * 100}%`,
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="text-dim">截图不可用（控件树仍可查看）</div>
            )}
            <div className="text-dim" style={{ fontSize: 11.5 }}>
              {dump.width}×{dump.height} · {dump.nodes.length} 个控件
              {dump.compressed ? ' · compressed' : ''}
            </div>
          </div>

          {/* 右：树 + 属性 */}
          <div className="insp-side">
            <div className="insp-tree">
              {shown.length === 0 ? (
                <div className="text-dim" style={{ padding: 12 }}>没有关键控件，可取消勾选看全部</div>
              ) : (
                shown.map((n) => (
                  <button
                    key={n.id}
                    className={`insp-row${n.id === selId ? ' is-sel' : ''}${n.clickable ? ' is-click' : ''}`}
                    style={{ paddingLeft: 8 + n.depth * 10 }}
                    onClick={() => setSelId(n.id)}
                  >
                    <span className="insp-cls">{n.cls.replace(/^\w+\./, '')}</span>
                    <span className="insp-label">{n.text || n.desc || n.resourceId || ''}</span>
                  </button>
                ))
              )}
            </div>

            {sel && (
              <div className="insp-props">
                <div className="kv-list insp-kv">
                  <div className="kv">
                    <span className="kv-key">class</span>
                    <span className="kv-value mono">{sel.cls.replace(/^\w+\./, '')}</span>
                  </div>
                  {sel.resourceId && (
                    <div className="kv">
                      <span className="kv-key">id</span>
                      <span className="kv-value mono">{sel.resourceId.replace(/^[\w.]+:id\//, '')}</span>
                    </div>
                  )}
                  {sel.text && (
                    <div className="kv">
                      <span className="kv-key">text</span>
                      <span className="kv-value">{sel.text}</span>
                    </div>
                  )}
                  {sel.desc && (
                    <div className="kv">
                      <span className="kv-key">desc</span>
                      <span className="kv-value">{sel.desc}</span>
                    </div>
                  )}
                  <div className="kv">
                    <span className="kv-key">bounds</span>
                    <span className="kv-value mono">
                      {sel.bounds.x},{sel.bounds.y} · {sel.bounds.w}×{sel.bounds.h}
                    </span>
                  </div>
                  {sel.clickable && (
                    <div className="kv">
                      <span className="kv-key">clickable</span>
                      <span className="kv-value">是</span>
                    </div>
                  )}
                </div>
                <Button size="sm" variant="primary" onClick={() => void copySelector(sel)}>
                  复制定位代码
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
