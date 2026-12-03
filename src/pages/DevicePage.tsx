import { useEffect, useState, useCallback } from 'react';
import {
  Card,
  Button,
  Badge,
  Empty,
  Notice,
  Input,
  Field,
  Segmented,
  Select,
  Spinner,
} from '@/components/ui';
import { DevicePicker, deviceLabel } from '@/components/layout';
import { QuickActionBar, QuickActionsDialog } from '@/components/QuickActions';
import { useApp, useOnlineCount } from '@/store/app';
import { useFeature, usePanelOpen } from '@/lib/ui-conf';
import { call, tryCall } from '@/lib/ipc';
import { formatBytes } from '@/lib/format';
import { mirrorOptionsFor, isMirroringDevice } from '@/lib/mirror';
import type {
  CommandResult,
  DeviceDetail,
  MdnsService,
  QuickAction,
  WifiPairResult,
} from '@shared/types';

export default function DevicePage() {
  const devices = useApp((s) => s.devices);
  const currentSerial = useApp((s) => s.currentSerial);
  const setDevices = useApp((s) => s.setDevices);
  const setScanning = useApp((s) => s.setScanning);
  const scanning = useApp((s) => s.scanning);
  const toast = useApp((s) => s.toast);

  /* 界面配置（Conf）：三块功能块的默认展开态 + 两个入口开关 */
  const listOpen = usePanelOpen('device', 'list');
  const detailOpen = usePanelOpen('device', 'detail');
  const wirelessOpen = usePanelOpen('device', 'wireless');
  const wirelessOn = useFeature('device', 'wireless');
  const quickActionsOn = useFeature('device', 'quickActions');

  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  /* 无线连接 */
  const [tcpMode, setTcpMode] = useState<'pair' | 'connect' | 'usb'>('pair');
  const [tcpAddress, setTcpAddress] = useState('');
  const [tcpBusy, setTcpBusy] = useState(false);

  /* 无线调试配对（v1.1.29）：mDNS 发现列表 + 配对码 */
  const [mdnsList, setMdnsList] = useState<MdnsService[]>([]);
  const [mdnsBusy, setMdnsBusy] = useState(false);
  const [pairAddr, setPairAddr] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [pairBusy, setPairBusy] = useState(false);

  /*
   * 多设备批量操作（v1.1.29）。
   * 选的是 serial 列表，不选「当前设备」—— 批量场景下当前设备没有意义。
   * 操作**串行**下发：并行会在 adb server 上排队，还会让设备端同时起多个
   * 安装/截图进程，结果反而更慢且难定位失败。
   */
  const [multi, setMulti] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState('');
  const [batchCmd, setBatchCmd] = useState('');
  const [batchAction, setBatchAction] = useState('');

  /* 快捷动作（本机配置，全设备共用） */
  const [qActions, setQActions] = useState<QuickAction[]>([]);
  const [qCfgOpen, setQCfgOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const list = await tryCall<QuickAction[]>(() => window.adbApi.quickActions());
      if (alive && list) setQActions(list);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    setScanning(true);
    try {
      const res = await window.adbApi.listDevices();
      if (res.ok && res.data) setDevices(res.data);
      else if (res.error) toast('error', '扫描设备失败', res.error);
    } finally {
      setScanning(false);
    }
  }, [setDevices, setScanning, toast]);

  /* 加载设备详情 */
  useEffect(() => {
    let alive = true;
    if (!currentSerial) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    (async () => {
      const d = await tryCall<DeviceDetail>(() => window.adbApi.deviceDetail(currentSerial));
      if (alive) {
        setDetail(d);
        setLoadingDetail(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [currentSerial]);

  /* 无线连接：USB 一键切 TCP */
  const switchToTcp = async () => {
    if (!currentSerial) return;
    setTcpBusy(true);
    try {
      // 1. 拿到设备 IP
      const ipRes = await call<{ ok: boolean; data?: any }>(
        () => window.adbApi.runAdb(currentSerial, 'shell ip route'),
        { silent: true },
      );
      const route = (ipRes as any)?.stdout as string | undefined;
      const ip = route?.match(/src\s+(\d+\.\d+\.\d+\.\d+)/)?.[1];
      if (!ip) throw new Error('无法获取设备 IP，请确认手机与电脑在同一 WiFi');

      // 2. 切到 tcpip 模式
      await call(() => window.adbApi.runAdb(currentSerial, 'tcpip 5555'), {
        successMessage: undefined,
      });

      await new Promise((r) => setTimeout(r, 1200));

      // 3. 连接
      const target = `${ip}:5555`;
      await call(() => window.adbApi.connectTcp(target), {
        successMessage: `已切换到无线：${target}`,
      });
      setTcpAddress(target);
      await refresh();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setTcpBusy(false);
    }
  };

  /* 无线调试配对：搜索 mDNS 广播（Android 11+ 的「无线调试」） */
  const discoverWifi = async () => {
    setMdnsBusy(true);
    try {
      const list = await call<MdnsService[]>(() => window.adbApi.wifiDiscover(), { silent: true });
      setMdnsList(list ?? []);
      const pairing = (list ?? []).find((s) => s.kind === 'pairing');
      if (pairing) setPairAddr(pairing.address);
      if (!list?.length) toast('warn', '没搜到设备', '确认手机已打开「无线调试」，且与电脑在同一 WiFi');
      else if (!pairing) toast('warn', '只发现已配对设备', '手机「无线调试」页需要停在配对码对话框');
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setMdnsBusy(false);
    }
  };

  const doPair = async () => {
    if (!pairAddr.trim() || pairCode.trim().length !== 6) {
      toast('warn', '请填写配对地址和手机上显示的 6 位配对码');
      return;
    }
    setPairBusy(true);
    try {
      const r = await window.adbApi.wifiPair(pairAddr.trim(), pairCode.trim());
      const res = r as { ok: boolean; data?: WifiPairResult; error?: string };
      if (!res.ok) throw new Error(res.error || '配对失败');
      const data = res.data as WifiPairResult;
      if (!data.paired) {
        toast('error', '配对失败', data.message);
        return;
      }
      toast(data.connected ? 'success' : 'warn', data.message);
      setPairCode('');
      setTcpAddress(data.connectAddress ?? '');
      // 一律切到「手动输入地址」：连上了让用户看到可用地址，没连上让用户直接补端口
      setTcpMode('connect');
      await refresh();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setPairBusy(false);
    }
  };

  const connectTcp = async () => {    if (!tcpAddress.trim()) {
      toast('warn', '请输入 IP:端口，端口见手机「无线调试」主页');
      return;
    }
    if (!/^\d+\.\d+\.\d+\.\d+:\d+$/.test(tcpAddress.trim())) {
      toast('warn', '地址不完整', '端口要补全，例如 192.168.1.100:41235');
      return;
    }
    setTcpBusy(true);
    try {
      await call(() => window.adbApi.connectTcp(tcpAddress.trim()), {
        successMessage: '连接成功',
      });
      await refresh();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setTcpBusy(false);
    }
  };

  const restartAdb = async () => {
    try {
      await call(() => window.adbApi.adbKill(), { silent: true });
      await call(() => window.adbApi.adbStart(), { successMessage: 'ADB 服务已重启' });
      await refresh();
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };

  const onlineCount = useOnlineCount();
  const hasProblem = devices.some((d) => d.state === 'unauthorized' || d.state === 'offline');

  /* 快速投屏：不切页直接起投屏窗口 */
  const mirror = useApp((s) => s.mirror);
  const [quickBusy, setQuickBusy] = useState<string | null>(null);

  const quickMirror = async (serial: string) => {
    setQuickBusy(serial);
    try {
      // 沿用投屏页上次用的参数（未调过则是默认均衡档）
      await call(() => window.adbApi.startMirror(mirrorOptionsFor(serial)), {
        successMessage: '投屏窗口已启动',
      });
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setQuickBusy(null);
    }
  };

  const quickStopMirror = async () => {
    setQuickBusy('__stop__');
    try {
      await call(() => window.adbApi.stopMirror(), { successMessage: '投屏已停止' });
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setQuickBusy(null);
    }
  };

  /* ---------- 批量操作 ---------- */

  /* 设备掉线后要把它从选中集里摘掉，否则批量操作会一直带着一台连不上的设备 */
  useEffect(() => {
    setMulti((prev) => prev.filter((s) => devices.some((d) => d.serial === s && d.state === 'device')));
  }, [devices]);

  const toggleMulti = (serial: string) =>
    setMulti((prev) => (prev.includes(serial) ? prev.filter((s) => s !== serial) : [...prev, serial]));

  /**
   * 逐台执行并汇总结果。
   * 不用 call()：那个会为每一台弹一次 toast，10 台设备能刷屏。这里只报一句汇总。
   */
  const runBatch = async (label: string, fn: (serial: string) => Promise<unknown>) => {
    if (!multi.length) return;
    setBatchBusy(label);
    let ok = 0;
    const failures: string[] = [];
    for (const serial of multi) {
      try {
        await fn(serial);
        ok += 1;
      } catch (e) {
        failures.push(`${serial}：${(e as Error).message}`);
      }
    }
    setBatchBusy('');
    if (failures.length) {
      toast('warn', `${label}：成功 ${ok} 台，失败 ${failures.length} 台`, failures[0]);
    } else {
      toast('success', `${label}：${ok} 台全部完成`);
    }
  };

  const batchScreenshot = () =>
    runBatch('批量截图', async (serial) => {
      const r = await window.adbApi.captureScreenshot(serial);
      if (!r.ok) throw new Error(r.error || '截图失败');
    });

  const batchInstall = async () => {
    const files = await call<string[]>(() => window.adbApi.pickFiles(false), { silent: true });
    if (!files?.length) return;
    await runBatch('批量安装', async (serial) => {
      const r = await window.adbApi.installApk(serial, files[0], 'overwrite', false);
      if (!r.ok) throw new Error(r.error || '安装失败');
    });
  };

  const batchRunCmd = () => {
    const cmd = batchCmd.trim();
    if (!cmd) return toast('warn', '请输入要执行的命令');
    void runBatch('批量命令', async (serial) => {
      const r = await window.adbApi.runAdb(serial, cmd);
      if (!r.ok) throw new Error(r.error || '命令失败');
      // 命令本身不抛错但可能返回失败：把「非 0 退出码」也算失败
      const out = r.data as CommandResult | undefined;
      if (out && typeof out.code === 'number' && out.code !== 0) {
        throw new Error((out.stderr || out.stdout || '').split(/\r?\n/)[0] || `退出码 ${out.code}`);
      }
    });
  };

  const batchRunAction = () => {
    const action = qActions.find((a) => a.id === batchAction);
    if (!action) return toast('warn', '请选择要执行的快捷动作');
    void runBatch(`批量动作「${action.label}」`, async (serial) => {
      const r = await window.adbApi.runQuickAction(serial, action);
      if (!r.ok) throw new Error(r.error || '执行失败');
    });
  };

  return (
    <>
      {/* 设备列表 */}
      <Card
        collapsible
        defaultOpen={listOpen}
        title="已连接设备"
        subtitle={`共 ${devices.length} 台，其中 ${onlineCount} 台就绪`}
        extra={
          <>
            <DevicePicker />
            <Button
              size="sm"
              variant="ghost"
              onClick={restartAdb}
              title="重启 ADB 服务（设备识别异常时使用）"
            >
              重启 ADB
            </Button>
          </>
        }
        padding={false}
      >
          {multi.length > 0 && (
            <div className="batch-bar">
              <span className="batch-count">已选 {multi.length} 台</span>
              <Button size="sm" variant="default" onClick={batchScreenshot} disabled={!!batchBusy}>
                截图
              </Button>
              <Button size="sm" variant="default" onClick={batchInstall} disabled={!!batchBusy}>
                安装 APK
              </Button>
              {qActions.length > 0 && (
                <>
                  <Select
                    value={batchAction}
                    onChange={(e) => setBatchAction(e.target.value)}
                    options={[
                      { value: '', label: '快捷动作…' },
                      ...qActions.map((a) => ({ value: a.id, label: a.label })),
                    ]}
                    style={{ width: 150 }}
                  />
                  <Button
                    size="sm"
                    variant="default"
                    onClick={batchRunAction}
                    disabled={!batchAction || !!batchBusy}
                  >
                    执行
                  </Button>
                </>
              )}
              <Input
                placeholder="adb 命令，如 shell input keyevent 26"
                value={batchCmd}
                onChange={(e) => setBatchCmd(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && batchRunCmd()}
                style={{ flex: '1 1 200px', minWidth: 140, height: 28 }}
              />
              <Button size="sm" variant="default" onClick={batchRunCmd} disabled={!batchCmd.trim() || !!batchBusy}>
                执行
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMulti([])} disabled={!!batchBusy}>
                取消
              </Button>
              {batchBusy && <span className="text-dim">{batchBusy}中…</span>}
            </div>
          )}

        {devices.length === 0 ? (
          <Empty
            title="未检测到设备"
            desc="请用 USB 连接手机，在手机上开启「开发者选项」和「USB 调试」，然后在弹出窗口中点击「允许」"
            action={
              <>
                <Button variant="primary" onClick={refresh} loading={scanning}>
                  重新扫描
                </Button>
              </>
            }
          />
        ) : (
          <div className="device-list">
            {devices.map((d) => {
              const ready = d.state === 'device';
              const thisMirroring = isMirroringDevice(d.serial, mirror.running ? mirror.serial : undefined);
              const otherMirroring = mirror.running && !thisMirroring;
              return (
                <div
                  key={d.serial}
                  className={`device-row ${d.serial === currentSerial ? 'selected' : ''} ${ready ? '' : 'disabled'}`}
                  role="button"
                  tabIndex={ready ? 0 : -1}
                  aria-disabled={!ready}
                  onClick={() => ready && useApp.getState().setCurrentSerial(d.serial)}
                  onKeyDown={(e) => {
                    if (!ready) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      useApp.getState().setCurrentSerial(d.serial);
                    }
                  }}
                >
                  {/*
                    批量勾选：放在行首，点击不冒泡到整行（整行点击 = 切换当前设备）。
                    只有就绪设备能勾 —— 未授权/离线的勾上只会让批量操作整批失败。
                  */}
                  <label
                    className="dev-check"
                    onClick={(e) => e.stopPropagation()}
                    title="勾选后可对多台设备执行同一操作"
                  >
                    <input
                      type="checkbox"
                      checked={multi.includes(d.serial)}
                      disabled={!ready}
                      onChange={() => toggleMulti(d.serial)}
                    />
                  </label>
                  <span className={`device-avatar ${ready ? 'ok' : ''}`}>
                    {d.isEmulator ? 'E' : 'A'}
                  </span>
                  <span className="device-main">
                    <span className="device-name">{deviceLabel(d)}</span>
                    <span className="device-serial mono">{d.serial}</span>
                  </span>
                  <span className="device-tags">
                    <Badge tone={d.connection === 'tcp' ? 'accent' : 'default'}>
                      {d.connection === 'tcp' ? '无线' : 'USB'}
                    </Badge>
                    {d.isEmulator && <Badge tone="default">模拟器</Badge>}
                    <Badge tone={stateTone(d.state)} dot={d.state === 'device'}>
                      {stateLabel(d.state)}
                    </Badge>
                  </span>
                  {/* 快捷动作：清数据 / 回桌面再进 / 杀进程重进…（本机可配置，见「更多」菜单） */}
                  {ready && quickActionsOn && (
                    <QuickActionBar
                      serial={d.serial}
                      ready={ready}
                      actions={qActions}
                      onConfigure={() => setQCfgOpen(true)}
                    />
                  )}
                  {/* 快速投屏：无需切到投屏页；正在投屏的这台变成「停止投屏」 */}
                  <span className="device-actions">
                    {thisMirroring ? (
                      <Button
                        size="sm"
                        variant="danger"
                        loading={quickBusy === '__stop__'}
                        title="停止投屏窗口"
                        onClick={(e) => {
                          e.stopPropagation();
                          quickStopMirror();
                        }}
                      >
                        停止投屏
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={quickBusy === d.serial}
                        disabled={!ready || !!otherMirroring}
                        title={
                          otherMirroring
                            ? `已有投屏在运行（${mirror.serial}），请先停止`
                            : `直接投屏这台设备（沿用投屏页的画质设置）`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          useApp.getState().setCurrentSerial(d.serial);
                          quickMirror(d.serial);
                        }}
                      >
                        投屏
                      </Button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {hasProblem && (
        <Notice tone="warn">
          <strong>设备未就绪</strong>
          ：如果状态显示「未授权」，请在手机屏幕上确认 USB 调试授权弹窗；若显示「离线」，
          尝试重新插拔数据线或点击右上角「重启 ADB」。
        </Notice>
      )}

      {/* 设备详情 */}
      {currentSerial && (
        <Card
          collapsible
          defaultOpen={detailOpen}
          title="设备详情"
          subtitle={currentSerial}
          extra={loadingDetail ? <Spinner /> : undefined}
        >
          {!detail ? (
            <div className="text-dim">正在读取设备信息…</div>
          ) : (
            <div className="kv-list">
              <KV label="品牌" value={detail.brand} />
              <KV label="型号" value={detail.model} />
              <KV label="Android 版本" value={detail.androidVersion} />
              <KV label="SDK 等级" value={detail.sdk} />
              <KV label="产品名" value={detail.product} />
              <KV label="屏幕分辨率" value={detail.resolution} />
              <KV label="CPU 型号" value={detail.cpu} />
              <KV label="GPU 型号" value={detail.gpu} />
              <KV
                label="内存"
                value={
                  detail.memTotalKB
                    ? `${formatBytes((detail.memTotalKB - (detail.memAvailKB || 0)) * 1024)} / ${formatBytes(detail.memTotalKB * 1024)}`
                    : undefined
                }
              />
            </div>
          )}
        </Card>
      )}

      {/* 无线连接（可用 Conf/features.json 的 device.wireless 整块关掉） */}
      {wirelessOn && (
        <Card collapsible defaultOpen={wirelessOpen} title="无线连接" subtitle="通过 WiFi 连接设备">
        <div className="col">
          <Segmented
            value={tcpMode}
            onChange={setTcpMode}
            options={[
              { value: 'pair', label: '无线调试配对' },
              { value: 'usb', label: 'USB 一键转无线' },
              { value: 'connect', label: '手动输入地址' },
            ]}
          />

          {tcpMode === 'pair' ? (
            <div className="col">
              {/* 文案只留操作路径：这段以前写了三行解释，用户看一眼就知道该怎么点 */}
              <p className="text-dim">手机「无线调试」→「使用配对码配对设备」</p>
              <div className="row">
                <Button onClick={discoverWifi} loading={mdnsBusy}>
                  搜索设备
                </Button>
                {mdnsList.length === 0 && (
                  <span className="text-dim">同一 WiFi 下的设备会自动列出来</span>
                )}
              </div>

              {mdnsList.length > 0 && (
                <div className="mdns-list">
                  {mdnsList.map((s) => (
                    <button
                      key={`${s.type}-${s.address}`}
                      type="button"
                      className={`mdns-item${s.address === pairAddr ? ' active' : ''}`}
                      onClick={() => s.kind === 'pairing' && setPairAddr(s.address)}
                    >
                      <span className="mdns-name">{s.name}</span>
                      <span className="mdns-addr mono">{s.address}</span>
                      <Badge tone={s.kind === 'pairing' ? 'success' : 'default'}>
                        {s.kind === 'pairing' ? '可配对' : '已配对'}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}

              {/* 两个 Field 各占一半：Field 宽度随 label/hint 文字长度变，不锁 flex 会一大一小 */}
              <div className="row">
                <div style={{ flex: '1 1 0', minWidth: 0, maxWidth: 260 }}>
                  <Field label="配对地址" hint="点列表自动填入">
                    <Input
                      placeholder="192.168.1.7:37645"
                      value={pairAddr}
                      onChange={(e) => setPairAddr(e.target.value)}
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 0', minWidth: 0, maxWidth: 200 }}>
                  <Field label="配对码" hint="6 位数字">
                    <Input
                      placeholder="123456"
                      value={pairCode}
                      maxLength={6}
                      onChange={(e) => setPairCode(e.target.value.replace(/\D/g, ''))}
                      onKeyDown={(e) => e.key === 'Enter' && void doPair()}
                    />
                  </Field>
                </div>
              </div>
              <div className="row">
                <Button
                  variant="primary"
                  onClick={doPair}
                  loading={pairBusy}
                  disabled={!pairAddr.trim() || pairCode.length !== 6}
                >
                  配对并连接
                </Button>
              </div>
            </div>
          ) : tcpMode === 'usb' ? (
            <div className="col">
              <p className="text-dim">
                需先通过 USB 连接设备，且手机与电脑处于同一 WiFi 网络。执行后将自动开启
                TCP/IP 模式并连接。
              </p>
              <div className="row">
                <Button
                  variant="primary"
                  onClick={switchToTcp}
                  loading={tcpBusy}
                  disabled={!currentSerial || isTcpSerial(currentSerial)}
                >
                  开启无线连接
                </Button>
                {!currentSerial && <span className="text-dim">请先连接 USB 设备</span>}
                {currentSerial && isTcpSerial(currentSerial) && (
                  <span className="text-dim">当前已是无线连接</span>
                )}
              </div>
            </div>
          ) : (
            <div className="col">
              <Field label="设备地址" hint="IP:端口，端口见手机「无线调试」主页，不是 5555">
                <Input
                  placeholder="192.168.1.100:41235"
                  value={tcpAddress}
                  onChange={(e) => setTcpAddress(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && connectTcp()}
                />
              </Field>
              <div className="row">
                <Button variant="primary" onClick={connectTcp} loading={tcpBusy}>
                  连接
                </Button>
                {tcpAddress && (
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await tryCall(() => window.adbApi.disconnectTcp(tcpAddress));
                      await refresh();
                    }}
                  >
                    断开
                  </Button>
                )}
              </div>
              <p className="text-dim">
                已配对过的设备直接填手机「无线调试」主页显示的地址即可重连（端口每次开无线调试都会变）。
              </p>
            </div>
          )}
        </div>
        </Card>
      )}

      {/* 快捷动作配置（设备行左侧那块按钮的来源） */}
      <QuickActionsDialog
        open={qCfgOpen}
        actions={qActions}
        onClose={() => setQCfgOpen(false)}
        onSaved={(list) => setQActions(list)}
      />
    </>
  );
}

function KV({ label, value }: { label: string; value?: string | number }) {
  return (
    <div className="kv">
      <span className="kv-key">{label}</span>
      <span className="kv-value">{value ?? '—'}</span>
    </div>
  );
}

function stateLabel(s: string): string {
  switch (s) {
    case 'device':
      return '就绪';
    case 'unauthorized':
      return '未授权';
    case 'offline':
      return '离线';
    case 'bootloader':
      return 'Bootloader';
    case 'recovery':
      return 'Recovery';
    default:
      return '未知';
  }
}

function stateTone(s: string): 'success' | 'warn' | 'danger' | 'default' {
  switch (s) {
    case 'device':
      return 'success';
    case 'unauthorized':
      return 'warn';
    case 'offline':
      return 'danger';
    default:
      return 'default';
  }
}

/** 判断序列号是否为 TCP 地址形式（IP:端口） */
function isTcpSerial(serial: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+:\d+$/.test(serial) || serial.startsWith('adb-');
}
