# -*- coding: utf-8 -*-
"""
UI 2.0 §6.2.1 标定：反推「5 个 palette 输入 → 13 个派生色」的 color-mix 公式。

做法
----
1. 从 global.css 解析出 14 个变量块（:root 浅 + [data-theme=dark] 深 + 6 套 accent × 2）。
2. 每个块取 5 个输入：app / sidebar / surface / accent / label。
3. 对每个待派生变量，在公式族里穷举：
      mix(A, B, p)   A,B ∈ 5 个输入（可相同 → 退化成纯色），p ∈ 0..100 步长 0.25
   取「14 个块里最大 ΔE 最小」的那条。
4. 输出每条公式与它的 max ΔE，供人工决定是否采纳（门槛 ΔE < 2）。

ΔE 用 CIE76（Lab 欧氏距离）—— 比 CIEDE2000 更严，够用。
"""
import re
import sys
import math
import itertools

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

CSS = 'src/styles/global.css'

INPUTS = {
    '--bg-app': 'app',
    '--bg-sidebar': 'sidebar',
    '--bg-surface': 'surface',
    '--accent': 'accent',
    '--text-primary': 'label',
}

# 待派生（值不在 5 个输入里的都要推）
TARGETS = [
    '--bg-sidebar-hover',
    '--bg-sidebar-active',
    '--bg-surface-2',
    '--bg-hover',
    '--bg-active',
    '--bg-inset',
    '--border',
    '--border-strong',
    '--text-secondary',
    '--text-tertiary',
    '--accent-hover',
    '--accent-soft',
    '--accent-border',
]


def parse_blocks(text):
    """返回 [(选择器, {变量: 值})]，只收含 --bg-app 的块（= 配色块）。"""
    out = []
    for m in re.finditer(r'^([^\n{}][^{}]*)\{([^}]*)\}', text, re.M):
        sel = ' '.join(m.group(1).split())
        body = m.group(2)
        if '--bg-app' not in body:
            continue
        vars_ = {}
        for line in body.splitlines():
            line = line.split('/*')[0].strip()
            mm = re.match(r'^(--[a-z0-9-]+)\s*:\s*([^;]+);', line)
            if mm:
                vars_[mm.group(1)] = mm.group(2).strip()
        out.append((sel, vars_))
    return out


def hex2rgb(h):
    h = h.strip().lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def srgb2lin(c):
    c = c / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb2lab(rgb):
    r, g, b = (srgb2lin(v) for v in rgb)
    x = r * 0.4124564 + g * 0.3575761 + b * 0.1804375
    y = r * 0.2126729 + g * 0.7151522 + b * 0.0721750
    z = r * 0.0193339 + g * 0.1191920 + b * 0.9503041
    x, y, z = x / 0.95047, y / 1.0, z / 1.08883

    def f(t):
        return t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116

    fx, fy, fz = f(x), f(y), f(z)
    return (116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))


def de76(a, b):
    la, lb = rgb2lab(a), rgb2lab(b)
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(la, lb)))


def mix(a, b, p):
    """color-mix(in srgb, A p%, B) 的整数近似（CSS 会四舍五入到 8bit）。"""
    return tuple(int(round(a[i] * p / 100 + b[i] * (1 - p / 100))) for i in range(3))


def main():
    text = open(CSS, encoding='utf-8').read()
    blocks = parse_blocks(text)
    print(f'解析到 {len(blocks)} 个配色块\n')

    # 每个块：输入色 + 目标色（缺的目标记 None）
    data = []
    for sel, v in blocks:
        if any(k not in v for k in INPUTS):
            print(f'  ⚠️ 跳过（输入不全）：{sel}')
            continue
        inp = {name: hex2rgb(v[k]) for k, name in INPUTS.items()}
        tgt = {}
        for t in TARGETS:
            tgt[t] = hex2rgb(v[t]) if t in v else None
        data.append((sel, inp, tgt, v))

    print(f'参与标定 {len(data)} 块\n')
    names = list(INPUTS.values())
    pairs = [(a, b) for a in names for b in names]
    steps = [i * 0.25 for i in range(0, 401)]  # 0..100

    report = []
    for t in TARGETS:
        usable = [d for d in data if d[2][t] is not None]
        if not usable:
            report.append((t, None, None, 0, 0))
            continue
        best = None
        for a, b in pairs:
            for p in steps:
                worst = 0.0
                for sel, inp, tgt, _ in usable:
                    got = mix(inp[a], inp[b], p)
                    d = de76(got, tgt[t])
                    if d > worst:
                        worst = d
                        if best is not None and worst >= best[0]:
                            break
                if best is None or worst < best[0]:
                    best = (worst, a, b, p)
        worst, a, b, p = best
        report.append((t, a, b, p, worst, len(usable)))

    print('=' * 78)
    print(f'{"变量":<22}{"公式":<46}{"maxΔE":>8}')
    print('=' * 78)
    for row in report:
        if row[1] is None:
            print(f'{row[0]:<22}(14 块都没有这个变量)')
            continue
        t, a, b, p, worst, n = row
        f = f'color-mix(in srgb, var(--palette-{a}) {p:g}%, var(--palette-{b}))'
        flag = '✅' if worst < 2 else ('⚠️' if worst < 4 else '❌')
        print(f'{t:<22}{f:<46}{worst:>7.2f} {flag}  (n={n})')

    print()
    print('=' * 78)
    print('逐块明细（按上面公式算出的值 vs 现值）')
    print('=' * 78)
    for t, a, b, p, worst, n in [r for r in report if r[1] is not None]:
        print(f'\n--- {t}  [{a} {p:g}% + {b}]  maxΔE={worst:.2f}')
        for sel, inp, tgt, raw in data:
            if tgt[t] is None:
                continue
            got = mix(inp[a], inp[b], p)
            d = de76(got, tgt[t])
            gs = '#%02x%02x%02x' % got
            print(f'   {"OK " if d < 2 else "BAD"} Δ{d:5.2f}  现 {raw[t]:<9} 算 {gs}  {sel}')


if __name__ == '__main__':
    main()
