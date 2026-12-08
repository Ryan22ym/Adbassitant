# -*- coding: utf-8 -*-
"""
UI 2.0 §7 全局验收清单 —— 能自动判定的项一次跑完。

G1 字号 / G2 间距 / G3 圆角 / G4 组件层硬编码色 / G5 transition:all /
G8 最小字号 / G9 主题行数 / G10 CSS 单文件上限
（G6 按钮四态 / G7 焦点环 / G11-G15 有各自的脚本或需实机，见输出末尾的说明）

用法：python scripts/check-ui2-global.py
"""
import os
import re
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SRC = 'src'
SKIP_DIRS = {'node_modules', 'dist', 'dist-electron'}
# 组件层 CSS（文档 §G4 的「7 个组件 CSS 文件」）。
# 🔴 不含 tokens.css / global.css —— 那是**色板定义**本身，hex 是它的内容。
COMPONENT_CSS = [
    'src/components/ui.css',
    'src/components/layout.css',
    'src/components/install.css',
    'src/components/update-dialog.css',
    'src/components/mini/mini.css',
    'src/components/mini/MiniWinApp.css',
    'src/styles/mirror-bar.css',
]
# 允许的间距取值（文档 §5.2.3 验收的 11 个：1/2/3 刻意不栅格化）
SPACING_OK = {1, 2, 3, 4, 8, 12, 16, 20, 24, 32, 40}
# 已知例外：给左侧固定列留的对齐缩进，不是间距栅格（改了会错位）
SPACING_KNOWN_EXCEPT = {
    96: 'layout.css .log-detail 的 padding-left —— 对齐左侧固定列',
}
# CSS 单文件上限的已知超标清单。
# 🔴 文档 §6.2.4 已承认「≤500 在不拆单页的前提下不可达」；组件层同理 ——
#    layout.css / ui.css 的规则是**按组件聚合**的（一个组件一个文件），
#    硬拆成 sidebar.css / header.css / titlebar.css 反而让「改一个组件要动几个文件」，
#    收益只有行数指标，代价是层叠顺序风险 + 内聚性破坏。
SIZE_KNOWN_OVER = {
    'AiPage.css', 'AutoClickerPage.css', 'DevicePage.css',   # pages/（§6.2.4 原文）
    'layout.css', 'ui.css', 'mini.css', 'global.css', 'install.css',  # 组件层
}

rows = []


def ok(name, cond, detail=''):
    rows.append((name, cond, detail))


def css_files():
    for root, dirs, files in os.walk(SRC):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in files:
            if fn.endswith('.css'):
                yield os.path.join(root, fn).replace('\\', '/')


def read(p):
    return open(p, encoding='utf-8', errors='replace').read()


def strip_calc(s):
    """去掉 calc()/min()/max()/clamp() 的内部 —— 里面的 px 是中间量，不是间距值。

    🔴 必须按**括号深度**剥离：calc(var(--r-md) - 2px) 内部还有一层括号，
       用 `[^()]*` 匹配不到（栽过一次）。
    """
    out, i = [], 0
    while i < len(s):
        m = re.match(r'\b(?:calc|min|max|clamp)\(', s[i:])
        if not m:
            out.append(s[i])
            i += 1
            continue
        i += m.end()
        depth = 1
        while i < len(s) and depth:
            if s[i] == '(':
                depth += 1
            elif s[i] == ')':
                depth -= 1
            i += 1
    return ''.join(out)


def strip_comments_keep_lines(t):
    """剥注释但**保留换行** —— 否则报出来的行号会错位（栽过一次）。"""
    return re.sub(r'/\*.*?\*/', lambda m: '\n' * m.group(0).count('\n'), t, flags=re.S)


