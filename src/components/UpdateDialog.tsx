import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/store/app';
import { Button, Progress, Spinner } from './ui';
import { IPC } from '@shared/types';
import type {
  UpdateCheckResult,
  UpdateContext,
  UpdateDownloadProgress,
  UpdateInfo,
} from '@shared/types';
import './update-dialog.css';

/**
 * 「确认更新」对话框（v1.1.31）。
 *
 * 为什么要有它：更新这件事的代价很高（装坏了程序就打不开），以前却有两套流程 ——
 * 左下角卡片走「跳到设置页 → 面板自动下载 → 再点立即更新并重启」，设置页走
 * 「下载并更新 → 卡片里蹦一条红色确认条」。前者要跳页、后者要滚动找按钮，
 * 两边的文案和确认时机还不一样，用户根本记不住「点哪个才是真的开始更新」。
 *
 * 现在只留这一条：**点「更新」→ 这里摊开版本跨度（v旧 → v新）→ 用户确认 →
 * 下载 → 交接给更新助手 → 程序自己重启**。两个入口都只是把请求丢进 store
 * （`startUpdateFlow`），真正的流程在这一个组件里实现一份，行为不会分叉。
 *
 * 🔴 三条不变量：
 *   ① 打开后**必须**用 checkUpdate 的 currentVersion / latest.version 校正版本号 ——
 *      卡片上的版本号可能是十几分钟前那次巡检留下的，拿它拼「从 vA 升到 vB」会说错。
 *   ② 不再二次确认。「确认后直接执行」是需求本身：用户在对话框里点的那一下
 *      就是确认，后面再弹一次「确定吗」等于把同一个问题问两遍。
 *   ③ 下载中可以取消，取消后关掉对话框（而不是退回「确认」态）——
 *      用户此时的意图是「算了」，不该把他留在一个随时会再开始的界面上。
 */

type Step = 'ask' | 'download' | 'apply' | 'error';

export default function UpdateDialog() {
  const req = useApp((s) => s.updateFlow);
  const close = useApp((s) => s.closeUpdateFlow);
  if (!req) return null;
  /*
   * key 带上版本：同一个对话框被不同版本复用时要重新初始化内部状态，
   * 否则「上次失败留下的 error 文案」会跟着新请求一起出现。
   */
  return <UpdateDialogInner key={`${req.from}>${req.to}`} req={req} onClose={close} />;
}

