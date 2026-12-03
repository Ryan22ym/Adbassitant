import { useEffect, useState } from 'react';
import type React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sidebar, Header, ToastHost, DevicePicker } from './components/layout';
import DragInstallHost from './components/DragInstallHost';
import UpdateDialog from './components/UpdateDialog';
import MiniWindowHost from './components/mini/MiniWindowHost';
import { useApp } from './store/app';
import { toHexColor, dimOver } from './lib/color';
import { applyCustomAccent, clearCustomAccent, customAccentApplies } from './lib/accent-custom';
import { useUpdateWatcher } from './lib/update-watch';
import { IPC } from '@shared/types';
import type { UpdateResult, AabSigningInfo, CrashReportMeta, CrashWatchStatus, NavAdvancedState, SharedUiState } from '@shared/types';
import type { UiConf } from '@shared/ui-conf';

import DevicePage from './pages/DevicePage';
import MirrorPage from './pages/MirrorPage';
import ToolsPage from './pages/ToolsPage';
import ToolboxPage from './pages/ToolboxPage';
import AppsPage from './pages/AppsPage';
import LogcatPage from './pages/LogcatPage';
import WeakNetworkPage from './pages/WeakNetworkPage';
import AutoClickerPage from './pages/AutoClickerPage';
import CommandPage from './pages/CommandPage';
import LogsPage from './pages/LogsPage';
import AiPage from './pages/AiPage';
import SettingsPage from './pages/SettingsPage';

const PAGE_META: Record<string, { title: string; desc: string }> = {
  '/': { title: '设备', desc: '查看设备状态与详细信息' },
  '/mirror': { title: '投屏', desc: '通过 scrcpy 实时投屏并控制设备' },
   '/tools': { title: '常用工具', desc: '截图、录屏、分辨率、应用安装与文件管理' },
  /* 工具箱顶栏不写描述：左侧清单里每个工具都带一行说明，再写一句就是重复 */
  '/toolbox': { title: '工具箱', desc: '' },
  // 以下这些页面顶栏描述也是废话，一并去掉（标题本身已说明用途）
  '/apps': { title: '应用管理', desc: '' },
  '/logcat': { title: '实时 Logcat', desc: '' },
  '/weaknet': { title: '弱网模拟', desc: '' },
  // 连点器页的顶栏描述去掉了（用户反馈这句是废话）：标题「自动连点器」已经说清楚了
  '/clicker': { title: '自动连点器', desc: '' },
  '/command': { title: '命令终端', desc: '' },
  '/logs': { title: '运行日志', desc: '实时查看操作记录并一键导出' },
  '/ai': { title: 'AI 助手', desc: '' },
  '/settings': { title: '设置', desc: '' },
};

/**
 * 页面清单（v1.1.28 keep-alive）。
 *
 * 🔴 为什么把路由表搬到一个模块级常量，而不是继续写 <Routes>：
 *    页面现在**只挂载一次、之后常驻**（切走只是隐藏）。React Router 的
 *    <Routes> 每次切换都会卸载旧元素、挂载新元素 —— 那会把页面里的 useState
 *    全部销毁，表现就是用户说的「弱网设好参数，切去设备页再回来又回到默认」。
 *
 * 顺序 = DOM 顺序，也就是叠层顺序（后渲染的压在上面）。
 * 活动页另有 z-index，不依赖这个顺序，但保持稳定可以让「同一次切换」的
 * 绘制顺序可预测。
 */
const PAGES: { path: string; el: React.ReactNode }[] = [
  { path: '/', el: <DevicePage /> },
  { path: '/mirror', el: <MirrorPage /> },
  { path: '/tools', el: <ToolsPage /> },
  { path: '/toolbox', el: <ToolboxPage /> },
  { path: '/apps', el: <AppsPage /> },
  { path: '/logcat', el: <LogcatPage /> },
  { path: '/weaknet', el: <WeakNetworkPage /> },
  { path: '/clicker', el: <AutoClickerPage /> },
  { path: '/command', el: <CommandPage /> },
  { path: '/logs', el: <LogsPage /> },
  { path: '/ai', el: <AiPage /> },
  { path: '/settings', el: <SettingsPage /> },
];

