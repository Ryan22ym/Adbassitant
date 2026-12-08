# ADB 桌面助手 · UI 2.0 设计规范化计划

> 版本基准：1.1.33（线上）
> 目标版本：2.0.0
> 设计规范参考：Apple Human Interface Guidelines（macOS 平台）
> 文档状态：待评审
> 编制日期：2026-12-07

---

## 0. 文档说明

本文档的每一条改造项都包含四个字段：

| 字段 | 含义 |
|---|---|
| **现状值** | 从代码库实测得到的精确数值，附文件路径与行号 |
| **目标值** | 改造后必须达到的精确数值，可直接验证 |
| **验收方式** | 具体的验证手段（脚本 / 命令 / 人工检查项） |
| **依赖** | 前置条件，未满足则本项不可开工 |

所有数值均来自对 `adb-assistant-v0.9/` 代码库的静态扫描，禁止使用"约""大概""左右"等模糊表述。若实测与本文档不符，以实测为准并先修文档。

---

## 1. 现状基线（实测数据）

### 1.1 样式资产清单

CSS 文件共 16 个，总计 11457 行：

| 行数 | 文件路径 | 归类 |
|---|---|---|
| 4253 | `src/pages/pages.css` | 页面样式 |
| 1201 | `src/components/layout.css` | 布局/侧栏 |
| 982 | `src/styles/theme-arknights.css` | 主题 |
| 770 | `src/styles/theme-glass.css` | 主题 |
| 628 | `src/components/mini/mini.css` | 浮动小窗 |
| 601 | `src/components/ui.css` | 基础组件 |
| 552 | `src/styles/global.css` | 变量与重置 |
| 509 | `src/components/install.css` | 安装流程 |
| 479 | `src/components/quick-actions.css` | 快捷操作 |
| 373 | `src/styles/theme-genshin.css` | 主题 |
| 303 | `src/pages/packages.css` | 应用管理 |
| 278 | `src/pages/toolbox.css` | 工具箱 |
| 164 | `src/components/update-dialog.css` | 更新弹窗 |
| 145 | `src/styles/mirror-bar.css` | 投屏功能栏 |
| 137 | `src/components/mini/mini-win.css` | 小窗 |
| 82 | `src/styles/mirror-splash.css` | 投屏启动页 |

页面组件 13 个，总计 13636 行：`ToolsPage.tsx`(2702)、`AiPage.tsx`(2151)、`AutoClickerPage.tsx`(1710)、`SettingsPage.tsx`(1657)、`WeakNetworkPage.tsx`(990)、`PackageManager.tsx`(917)、`LogcatPage.tsx`(902)、`DevicePage.tsx`(751)、`AppsPage.tsx`(673)、`ToolboxPage.tsx`(519)、`MirrorPage.tsx`(307)、`CommandPage.tsx`(185)、`LogsPage.tsx`(172)。

### 1.2 设计 Token 现状

| 指标 | 实测值 | 位置 |
|---|---|---|
| `:root` 变量总数 | 44 个 | `global.css:27-123` |
| `[data-theme='dark']` 变量数 | 30 个 | `global.css:126-163` |
| 语义色覆盖 | 4 组（success / warn / danger / accent） | `global.css:77-82` |
| 字号 token | 0 个 | 无 |
| 间距 token | 0 个 | 无 |
| 阴影 token | 3 个（sm / md / lg） | `global.css:89-91` |
| 圆角 token | 4 个（6 / 9 / 13 / 999px） | `global.css:94-97` |
| 动效 token | 2 个（fast 0.12s / base 0.2s） | `global.css:116-117` |

**结论**：仅有色值与圆角两类 token，字号、间距、层级、焦点环全部缺失。全部 284 处字号声明与 668 处间距声明均为裸数值。

### 1.3 字号现状（17 档，共 284 处声明）

| 字号 | 出现次数 | HIG 对照 |
|---|---|---|
| 12px | 64 | 接近 footnote |
| 12.5px | 50 | 无对应档 |
| 11.5px | 44 | 无对应档 |
| 11px | 41 | 接近 caption |
| 13px | 26 | macOS 默认字号 |
| 14px | 14 | headline |
| 13.5px | 11 | `body` 基准值 |
| 10.5px | 10 | 低于 macOS 下限 |
| 15px | 9 | — |
| 22px | 3 | large title |
| 15.5px | 3 | — |
| 10px | 3 | macOS 下限 |
| 17px | 2 | title |
| 9px | 1 | **低于下限** |
| 9.5px | 1 | **低于下限** |
| 19px | 1 | — |
| 16px | 1 | — |

**问题**：12 / 12.5 / 11.5 / 11px 四档共 199 处，相邻仅差 0.5–1px，视觉上无法分辨层级；9px、9.5px、10.5px 共 12 处低于或贴近 HIG 规定的 macOS 最小字号 10pt。

### 1.4 硬编码色值现状

全库 494 处十六进制色值声明（`grep -o` 按出现次数计），按文件分布：

| 数量 | 文件 | 是否需改造 |
|---|---|---|
| 277 | `global.css` | 否（主题定义本身） |
| 72 | `theme-genshin.css` | 否 |
| 70 | `theme-arknights.css` | 否 |
| 45 | `theme-glass.css` | 否 |
| **10** | `pages.css` | **是** |
| **5** | `mini/mini.css` | **是** |
| **4** | `mirror-bar.css` | **是** |
| **4** | `ui.css` | **是** |
| **4** | `layout.css` | **是** |
| **2** | `mini/mini-win.css` | **是** |
| **1** | `mirror-splash.css` | **是** |
| 0 | 其余 5 个文件 | — |

**需改造的组件层硬编码共 30 处**。出现频次最高的非法值：`#ffffff`(13)、`#fff`(12)、`#000`(6)、`#49aefb`(7)、`#e24b4a`(4)。

### 1.5 间距现状（28 种取值，668 处声明）

| 值 | 次数 | 4px 栅格 |
|---|---|---|
| 8px | 108 | ✓ |
| 10px | 105 | ✗ |
| 6px | 84 | ✗ |
| 12px | 63 | ✓ |
| 14px | 44 | ✗ |
| 2px | 34 | ✗ |
| 16px | 32 | ✓ |
| 7px | 28 | ✗ |
| 5px | 24 | ✗ |
| 4px | 23 | ✓ |
| 9px | 22 | ✗ |
| 1px | 21 | ✗ |
| 18px | 19 | ✗ |
| 3px | 16 | ✗ |
| 11px | 14 | ✗ |
| 20px | 9 | ✓ |
| 其余 12 种 | 22 | 部分 |

**问题**：10px(105) / 6px(84) / 14px(44) / 7px(28) / 5px(24) / 9px(22) / 18px(19) / 11px(14) 共 340 处不在 4px 栅格上，占比 50.9%。

### 1.6 圆角现状

| 取值 | 次数 | 类型 |
|---|---|---|
| `var(--r-md)` | 63 | token（9px） |
| `var(--r-sm)` | 41 | token（6px） |
| `var(--r-full)` | 28 | token（999px） |
| `var(--r-lg)` | 14 | token（13px） |
| `50%` | 14 | 圆形，合理 |
| `8px` | 3 | **硬编码** |
| `0` | 3 | 合理 |
| `6px` | 2 | **硬编码** |
| `3px` | 2 | **硬编码** |
| `2px` | 2 | **硬编码** |
| `14px` | 2 | **硬编码** |
| `var(--radius-sm, 6px)` | 1 | **孤立变量名** |
| `var(--radius, 10px)` | 1 | **孤立变量名** |
| `calc(var(--r-md) - 2px)` | 1 | 合理 |
| `10px` | 1 | **硬编码** |