function UpdateDialogInner({
  req,
  onClose,
}: {
  req: { from: string; to: string; critical?: boolean; notes?: string };
  onClose: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [step, setStep] = useState<Step>('ask');
  const [from, setFrom] = useState(req.from);
  const [to, setTo] = useState(req.to);
  const [why, setWhy] = useState('');
  const [dl, setDl] = useState<UpdateDownloadProgress | null>(null);
  /* 主进程说「本机形态不支持应用内更新」（开发模式 / 便携版）时提前拦住，别等下载完才报 */
  const [blocked, setBlocked] = useState('');
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const off = window.adbApi.on(IPC.PUSH_UPDATE_DOWNLOAD, (p: UpdateDownloadProgress) => {
      if (alive.current) setDl(p);
    });

    /*
     * 打开就把版本号与「本机能不能应用内更新」核准一次。
     *
     * 两个来源都用，但各管一件事：
     *   · updateContext → canUpdate / disabledReason（形态判断只在它这里）；
     *   · checkUpdate(false) → currentVersion / latest.version（缓存 5 分钟，
     *     卡片刚查过时零成本）。卡片上那份结论可能是十几分钟前的，直接用会把
     *     「从 vA 升到 vB」说错，所以确认框里展示的版本以这次为准。
     */
    void (async () => {
      try {
        const [c, k] = await Promise.all([
          window.adbApi.updateContext(),
          window.adbApi.checkUpdate(false),
        ]);
        if (!alive.current) return;
        const ctx = (c?.data ?? null) as UpdateContext | null;
        if (ctx?.canUpdate === false && ctx.disabledReason) setBlocked(ctx.disabledReason);
        const res = (k?.data ?? null) as UpdateCheckResult | null;
        if (res?.ok && res.hasUpdate && res.latest?.version) {
          if (res.currentVersion) setFrom(res.currentVersion);
          setTo(res.latest.version);
        }
      } catch {
        /* 拿不到就按调用方给的版本号展示，不影响后续流程 */
      }
    })();

    return () => {
      alive.current = false;
      off?.();
    };
  }, []);

  /* Esc 只在「还没开始动手」时关得掉；下载 / 交接中关掉会留下一个还在跑的下载 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (step === 'ask' || step === 'error')) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, onClose]);

  const fail = (msg: string) => {
    if (!alive.current) return;
    setWhy(msg);
    setStep('error');
  };

  /**
   * 确认后的整条链路：核版本 → 取包 → 下载 → 交接 → 程序重启。
   *
   * 每一步都独立报错，错误文案直接来自主进程（它知道是 sha 不符、还是包不适用本机），
   * 这里不做二次翻译 —— 更新失败的原因必须原样给到用户，猜错了反而更糟。
   */
  const run = async () => {
    setStep('download');
    setDl(null);
    try {
      const c = await window.adbApi.checkUpdate(false);
      const res = (c?.data ?? null) as UpdateCheckResult | null;
      if (!alive.current) return;
      if (!res) return fail(c?.error || '检查更新失败');
      if (!res.configured) return fail(res.reason || '还没有配置更新源');
      if (!res.ok) return fail(res.reason || '检查更新失败');
      /* 校正版本号：卡片上的可能是旧结论，这里以最新一次检查为准 */
      if (res.currentVersion) setFrom(res.currentVersion);
      if (res.latest?.version) setTo(res.latest.version);
      if (!res.hasUpdate) return fail(`当前已是最新版本 v${res.currentVersion}`);
      const pkg = res.latest?.pkg;
      if (!pkg) return fail(res.reason || '没有适用于本机的更新包，请改用完整安装包');

      const d = await window.adbApi.downloadUpdate(pkg.url, pkg.sha256);
      if (!alive.current) return;
      if (!d?.ok) return fail(d?.error || '下载更新包失败');
      const info = d.data as UpdateInfo;
      if (!info?.ok) return fail(info?.reason || '下载到的更新包不能用');

      setStep('apply');
      const a = await window.adbApi.applyUpdate();
      if (!alive.current) return;
      if (!a?.ok) return fail(a?.error || '无法开始更新');
      toast('info', '更新已开始', '程序即将退出并替换文件，随后自动重启');
    } catch (e) {
      fail((e as Error).message);
    }
  };

  const cancelDownload = async () => {
    alive.current = false;
    try {
      await window.adbApi.cancelUpdateDownload();
    } catch {
      /* 下载本来就已经结束：忽略 */
    }
    toast('info', '已取消下载');
    onClose();
  };

  const closable = step === 'ask' || step === 'error';
  const pct = dl?.percent ?? 0;
  const notes = (req.notes || '').trim();

  return (
    <div
      className="upd-mask"
      data-update-dialog="1"
      data-update-dialog-step={step}
      onMouseDown={(e) => {
        /* 只在遮罩本身上松手才关：从卡片里拖选文字滑出去不该把对话框关掉 */
        if (e.target === e.currentTarget && closable) onClose();
      }}
    >
      <div
        className="upd-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="upd-title"
        aria-describedby="upd-ver"
      >
        <div className="upd-head">
          <div className="upd-title" id="upd-title">
            {step === 'error' ? '更新没有开始' : step === 'apply' ? '正在更新' : '确认更新'}
          </div>
          <div className="upd-sub">
            {step === 'error'
              ? '没有改动任何文件，可以稍后再试'
              : step === 'apply'
                ? '程序马上退出，替换完文件后自动重启'
                : '更新会关闭程序，替换文件后自动重启'}
          </div>
        </div>

        {/* 版本跨度：这是用户确认前最关键的一条信息，单独一行、字号给足 */}
        <div className="upd-ver" id="upd-ver" data-update-dialog-version="1">
          <span className="upd-ver-old">v{from}</span>
          <span className="upd-ver-arrow" aria-hidden="true">
            →
          </span>
          <span className="upd-ver-new">v{to}</span>
          {req.critical && <span className="upd-ver-tag">重要更新</span>}
        </div>

        {/* 更新说明：有就摊开（最多 5 行内滚），没有就不占位 */}
        {notes && step !== 'error' && (
          <div className="upd-notes" data-update-dialog-notes="1">
            {notes}
          </div>
        )}

        {step === 'download' && (
          <div className="upd-block" data-update-dialog-progress="1">
            <Progress value={pct} />
            <div className="upd-progress-row">
              <span className="upd-dim">
                {dl?.phase === 'verify'
                  ? '正在校验下载内容…'
                  : dl
                    ? `正在下载 ${fmtSize(dl.received)}${
                        dl.total ? ` / ${fmtSize(dl.total)}` : ''
                      }（${pct}%）`
                    : '正在连接更新源…'}
              </span>
              <Button size="sm" variant="ghost" onClick={cancelDownload}>
                取消下载
              </Button>
            </div>
          </div>
        )}

        {step === 'apply' && (
          <div className="upd-block upd-progress-row">
            <Spinner />
            <span className="upd-dim">正在交接给更新助手，请稍候…</span>
          </div>
        )}

        {step === 'error' && (
          <div className="upd-error" data-update-dialog-error="1">
            {why}
          </div>
        )}

        {blocked && step === 'ask' && (
          <div className="upd-error">当前不支持应用内更新：{blocked}。请直接使用完整安装包。</div>
        )}

        <div className="upd-actions">
          {step === 'ask' && (
            <>
              {/* 焦点默认落在「取消」上：更新会重启程序，别让一次误回车把它点掉 */}
              <Button
                autoFocus
                size="sm"
                variant="ghost"
                data-update-dialog-cancel="1"
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-update-dialog-confirm="1"
                onClick={run}
                disabled={!!blocked}
                title={blocked ? '请改用完整安装包' : `从 v${from} 更新到 v${to}`}
              >
                立即更新
              </Button>
            </>
          )}
          {step === 'error' && (
            <>
              <Button size="sm" variant="ghost" data-update-dialog-cancel="1" onClick={onClose}>
                关闭
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-update-dialog-retry="1"
                onClick={() => {
                  setWhy('');
                  setStep('ask');
                }}
              >
                返回重试
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function fmtSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
