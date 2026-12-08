import type { ReactNode } from 'react';
import type { QuickActionKind } from '@shared/types';

/**
 * 图标集（内联 SVG，无外部依赖）
 * ============================================================
 * 全应用唯一图标源。新增图标**必须**遵守以下规格，否则会与现有界面不搭：
 *   - 画布 24×24，`viewBox="0 0 24 24"`
 *   - 纯描边：`fill="none"` + `stroke="currentColor"`（不写死颜色）
 *   - 线宽走 CSS 变量：`style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}`
 *     （UI 2.0 · Step 3.3 光学尺寸分级：容器越大线越细，见 tokens.css 的
 *      --icon-stroke-lg/md/sm 与各容器规则）
 *     🔴 必须用 `style` 而不是 `strokeWidth="..."` 属性 —— JSX 属性是字符串，
 *        不解析 var()；写 `strokeWidth="var(--icon-stroke)"` 会整串当字面量。
 *     端点/拐角一律 round
 *   - **不在 svg 上写 width/height** —— 尺寸由外层 CSS 决定
 *     （`.nav-icon svg` / `.icon-btn svg` / `.qa-icon svg` …）
 *   - 兜底值 1.8 是为了在 13–17px 的实际显示尺寸下仍然清晰；
 *     若某个图标线条过密，宁可**减笔画**，不要加大线宽
 *
 * 语义约定：颜色由外层 CSS 的 `color` 决定，所以 hover / danger / 选中态
 * 全部自动跟色，图标本身不需要任何状态。
 *
 * 📌 三个导出对象（**不是重复键**，各有用途）：
 *   - `Icon`        36 个：导航 / 顶栏 / 通用按钮
 *   - `ActionIcon`  13 个：QuickActionKind 一一对应（快捷动作）
 *   - `StepIcon`    连点器步骤图标，其中 screenshot / shell / launch
 *                   **故意**复用 ActionIcon 的同一份 SVG（保持视觉一致）
 */

/* ------------------------------------------------------------------ */
/* 通用图标（导航、顶栏、通用按钮）                                     */
/* ------------------------------------------------------------------ */