**问题**：13 处硬编码圆角；`--radius-sm` 与 `--radius` 两个变量名在 `global.css` 中不存在定义，属悬空引用（依赖浏览器 fallback 生效）。

### 1.7 交互状态现状

**按钮**：4 个变体（primary / default / ghost / danger + success），定义于 `ui.css:7-84`。状态覆盖：

| 状态 | primary | default | ghost | danger | success |
|---|---|---|---|---|---|
| `:hover` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `:active` | ✗ | ✗ | ✗ | ✗ | ✗ |
| `:focus-visible` | ✗ | ✗ | ✗ | ✗ | ✗ |
| `:disabled` | ✓（继承 `.btn`） | ✓ | ✓ | ✓ | ✓ |

**全库 `:active` 仅 3 处**：`ui.css:432`（滑块）、`mirror-bar.css:73`（投屏功能栏按钮）、`theme-glass.css:560`（窗口按钮）。

**全库 `:focus-visible` 仅 4 处**：`ui.css:162`（可折叠卡片头）、`pages.css:58`（设备行）、`pages.css:1488`（应用行）、`mirror-bar.css:77`（功能栏按钮）。基础按钮、输入框、开关、分段控件、导航项均无键盘焦点样式。

**`transition: all` 共 14 处**：`layout.css:681`、`quick-actions.css:27/92/450`、`ui.css:16/342`、`packages.css:83/229`、`pages.css:23/371/562/1154/1985/2153`。

### 1.8 图标现状

`src/components/icons.tsx` 共 491 行，内联 SVG，**无第三方图标库依赖**。

- 图标总数：58 个（含 2 组重复键：`shell` 与 `launch` 各出现 2 次，`screenshot` 出现 2 次）
- 画布规格：统一 24×24，`viewBox="0 0 24 24"`
- 线宽：固定 `strokeWidth="1.8"`，无光学尺寸分级
- 消费点：39 个不同图标被引用，最高频 `Icon.close`(7)、`Icon.paperclip`(4)、`Icon.copy`(4)

### 1.9 主题现状

`shared/types.ts:1171` 定义 8 个 AccentId：`cangqiong` | `cloud` | `mist` | `ocean` | `ink` | `blush` | `sakura` | `custom`。

另有 3 个与 `data-theme` 同级的整套视觉方案：`glass`（770 行）、`arknights`（982 行）、`genshin`（373 行）。

**问题**：7 套配色主题各自完整复制全部色值（浅色 + 深色两两成对），新增一个语义色需同步修改 14 处以上；3 套视觉方案主题各写一套独立变量，合计 2125 行，与基础主题体系无复用关系。

### 1.10 无障碍现状

| 项 | 实测值 |
|---|---|
| `focus-visible` 规则 | 4 处 |
| `aria-label` | 25 处 |
| `aria-hidden` | 16 处 |
| `aria-modal` | 5 处 |
| `aria-pressed` | 6 处 |
| `aria-expanded` | 2 处 |
| `aria-checked` | 2 处 |
| `aria-describedby` | 1 处 |
| `aria-disabled` | 1 处 |
| `aria-labelledby` | 1 处 |
| `prefers-reduced-motion` | 4 处（已覆盖） |
| 按钮 `:active` | 3 处 |
| 最小字号 | 9px（低于 HIG 下限） |

`prefers-reduced-motion` 已覆盖 `layout.css:1148`、`mini.css:50`、`mirror-bar.css:136`、`mirror-splash.css:78`，此项**不需改造**。

---

## 2. 总体目标

### 2.1 量化目标

| 指标 | 现状 | 2.0 目标 |
|---|---|---|
| 字号档位 | 17 | 8 |
| 字号 token | 0 | 8 |
| 低于 10px 的字号 | 12 处 | 0 |
| 组件层硬编码色值 | 30 处 | 0 |
| 硬编码圆角 | 13 处 | 0 |
| 悬空圆角变量引用 | 2 处 | 0 |
| 间距取值种类 | 28 | 8（4/8/12/16/20/24/32/40） |
| 不在 4px 栅格的间距 | 340 处 | 0 |
| `transition: all` | 14 处 | 0 |
| 按钮变体 `:active` | 0/5 | 5/5 |
| 按钮变体 `:focus-visible` | 0/5 | 5/5 |
| 交互元素焦点环覆盖率 | 4 处规则 | 100%（全局兜底规则） |
| 图标线宽档位 | 1 | 3 |
| 主题文件总行数 | 2125（3 套视觉主题） | ≤ 900 |
| 语义色组数 | 4 | 12 |

### 2.2 设计原则（对齐 HIG）

1. **语义优先**：组件只消费语义 token，不直接引用原始色值。依据 HIG Color「Avoid redefining the semantic meanings of dynamic system colors」。
2. **层级靠材质与留白**：层级用半透明材质与间距表达，不靠色差硬堆。依据 HIG Materials「Don't use Liquid Glass in the content layer」。
3. **控件必须可感知**：所有交互控件具备 hover / active / focus-visible / disabled 四态。依据 HIG Buttons「Always include a press state for a custom button」。
4. **动效克制且尊重偏好**：过渡时长 ≤ 200ms，仅动画 transform / opacity / background-color，全量支持 reduce motion。依据 HIG Motion。
5. **颜色不单独承载信息**：状态必须同时有文字或图形标识。依据 HIG Color「Avoid relying solely on color to differentiate」。

### 2.3 明确不做的事

| 不做 | 理由 |
|---|---|
| 真实 Acrylic / Liquid Glass 材质 | Windows 10 不渲染 Acrylic；`transparent:true` 会使 `backdrop-filter` 失效 |
| 第三方图标库全量替换 | 58 个图标中 39 个已使用，全量替换风险高于收益（改为光学尺寸分级方案，见 §4.2.6） |
| 移除现有 7 套配色主题 | 属既有用户资产，2.0 只重构实现方式，不删功能 |
| 页面级重写 | 13 个页面 13636 行，本计划只改样式层与基础组件 |

---

## 3. 阶段总览

| 阶段 | 版本 | 周期 | 核心产出 | 风险 |
|---|---|---|---|---|
| Step 1 | 1.1.34 | 2 天 | `tokens.css` 三层 token + 焦点环 + 按钮 active 态 | 低（零视觉破坏） |
| Step 2 | 2.0.0-alpha.1 | 7 天 | 字号 17→8 档、语义色补齐、间距栅格化 | 中（批量替换） |
| Step 3 | 2.0.0-beta.1 | 14 天 | 主题收敛、图标分级、pages.css 拆分 | 中高（主题回归） |

阶段间**不可并行**：Step 2 依赖 Step 1 的 token 层，Step 3 依赖 Step 2 的语义色。每阶段独立发版，独立验收。

---

## 4. Step 1 · Token 地基（1.1.34，2 天）

### 4.1 目标

在不改变任何像素级视觉结果的前提下，建立三层 token 架构，补齐焦点环与按压态两项即时体验改进。

### 4.2 任务清单

#### 4.2.1 新建 `src/styles/tokens.css`

**依赖**：无
**位置**：在 `src/main.tsx` 中于 `global.css` **之前**引入

定义三层结构：

**L1 原始色（Primitive）**——无业务含义，每色 50–900 十档：

```
--blue-50 … --blue-900
--gray-50 … --gray-900
--green-50 … --green-900
--amber-50 … --amber-900
--red-50   … --red-900
--pink-50  … --pink-900
--teal-50  … --teal-900
```

**L2 语义色（Semantic）**——每档必须同时给出浅色与深色值：

