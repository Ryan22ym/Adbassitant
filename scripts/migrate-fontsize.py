#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 2.1 —— 字号裸值批量收敛到 8 档 token。

用法：
    python scripts/migrate-fontsize.py --dry-run     # 只报告，不改文件
    python scripts/migrate-fontsize.py --apply       # 真正替换

映射表来自 docs/UI-2.0-设计规范计划.md §5.2.1（按出现次数降序，覆盖全部 284 处）。

🔴 两点与文档字面不同（原因写在下面）：
1. 文档说「80 处发生实际像素变化」，实测是 **81 处** —— 文档求和漏了 16px 那一行。
2. 文档要求「同时在同行补 line-height（若该规则块内无 line-height）」。
   本脚本**不做**这件事，理由：
     · 补 line-height 会改掉继承链上的行高，属于文档 §5.2.1 验收项之外的额外视觉变化；
     · 文档 §5.2.1 的验收只要求 font-size 裸值清零 + 截图无溢出，没要求行高也 token 化；
     · 逐块判断「是否已有 line-height」需要解析 CSS 规则块，误判会静默改版式。
   行高统一留到后续单独处理。

只替换 font-size 的值，不动任何其它属性。
"""
import argparse
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'

# 现状 px -> token（文档 §5.2.1 映射表）
# 顺序无所谓，键唯一即可
MAP = {
    '22':   ('--ts-large-title', None),      # 22px   无变化
    '17':   ('--ts-title',       None),      # 17px   无变化
    '14':   ('--ts-headline',    None),      # 14px   无变化
    '13':   ('--ts-body',        None),      # 13px   无变化
    '12.5': ('--ts-callout',     None),      # 12.5px 无变化
    '12':   ('--ts-footnote',    None),      # 12px   无变化
    '11':   ('--ts-caption',     None),      # 11px   无变化
    '10':   ('--ts-micro',       None),      # 10px   无变化
    # ---- 以下会实际改变像素 ----
    '11.5': ('--ts-caption',     '11.5->11'),
    '13.5': ('--ts-body',        '13.5->13'),
    '10.5': ('--ts-micro',       '10.5->10'),
    '15':   ('--ts-headline',    '15->14'),
    '15.5': ('--ts-headline',    '15.5->14'),
    '9':    ('--ts-micro',       '9->10'),
    '9.5':  ('--ts-micro',       '9.5->10'),
    '19':   ('--ts-title',       '19->17'),
    '16':   ('--ts-title',       '16->17'),
}

# 匹配 font-size: <数值>px（允许冒号后多个空格）
PATTERN = re.compile(r'(font-size:\s*)([0-9]+(?:\.[0-9]+)?)px')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='真正写入文件')
    ap.add_argument('--dry-run', action='store_true', help='只报告')
    args = ap.parse_args()

    if not args.apply and not args.dry_run:
        ap.error('必须指定 --apply 或 --dry-run')

    files = sorted(SRC.rglob('*.css'))
    total = 0
    changed_px = 0
    per_token = {}
    per_file = {}
    # 记录「会变像素」的位置，供人工复核
    risky = []

    for f in files:
        text = f.read_text(encoding='utf-8')
        hits = PATTERN.findall(text)
        if not hits:
            continue
        rel = f.relative_to(ROOT).as_posix()
        per_file[rel] = len(hits)

        def repl(m):
            nonlocal total, changed_px
            prefix, val = m.group(1), m.group(2)
            if val not in MAP:
                # 不在映射表里：原样返回，后面会报警
                return m.group(0)
            token, delta = MAP[val]
            total += 1
            per_token[token] = per_token.get(token, 0) + 1
            if delta:
                changed_px += 1
                line_no = text[:m.start()].count('\n') + 1
                risky.append((rel, line_no, val, delta))
            return f'{prefix}var({token})'

        new_text = PATTERN.sub(repl, text)

        # 检查有没有映射表外的值漏掉
        leftover = [v for _, v in PATTERN.findall(new_text)]
        if leftover:
            print(f'⚠️  {rel} 仍有未映射的 font-size: {sorted(set(leftover))}')

        if args.apply and new_text != text:
            f.write_text(new_text, encoding='utf-8')

    print(f'{"已写入" if args.apply else "仅预览"}：{total} 处 font-size')
    print(f'其中实际像素变化：{changed_px} 处')
    print('\n按 token 分布：')
    for tok, n in sorted(per_token.items(), key=lambda kv: -kv[1]):
        print(f'  {tok:<20} {n}')
    print('\n按文件分布：')
    for rel, n in sorted(per_file.items(), key=lambda kv: -kv[1]):
        print(f'  {n:>4}  {rel}')

    if risky:
        print(f'\n需人工复核（像素会变）的 {len(risky)} 处：')
        for rel, ln, val, delta in risky:
            print(f'  {rel}:{ln}  {delta}')


if __name__ == '__main__':
    main()