export const Icon = {
  device: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="6" y="2.5" width="12" height="19" rx="3" />
      <path d="M10.5 5.5h3" strokeLinecap="round" />
    </svg>
  ),
  mirror: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
      <path d="M8 20.5h8M12 17v3.5" strokeLinecap="round" />
    </svg>
  ),
  tools: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M14.7 6.3a4 4 0 105.4 5.4l-9.1 9.1a2.6 2.6 0 01-3.7-3.7l9.1-9.1z"
        strokeLinejoin="round"
      />
    </svg>
  ),
  /**
   * 工具箱（v1.1.25）：箱体 + 提手 + 中间那道锁扣。
   *
   * 刻意与「常用工具」的扳手区分开：那枚是**对设备做的事**，这枚是**离线小工具**。
   * 加一条中缝是因为只画方箱 + 提手在 17px 下会读成「包」或「公文包」。
   */
  toolbox: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="2.6" y="8.4" width="18.8" height="11.8" rx="2.4" />
      <path d="M8.6 8.4V6.6a2 2 0 012-2h2.8a2 2 0 012 2v1.8" strokeLinejoin="round" />
      <path d="M9.2 13.6h5.6" strokeLinecap="round" />
    </svg>
  ),
  /** 时钟（工具箱 → 时间戳转换） */
  clock: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 6.9V12l3.5 2.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  /** 井号（工具箱 → MD5）：两条竖线穿过两条横线，是「摘要/编码」类功能最通用的记号 */
  hash: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M9.7 3.6L7.7 20.4M16.3 3.6l-2 16.8" strokeLinecap="round" />
      <path d="M3.9 8.7h16.2M3.3 15.3h16.2" strokeLinecap="round" />
    </svg>
  ),
  terminal: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
      <path d="M7 9.5l3 2.5-3 2.5M13 15h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  log: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M5 3.5h9l5 5v12a1 1 0 01-1 1H5a1 1 0 01-1-1v-16a1 1 0 011-1z" strokeLinejoin="round" />
      <path d="M14 3.5v5h5M8 13h8M8 17h5" strokeLinecap="round" />
    </svg>
  ),
  apps: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.8" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8" />
    </svg>
  ),
  /** 文件夹（安装包管理的「在资源管理器中定位」用） */
  folder: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M3 6.5a2 2 0 012-2h3.6a2 2 0 011.6.8l1 1.4H19a2 2 0 012 2v9.8a2 2 0 01-2 2H5a2 2 0 01-2-2v-12z"
        strokeLinejoin="round"
      />
    </svg>
  ),
  logcat: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
      <path d="M6.5 9h2M6.5 12.5h6M6.5 16h3.5" strokeLinecap="round" />
      <path d="M16 9h1.5M16 12.5h1.5M16 16h1.5" strokeLinecap="round" />
    </svg>
  ),
  weaknet: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M12 20v-4.5" strokeLinecap="round" />
      <path d="M8.5 12.5a5 5 0 017 0" strokeLinecap="round" />
      <path d="M5.5 9a9.5 9.5 0 0113 0" strokeLinecap="round" />
      <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" />
    </svg>
  ),
  /**
   * 自动连点器：手指 + 点击波纹。
   *
   * 刻意**不用「鼠标指针」** —— 这是 Android 设备工具，用户想到的是手指点屏幕；
   * 鼠标图形会让人以为是电脑端的点击。波纹（同心弧）表达「点了不止一次」，
   * 这是连点器的核心特征，与普通「点击」图标区分开。
   */
  clicker: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M10.4 11.2V6.6a1.7 1.7 0 013.4 0v4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13.8 10.2h2.1a1.5 1.5 0 011.5 1.5v4.1a4.4 4.4 0 01-4.4 4.4h-1.9a4.4 4.4 0 01-4.4-4.4v-2.2l-1.3-2.2a1.6 1.6 0 012.7-1.7l1.3 2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M19.4 4.6a6.4 6.4 0 010 9" strokeLinecap="round" opacity="0.55" />
      <path d="M21.9 2.4a9.8 9.8 0 010 13.6" strokeLinecap="round" opacity="0.3" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4" strokeLinecap="round" />
    </svg>
  ),
  sun: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8" strokeLinecap="round" />
    </svg>
  ),
  moon: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z" strokeLinejoin="round" />
    </svg>
  ),
  refresh: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.9)' }}>
      <path d="M20 11a8 8 0 00-14.3-4.5M4 13a8 8 0 0014.3 4.5" strokeLinecap="round" />
      <path d="M20 4v5h-5M4 20v-5h5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),

  /* 通用小图标：按钮里用，尺寸比上面这套再小一档 */
  bolt: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M13.4 2.8L5.6 12.6h5.1l-1.1 8.6 7.9-9.8h-5.1z" strokeLinejoin="round" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4" strokeLinecap="round" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M6.6 6.6l10.8 10.8M17.4 6.6L6.6 17.4" strokeLinecap="round" />
    </svg>
  ),
  up: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M6 14.5l6-6 6 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M6 9.5l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  /**
   * 侧栏收起 / 展开用的方向箭头（v1.1.8）。
   * 与 up / down 同一套画法，只是换成左右指向 —— 收起时用左箭头、展开时用右箭头。
   */
  chevronLeft: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M14.5 5.5l-6.5 6.5 6.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  chevronRight: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M9.5 5.5l6.5 6.5-6.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  /**
   * 在下方插入：横线 + 加号。
   *
   * 刻意做成「一条线 + 一个加号」而不是单纯加号 —— 加号太通用（新建、添加都可能是它），
   * 带上那条横线才表达出「插到这一行的下面」，这是步骤表里最需要说清的一件事。
   */
  insertBelow: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M4 6.5h16" strokeLinecap="round" />
      <path d="M12 11v8M8 15h8" strokeLinecap="round" />
    </svg>
  ),

  /* ---- AI 助手相关（v1.1.14） ---- */

  /**
   * AI：四角星 + 一颗小卫星星。
   *
   * 用「星」而不是机器人 / 大脑：这个模块的定位是**助手**（对话 + 分析），
   * 机器人会让人以为是某种自动化执行器；四角星是当下 AI 功能最通用的记号，
   * 扫一眼就知道「这里是个 AI」。右上角那颗小星是「不止一个能力」的暗示。
   */
  ai: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M11 3.6l1.7 4.6 4.6 1.7-4.6 1.7L11 16.2l-1.7-4.6-4.6-1.7 4.6-1.7z"
        strokeLinejoin="round"
      />
      <path d="M17.4 14.6l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z" strokeLinejoin="round" />
    </svg>
  ),
  /** 发送：纸飞机 */
  send: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M4.2 11.6L20 4.4l-7.2 15.8-2.3-6.3z" strokeLinejoin="round" />
      <path d="M20 4.4l-9.5 9.5" strokeLinecap="round" />
    </svg>
  ),
  /** 添加文件：回形针 */
  paperclip: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M18.4 10.6l-7 7a4 4 0 01-5.7-5.7l7.6-7.6a2.7 2.7 0 013.8 3.8l-7.6 7.6a1.35 1.35 0 01-1.9-1.9l7-7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  /** 图片附件：相框 + 山 */
  image: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.4" />
      <circle cx="8.6" cy="10" r="1.5" />
      <path d="M4 17l4.6-4.3a1.6 1.6 0 012.2 0L14 16l2-1.8a1.6 1.6 0 012.1 0L20.5 17" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  /** 网页链接：链条 */
  link: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M10 13.8a4 4 0 006 .5l2.4-2.4a4 4 0 10-5.7-5.7l-1.2 1.2" strokeLinecap="round" />
      <path d="M14 10.2a4 4 0 00-6-.5l-2.4 2.4a4 4 0 105.7 5.7l1.2-1.2" strokeLinecap="round" />
    </svg>
  ),
  /** 删除：垃圾桶 */
  trash: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M4.5 6.8h15" strokeLinecap="round" />
      <path d="M9.2 6.8V4.9a1.2 1.2 0 011.2-1.2h3.2a1.2 1.2 0 011.2 1.2v1.9" strokeLinecap="round" />
      <path d="M6.6 6.8l.8 12a1.4 1.4 0 001.4 1.3h6.4a1.4 1.4 0 001.4-1.3l.8-12" strokeLinejoin="round" />
    </svg>
  ),
  /** 报告：文档 + 折角 */
  report: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M6 3.5h7l5 5v11a1 1 0 01-1 1H6a1 1 0 01-1-1v-15a1 1 0 011-1z" strokeLinejoin="round" />
      <path d="M13 3.5v5h5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.6 15.4l1.9 1.9 3.9-3.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  pin: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M9 3.5h6l-.8 5.2 3 3.1H6.8l3-3.1z" strokeLinejoin="round" />
      <path d="M12 11.8v8.7" strokeLinecap="round" />
    </svg>
  ),
  /**
   * 弹出小窗：一个方框 + 一支往右上方指的箭头（= 把这个页面拎出来单独看）。
   * 与 pin（图钉）刻意长得不一样：pin 是「钉住」，这个是「拎出来」。
   */
  popOut: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M13.5 4.5H5.6A1.6 1.6 0 004 6.1v12.3a1.6 1.6 0 001.6 1.6h12.3a1.6 1.6 0 001.6-1.6v-7.9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.4 3.8h5.8v5.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4.2l-8.6 8.6" strokeLinecap="round" />
    </svg>
  ),
  /** 复制：两张叠起来的纸（与「另存为」的向下箭头区分开） */
  copy: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="9" y="9" width="11" height="11" rx="2" strokeLinejoin="round" />
      <path d="M15 6.6V5.4A1.4 1.4 0 0013.6 4H5.4A1.4 1.4 0 004 5.4v8.2A1.4 1.4 0 005.4 15h1.2" strokeLinecap="round" />
    </svg>
  ),
  /** 导出：向下的箭头落到托盘上（= 存成文件） */
  download: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M12 3.8v10.4" strokeLinecap="round" />
      <path d="M8.2 10.6L12 14.4l3.8-3.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.6 16.2v2.6a1.4 1.4 0 001.4 1.4h12a1.4 1.4 0 001.4-1.4v-2.6" strokeLinecap="round" />
    </svg>
  ),
};

