import { useEffect, useRef, useState } from 'react';
import { IPC } from '@shared/types';
import type { MirrorBarState } from '@shared/types';

/**
 * 投屏窗口右侧的悬浮功能栏（v1.1.22 / v1.1.28）。
 *
 * 🔴 它跑在**独立的小窗口**里（electron/services/mirror-bar.ts 建的那个），
 *    不是主窗口的一段 —— scrcpy 是别的进程的窗口，HTML 画不进去，
 *    只能开个透明小窗贴在它右边。
 *
 * 所以这个组件绝不能带主界面的外壳（侧栏 / 标题栏 / toast），
 * 根节点只有一列竖排的按钮，背景全透明（见 styles/mirror-bar.css）。
 *
 * 六个按钮，从上到下（v1.2.2 起）：
 *   ① 重进（v1.1.33）：当前前台应用切后台再拉回来（热启动，不杀进程）。
 *   ② 强重进（v1.1.33）：先结束进程再拉起（冷启动）。
 *   ③ 即时回放开关（v1.2.2）：开 = 投屏边投边录缓存（点亮为红色）；切换会重启投屏实例。
 *   ④ 保存回放（v1.2.2）：点击即保存最近 N 分钟到正式保存目录，成功绿闪/失败红闪。
 *   ⑤ 飞行模式（v1.1.28）：点一次开，再点一次关；开着时琥珀色点亮。
 *   ⑥ pin：钉住 / 解除投屏窗口。位置、置顶、锁尺寸全在主进程（Win32）里办。
 */