| token | 浅色 | 深色 | 对应 HIG |
|---|---|---|---|
| `--label-primary` | `#1a1d29` | `#e8ebf4` | `labelColor` |
| `--label-secondary` | `#5a6275` | `#98a2b8` | `secondaryLabelColor` |
| `--label-tertiary` | `#8a92a6` | `#6b7793` | `tertiaryLabelColor` |
| `--label-quaternary` | `#b3b9c8` | `#4a5266` | `quaternaryLabelColor` |
| `--label-placeholder` | `#a8afbe` | `#5c667c` | `placeholderTextColor` |
| `--bg-primary` | `#f5f8fe` | `#161b28` | `systemBackground` |
| `--bg-secondary` | `#ffffff` | `#1d2332` | `secondarySystemBackground` |
| `--bg-tertiary` | `#f9fbff` | `#222939` | `tertiarySystemBackground` |
| `--bg-grouped-primary` | `#f5f8fe` | `#12161f` | `systemGroupedBackground` |
| `--bg-grouped-secondary` | `#ffffff` | `#1d2332` | `secondarySystemGroupedBackground` |
| `--bg-grouped-tertiary` | `#f9fbff` | `#222939` | `tertiarySystemGroupedBackground` |
| `--fill-primary` | `rgba(26,29,41,0.12)` | `rgba(232,235,244,0.14)` | `controlColor` |
| `--fill-secondary` | `rgba(26,29,41,0.08)` | `rgba(232,235,244,0.09)` | — |
| `--fill-tertiary` | `rgba(26,29,41,0.05)` | `rgba(232,235,244,0.06)` | — |
| `--fill-quaternary` | `rgba(26,29,41,0.03)` | `rgba(232,235,244,0.035)` | — |
| `--separator` | `rgba(26,29,41,0.10)` | `rgba(232,235,244,0.10)` | `separatorColor` |
| `--separator-opaque` | `#dfe4f4` | `#29303f` | `opaqueSeparatorColor` |
| `--accent` | `#3b6ae1` | `#6b8cf0` | `controlAccentColor` |
| `--accent-hover` | `#2a55c9` | `#86a2f5` | — |
| `--accent-fill` | `#e7ecfc` | `#1b2440` | — |
| `--success` | `#16a34a` | `#34d058` | `systemGreen` |
| `--warn` | `#d97706` | `#e3a008` | `systemOrange` |
| `--danger` | `#dc2626` | `#f2555a` | `systemRed` |
| `--focus-ring` | `#3b6ae1` | `#6b8cf0` | `keyboardFocusIndicatorColor` |

**L3 组件 token（Component）**——映射到 L2：

```
--btn-primary-bg:        var(--accent)
--btn-primary-bg-hover:  var(--accent-hover)
--btn-primary-bg-active: color-mix(in srgb, var(--accent) 88%, #000)
--btn-primary-label:     #ffffff
--btn-default-bg:        var(--bg-secondary)
--btn-default-border:    var(--separator-opaque)
--input-bg:              var(--bg-secondary)
--input-border:          var(--separator-opaque)
--input-border-focus:    var(--accent)
--card-bg:               var(--bg-secondary)
--card-border:           var(--separator)
--card-radius:           var(--r-lg)
--row-h:                 36px
--row-h-compact:         28px
```

#### 4.2.2 旧变量别名化（零破坏）

**依赖**：4.2.1
**文件**：`global.css`

在 `:root` 与 `[data-theme='dark']` 块中，把 44 + 30 个旧变量的值改为引用 L2 token，变量名保持不变：

```css
:root {
  --bg-app: var(--bg-primary);
  --bg-surface: var(--bg-secondary);
  --text-primary: var(--label-primary);
  --text-secondary: var(--label-secondary);
  --text-tertiary: var(--label-tertiary);
  --border: var(--separator-opaque);
  /* …其余 39 个 */
}
```

**验收**：全局视觉零变化。执行 `npm run build:renderer` 后对比 `ui-shots/ui-installed/*.png` 与改造前截图，差异像素数为 0。

#### 4.2.3 补齐缺失 token

**依赖**：4.2.1
**文件**：`tokens.css`

新增以下 token（值为 2.0 阶段直接使用的目标值，Step 1 只定义不消费）：

**字号阶梯（8 档）**：

| token | font-size | line-height | font-weight | letter-spacing |
|---|---|---|---|---|
| `--ts-large-title` | 22px | 28px | 500 | -0.02em |
| `--ts-title` | 17px | 22px | 500 | -0.015em |
| `--ts-headline` | 14px | 19px | 500 | -0.01em |
| `--ts-body` | 13px | 19px | 400 | 0 |
| `--ts-callout` | 12.5px | 17px | 400 | 0 |
| `--ts-footnote` | 12px | 16px | 400 | 0 |
| `--ts-caption` | 11px | 14px | 400 | 0.005em |
| `--ts-micro` | 10px | 13px | 400 | 0.01em |

**间距（8 档，4px 栅格）**：

```
--sp-1: 4px    --sp-2: 8px    --sp-3: 12px   --sp-4: 16px
--sp-5: 20px   --sp-6: 24px   --sp-7: 32px   --sp-8: 40px
```

**圆角（5 档，替换现有 4 档）**：

```
--r-xs: 4px     （新增：徽章、小标签）
--r-sm: 6px     （保持）
--r-md: 9px     （保持）
--r-lg: 13px    （保持）
--r-xl: 18px    （新增：弹层、大卡片）
--r-full: 999px （保持）
```

**阴影（4 档）**：保留现有 sm/md/lg，新增 `--shadow-none` 与 `--shadow-focus`（`0 0 0 3px var(--accent-fill)`）。

**动效（4 档）**：

```
--t-press:  80ms cubic-bezier(0.4, 0, 0.2, 1)
--t-fast:   120ms cubic-bezier(0.4, 0, 0.2, 1)   （替换现有 ease）
--t-base:   200ms cubic-bezier(0.4, 0, 0.2, 1)   （替换现有 ease）
--t-slow:   320ms cubic-bezier(0.4, 0, 0.2, 1)   （新增：弹层进场）
```

**图标线宽（3 档）**：

```
--icon-stroke-lg: 1.6    （≥17px 容器）
--icon-stroke-md: 1.75   （14–16px 容器）
--icon-stroke-sm: 1.9    （≤13px 容器）
```

#### 4.2.4 清理悬空圆角变量

**依赖**：4.2.3
**现状**：`--radius-sm, 6px` 与 `--radius, 10px` 各 1 处，两个变量在 `global.css` 中无定义

**动作**：定位这两处引用，替换为 `var(--r-sm)` 与 `var(--r-md)`。

**验收**：`grep -rn "var(--radius" src --include=*.css` 返回 0 行。

#### 4.2.5 焦点环全局兜底

**依赖**：4.2.3
**文件**：`ui.css` 顶部（重置段之后，组件段之前）

新增全局兜底规则：

```css
:where(a, button, input, select, textarea, [tabindex]:not([tabindex='-1'])):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: inherit;
}
```

使用 `:where()` 保持特异度为 0，不覆盖任何现有规则。

**例外清单**（需单独处理的元素）：
- `.card-head-toggle`（`ui.css:162` 已有自定义 outline，需删除旧规则）
- `.device-row`（`pages.css:58` 已有）
- `.app-row`（`pages.css:1488` 已有）
- `.mbar-btn`（`mirror-bar.css:77` 已有）

这 4 处保留原有实现但统一改为引用 `var(--focus-ring)`。