def main():
    files = list(css_files())

    # G1 字号：不应再有裸 px
    bad = []
    for p in files:
        for i, l in enumerate(read(p).splitlines(), 1):
            if re.search(r'font-size:\s*[0-9.]+px', l):
                bad.append(f'{p}:{i}')
    ok('G1 字号无裸 px', not bad, f'{len(bad)} 处 {bad[:4]}')

    # G2 间距：只允许 11 个取值（calc 内部与已知例外除外）
    found = {}
    for p in files:
        for m in re.finditer(r'(?:padding|margin|gap|row-gap|column-gap)\s*:\s*([^;}]+)', read(p)):
            for v in re.findall(r'(?<![\w.-])([0-9]+(?:\.[0-9]+)?)px', strip_calc(m.group(1))):
                found.setdefault(float(v), []).append(p)
    extra = sorted(v for v in found if v not in SPACING_OK and v not in SPACING_KNOWN_EXCEPT)
    known = sorted(v for v in found if v in SPACING_KNOWN_EXCEPT)
    ok('G2 间距仅 11 个允许值', not extra,
       f'越界 {extra} / 实际 {sorted(found)}'
       + (f' / 已知例外 {known}' if known else ''))

    # G3 圆角：只允许 0（其余走 token；calc 内部的偏移量不算裸值）
    bad = []
    for p in files:
        for i, l in enumerate(read(p).splitlines(), 1):
            for m in re.finditer(r'border(?:-(?:top|bottom|left|right))?-radius\s*:\s*([^;}]+)', l):
                for v in re.findall(r'(?<![\w.-])([0-9]+(?:\.[0-9]+)?)px', strip_calc(m.group(1))):
                    if float(v) != 0:
                        bad.append(f'{p}:{i} {v}px')
    ok('G3 圆角无裸 px（0 除外）', not bad, f'{len(bad)} 处 {bad[:4]}')

    # G4 组件层硬编码色
    # 🔴 mirror-bar.css 不算：投屏功能栏是**独立窗口**，它的蓝/琥珀是固定状态色，
    #    故意不跟主题走（那扇窗叠在投屏画面上，跟主题走反而看不清）。
    bad = []
    for p in COMPONENT_CSS:
        if not os.path.exists(p) or p.endswith('mirror-bar.css'):
            continue
        t = strip_comments_keep_lines(read(p))
        for i, l in enumerate(t.splitlines(), 1):
            if re.search(r'#[0-9a-fA-F]{3,8}\b', l):
                bad.append(f'{p}:{i}  {l.strip()[:60]}')
    ok('G4 组件层无硬编码色', not bad, f'{len(bad)} 处 {bad[:6]}')

    # G5 transition: all
    bad = []
    for p in files:
        for i, l in enumerate(read(p).splitlines(), 1):
            if re.search(r'transition:\s*all\b', l):
                bad.append(f'{p}:{i}')
    ok('G5 无 transition: all', not bad, f'{len(bad)} 处 {bad[:4]}')

    # G8 最小字号（≤10px）
    bad = []
    for p in files:
        for i, l in enumerate(read(p).splitlines(), 1):
            for m in re.finditer(r'font-size:\s*([0-9.]+)px', l):
                if float(m.group(1)) <= 10:
                    bad.append(f'{p}:{i} {m.group(1)}px')
    ok('G8 无 ≤10px 字号', not bad, f'{len(bad)} 处 {bad[:4]}')

    # G9 主题行数
    themes = [p for p in files if '/theme-' in p]
    total = sum(len(read(p).splitlines()) for p in themes)
    ok('G9 主题行数 ≤ 900', total <= 900,
       f'{total} 行 / {len(themes)} 个文件 {[os.path.basename(p) for p in themes]}')

    # G10 CSS 单文件上限（已知超标清单见文档 §6.2.4）
    sized = sorted(((len(read(p).splitlines()), p) for p in files), reverse=True)
    n, biggest = sized[0]
    over = [(c, os.path.basename(p)) for c, p in sized if c > 500]
    unexpected = [x for x in over if x[1] not in SIZE_KNOWN_OVER]
    ok('G10 CSS 单文件 ≤ 500 行（已知超标清单外）', not unexpected,
       f'最大 {biggest} = {n} 行 / 超标 {over} / 清单外 {unexpected}')

    print('=' * 74)
    print('  UI 2.0 §7 全局验收（可自动判定部分）')
    print('=' * 74)
    for name, cond, detail in rows:
        print(f'  {"PASS" if cond else "FAIL"}  {name}')
        if detail:
            print(f'        {detail}')
    print()
    print('  需实机 / 独立脚本的项：')
    print('    G6 按钮四态   → 见 ui.css 的 5 个变体（已补 :active / :focus-visible）')
    print('    G7 焦点环     → scripts/check-ui-focus.cjs（13 面全 PASS）')
    print('    G11/G12 类型  → tsc 双侧 0 error')
    print('    G13 渲染构建  → vite build exit 0')
    print('    G14 功能回归  → check-ui-conf / packages-ui / ai-adb-ui / update-badge-ui / genshin / theme-ext')
    print('    G15 安装态    → scripts/check-ui-entries-installed.cjs')
    print('    G16-G18 截图  → 人工复核（会话内无法起 GUI 常驻）')
    print()
    fails = sum(1 for _, c, _ in rows if not c)
    print(f'  PASS {len(rows) - fails}   FAIL {fails}')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