/**
 * 页面上的全屏遮罩（有视觉色彩的那些）。
 *
 * 白名单而不是「所有 fixed 全屏层」：.qa-mask（纯透明点击拦截）和 .qa-menu（局部菜单）
 * 也是 fixed，但它们不是遮罩，不该让标题栏跟着变暗。
 */
const SCRIM_SEL = '.install-mask, .qa-dialog-mask, .upd-mask';

/**
 * 读当前页面上全屏遮罩的实际底色与透明度（没有则返回 null）。
 *
 * 只认白名单里的两种遮罩（安装弹窗 / 快捷动作配置弹层）—— 不用「找出所有
 * fixed 全屏层」那种通用写法：菜单、下拉这类局部浮层也是 fixed，
 * 但它们不是遮罩，不该让标题栏跟着变暗。
 */
function readScrim(): { color: string; alpha: number } | null {
  const els = document.querySelectorAll(SCRIM_SEL);
  for (const el of Array.from(els)) {
    const bg = getComputedStyle(el).backgroundColor;
    const parts = bg
      .replace(/^rgba?\(|\)$/gi, '')
      .split(/[,\s/]+/)
      .filter(Boolean);
    if (parts.length < 3) continue;
    const alpha = parts.length >= 4 ? parseFloat(parts[3]) : 1;
    if (!(alpha > 0)) continue;
    const color = toHexColor(`rgb(${parts[0]}, ${parts[1]}, ${parts[2]})`);
    if (!/^#[0-9a-f]{6}$/.test(color)) continue;
    return { color, alpha };
  }
  return null;
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const setDevices = useApp((s) => s.setDevices);
  const appendLog = useApp((s) => s.appendLog);
  const setMirror = useApp((s) => s.setMirror);
  const setSettings = useApp((s) => s.setSettings);
  const setUiConf = useApp((s) => s.setUiConf);
  const applyTheme = useApp((s) => s.applyTheme);
  const setLogs = useApp((s) => s.setLogs);
  // 标题栏配色要跟着这两个走（见下面同步给主进程的 effect）
  const theme = useApp((s) => s.theme);
  const accent = useApp((s) => s.accent);
  /*
   * 自定义主题色（v1.1.14）：色值一变、或浅深模式一变，整套派生变量都要重算。
   * 它是内联变量（不是 CSS 块），所以必须有一处**唯一**的地方负责写 / 清，
   * 就是下面那个 effect —— 任何别处都别再动这十几个变量。
   */
  const accentCustom = useApp((s) => s.accentCustom);
  /* 玻璃主题的底图（v1.1.14）：模式（壁纸 / 主题色，互斥）+ 抓回来的壁纸 */
  const glassBackdrop = useApp((s) => s.glassBackdrop);
  const glassWall = useApp((s) => s.glassWall);
  /*
   * 🔴 设置是否已经从主进程读回来。没读回来之前 theme 只是 store 的出厂值
   *    'light'，不是用户真实的选择 —— 这段时间**绝不能**把 theme 通知给主进程
   *    的 setGlass（跨玻璃形态会触发重建窗口），否则启动时会
   *    「先按 light 重建一次 → 设置到了再按 glass 重建一次」地闪个不停。
   */
  const settingsReady = useApp((s) => s.settings !== null);
  // 当前页面上有没有全屏遮罩（弹窗变暗时右上角系统按钮区要跟着一起压暗）
  const [scrimActive, setScrimActive] = useState(false);

  /*
   * 在线更新的常规检测：启动时一次 + 按设置的间隔轮询（v1.1.15）。
   * 放在这里而不是塞进下面那段初始化 effect：它依赖当前路由（在设置页要让位给
   * UpdatePanel 自己的检查），而那段 effect 的依赖是空的。
   */
  useUpdateWatcher();

  /* 初始化：读取设置、订阅推送（仅执行一次） */
  useEffect(() => {
    let alive = true;

    (async () => {
      /*
       * 更新握手必须尽早发出：更新助手正靠「健康标记」判断新版是不是真的起来了
       * （主进程活着但白屏也算失败），等超时就会自动回滚。
       * 所以这里只发起、不await，等其它初始化跑完再收结果。
       */
      const handshake = window.adbApi.updateHandshake();

      /*
       * 界面配置（Conf/*.json）先取。
       *
       * 侧栏顺序、工具页标签、各页功能块的默认展开收起都由它决定 ——
       * store 的初值是出厂默认，所以没改过配置的用户这里拿到的是同一份，界面不抖；
       * 改过配置的用户会看到一次「按出厂布局画完 → 切到自己的布局」，启动瞬间可以接受。
       */
      const confRes = await window.adbApi.getUiConf();
      if (alive && confRes?.ok && confRes.data) {
        setUiConf(confRes.data as UiConf);
      }

      /*
       * 导航增强开关（v1.1.27）。
       *
       * 这次 IPC 同时承担「启动即解析」：主进程会把 settings.json 与
       * Conf/features.json 对齐后缓存本次进程的生效值，之后改开关只落盘、
       * 不改变这里拿到的 effective —— 所以「重启生效」是真的。
       * 放在设置之前取：侧栏要按 effective 决定渲不渲染拖拽形态，越早越少闪。
       */
      const navAdv = await window.adbApi.navAdvanced();
      if (alive && navAdv?.ok && navAdv.data) {
        useApp.getState().setNavAdvanced(navAdv.data as NavAdvancedState);
      }

      const res = await window.adbApi.getSettings();
      if (alive && res.ok && res.data) {
        setSettings(res.data);
      } else {
        applyTheme('light');
      }

      /*
       * 把主进程持久化的 AAB 签名配置同步进 store —— 必须在启动时做，不能只靠签名面板。
       *
       * 安装链路读的就是 store 里这份（src/lib/install.ts: `options.signing ?? st.installSigning`），
       * 而 store 的初始值是写死的 { mode: 'bundled-debug' }。以前只有「打开安装页 + 选中 AAB」
       * 才会挂载 SigningPanel 去同步后端配置，于是「把包拖到窗口直接装」这条高频路径
       * 永远拿初始值去装 —— 后端的正式签名根本没机会生效。
       * 表现就是：装完 AAB 后应用能跑，但三方登录（按「包名+签名」校验）当场报
       * Invalid key hash，而用户完全看不出是安装器换了签名。
       */
      const signRes = await window.adbApi.aabSigning();
      if (alive && signRes?.ok && signRes.data) {
        const cfg = (signRes.data as AabSigningInfo).config;
        useApp.getState().setInstallSigning({
          mode: cfg.mode,
          keystorePath: cfg.keystorePath,
          storePass: cfg.storePass,
          keyPass: cfg.keyPass,
          keyAlias: cfg.keyAlias,
        });
      }

      const logRes = await window.adbApi.getAllLogs();
      if (alive && logRes.ok && logRes.data) {
        setLogs(logRes.data);
      }

      /*
       * 崩溃分析报告（v1.1.14）：启动时把索引与监听状态拉一次。
       * 必须在这里拉 —— 侧栏红点靠 crashUnread，不先取一次的话，
       * 「程序重启后仍有未读报告」这种最常见的情况反而不会亮。
       */
      const repRes = await window.adbApi.crashReports();
      if (alive && repRes?.ok && repRes.data) {
        useApp.getState().setCrashReports(repRes.data as CrashReportMeta[]);
      }
      const cwRes = await window.adbApi.crashWatchStatus();
      if (alive && cwRes?.ok && cwRes.data) {
        useApp.getState().setCrashStatus(cwRes.data as CrashWatchStatus);
      }

      const mirrorRes = await window.adbApi.mirrorStatus();
      if (alive && mirrorRes.ok && mirrorRes.data) {
        setMirror(mirrorRes.data);
      }

      // 首屏主动扫一次设备
      const devRes = await window.adbApi.listDevices();
      if (alive && devRes.ok && devRes.data) {
        useApp.getState().setDevices(devRes.data);
      }

      // 收更新结果：成功 / 失败已回滚 / 上次没走完
      const up = await handshake;
      if (alive && up?.ok && up.data) {
        const r = up.data as UpdateResult;
        const st = useApp.getState();
        if (r.ok) {
          st.toast('success', `已更新到 v${r.to ?? '新版本'}`, '文件已替换完成，本次为更新后的首次启动');
        } else if (r.rolledBack) {
          st.toast('error', '更新失败，已自动回滚', r.error ?? '');
        } else {
          st.toast('warn', '更新未完成', r.error ?? '');
        }
      }

      /*
       * 在线更新的常规检测（v1.1.15）。
       *
       * 以前这里是「启动 8 秒后查一次，之后再没有人查」，现在整条逻辑搬进
       * lib/update-watch.ts 的 useUpdateWatcher（启动一次 + 按配置的间隔轮询，
       * 设置页不轮询）。挪出去还有个原因：它要读当前路由，
       * 写在 App 的初始化 effect 里会跟着 location 变化重跑整段初始化。
       */
    })();

    /* 订阅主进程推送 */
    const offLog = window.adbApi.on(IPC.PUSH_LOG, (e) => useApp.getState().appendLog(e));
    const offDevice = window.adbApi.on(IPC.PUSH_DEVICE_CHANGED, (d) =>
      useApp.getState().setDevices(d),
    );
    const offMirror = window.adbApi.on(IPC.PUSH_MIRROR_STATUS, (s) => useApp.getState().setMirror(s));
    const offRecord = window.adbApi.on(IPC.PUSH_RECORD_STATUS, (r) => {
      const st = useApp.getState();
      if (r.status === 'done') {
        st.toast('success', '录屏已完成', r.outputPath);
        st.setRecord(null);
      } else if (r.status === 'error') {
        st.toast('error', '录屏出错');
        st.setRecord(null);
      } else {
        st.setRecord(r);
      }
    });

    /*
     * 崩溃自动分析（v1.1.14）两条推送。
     *
     * PUSH_AI_CRASH_REPORT：报告写完了。这里既要点亮侧栏红点（pushCrashReport 内部
     * 未读数 +1），也要弹一次 toast —— 用户那时多半正盯着别的页面，不给提示的话
     * 「红点亮了」很容易被忽略，而这份报告的价值就在于第一时间被看到。
     *
     * PUSH_AI_CRASH_STATUS：监听器状态变化（谁在监听 / 开关开没开）。
     * 页面上的状态条靠它，不轮询。
     */
    const offCrashReport = window.adbApi.on(IPC.PUSH_AI_CRASH_REPORT, (r: CrashReportMeta) => {
      const st = useApp.getState();
      st.pushCrashReport(r);
      st.toast('error', '检测到应用闪退，分析报告已生成', r?.summary || r?.packageName || '');
    });
    const offCrashStatus = window.adbApi.on(IPC.PUSH_AI_CRASH_STATUS, (s: CrashWatchStatus) =>
      useApp.getState().setCrashStatus(s),
    );

    /*
     * 小窗 → 主窗口的两条通道（v1.1.28）。
     *
     * ① PUSH_NAV_TO：小窗里点「打开完整页面」，主进程把目标路径发过来，
     *    主窗口负责真正导航 —— 小窗自己不持有路由表，改自己的 hash 只会
     *    把那扇小窗变成第二份主界面。
     * ② PUSH_UI_SHARED：小窗里换了设备 / 主题，这边要跟着变。
     *    直接 setState 而不是调 setCurrentSerial —— 后者会再上报一次，
     *    虽然主进程做了等值闸门，但少一次往返更干净。
     */
    const offNav = window.adbApi.on(IPC.PUSH_NAV_TO, (path: string) => {
      if (typeof path === 'string' && path.startsWith('/')) navigate(path);
    });
    const offShared = window.adbApi.on(IPC.PUSH_UI_SHARED, (s: SharedUiState) => {
      if (!s) return;
      const st = useApp.getState();
      if (typeof s.currentSerial === 'string' && s.currentSerial !== st.currentSerial) {
        useApp.setState({ currentSerial: s.currentSerial });
      }
    });

    return () => {
      alive = false;
      offLog();
      offDevice();
      offMirror();
      offRecord();
      offCrashReport();
      offCrashStatus();
      offNav();
      offShared();
    };
    // 仅在挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const meta = PAGE_META[location.pathname] || PAGE_META['/'];

  /*
   * 当前活动页（未知路径回落设备页，与上面的 meta 同一套判定）。
   *
   * 🔴 mounted 只增不减：某个页面第一次被打开时挂载，之后**永远保持挂载**。
   *    这正是「切出去再回来，弱网参数 / 日志过滤器 / 命令历史都还在」的实现 ——
   *    页面的 useState 与定时器不再被路由切换销毁，设备侧的长任务也继续跑。
   *    不一次性全量挂载是为了启动速度：12 个页面同时初始化会各发一轮 IPC。
   */
  const activePath = PAGE_META[location.pathname] ? location.pathname : '/';
  const [mountedPaths, setMountedPaths] = useState<string[]>([activePath]);

  useEffect(() => {
    setMountedPaths((prev) => (prev.includes(activePath) ? prev : [...prev, activePath]));
  }, [activePath]);

  /*
   * 盯着页面上有没有全屏遮罩，供下面那个标题栏配色的 effect 用。
   *
   * 用 MutationObserver 而不是让每个遮罩组件自己上报：遮罩散在几个组件里
   * （.install-mask 两处、.qa-dialog-mask 一处），将来再加一个就得记得补一行，
   * 漏了又是一块「白补丁」。这里统一盯 body，且**只在进出变动里真的出现了遮罩元素时**
   * 才查一次 DOM —— logcat 那种高频刷 DOM 的页面不会被这段拖慢。
   */
  useEffect(() => {
    const sync = () => {
      const next = !!document.querySelector(SCRIM_SEL);
      setScrimActive((prev) => (prev === next ? prev : next));
    };
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const node of [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]) {
          if (node.nodeType !== 1) continue;
          const el = node as Element;
          // 遮罩通常就是被插入/移除的那个元素；带一层 querySelector 兜底，
          // 免得将来有人把它包进别的容器里（Fragment 不产生节点，不影响）。
          if (el.matches(SCRIM_SEL) || (el.firstElementChild && el.querySelector(SCRIM_SEL))) {
            sync();
            return;
          }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    sync();
    return () => mo.disconnect();
  }, []);

  /*
   * 自定义主题色（v1.1.14）：把「一个色值」展开成整套界面变量。
   *
   * 🔴 这里是**唯一**写 / 清那十几个内联变量的地方（lib/accent-custom.ts 负责算）。
   *    之所以要挂在 theme 上：同一支色在浅色与深色下是**两套**派生值
   *    （浅色往下压明度、深色往上抬），只依赖 accent 的话，
   *    「选好自定义粉 → 切深色」会留在浅色那套值上，在白字黑底里发暗。
   *
   * 🔴 不是 'custom' 时必须**清掉**内联覆盖：内联变量优先级高于任何 CSS 选择器，
   *    不清的话从「自定义」切回「苍穹」会看到侧栏还是粉的、按钮已经蓝了。
   *
   * 🔴🔴 theme 是原神 / 透明玻璃时**同样要清**，哪怕 accent 还是 'custom'
   *    （见 customAccentApplies 的注释）：这两套主题的配色是固定写在
   *    :root[data-theme='…'] 上的，内联值会整片盖掉 —— 典型症状就是
   *    「切到原神主题后左侧栏还是自定义色那套淡色，右边卡片已经是深靛蓝」。
   *    色值仍留在 store 里，切回浅/深色会自动恢复。
   *
   * 🔴🔴 这个 effect 的位置**必须在「标题栏配色」那个 effect 之前**：
   *    那边是读 .titlebar 的 computed backgroundColor 回传给主进程的，
   *    而 React 按声明顺序跑 effect —— 排在后面前者读到的还是改色前的旧值，
   *    表现就是「换了自定义色，右上角三个按钮的区域还是旧色」。
   */
  useEffect(() => {
    if (accent === 'custom' && customAccentApplies(theme)) {
      applyCustomAccent(accentCustom, theme === 'dark');
    } else {
      clearCustomAccent();
    }
  }, [accent, accentCustom, theme]);

  /*
   * 标题栏配色跟随主题。
   *
   * 窗口是 titleBarStyle:'hidden'（见 electron/main.ts）：顶部那条整宽色带由页面自己画
   * （.titlebar，底色 = --bg-titlebar，侧栏色与内容区色混出的第三档），
   * 但右上角那三个系统按钮所在区域只能由主进程设置，所以要把渲染色回传。
   *
   * 🔴 取的是 .titlebar 的 computed backgroundColor，**不是** --bg-titlebar 变量：
   * 那个变量是 color-mix() 表达式，getPropertyValue 拿到的是没求值的式子；
   * 而元素的 backgroundColor 是浏览器算完的色（可能长成 `color(srgb 0.9 …)`），
   * 还要再经 toHexColor 归一成 #rrggbb —— 主进程只认这一种写法。
   * 配色表的唯一来源仍然只有 src/styles/global.css。
   *
   * 🔴 符号色单独走 --titlebar-symbol，**不再直接用 --text-primary**：
   * --text-primary 是给内容区配的，标题栏底色与内容区**不一定同明暗** ——
   * 原神主题就是「米白内容区 + 深靛蓝标题栏」，拿内容区的深墨字去画窗口按钮
   * 等于隐形（用户反馈「右上角那几个看不清」就是这个）。
   * 该变量的默认值仍是 --text-primary，所以浅色/深色/各主题色行为不变。
   */
  useEffect(() => {
    const bar = document.querySelector('.titlebar') as HTMLElement | null;
    const cs = getComputedStyle(document.documentElement);
    const base = toHexColor(bar ? getComputedStyle(bar).backgroundColor : '');
    if (!/^#[0-9a-f]{6}$/.test(base)) return;
    /*
     * 两道兜底：新变量可能没定义（老版本 CSS），也可能定义成了不可解析的表达式。
     * 无论哪种都退回 --text-primary —— 拿不到合法 #rrggbb 就绝不往下传，
     * 主进程会整条 setTitleBarOverlay 抛错跳过，反而把按钮留在上一个主题的颜色上。
     */
    const fallback = cs.getPropertyValue('--text-primary').trim();
    let symbolBase = toHexColor(cs.getPropertyValue('--titlebar-symbol').trim() || fallback);
    if (!/^#[0-9a-f]{6}$/.test(symbolBase)) symbolBase = toHexColor(fallback);

    /*
     * 有全屏遮罩时，连右上角那块系统按钮区一起压暗。
     *
     * 它会「亮」是因为：titleBarOverlay 由主进程画在渲染内容之外，
     * 页面上的 .install-mask 之类盖不到它 —— 弹窗一出，整屏都暗了，只有右上角
     * 还是原色，像贴了块高亮补丁（用户反馈的正是这个）。
     * 盖不住就反过来算：按遮罩的实际色与透明度求出「被盖住后」的颜色再回传。
     * 🔴 遮罩色/透明度从遮罩元素的计算样式里现读（不在这里抄一份常量），
     *    免得以后改了 CSS 两边不同步。
     */
    const scrim = scrimActive ? readScrim() : null;
    const color = scrim ? dimOver(base, scrim.color, scrim.alpha) : base;
    const symbolColor =
      scrim && /^#[0-9a-f]{6}$/.test(symbolBase)
        ? dimOver(symbolBase, scrim.color, scrim.alpha)
        : symbolBase;

    void window.adbApi.setTitlebar({ color, symbolColor });
    /*
     * 🔴 依赖里有 accentCustom：自定义主题色改的是**内联变量**，改了之后
     *    --bg-titlebar（= color-mix(侧栏色, 内容区色)）跟着变，
     *    主进程那份标题栏底色必须重算重传，否则右上角按钮区还是旧色。
     */
  }, [theme, accent, accentCustom, scrimActive]);

  /*
   * 透明玻璃主题：底图（v1.1.14 起分两种模式，**互斥**）。
   *
   * 🔴 为什么不再走系统 Acrylic（v1.1.13 改动的核心）：
   *    原方案指望 `backgroundMaterial:'acrylic'` 让真实桌面透上来并被系统磨砂。
   *    但 Electron 在 **Windows 10 上不渲染 Acrylic**（上游 issue #48440，内部用的是
   *    Win11 接口、没有 Win10 回落）；而一旦窗口 transparent:true，
   *    CSS 的 backdrop-filter 也会一起失效（页面背后是空的，没东西可采样）。
   *    ⇒ 两套模糊全死：壁纸原样清晰透出，模糊滑杆怎么拖都没反应。
   *
   *    现改为「模拟玻璃」：主进程提供底图（壁纸文件 / 整屏截图兜底），
   *    铺成本页面最底层的 `.glass-backdrop`。于是：
   *      · 底图真实存在（不是编造的假色块）；
   *      · backdrop-filter 背后有实底 ⇒ 模糊滑杆真正生效；
   *      · 不依赖系统私有接口，Win10 / Win11 表现一致。
   *
   * 🔴 两种底图模式（v1.1.14，用户要求互斥）：
   *      wallpaper 壁纸  → 走上面的抓取路径，铺真实桌面壁纸
   *      tint      主题色 → **完全不抓壁纸**（省掉几百毫秒的截图/读文件），
   *                        底图由 CSS 按 data-glass-tint 现画一张低饱和渐变
   *    所以「切到主题色模式后不能再使用壁纸」不只是界面上禁用一个按钮 ——
   *    这里连抓取这一步都不再发生（状态层也把 glassWall 清成了 null）。
   *
   * ⚠️ 计时：必须先有底图、再让面板去糊它。抓取是异步的，抓不到（null）时
   *    CSS 会退回纯色底，不阻塞界面、也不白屏。
   * 🔴 只抓一次并在 store 里缓存：每次切主题都重抓要几百毫秒，切主题会明显卡顿。
   *    桌面换了怎么办？设置页有「重新读取桌面壁纸」，或者重启程序。
   */
  useEffect(() => {
    /*
     * 🔴 设置没读回来之前不要调 setGlass：此时 theme 是 store 出厂值 'light'，
     *    如果用户真实主题是玻璃，这次调用会在主进程触发「按非玻璃形态重建」，
     *    等设置到了又一次「按玻璃重建」—— 每次重建重新挂载本组件，无限闪窗。
     *    主进程建窗时已经按落盘的主题形态建好了，这里的首次同步本来就是冗余的。
     */
    if (!settingsReady) return;
    // 主进程那边只负责窗口底色的明暗（Acrylic 已移除），幂等，随手同步即可
    void window.adbApi?.setGlass(theme === 'glass');
    if (theme !== 'glass') return;
    // 主题色模式：底图全部交给 CSS（--g-tint-bg），一张图都不抓
    if (glassBackdrop === 'tint') return;
    // 壁纸已有缓存就不重复抓（重新读取在设置页手动触发）
    if (glassWall) return;
    void useApp.getState().loadGlassWall();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, settingsReady, glassBackdrop, glassWall]);

  /*
   * 玻璃主题下窗口是无边框的，系统标题栏与它自带的最小化/最大化/关闭按钮
   * **全部消失** —— 右上角那三个 macOS 风格圆点由渲染层自绘（见下面的
   * .window-lights），点击后回调主进程执行真实动作。
   *
   * 只在玻璃主题渲染它们：普通主题仍用系统按钮，多画三个圆点是多余的。
   */
  const isGlass = theme === 'glass';

  /*
   * 明日方舟主题的「底纹层」（v1.1.17 悬浮化改造）。
   *
   * 和玻璃主题的 .glass-backdrop 同一个套路、同一条硬约束：
   *   · `position:fixed; inset:0; z-index:-1` —— 铺满视口、压在 .app-shell 内容之下；
   *   · **必须是页面内真实 DOM 元素**，不能是 .app-shell 的 CSS background-image
   *     —— 半透明面板的 backdrop-filter 只采样「页面内、自己背后已绘制的像素」，
   *       祖先的 CSS 背景图不算（这个坑在玻璃主题里踩过一次，见 MEMORY）。
   *
   * 区别：玻璃那边是主进程抓来的真实桌面（IPC 送进来），这边**全部由 CSS 画**
   * （网格 / 光晕 / 斜纹 / 噪点），不需要主进程配合，也不需要 IPC。
   *
   * 没有它，面板就是「半透明压在纯色上」，等于把纯色刷淡一档 —— 悬浮感是假的。
   */
  const isArknights = theme === 'arknights';

  return (
    <div className="app-shell">
      {/*
        玻璃主题的「底图层」—— 页面内最底的一层（v1.1.13 起，v1.1.14 分两种模式）。

        🔴 它是整个玻璃效果的地基，位置和层级都不能动：
          · `position:fixed; inset:0` → 铺满视口，不受任何容器滚动影响；
          · `z-index:-1` → 压在 .app-shell 的所有内容之下，但它们仍能 backdrop-filter 到它；
          · 它**必须是页面内的真实 DOM 元素**，不能是 CSS background-image：
            backdrop-filter 只能采样「页面内、自己背后的像素」，CSS 背景图不算。

        🔴 两种模式**同一个元素**，只换背景（见 theme-glass.css）：
          · 壁纸模式 → style 里给 backgroundImage（主进程抓来的真实桌面）
          · 主题色模式 → 加 .glass-tint 这个 class，背景取 CSS 变量 --g-tint-bg
          不分成两个元素，是为了切换模式时「背后永远有底」—— 面板的 backdrop-filter
          在切换那一帧采到空的话，整屏会闪一下。

        ⚠️ 底图还没准备好（抓取中 / 抓失败）时不渲染它 —— 此时窗口底色是深色
           （见主进程 applyGlassWindow），不会闪白。
      */}
      {isGlass && (glassBackdrop === 'tint' || glassWall) && (
        <div
          className={`glass-backdrop${glassBackdrop === 'tint' ? ' glass-tint' : ''}`}
          style={
            glassBackdrop === 'tint' ? undefined : { backgroundImage: `url(${glassWall})` }
          }
          aria-hidden="true"
        />
      )}

      {/*
        明日方舟主题的底纹层。内容全在 theme-arknights.css 的 .ark-backdrop 里，
        这里只负责「存在」—— 它不在的时候（主题切走）整层直接被移除，
        不留一个空盒子占着负 z-index（那会让玻璃主题的层序判断变复杂）。
      */}
      {isArknights && <div className="ark-backdrop" aria-hidden="true" />}

      {/*
        自绘标题栏。窗口已经没有系统标题栏了，这一条既提供底色（跟着主题色走），
        也是拖窗口 / 双击最大化的地方（-webkit-app-region: drag 在 CSS 里）。
        整条同色、内部不放任何元素 —— 原来那两段（侧栏宽的一段 + 剩余一段）
        是为了让侧栏竖线通到窗口顶，现在不需要了，竖线留着反而像多出来的分割线。
      */}
      <div className="titlebar">
        {isGlass && (
          <div className="window-lights">
            <button
              type="button"
              className="window-light min"
              title="最小化"
              aria-label="最小化"
              onClick={() => void window.adbApi?.winMinimize()}
            />
            <button
              type="button"
              className="window-light max"
              title="最大化"
              aria-label="最大化"
              onClick={() => void window.adbApi?.winToggleMax()}
            />
            <button
              type="button"
              className="window-light close"
              title="关闭"
              aria-label="关闭"
              onClick={() => void window.adbApi?.winClose()}
            />
          </div>
        )}
      </div>

      <div className="app-body">
        <Sidebar />
        <div className="main">
          <Header
            title={meta.title}
            desc={meta.desc}
            actions={location.pathname !== '/' ? <DevicePicker compact /> : undefined}
          />
          {/*
            页面容器（v1.1.28 keep-alive）。

            🔴 这里不再用 <Routes>：路由切换会卸载页面组件，页面里的 useState
               随之销毁 —— 那正是「弱网设好参数、切去设备页再回来又回默认」的根因。
               现在改成：**访问过的页面全部常驻**，只有当前页可见（.is-active），
               其余用 visibility:hidden 藏起来 —— 不用 display:none，因为那会
               让元素失去布局、把每个页面各自的滚动位置一并重置。

            隐藏页保留在 DOM 里，它的定时器 / 订阅 / 设备侧长任务继续运行，
            所以「切出去就停」的东西现在能保持后台运行；切回来直接看到原状态。
          */}
          <div className="page-stack" data-page-stack="1">
            {PAGES.filter((p) => mountedPaths.includes(p.path)).map((p) => {
              const active = p.path === activePath;
              return (
                <div
                  key={p.path}
                  className={`page${active ? ' is-active' : ' is-idle'}`}
                  data-page={p.path}
                  aria-hidden={active ? undefined : true}
                >
                  <div className="page-inner">{p.el}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {/* 整窗拖放安装 + 安装进度弹窗（拖放区无法做在 scrcpy 的原生投屏窗口上） */}
      <DragInstallHost />
      {/* 浮动小窗（v1.1.27）：开关关着时整层不渲染，见 MiniWindowHost */}
      <MiniWindowHost />
      {/*
        「确认更新」对话框（v1.1.31）。挂在应用根、由 store 的 updateFlow 驱动：
        左下角卡片与设置页两个入口打开的必须是同一个组件，行为才可能一致。
      */}
      <UpdateDialog />
      <ToastHost />
    </div>
  );
}