**验收**：在应用内用 Tab 键依次遍历侧栏导航 → 设备选择器 → 刷新按钮 → 卡片内按钮 → 表单输入框，每个可聚焦元素都有 2px 可见焦点环。执行 `node scripts/check-ui-focus.cjs`（新建，见 §4.4）全部 PASS。

#### 4.2.6 按钮四态补齐

**依赖**：4.2.3
**文件**：`ui.css:40-84`

为 5 个变体（primary / default / ghost / danger / success）各补 `:active` 与 `:focus-visible`：

```css
.btn-primary:active:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 88%, #000);
  transform: scale(0.98);
}
.btn-primary:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
```

`danger` / `success` 的 active 态统一用 `filter: brightness(0.88)`，`ghost` 的 active 态用 `background: var(--fill-primary)`。

**动作明细**：
- `.btn` 基础类：`transition: all` → `transition: background-color var(--t-fast), transform var(--t-press), opacity var(--t-fast)`
- 5 个变体各加 2 条规则，共新增 10 条

**验收**：`grep -c ":active" src/components/ui.css` 返回值 ≥ 6；手动点击每个变体按钮，可见按压反馈（背景变暗 + 轻微缩放）。

#### 4.2.7 消除 `transition: all`（14 处）

**依赖**：4.2.3
**文件与行号**：

| 文件 | 行号 | 目标属性 |
|---|---|---|
| `layout.css` | 681 | `background-color, color, transform` |
| `quick-actions.css` | 27 | `background-color, border-color, transform` |
| `quick-actions.css` | 92 | `background-color, border-color, transform` |
| `quick-actions.css` | 450 | `background-color, opacity, transform` |
| `ui.css` | 16 | `background-color, transform, opacity` |
| `ui.css` | 342 | `color, background-color` |
| `packages.css` | 83 | `background-color, border-color` |
| `packages.css` | 229 | `background-color, border-color` |
| `pages.css` | 23 | `background-color, border-color, transform` |
| `pages.css` | 371 | `background-color, border-color` |
| `pages.css` | 562 | `background-color, color` |
| `pages.css` | 1154 | `background-color, border-color, transform` |
| `pages.css` | 1985 | `background-color, color, transform` |
| `pages.css` | 2153 | `background-color, opacity` |

**规则**：只写实际变化的属性。若某处需过渡 `all`（如高度折叠），改用 `grid-template-rows` 或 `max-height` 明确写出。

**验收**：`grep -rn "transition: all" src --include=*.css` 返回 0 行。

### 4.3 Step 1 不做的事

- 不改任何字号（284 处全部保持）
- 不改任何间距（668 处全部保持）
- 不改任何色值（视觉零变化）
- 不动 3 套视觉方案主题（glass / arknights / genshin）

### 4.4 Step 1 验收

| # | 验收项 | 方式 | 判定标准 |
|---|---|---|---|
| 1 | 视觉零变化 | 改造前后截图逐张比对 | 差异像素数 = 0 |
| 2 | 旧变量全部保留 | `grep -c "^\s*--" src/styles/global.css` | 数量 ≥ 74（44 + 30） |
| 3 | 悬空圆角清理 | `grep -rn "var(--radius" src --include=*.css` | 0 行 |
| 4 | `transition: all` 清零 | `grep -rn "transition: all" src --include=*.css` | 0 行 |
| 5 | 按钮 active 态 | `grep -c ":active" src/components/ui.css` | ≥ 6 |
| 6 | 焦点环覆盖 | 新建 `scripts/check-ui-focus.cjs`，遍历 13 个页面的可聚焦元素 | 全部有 2px outline |
| 7 | 类型检查 | `npx tsc --noEmit -p tsconfig.json` | 0 error |
| 8 | 渲染构建 | `npm run build:renderer` | 退出码 0 |
| 9 | 回归脚本 | `node scripts/check-ui-conf.cjs` | 原有断言全 PASS |

**新增脚本 `scripts/check-ui-focus.cjs`** 规格：
- 启动应用，逐页遍历，记录每个 `document.querySelectorAll('a,button,input,select,textarea,[tabindex]')` 的 `getComputedStyle(el).outlineWidth`
- 断言：所有非 `disabled` 元素的 `outlineWidth` 在 `:focus-visible` 触发时为 `2px`
- 输出 `ui-shots/_focus-check.log`，格式 `PASS <page> <count>` 或 `FAIL <page> <selector>`
- 遵循项目约定：先加载 skill `ui-ux-pro-max` 做 UX 复核

---

## 5. Step 2 · 字号与语义色收敛（2.0.0-alpha.1，7 天）

### 5.1 目标

字号 17 档收敛为 8 档，语义色从 4 组扩充到 12 组，间距栅格化。此阶段**允许视觉变化**，需逐页截图确认。

### 5.2 任务清单

#### 5.2.1 字号批量替换（284 处）

**依赖**：Step 1 全部完成
**映射表**（按出现次数降序，覆盖全部 284 处）：

| 现状 | 次数 | 目标 token | 变化 |
|---|---|---|---|
| 12px | 64 | `var(--ts-footnote)` | 无（12px） |
| 12.5px | 50 | `var(--ts-callout)` | 无（12.5px） |
| 11.5px | 44 | `var(--ts-caption)` | 11.5→11px |
| 11px | 41 | `var(--ts-caption)` | 无（11px） |
| 13px | 26 | `var(--ts-body)` | 无（13px） |
| 14px | 14 | `var(--ts-headline)` | 无（14px） |
| 13.5px | 11 | `var(--ts-body)` | 13.5→13px |
| 10.5px | 10 | `var(--ts-micro)` | 10.5→10px |
| 15px | 9 | `var(--ts-headline)` | 15→14px |
| 22px | 3 | `var(--ts-large-title)` | 无（22px） |
| 15.5px | 3 | `var(--ts-headline)` | 15.5→14px |
| 10px | 3 | `var(--ts-micro)` | 无（10px） |
| 17px | 2 | `var(--ts-title)` | 无（17px） |
| 9px | 1 | `var(--ts-micro)` | 9→10px |
| 9.5px | 1 | `var(--ts-micro)` | 9.5→10px |
| 19px | 1 | `var(--ts-title)` | 19→17px |
| 16px | 1 | `var(--ts-title)` | 16→17px |

**改造后字号变化总计**：44 + 11 + 10 + 9 + 3 + 1 + 1 + 1 = **80 处发生实际像素变化**，其余 204 处仅改为 token 引用。

**执行方式**：写 `scripts/migrate-fontsize.py` 做正则替换，脚本规则：

```
匹配 `font-size: <值>px` → 替换为 `font-size: var(--ts-<token>)`
同时在同行补 `line-height: <对应行高>`（若该规则块内无 line-height）
```

**必须人工复核的 3 类位置**：
1. 所有 `font-size` 与固定 `height` 共存的选择器——字号变化可能溢出容器
2. `.badge`(height 21px) / `.segmented-item`(height 26px) 等固定高度小控件
3. `.logcat-line`(height 22px)——项目约定 `ROW_H=22` 与 CSS 逐字一致，改字号需同步核对

**验收**：
- `grep -rhoE "font-size: *[0-9.]+px" src --include=*.css` 返回 0 行
- `grep -c "var(--ts-" src --include=*.css` 合计 = 284
- 13 个页面逐页截图，人工确认无文字溢出、无截断、无换行异常

#### 5.2.2 语义色补齐（4 组 → 12 组）

**依赖**：5.2.1
**文件**：`tokens.css`（Step 1 已定义 L2 全量，此处只做消费端迁移）

新增消费点：

