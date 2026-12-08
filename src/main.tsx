import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import MirrorBar from './components/MirrorBar';
import MirrorSplash from './components/MirrorSplash';
import MiniWinApp from './components/mini/MiniWinApp';
/*
 * 设计 token 层（UI 2.0 · Step 1）：必须排在 global.css 之前。
 * 它只新增变量、不覆盖 global.css 里的任何已有变量名，所以加载顺序
 * 理论上不影响结果；放前面是为了「先定义 token，再由 global.css 消费」的阅读顺序。
 * 注意它排在最前面，因此**不能**在这里定义与 global.css 同名的变量
 * （--accent / --success / --warn / --danger / --accent-hover），否则后面的
 * 别名化会自引用失效 —— 详见 tokens.css 文件头第 2 条。
 */
import './styles/tokens.css';
import './styles/global.css';
/*
 * 页面样式（UI 2.0 · Step 3.4 由 pages.css 拆出 11 个文件）。
 * 🔴 顺序**不是**随便排的：pages.css 原来 48 个章节的 owner 是交错的
 *    （shared / DevicePage / AppsPage / LogcatPage / SettingsPage 各出现 2~3 次），
 *    按 owner 分组必然重排。已用 scripts/verify-split-cascade.py +
 *    verify-split-conflict.py + verify-split-descendant.py 三级校验确认：
 *    重排跨越的 282 个章节对里，**不存在**「同特异度 + 同属性 + 会命中同一元素」的规则对
 *    （同选择器冲突 0；异选择器冲突 6723 对，经 JSX 类名共现判定后 0 有风险），
 *    因此本顺序与原单文件在层叠上等价。
 * 🔴 仍然统一在 main.tsx import，**不要**改成各 tsx 分别 import ——
 *    逐页 import 会让加载顺序取决于组件树，与原「单文件顺序」不等价，
 *    而本项目多处靠「同级选择器靠加载顺序分胜负」（见下面主题那几段注释）。
 *    toolbox.css / packages.css 是早已存在的独立模式，不在本次拆分范围内。
 */
import './pages/shared.css';
import './pages/DevicePage.css';
import './pages/ToolsPage.css';
import './pages/CommandPage.css';
import './pages/LogsPage.css';
import './pages/AppsPage.css';
import './pages/LogcatPage.css';
import './pages/WeakNetworkPage.css';
import './pages/SettingsPage.css';
import './pages/AutoClickerPage.css';
import './pages/AiPage.css';
/*
 * 主题样式放最后：它要压过 global.css 里的 [data-accent] 变量块，
 * 而两者是同级选择器，只能靠加载顺序分胜负（详见 theme-genshin.css 文件头）。
 * 以后加新主题（比如崩铁）在下面接着排即可。
 */
import './styles/theme-genshin.css';
/*
 * 明日方舟主题（v1.1.17）：白面板 / 近黑侧栏 / 标志蓝 / 全直角。
 * 同样必须排在 global.css 之后（理由同上面那段）。
 */
import './styles/theme-arknights.css';
/*
 * 透明玻璃主题（v1.1.13）：同样必须排在 global.css 之后，理由同上。
 * 它与原神是两套互斥的 data-theme 值，谁后加载不影响对方（永远只有一个命中）。
 */
import './styles/theme-glass.css';
/*
 * 投屏窗口的功能栏（v1.1.22）。
 * 最后一个加载：它要把该窗口的 body 底色整个抹掉（透明小窗），
 * 排在主题之后才压得住 --bg-app 那一层。作用域限定在 [data-win='mirror-bar']，
 * 主窗口不受影响。
 */
import './styles/mirror-bar.css';
/*
 * 投屏启动期间的「正在投屏」提示牌（v1.1.23）。
 * 同样要最后加载：它也要把 body 底色抹掉（透明小窗），作用域 [data-win='mirror-splash']。
 */
import './styles/mirror-splash.css';

// 首屏先按浅色初始化，避免主题属性缺失导致样式闪烁；
// 随后 App 读取持久化设置再覆盖。
document.documentElement.setAttribute('data-theme', 'light');

/*
 * 同一个 bundle 承载四个窗口（v1.1.22 / v1.1.23 / v1.1.28）：
 *   · 默认 → 主界面（HashRouter 里的 App）
 *   · `#/mirror-bar` → 投屏窗口右侧那条悬浮功能栏
 *   · `#/mirror-splash` → 等首帧期间的「正在投屏」提示牌
 *   · `#/mini/<id>` → 页面浮动小窗（v1.1.28 起是独立系统窗口，
 *     由 electron/services/mini-win.ts 建，可以拖到主窗口外面）
 * 后三个都不能套主界面的外壳，所以这里在路由之外直接分流。
 */
const isMirrorBar = window.location.hash.startsWith('#/mirror-bar');
const isMirrorSplash = window.location.hash.startsWith('#/mirror-splash');
/** 小窗：`#/mini/<页面 id>` */
const miniMatch = window.location.hash.match(/^#\/mini\/([A-Za-z0-9_-]+)/);
const miniId = miniMatch ? miniMatch[1] : '';
if (isMirrorBar) document.documentElement.setAttribute('data-win', 'mirror-bar');
if (isMirrorSplash) document.documentElement.setAttribute('data-win', 'mirror-splash');
if (miniId) document.documentElement.setAttribute('data-win', 'mini-win');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isMirrorBar ? (
      <MirrorBar />
    ) : isMirrorSplash ? (
      <MirrorSplash />
    ) : miniId ? (
      /* 包 HashRouter 是为了 MiniViews 里的 useNavigate 不抛错（小窗内实际走 IPC 导航） */
      <HashRouter>
        <MiniWinApp id={miniId} />
      </HashRouter>
    ) : (
      <HashRouter>
        <App />
      </HashRouter>
    )}
  </React.StrictMode>,
);