export default function MirrorBar() {
  const [state, setState] = useState<MirrorBarState | null>(null);
  const [busy, setBusy] = useState(false);
  const [airplaneBusy, setAirplaneBusy] = useState(false);
  /** 正在跑的重进动作（null = 空闲） */
  const [reenterBusy, setReenterBusy] = useState<'soft' | 'hard' | null>(null);
  /** 刚失败的重进动作，闪一下红边告诉用户没成功（功能栏里没有 toast） */
  const [reenterFail, setReenterFail] = useState<'soft' | 'hard' | null>(null);
  const failTimer = useRef<number | null>(null);
  /** 即时回放开关切换中（会重启投屏，功能栏会在重启期间被拆掉重建） */
  const [replayBusy, setReplayBusy] = useState(false);
  /** 保存回放中 / 刚保存的结果（绿闪成功、红闪失败，功能栏没有 toast） */
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveFlash, setSaveFlash] = useState<'ok' | 'fail' | null>(null);
  const saveFlashTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (failTimer.current) window.clearTimeout(failTimer.current);
      if (saveFlashTimer.current) window.clearTimeout(saveFlashTimer.current);
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    void window.adbApi.mirrorBarState().then((res) => {
      if (alive && res?.ok && res.data) setState(res.data as MirrorBarState);
    });
    const off = window.adbApi.on(IPC.PUSH_MIRROR_BAR, (s: MirrorBarState) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const pinned = !!state?.pinned;
  const ready = !!state?.running;
  const airplane = !!state?.airplane;
  /**
   * 无线连接的设备不给开飞行模式：会把 Wi-Fi 关掉，adb 立刻断，
   * 投屏跟着黑掉，而且再也没法从这个条子上点回来。
   * 主进程也会拦（见 mirror-bar.ts 的 isWirelessSerial），这里只管置灰。
   */
  const wireless = isWireless(state?.serial);
  const replayOn = !!state?.replayOn;
  const replayRec = !!state?.replayRecording;

  const toggle = async () => {
    if (busy || !ready) return;
    setBusy(true);
    try {
      const res = await window.adbApi.setMirrorPin(!pinned);
      if (res?.ok && res.data) setState(res.data as MirrorBarState);
    } catch {
      /* 这窗口里没有 toast，失败就让状态自己回来（主进程会推最新状态） */
    } finally {
      setBusy(false);
    }
  };

  const toggleAirplane = async () => {
    if (airplaneBusy || !ready || wireless) return;
    setAirplaneBusy(true);
    try {
      const res = await window.adbApi.setMirrorAirplane(!airplane);
      if (res?.ok && res.data) setState(res.data as MirrorBarState);
    } catch {
      /* 同上：状态以主进程推送为准，切失败就当没点 */
    } finally {
      setAirplaneBusy(false);
    }
  };

  /**
   * 重进 / 强重进（v1.1.33）。
   *
   * 这两个动作没有「状态」，只有「正在跑」——主进程走完 adb 才返回，
   * 期间把图标转起来，并且**只锁这两个按钮**（飞行、pin 照常可用：
   * 用户完全可能一边等重进一边把窗口钉住）。
   * 失败时按钮闪红 1.2s：功能栏没有 toast，不给反馈就变成「点了没反应」。
   */
  const flashFail = (mode: 'soft' | 'hard') => {
    setReenterFail(mode);
    if (failTimer.current) window.clearTimeout(failTimer.current);
    failTimer.current = window.setTimeout(() => setReenterFail(null), 1200);
  };

  const reenter = async (mode: 'soft' | 'hard') => {
    if (reenterBusy || !ready) return;
    setReenterBusy(mode);
    setReenterFail(null);
    try {
      const res = await window.adbApi.reenterMirrorApp(mode);
      if (!res?.ok) flashFail(mode);
    } catch {
      flashFail(mode);
    } finally {
      setReenterBusy(null);
    }
  };

  /**
   * 即时回放开关（v1.2.2）。
   * 主进程会把开关落盘，并在投屏中重启 scrcpy 实例来挂载/卸载缓存录制
   * —— 功能栏窗口会在重启期间被拆掉重建，这里不用管返回值之后的事。
   */
  const toggleReplay = async () => {
    if (replayBusy || !ready) return;
    setReplayBusy(true);
    try {
      const res = await window.adbApi.setMirrorReplay(!replayOn);
      if (res?.ok && res.data) setState(res.data as MirrorBarState);
    } catch {
      /* 失败以主进程推送为准 */
    } finally {
      setReplayBusy(false);
    }
  };

  const flashSave = (kind: 'ok' | 'fail') => {
    setSaveFlash(kind);
    if (saveFlashTimer.current) window.clearTimeout(saveFlashTimer.current);
    saveFlashTimer.current = window.setTimeout(() => setSaveFlash(null), 1100);
  };

  /** 保存回放：点击即保存（不弹确认），结果靠按钮绿闪/红闪反馈 */
  const saveReplay = async () => {
    if (saveBusy || !ready || !replayRec) return;
    setSaveBusy(true);
    setSaveFlash(null);
    try {
      const res = await window.adbApi.saveMirrorReplay();
      flashSave(res?.ok ? 'ok' : 'fail');
    } catch {
      flashSave('fail');
    } finally {
      setSaveBusy(false);
    }
  };

  if (!state?.enabled || !ready) return null;

  return (
    <div className="mbar" data-pinned={pinned ? '1' : '0'}>
      <button
        type="button"
        className="mbar-btn"
        onClick={() => reenter('soft')}
        disabled={reenterBusy !== null}
        aria-label="重进：当前应用切到后台再返回"
        title="重进（切到后台再返回）"
        data-mbar-reenter="soft"
        data-mbar-busy={reenterBusy === 'soft' ? '1' : '0'}
        data-mbar-fail={reenterFail === 'soft' ? '1' : '0'}
      >
        <ReenterIcon />
      </button>

      <button
        type="button"
        className="mbar-btn"
        onClick={() => reenter('hard')}
        disabled={reenterBusy !== null}
        aria-label="强重进：结束应用进程后重新进入"
        title="强重进（结束进程后重新进入）"
        data-mbar-reenter="hard"
        data-mbar-busy={reenterBusy === 'hard' ? '1' : '0'}
        data-mbar-fail={reenterFail === 'hard' ? '1' : '0'}
      >
        <ReenterIcon force />
      </button>

      <button
        type="button"
        className="mbar-btn"
        onClick={toggleReplay}
        disabled={replayBusy}
        aria-pressed={replayOn}
        aria-label={replayOn ? '关闭即时回放' : '开启即时回放'}
        title={replayOn ? '关闭即时回放' : '开启即时回放'}
        data-mbar-replay={replayOn ? '1' : '0'}
        data-mbar-busy={replayBusy ? '1' : '0'}
      >
        <ReplayIcon />
      </button>

      <button
        type="button"
        className="mbar-btn"
        onClick={saveReplay}
        disabled={saveBusy || !replayRec}
        aria-label="保存回放"
        title={replayRec ? '保存回放' : '即时回放未开启'}
        data-mbar-replay-save="1"
        data-mbar-save-busy={saveBusy ? '1' : '0'}
        data-mbar-save-flash={saveFlash ?? '0'}
      >
        <SaveClipIcon />
      </button>

      <button
        type="button"
        className="mbar-btn"
        onClick={toggleAirplane}
        disabled={airplaneBusy || wireless}
        aria-pressed={airplane}
        aria-label={airplane ? '关闭飞行模式' : '打开飞行模式'}
        title={
          wireless
            ? '无线连接的设备不支持开飞行模式（会断开投屏）'
            : airplane
              ? '关闭飞行模式'
              : '打开飞行模式'
        }
        data-mbar-plane={airplane ? '1' : '0'}
      >
        <PlaneIcon active={airplane} />
      </button>

      <button
        type="button"
        className="mbar-btn"
        onClick={toggle}
        disabled={busy}
        aria-pressed={pinned}
        aria-label={pinned ? '取消钉住投屏窗口' : '钉住投屏窗口'}
        title={pinned ? '取消 pin' : 'pin'}
        data-mbar-pin="1"
      >
        <PinIcon filled={pinned} />
      </button>
    </div>
  );
}