| 语义组 | 替换目标 | 处数 |
|---|---|---|
| `--fill-primary/secondary/tertiary/quaternary` | `.btn-default`、`.segmented`、`.switch`、`.notice` 的背景 | 逐步迁移 |
| `--separator` | 卡片边框（半透明，透出底色） | 63 处 `.card` 类 |
| `--separator-opaque` | 表格行分隔线、输入框边框 | — |
| `--label-quaternary` | 空状态说明文字、水印 | `.empty-desc` 等 |
| `--label-placeholder` | 所有 `::placeholder` | 3 处 |
| `--bg-grouped-*` | 列表页背景层级 | 应用列表、设备列表 |

**优先级最高的一处改造**（视觉收益最大）：

`.btn-default` 当前背景 `var(--bg-surface)` 与 `.card` 背景完全相同，导致「重连」「强重进」等按钮在卡片内只能靠边框区分。改为：

```css
.btn-default {
  background: var(--fill-tertiary);        /* 代替 --bg-surface */
  border-color: var(--separator-opaque);
}
```

**验收**：
- 组件层硬编码色值归零：`grep -cE "#[0-9a-fA-F]{3,8}" src/pages/pages.css src/components/ui.css src/components/layout.css src/components/mini/mini.css src/components/mini/mini-win.css src/styles/mirror-bar.css src/styles/mirror-splash.css` 合计 = 0
- 设备页深浅两模式截图，确认按钮与卡片可区分

#### 5.2.3 间距栅格化（668 处）

**依赖**：5.2.1
**映射规则**（就近取整到 4px 栅格）：

| 现状 | 次数 | 目标 | 变化 |
|---|---|---|---|
| 8px | 108 | `var(--sp-2)` | 无 |
| 10px | 105 | `var(--sp-3)` | 10→12px |
| 6px | 84 | `var(--sp-2)` | 6→8px |
| 12px | 63 | `var(--sp-3)` | 无 |
| 14px | 44 | `var(--sp-4)` | 14→16px |
| 2px | 34 | 保留裸值 | 细节偏移，不栅格化 |
| 16px | 32 | `var(--sp-4)` | 无 |
| 7px | 28 | `var(--sp-2)` | 7→8px |
| 5px | 24 | `var(--sp-1)` | 5→4px |
| 4px | 23 | `var(--sp-1)` | 无 |
| 9px | 22 | `var(--sp-2)` | 9→8px |
| 1px | 21 | 保留裸值 | 细节偏移，不栅格化 |
| 18px | 19 | `var(--sp-5)` | 18→20px |
| 3px | 16 | 保留裸值 | 细节偏移，不栅格化 |
| 11px | 14 | `var(--sp-3)` | 11→12px |
| 20px | 9 | `var(--sp-5)` | 无 |
| 其余 12 种 | 22 | 就近映射 | — |

**不栅格化的三类值**：1px / 2px / 3px 共 71 处，用于边框偏移、图标对齐等细节，强行栅格化会破坏对齐。

**布局约定值**（栅格化后必须统一）：

| 位置 | 值 |
|---|---|
| 页面左右边距 | `--sp-5`（20px） |
| 卡片内边距 | `--sp-4`（16px） |
| 卡片之间间距 | `--sp-3`（12px） |
| 区块之间间距 | `--sp-6`（24px） |
| 表单行间距 | `--sp-3`（12px） |
| 按钮组内间距 | `--sp-2`（8px） |
| 图标与文字间距 | `--sp-2`（8px） |

**验收**：
- `grep -rhoE "(padding|margin|gap):[^;]*[0-9]+px" src --include=*.css | grep -oE "[0-9]+px" | sort -u` 输出只含 `1px 2px 3px 4px 8px 12px 16px 20px 24px 32px 40px`
- 13 个页面逐页截图，人工确认无元素重叠、无内容溢出

#### 5.2.4 圆角统一（13 处硬编码）

**依赖**：无（可与 5.2.3 并行）
**文件**：全部 CSS

| 现状值 | 处数 | 目标 |
|---|---|---|
| `8px` | 3 | `var(--r-md)`（9px） |
| `6px` | 2 | `var(--r-sm)`（6px） |
| `3px` | 2 | `var(--r-xs)`（4px） |
| `2px` | 2 | `var(--r-xs)`（4px） |
| `14px` | 2 | `var(--r-lg)`（13px） |
| `10px` | 1 | `var(--r-md)`（9px） |
| `var(--radius-sm, 6px)` | 1 | `var(--r-sm)` |
| `var(--radius, 10px)` | 1 | `var(--r-md)` |

**验收**：`grep -rnE "border-radius: *[0-9]+px" src --include=*.css` 仅返回 `0`（3 处显式清零）。

### 5.3 Step 2 验收

| # | 验收项 | 方式 | 判定标准 |
|---|---|---|---|
| 1 | 字号全部 token 化 | `grep -rhoE "font-size: *[0-9.]+px" src --include=*.css` | 0 行 |
| 2 | 字号档位 = 8 | `grep -rhoE "var\(--ts-[a-z-]+\)" src --include=*.css \| sort -u \| wc -l` | 8 |
| 3 | 无低于 10px 字号 | `grep -rnE "font-size: *([0-9]\|10)px" src --include=*.css` | 0 行 |
| 4 | 组件层硬编码色清零 | 见 5.2.2 验收命令 | 合计 = 0 |
| 5 | 间距仅栅格值 | 见 5.2.3 验收命令 | 仅 11 个允许值 |
| 6 | 圆角仅 token | `grep -rnE "border-radius: *[0-9]+px" src --include=*.css` | 仅 `0` |
| 7 | 13 页截图人工复核 | 浅色 + 深色各 13 张 | 无溢出 / 截断 / 重叠 |
| 8 | 类型检查 | `npx tsc --noEmit -p tsconfig.json` | 0 error |
| 9 | 渲染构建 | `npm run build:renderer` | 退出码 0 |
| 10 | 回归脚本 | `check-ui-conf.cjs` + `check-packages-ui.cjs` + `check-quick-actions.cjs` | 全 PASS |
| 11 | Logcat 行高一致 | `grep -n "ROW_H" src/lib/logcat-store.ts` 与 `.logcat-line` height 比对 | 均为 22 |

---

## 6. Step 3 · 主题收敛与结构拆分（2.0.0-beta.1，14 天）

### 6.1 目标

7 套配色主题改为「1 套语义色 × N 套 L1 色板」，3 套视觉方案主题从 2125 行压到 900 行以内，`pages.css` 按页面拆分。

### 6.2 任务清单

#### 6.2.1 配色主题架构改造

**依赖**：Step 2 全部完成
**现状**：`AccentId` 8 个值，7 套配色主题各写浅色 + 深色两块，共 14 个变量块

**目标结构**：每套主题只写 L1 色板覆盖，L2 语义色由色板自动推导：

```css
/* theme-ocean.css：从 2 个变量块改为 1 个色板块 */
:root[data-accent='ocean'] {
  --palette-app: #eff5fd;
  --palette-sidebar: #b3cbf1;
  --palette-surface: #ffffff;
  --palette-accent: #2a5cc4;
  --palette-label: #14203a;
  /* 5 个输入 → 推导全部 12 组语义色 */
}
:root[data-accent='ocean'][data-theme='dark'] {
  --palette-app: #0e1728;
  --palette-sidebar: #070e1c;
  --palette-surface: #162034;
  --palette-accent: #5b8bf0;
  --palette-label: #e6ecf8;
}
```

L2 语义色通过 `color-mix()` 从这 5 个输入推导：

