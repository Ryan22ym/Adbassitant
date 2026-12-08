# -*- coding: utf-8 -*-
"""
UI 2.0 §6.2.1 可行性分析：找出「删掉也不改变任何像素」的变量。

三类可零损删除：
  A. 值恒等于本块的某个 palette 输入（--bg-app / --bg-sidebar / --bg-surface /
     --accent / --text-primary）
  B. 值恒等于「默认块」（浅色 = :root，深色 = [data-theme='dark']）——
     删掉后自然继承，解析结果逐字相同
  C. 值在所有块里恒定（所有浅色块同值 / 所有深色块同值）—— 可上提到默认块

输出每类的清单，供改写 global.css 时逐条核对。
"""
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

CSS = 'src/styles/global.css'

INPUT_VARS = ['--bg-app', '--bg-sidebar', '--bg-surface', '--accent', '--text-primary']
ALL_VARS = [
    '--bg-app', '--bg-sidebar', '--bg-sidebar-hover', '--bg-sidebar-active',
    '--bg-surface', '--bg-surface-2', '--bg-hover', '--bg-active', '--bg-inset',
    '--border', '--border-strong',
    '--text-primary', '--text-secondary', '--text-tertiary', '--text-inverse',
    '--accent', '--accent-hover', '--accent-soft', '--accent-border',
]


def parse_blocks(text):
    # 🔴 先剥注释：文件头那段注释里有 `{`（示例代码），不剥会把注释当成选择器
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    out = []
    for m in re.finditer(r'^([^\n{}][^{}]*)\{([^}]*)\}', text, re.M):
        sel = ' '.join(m.group(1).split())
        body = m.group(2)
        if '--bg-app' not in body:
            continue
        v = {}
        for line in body.splitlines():
            line = line.split('/*')[0].strip()
            mm = re.match(r'^(--[a-z0-9-]+)\s*:\s*([^;]+);', line)
            if mm:
                v[mm.group(1)] = mm.group(2).strip()
        out.append((sel, v))
    return out


def mode_of(sel):
    return 'dark' if "data-theme='dark'" in sel or 'data-theme="dark"' in sel else 'light'


def main():
    text = open(CSS, encoding='utf-8').read()
    blocks = [b for b in parse_blocks(text) if b[0] != 'body']
    base_light = next(v for sel, v in blocks if sel == ':root')
    base_dark = next(v for sel, v in blocks if "data-theme='dark'" in sel)

    print(f'共 {len(blocks)} 个配色块（浅 {sum(1 for s, _ in blocks if mode_of(s) == "light")} / '
          f'深 {sum(1 for s, _ in blocks if mode_of(s) == "dark")}）\n')

    catA, catB, catC = [], [], []

    for var in ALL_VARS:
        if var in INPUT_VARS:
            continue
        for sel, v in blocks:
            if sel in (':root', "[data-theme='dark']"):
                continue  # 默认块本身不动
            if var not in v:
                continue
            m = mode_of(sel)
            val = v[var].lower()
            basev = (base_dark if m == 'dark' else base_light).get(var, '').lower()

            # A：等于本块某个输入
            hit = None
            for iv in INPUT_VARS:
                if iv in v and v[iv].lower() == val:
                    hit = iv
                    break
            if hit:
                catA.append((var, sel, val, f'= {hit}'))
                continue
            # B：等于默认块
            if basev and basev == val:
                catB.append((var, sel, val, f'= 默认块 {m}'))
                continue

        # C：所有非默认块同值（按模式分组）
        for m in ('light', 'dark'):
            vals = {v[var].lower() for sel, v in blocks
                    if mode_of(sel) == m and sel not in (':root', "[data-theme='dark']") and var in v}
            if len(vals) == 1:
                catC.append((var, m, vals.pop()))

    def dump(title, rows, fmt):
        print('=' * 78)
        print(title, f'（{len(rows)} 条）')
        print('=' * 78)
        for r in rows:
            print('  ' + fmt(r))
        print()

    dump('A. 值 = 本块的 palette 输入（可直接删，改成引用）', catA,
         lambda r: f'{r[0]:<22}{r[1]:<44}{r[2]:<10}{r[3]}')
    dump('B. 值 = 默认块（可直接删，靠继承）', catB,
         lambda r: f'{r[0]:<22}{r[1]:<44}{r[2]:<10}{r[3]}')
    dump('C. 同一模式下所有主题同值（可上提到默认块）', catC,
         lambda r: f'{r[0]:<22}{r[1]:<8}{r[2]}')

    # 统计每块实际需要保留的变量数
    print('=' * 78)
    print('按「A+B 全删」估算每块剩余变量数')
    print('=' * 78)
    drop = {(v, s) for v, s, _, _ in catA} | {(v, s) for v, s, _, _ in catB}
    total_before = total_after = 0
    for sel, v in blocks:
        if sel in (':root', "[data-theme='dark']"):
            continue
        before = len([k for k in v if k in ALL_VARS])
        after = len([k for k in v if k in ALL_VARS and (k, sel) not in drop])
        total_before += before
        total_after += after
        print(f'  {sel:<46}{before:>3} → {after:>3}')
    print(f'  {"合计":<46}{total_before:>3} → {total_after:>3}')


if __name__ == '__main__':
    main()