/* ------------------------------------------------------------------ */
/* 设备快捷动作图标                                                     */
/* ------------------------------------------------------------------ */

/**
 * 13 种内置动作的图形。设计意图（都刻意避开了会引发误读的图形）：
 *
 * | kind         | 图形         | 为什么是它                                   |
 * |--------------|--------------|----------------------------------------------|
 * | clearData    | 橡皮擦       | 「擦除数据」；**故意不用垃圾桶** —— 会被当成卸载 |
 * | homeReturn   | 房子 + 上行箭头 | 回桌面后重新唤起（热启动，房子内部向上）      |
 * | restart      | 单向循环箭头 | 冷启动；与导航 refresh 同族但只有一个箭头      |
 * | restartFresh | 循环箭头 + 斜杠 | 在 restart 上加「清除」标记（清数据后冷启动） |
 * | initLaunch   | 循环箭头 + 播放三角 | 同上再加「启动」标记 —— 一眼看出是「清完就进去」|
 * | forceStop    | 圆 + 竖线    | 标准 stop 符号，与「清数据」的红调提示配合    |
 * | launch       | 播放三角     | 启动应用                                     |
 * | screenshot   | 相机         | ——                                           |
 * | home         | 纯房子       | 与 homeReturn 一眼区分（没有内部箭头）        |
 * | back         | 返回键       | Android 返回键（左箭头 + 横线）              |
 * | wake / sleep | 太阳 / 月亮   | 复用导航图标，保持同一套视觉                  |
 * | shell        | 终端窗口     | 复用导航图标                                  |
 */