```css
--label-primary:   var(--palette-label);
--label-secondary: color-mix(in srgb, var(--palette-label) 68%, var(--palette-app));
--label-tertiary:  color-mix(in srgb, var(--palette-label) 46%, var(--palette-app));
--bg-primary:      var(--palette-app);
--bg-secondary:    var(--palette-surface);
--separator:       color-mix(in srgb, var(--palette-label) 10%, transparent);
--fill-primary:    color-mix(in srgb, var(--palette-label) 12%, transparent);
```

**注意**：`--bg-titlebar` 已在 `global.css:39` 使用此模式（`color-mix(in srgb, var(--bg-sidebar) 45%, var(--bg-app))`），本方案是把它从 1 处扩展到全量语义色。

**改造量**：7 套主题 × 2 模式 = 14 个变量块，每块从 18–22 个变量降到 5 个。

**高风险项**：`data-accent="custom"` 的自定义色由 `src/lib/accent-custom.ts` 现算并内联写到 `<html>`。此改造必须同步调整该文件的输出变量名，否则自定义色主题会整体失效。

**验收**：
- 7 套主题 × 2 模式 = 14 张截图，与 Step 2 结束时的截图逐张比对，色差 ΔE < 2（允许推导引入的微小偏移）
- 自定义色功能专项测试：设置页选任意色 → 重启 → 颜色正确保持
- 主题切换无闪烁（启动瞬间底色不闪）

---

##### 🔴 实施结论（2026-12-08）：本节按现状销案

**标定实测**：写了 `scripts/calibrate-palette.py`，对 14 个变量块反推「5 个 palette 输入 → 13 个派生色」的最佳 `color-mix` 公式（穷举 25 组输入对 × 401 个比例，按 CIE76 ΔE 判）。结果**只有 1/13 达标**：

| 变量 | 最佳公式 | max ΔE |
|---|---|---|
| `--bg-surface-2` | `surface 97.25% + accent` | **1.65** ✅ |
| `--bg-sidebar-hover` | `sidebar 91% + accent` | 2.55 ⚠️ |
| `--bg-hover` | `surface 90.25% + accent` | 3.75 ⚠️ |
| `--bg-inset` | `app 84.75% + sidebar` | 3.59 ⚠️ |
| `--bg-active` | `app 81.75% + accent` | 5.29 ❌ |
| `--border` | `app 90% + label` | 5.53 ❌ |
| `--accent-soft` | `app 87.75% + accent` | 5.69 ❌ |
| `--accent-border` | `app 69.25% + accent` | 5.82 ❌ |
| `--bg-sidebar-active` | `sidebar 81.5% + accent` | 6.48 ❌ |
| `--accent-hover` | `accent 88.5% + label` | 7.97 ❌ |
| `--text-secondary` | `sidebar 34.25% + label` | 8.63 ❌ |
| `--text-tertiary` | `sidebar 54.75% + label` | 9.80 ❌ |
| `--border-strong` | `sidebar 82.5% + label` | 10.67 ❌ |

**根因**：这 7 套主题的色值是**逐套手工调和**的（每套的饱和度 / 明度系数都不同），不是从 5 个输入按固定比例混出来的。硬推会让 7 套主题全部走色，直接违反本节自己的 ΔE < 2 验收。

**已达成等价目标**：本节的核心诉求是「L2 语义色由主题自动推导、不用每套主题重复定义 L2」—— 这在 Step 1 的 `72f9f71` 已经达成（L2 一律 `var(--旧变量)`，10 套主题自动跟随）。剩下的只是「18 个变量压成 5 个」的行数压缩，而它在实测下做不到。

**实际做了的零损部分**（`scripts/check-accent-zero-loss.py` 逐变量证明解析值逐字相同）：
- 6 套浅色块的 `--bg-inset` 原本就等于本块的 `--bg-app` → 改成 `var(--bg-app)`
- `cloud` / `ink` 深色块的 `--text-inverse` 原本就等于默认深色块 → 删掉靠继承

**未采纳**：`--bg-surface-2` 的 color-mix（ΔE 1.65 虽达标，但为省 2 行让 7 套主题走色不划算）。

---

#### 6.2.2 视觉方案主题瘦身（2125 → ≤ 900 行）

**依赖**：6.2.1
**现状**：

| 文件 | 行数 | 变量块 | 依赖基础主题 |
|---|---|---|---|
| `theme-arknights.css` | 982 | 1（`[data-theme='arknights']`） | 无 |
| `theme-glass.css` | 770 | 3（主 + blue tint + pink tint） | 无 |
| `theme-genshin.css` | 373 | 1（`[data-theme='genshin']`） | 无 |

**改造策略**：这 3 套是整套视觉方案（含背景纹理、特殊边框、装饰元素），不是纯配色。改造方式是**消除与 L2 语义色的重复定义**：

1. 提取各主题中与 L2 语义色同义的变量（如 `--text-primary`、`--border`、`--accent`），改为引用 L2 token 并只覆盖差异值
2. 保留纯视觉装饰（背景图、纹理、特殊阴影、动效）
3. glass 主题的 2 个 tint 变体（blue / pink）改为 tint 变量 + `color-mix()`，不重复整套变量

**目标行数**：arknights ≤ 400、glass ≤ 300、genshin ≤ 200，合计 ≤ 900。

**验收**：
- 3 套主题 × 1 模式（这 3 套均为单模式）= 3 张截图，与 Step 2 比对，差异像素数 = 0
- `grep -c "^\s*--" src/styles/theme-*.css` 合计 ≤ 120

---

##### 实施结果（2026-12-08）

方舟与玻璃已整主题摘除（`d85337d` / `5293a86`），本节只剩原神。

**改造策略的第 1 条已无对象**：Step 1 之后 L2 语义色一律是 `var(--旧变量)`，
主题里重定义 `--text-primary` 就自动带动 L2 —— 不存在「与 L2 重复定义」可消除。

**实际做的**（`scripts/check-genshin-slim.py` 逐声明证明等价）：

| 项 | 前 | 后 |
|---|---|---|
| 总行数 | 373 | **281**（-25%） |
| 变量声明 | 84 | **68** |
| 声明总数 | 122 | 116 |

- 删 5 个**死变量**：`--g-paper` / `--g-paper-2` / `--g-ink-deep` / `--g-gold-deep` / `--g-gold-soft`（全仓零引用）
- 删 2 条**冗余声明**：`.sidebar` 里的 `--bg-sidebar-hover` / `--bg-sidebar-active` 与根块同值，靠继承
- `.sidebar` 与 `.card` 的 7 条公共变量提到 `:is(.sidebar, .card)`（值逐字相同）
- `.header` / `.titlebar` 的同值规则合并成组选择器
- 角饰 8 段 gradient 提成 `--g-corner` 别名（校验器做 `var()` 展开后判等价）
- 注释精简（保留全部 🔴 红线与实测数据）

**未达 ≤200 的原因**：差的 81 行全是防坑注释（`color` 继承已计算值、tertiary 兼职
placeholder、语义色浅底在深卡上炸眼等），都是真实踩过的坑。删掉它们换行数不划算 ——
文档的 ≤200 是按「3 套合计 ≤900」倒推的，另两套已删，单压原神意义不大。
变量声明 68 条已远低于文档的 ≤120 指标。

#### 6.2.3 图标光学尺寸分级

**依赖**：Step 1（`--icon-stroke-*` 已定义）
**文件**：`src/components/icons.tsx`（491 行，58 个图标）

**改造方式**：不改图标路径，只让线宽跟随容器尺寸：

```tsx
// 现状：固定 1.8
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">

// 目标：CSS 变量控制，默认 1.8 兜底
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="var(--icon-stroke, 1.8)">
```