/** 跟主进程 isWirelessSerial 同一套判据：带冒号 / adb-tls / tcp 的都算网络连接 */
function isWireless(serial?: string | null): boolean {
  const v = (serial || '').trim();
  if (!v) return false;
  return v.includes(':') || v.includes('_adb-tls') || v.includes('._tcp');
}

/**
 * 重进 / 强重进：一圈顺时针箭头。
 * 强重进在圆心多一枚实心闪电 —— 一个「重来」、一个「强制重来」，
 * 形状差异足够一眼分开，不用靠颜色记忆。
 */
function ReenterIcon({ force }: { force?: boolean }) {
  return (
    <svg
      className="mbar-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      {force && (
        <path
          d="M13.35 7.4 9.9 12.4h2.5l-1.2 4.2 3.45-5h-2.5z"
          fill="currentColor"
          stroke="none"
        />
      )}
    </svg>
  );
}

/** 飞机：平时只画描边，开着时填实（跟 pin 的点亮逻辑一致） */
function PlaneIcon({ active }: { active: boolean }) {
  return (
    <svg
      className="mbar-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill={active ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 2.2c-.83 0-1.5.67-1.5 1.5v5.1l-8.5 5.1v2l8.5-2.7v4.7l-2.2 1.6v1.6l3.7-.9 3.7.9v-1.6l-2.2-1.6v-4.7l8.5 2.7v-2l-8.5-5.1V3.7c0-.83-.67-1.5-1.5-1.5Z" />
    </svg>
  );
}

/**
 * 即时回放：逆时针绕一圈的时钟（"history" 语义）。
 * 和重进那枚顺时针箭头区分开 —— 一个带表针、一个带箭头尾巴。
 */
function ReplayIcon() {
  return (
    <svg
      className="mbar-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3.6 2" />
    </svg>
  );
}

/** 保存回放：向下的箭头落进托盘（"存下来"） */
function SaveClipIcon() {
  return (
    <svg
      className="mbar-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4v10" />
      <path d="M8 10.2l4 4 4-4" />
      <path d="M5 19h14" />
    </svg>
  );
}

/** 图钉：未钉住画描边，钉住后填充并倾斜 45°（图钉插进去的样子） */
function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      className="mbar-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={filled ? { transform: 'rotate(45deg)' } : undefined}
    >
      <path
        d="M9 3h6l-.8 5.2 3.6 3.4v1.6H6.2v-1.6l3.6-3.4L9 3Z"
        fill={filled ? 'currentColor' : 'none'}
      />
      <path d="M12 13.2V21" />
    </svg>
  );
}