export const ActionIcon: Record<QuickActionKind, ReactNode> = {
  clearData: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M16.2 4.4l3.4 3.4a1.8 1.8 0 010 2.6l-8.4 8.4H8.3l-3.4-3.4a1.8 1.8 0 010-2.6l8.6-8.4a1.8 1.8 0 012.7 0z"
        strokeLinejoin="round"
      />
      <path d="M4.6 20.6h14.8" strokeLinecap="round" />
    </svg>
  ),
  homeReturn: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M4.2 10.3L12 3.6l7.8 6.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.2 10.7v8.5a1.2 1.2 0 001.2 1.2h9.2a1.2 1.2 0 001.2-1.2v-8.5" strokeLinecap="round" />
      <path d="M12 17.2v-5.4M9.8 14L12 11.8l2.2 2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  restart: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M19.6 8.4A8 8 0 104 12.6" strokeLinecap="round" />
      <path d="M20 4v4.6h-4.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  restartFresh: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M19.6 8.4A8 8 0 104 12.6" strokeLinecap="round" />
      <path d="M20 4v4.6h-4.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.7 14.3l4.6-4.6" strokeLinecap="round" />
    </svg>
  ),
  initLaunch: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M19.6 8.4A8 8 0 104 12.6" strokeLinecap="round" />
      <path d="M20 4v4.6h-4.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.4 9.2l4.6 2.8-4.6 2.8z" fill="currentColor" stroke="none" />
    </svg>
  ),
  forceStop: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 8.4v7.2" strokeLinecap="round" />
    </svg>
  ),
  launch: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M7.8 4.9l10.8 7.1-10.8 7.1z" strokeLinejoin="round" />
    </svg>
  ),
  screenshot: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path
        d="M3.2 8.6h3.1l1.5-2.4h8.4l1.5 2.4h3.1a1.6 1.6 0 011.6 1.6v7.6a1.6 1.6 0 01-1.6 1.6H3.2a1.6 1.6 0 01-1.6-1.6v-7.6a1.6 1.6 0 011.6-1.6z"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.6" r="3.1" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M3.6 10.4L12 3.2l8.4 7.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 10.8v8.4a1.2 1.2 0 001.2 1.2h9.6a1.2 1.2 0 001.2-1.2v-8.4" strokeLinecap="round" />
    </svg>
  ),
  back: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M5.2 12h13.2" strokeLinecap="round" />
      <path d="M11 5.6L4.6 12l6.4 6.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  wake: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8" strokeLinecap="round" />
    </svg>
  ),
  sleep: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z" strokeLinejoin="round" />
    </svg>
  ),
  shell: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
      <path d="M7 9.5l3 2.5-3 2.5M13 15h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
};

/* ------------------------------------------------------------------ */
/* 连点器步骤图标                                                       */
/* ------------------------------------------------------------------ */

/**
 * 9 种步骤的图形。
 *
 * 设计约束：这些图标会出现在**很窄**的步骤行左侧（13–14px），
 * 所以每一格最多 2~3 笔 —— 笔画多了在这个尺寸下会糊成一坨。
 * 因此 tap / longPress / swipe 用「同一个圆点 + 不同的辅助笔」表达，
 * 让用户扫一眼就能看出「都是点击类，但这个是长按、那个是滑动」。
 *
 * | kind        | 图形              | 依据                                  |
 * |-------------|-------------------|---------------------------------------|
 * | tap         | 单圆点 + 小弧     | 「点一下」                            |
 * | longPress   | 圆点 + 同心外圈   | 按住不放（外圈=持续）                  |
 * | swipe       | 圆点 + 箭头轨迹   | 从 A 划到 B                           |
 * | key         | 键盘键帽          | 按键                                  |
 * | wait        | 时钟              | 等待                                  |
 * | screenshot  | 相机（复用动作集） | ——                                    |
 * | shell       | 终端（复用动作集） | ——                                    |
 * | launch      | 播放三角（复用）   | 启动应用                              |
 * | note        | 横线便签          | 纯说明，不执行                         |
 */
export const StepIcon: Record<string, ReactNode> = {
  tap: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="11" cy="13" r="2.4" />
      <path d="M16.6 8.4a7 7 0 010 9.2" strokeLinecap="round" />
    </svg>
  ),
  longPress: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="2.2" />
      <circle cx="12" cy="12" r="7" strokeDasharray="3.4 3" />
    </svg>
  ),
  swipe: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M4 17.5c4.5 0 5.5-11 12.4-11" strokeLinecap="round" />
      <path d="M13.6 4.2l2.9 2.3-2.9 2.3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="4" cy="17.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  ),
  key: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <rect x="3" y="7" width="18" height="10" rx="2.4" />
      <path d="M7.5 12h9" strokeLinecap="round" />
    </svg>
  ),
  wait: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 7.6V12l3 2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  screenshot: ActionIcon.screenshot,
  shell: ActionIcon.shell,
  launch: ActionIcon.launch,
  note: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: 'var(--icon-stroke, 1.8)' }}>
      <path d="M5 8.5h14M5 12h14M5 15.5h8" strokeLinecap="round" />
    </svg>
  ),
};