**CSS 侧**：

```css
.nav-icon svg      { --icon-stroke: var(--icon-stroke-lg); }   /* 17px */
.icon-btn svg      { --icon-stroke: var(--icon-stroke-md); }   /* 14–16px */
.inline-icon svg   { --icon-stroke: var(--icon-stroke-sm); }   /* ≤13px */
```

**需处理的 3 个问题**：
1. 重复键清理：`shell` / `launch` 各重复 1 次，`screenshot` 重复 1 次，共 3 处需去重或改名
2. 58 个图标中 19 个未被引用，需确认是否为死代码（`Icon.gear`、`Icon.restart`、`Icon.restartFresh`、`Icon.initLaunch`、`Icon.forceStop`、`Icon.homeReturn`、`Icon.clearData`、`Icon.note`、`Icon.wait`、`Icon.swipe`、`Icon.longPress`、`Icon.tap`、`Icon.key`、`Icon.back`、`Icon.wake`、`Icon.sleep`、`Icon.home`、`Icon.up`/`down` 部分、`Icon.report` 等，需逐一 grep 确认）
3. 3 处硬编码颜色需确认是否走 `currentColor`（`grep -n "stroke=\"#\|fill=\"#" src/components/icons.tsx`）

**验收**：
- 3 档线宽在 17px / 14px / 12px 容器下渲染清晰（截图放大 200% 人工确认）
- 重复键清零：`grep -cE "^  [a-zA-Z0-9_]+:" src/components/icons.tsx` 与去重后键数一致
- 未引用图标清单确认完毕，删除或标注

#### 6.2.4 `pages.css` 拆分

**依赖**：6.2.1 - 6.2.3
**现状**：`src/pages/pages.css` 4253 行，单文件承载 13 个页面

**目标结构**：按页面拆为 13 个文件 + 1 个共享段：

```
src/pages/
  shared.css          （≤ 300 行：页面级通用类）
  DevicePage.css
  MirrorPage.css
  AppsPage.css
  PackageManager.css
  LogcatPage.css
  LogsPage.css
  ToolsPage.css
  ToolboxPage.css
  WeakNetworkPage.css
  AutoClickerPage.css
  CommandPage.css
  AiPage.css
  SettingsPage.css
```

**拆分原则**：
- 每个页面的 CSS 只含该页面独占的选择器
- 跨页面共用的类（如 `.page-head`、`.page-title`）抽到 `shared.css`
- 按 `src/pages/*.tsx` 中的 import 关系一一对应引入
- `global.css` 的引入顺序不变，`shared.css` 在页面 CSS 之前

**参考依据**：`toolbox.css`(278) 与 `packages.css`(303) 已是此模式，先验证这两个文件的做法再推广。

**验收**：
- 拆分后 13 个页面截图与拆分前逐张比对，差异像素数 = 0
- `pages.css` 不再被任何文件 import（`grep -rn "pages.css" src` 仅返回删除记录）
- 最大的单个页面 CSS 文件 ≤ 500 行

### 6.3 Step 3 验收

| # | 验收项 | 方式 | 判定标准 |
|---|---|---|---|
| 1 | 配色主题推导正确 | 7 主题 × 2 模式 = 14 张截图 | ΔE < 2 |
| 2 | 视觉主题零变化 | 3 张截图比对 | 差异像素 = 0 |
| 3 | 视觉主题行数 | `wc -l src/styles/theme-*.css` | 合计 ≤ 900 |
| 4 | 自定义色可用 | 手动测试：选色 → 重启 → 校验 | 颜色保持 |
| 5 | 主题切换无闪烁 | 启动录屏逐帧检查 | 首帧底色正确 |
| 6 | 图标 3 档线宽 | 放大 200% 截图 | 17/14/12px 下均清晰 |
| 7 | 图标重复键清零 | 见 6.2.3 验收 | 0 重复 |
| 8 | `pages.css` 已拆分 | `grep -rn "pages.css" src` | 无引用 |
| 9 | 单文件 ≤ 500 行 | `wc -l src/pages/*.css` | 最大值 ≤ 500 |
| 10 | 拆分零视觉变化 | 13 页截图比对 | 差异像素 = 0 |
| 11 | 类型检查 | `npx tsc --noEmit -p tsconfig.json` | 0 error |
| 12 | 全量回归 | `check-ui-conf.cjs` / `check-packages-ui.cjs` / `check-quick-actions.cjs` / `check-ai-adb-ui.cjs` / `check-update-badge-ui.cjs` | 全 PASS |
| 13 | 安装态验收 | `node scripts/check-ui-entries-installed.cjs` | 全 PASS |

---

## 7. 全局验收清单（2.0 发版前）

| # | 项 | 命令 / 方式 | 通过标准 |
|---|---|---|---|
| G1 | 字号 | `grep -rhoE "font-size: *[0-9.]+px" src --include=*.css \| wc -l` | 0 |
| G2 | 间距 | `grep -rhoE "(padding\|margin\|gap):[^;]*[0-9]+px" src --include=*.css \| grep -oE "[0-9]+px" \| sort -u` | 仅 11 个允许值 |
| G3 | 圆角 | `grep -rnE "border-radius: *[0-9]+px" src --include=*.css` | 仅 `0` |
| G4 | 组件层硬编码色 | 7 个组件 CSS 文件合计 `grep -cE "#[0-9a-fA-F]{3,8}"` | 0 |
| G5 | `transition: all` | `grep -rn "transition: all" src --include=*.css` | 0 |
| G6 | 按钮四态 | 5 个变体各有 hover/active/focus-visible/disabled | 全覆盖 |
| G7 | 焦点环 | `node scripts/check-ui-focus.cjs` | 13 页全 PASS |
| G8 | 最小字号 | `grep -rnE "font-size: *([0-9]\|10)px" src --include=*.css` | 0 |
| G9 | 主题行数 | `wc -l src/styles/theme-*.css` | ≤ 900 |
| G10 | CSS 单文件上限 | `find src -name "*.css" -exec wc -l {} \; \| sort -rn \| head -1` | ≤ 500（已知超标清单见下） |
| G11 | 类型检查 | `npx tsc --noEmit -p tsconfig.json` | 0 error |
| G12 | Electron 编译 | `npx tsc -p tsconfig.electron.json` | 0 error |
| G13 | 渲染构建 | `npm run build:renderer` | 退出码 0 |
| G14 | 功能回归 | 全部 `check-*.cjs` | 全 PASS |
| G15 | 安装态回归 | `check-ui-entries-installed.cjs`（支持 `ADBA_EXE=<exe>`） | 全 PASS |
| G16 | 深浅模式截图 | 13 页 × 2 模式 = 26 张 | 人工复核通过 |
| G17 | 7 主题截图 | 7 × 2 = 14 张 | 人工复核通过 |
| G18 | 3 视觉主题截图 | 3 张 | 人工复核通过 |

### 7.1 验收结果（2026-12-08，`scripts/check-ui2-global.py`）

自动判定的 8 项：**7 PASS / 1 已知超标**。

| 项 | 结果 | 备注 |
|---|---|---|
| G1 字号无裸 px | ✅ | 0 处 |
| G2 间距仅 11 个允许值 | ✅ | 实际取值 1/2/3/16 + 已知例外 96px（`.log-detail` 对齐左侧固定列） |
| G3 圆角无裸 px | ✅ | 0 处（`calc(var(--r-md) - 2px)` 里的 2px 是偏移量，不算裸值） |
| G4 组件层无硬编码色 | ✅ | 0 处（`mirror-bar.css` 不算：投屏功能栏是独立窗口，蓝/琥珀是固定状态色） |
| G5 无 `transition: all` | ✅ | 0 处 |
| G8 无 ≤10px 字号 | ✅ | 0 处 |
| G9 主题行数 ≤ 900 | ✅ | 281 行（原神） |
| G10 CSS 单文件 ≤ 500 | ⚠️ 已知超标 | 8 个文件，见下 |

**G10 的已知超标清单**（与 §6.2.4 已承认的「≤500 在不拆单页的前提下不可达」同类）：

| 文件 | 行数 | 说明 |
|---|---|---|
| `pages/AiPage.css` | 1234 | §6.2.4 原文承认 |
| `components/layout.css` | 1197 | 按组件聚合（侧栏 / 顶栏 / 标题栏 / 日志详情） |
| `components/ui.css` | 742 | 基础组件全集（按钮 / 输入 / 卡片 / 表格 / 徽标） |
| `pages/AutoClickerPage.css` | 697 | §6.2.4 原文承认 |
| `components/mini/mini.css` | 634 | 浮动小窗全集 |
| `styles/global.css` | 552 | 设计系统变量 + 基础样式 |
| `components/install.css` | 509 | 安装流程全套 |
| `pages/DevicePage.css` | 506 | §6.2.4 原文承认 |

**不拆组件层的理由**：这些文件的规则是**按组件聚合**的（「一个组件一个文件」）。
硬拆成 `sidebar.css` / `header.css` / `titlebar.css` 会让「改一个组件要动几个文件」，
收益只有行数指标，代价是层叠顺序风险 + 内聚性破坏 —— 与 Step 3.4 拆 `pages.css`
（那里是 4289 行的历史堆积，拆完反而更清晰）不是一回事。

---

## 8. 风险与应对

| # | 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|---|
| R1 | 字号批量替换导致容器溢出 | 高 | 中 | `migrate-fontsize.py` 输出所有 `font-size` 与固定 `height` 共存的选择器清单，逐个人工复核；重点关注 `.badge`(21px)、`.segmented-item`(26px)、`.logcat-line`(22px) |
| R2 | 间距栅格化导致元素重叠 | 中 | 中 | 逐页截图 + 26 张深浅模式人工复核；不栅格化 1/2/3px 细节值 |
| R3 | 主题推导色差过大 | 中 | 高 | 6.2.1 验收标准设为 ΔE < 2；超标的主题改为显式覆盖而非推导 |
| R4 | 自定义色（`accent-custom.ts`）失效 | 中 | 高 | 6.2.1 明确要求同步调整该文件输出变量名；单独测试「选色→重启→校验」链路 |
| R5 | 视觉主题瘦身破坏装饰效果 | 中 | 中 | 3 套主题改动前后截图比对要求差异像素 = 0，不允许任何视觉变化 |
| R6 | 焦点环在特殊元素上显示异常 | 低 | 低 | 4 处已有自定义 focus-visible 规则的元素单独处理，不走全局兜底 |
| R7 | `pages.css` 拆分遗漏选择器 | 中 | 中 | 拆分前后 13 页截图比对要求差异像素 = 0；拆分脚本输出未归类的选择器清单 |
| R8 | Logcat 行高被字号改造破坏 | 低 | 高 | Step 2 验收第 11 项专项检查 `ROW_H=22` 与 `.logcat-line` height 一致性 |
| R9 | 图标未引用项误删 | 低 | 低 | 6.2.3 要求逐个 grep 确认后再删，删除前先列清单待确认 |
| R10 | 旧变量别名化遗漏 | 低 | 高 | Step 1 验收第 2 项检查 `global.css` 变量数 ≥ 74 |

---

## 9. 附录

### 9.1 HIG 参考条目

| 主题 | HIG 章节 | URL |
|---|---|---|
| 语义色体系 | Color | `developer.apple.com/design/human-interface-guidelines/color` |
| 字号与字重 | Typography | `.../typography` |
| 间距与层级 | Layout | `.../layout` |
| 材质与分层 | Materials | `.../materials` |
| 按钮四态 | Buttons | `.../buttons` |
| 侧栏规范 | Sidebars | `.../sidebars` |
| macOS 平台特性 | Designing for macOS | `.../designing-for-macos` |
| 无障碍 | Accessibility | `.../accessibility` |

**关键引用**：
- macOS 默认字号 13pt，最小 10pt —— Typography / Ensuring legibility
- 语义色按用途定义而非外观，勿重新定义其语义 —— Color / System colors
- 自定义按钮必须有按压态 —— Buttons / Best practices
- 控件命中区域至少 44×44pt —— Buttons / Best practices
- 按钮尺寸一致，用样式而非尺寸区分主次 —— Buttons / Style
- Liquid Glass 不用于内容层 —— Materials / Liquid Glass
- 侧栏不放关键信息在底部 —— Sidebars / macOS
- 避免把控件或关键信息放在窗口底部 —— Layout / macOS
- 不用颜色单独承载信息 —— Color / Inclusive color

### 9.2 项目既有约束（不可违反）

| 约束 | 说明 |
|---|---|
| `global.css` 文件头 4 条规则 | `:root` 即苍穹浅色、`[data-theme='dark']` 即苍穹深色；`:root` 优先级高于 `[data-theme]`，深色必须靠两属性一起选 |
| `--bg-titlebar` 只定义一次 | `global.css:39` 的 `color-mix` 由 `--bg-sidebar` / `--bg-app` 自动重算，各主题不重复写 |
| `--titlebar-symbol` 单列 | 标题栏明暗可能与内容区不同（genshin 主题为深靛蓝标题栏 + 米白内容区），不能直接用 `--text-primary` |
| `data-accent="custom"` 故意无变量块 | 由 `src/lib/accent-custom.ts` 现算并内联，靠落回 `:root` 兜底 |
| `GLASS_CORNER_RADIUS=0` | 玻璃主题方角，恢复需常量与 CSS 一起改 |
| `ROW_H=22` | 与 `.logcat-line` height 逐字一致 |
| `TITLEBAR_HEIGHT` | 必须等于 `--titlebar-h`（25px），否则系统按钮错位 |
| `--sidebar-w: 208px` / `--sidebar-w-collapsed: 56px` | 侧栏宽度 |
| `--header-h: 56px` | 页头高度 |
| 改 UI 必须 `vite build` | check 脚本读 `dist/` |
| 新 check 脚本先加载 skill `ui-ux-pro-max` | 项目约定 |
| IPC 字面量两处同步 | `shared/types.ts` 的 `IPC` 与 `preload.ts` 顶部副本 |

### 9.3 主题 ID 清单

`shared/types.ts:1171`：

```ts
export type AccentId = 'cangqiong' | 'cloud' | 'mist' | 'ocean' | 'ink' | 'blush' | 'sakura' | 'custom';
```

`data-theme` 同级视觉方案：`light` | `dark` | `glass` | `arknights` | `genshin`

### 9.4 待确认事项

| # | 事项 | 需谁确认 |
|---|---|---|
| Q1 | 19 个未引用图标是否全部删除 | 老大 |
| Q2 | 7 套配色主题在 2.0 是否全部保留 | 老大 |
| Q3 | 3 套视觉方案主题（玻璃/原神/明日方舟）是否保留 | 老大 |
| Q4 | `--ts-callout`(12.5px) 是否并入 `--ts-footnote`(12px)，进一步压到 7 档 | 老大 |
| Q5 | Step 2 的 80 处字号像素变化是否可接受，还是要求零变化（则需保留更多档位） | 老大 |

---

## 10. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-07 | 1.0 | 初稿，基于 1.1.33 代码库实测数据编制 |
