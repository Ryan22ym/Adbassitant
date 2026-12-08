#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 2.3 —— 间距栅格化（4px 栅格 → --sp-1..8）。

用法：
    python scripts/migrate-spacing.py --dry-run
    python scripts/migrate-spacing.py --apply

映射表来自 docs/UI-2.0-设计规范计划.md §5.2.3。

🔴 三类**故意不动**（文档 §5.2.3 明确要求 / 安全考虑）：
1. 1px / 2px / 3px —— 文档说「细节偏移，不栅格化」，强行栅格化会破坏对齐。
2. 含 calc() / var() 的声明 —— 里面的 px 是**算术操作数**，不是间距。
   例：layout.css:99  padding: 0 16px 0 calc(10px + 10px + 17px/2 - 30px/2)
   这里的 17px / 30px 是 logo 与图标尺寸，参与减法；替换成 var() 会算错。
3. 负值（margin-top: -6px）—— 文档映射表没有负数档，负偏移是「反向贴边」语义。

🔴 文档没覆盖的取值（22/24/26/28/30/34/96px 等）按「就近取整到 4px 栅格」处理，
   映射到最近的 --sp-*；超出 --sp-8(40px) 的（96px）保留裸值并报警。

⚠️ 文档说「668 处」，实测声明数是 **645**（简写 496 + 长写 100 + 其余）；
   文档口径把多值简写按值计数且漏了长写属性（padding-left 等）。
   本脚本按**声明**处理，验收以「取值集合」为准。
"""
import argparse
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'

# px -> token（文档 §5.2.3 映射表）
MAP = {
    '4':  ('--sp-1', None),
    '5':  ('--sp-1', '5->4'),
    '6':  ('--sp-2', '6->8'),
    '7':  ('--sp-2', '7->8'),
    '8':  ('--sp-2', None),
    '9':  ('--sp-2', '9->8'),
    '10': ('--sp-3', '10->12'),
    '11': ('--sp-3', '11->12'),
    '12': ('--sp-3', None),
    '13': ('--sp-3', '13->12'),
    '14': ('--sp-4', '14->16'),
    '15': ('--sp-4', '15->16'),
    '16': ('--sp-4', None),
    '17': ('--sp-4', '17->16'),
    '18': ('--sp-5', '18->20'),
    '20': ('--sp-5', None),
    '22': ('--sp-6', '22->24'),
    '24': ('--sp-6', None),
    '26': ('--sp-6', '26->24'),
    '28': ('--sp-7', '28->32'),
    '30': ('--sp-7', '30->32'),
    '32': ('--sp-7', None),
    '34': ('--sp-8', '34->40'),
    '40': ('--sp-8', None),
}

# 保留裸值：1/2/3px 细节偏移 + 超出栅格上限的大值
KEEP_BARE = {'1', '2', '3'}

# 匹配一条间距声明（简写或长写），捕获属性名与值部分
DECL = re.compile(
    r'(?P<prop>\b(?:padding|margin|gap)(?:-(?:top|right|bottom|left))?\s*:\s*)'
    r'(?P<val>[^;}\n]*)'
)


def convert_value(val: str):
    """把一条声明的值里的裸 px 换成 token。返回 (新值, 变化列表, 跳过原因)。"""
    # 含 calc / var：整条声明跳过
    if 'calc(' in val or 'var(' in val:
        return val, [], 'calc/var'

    changes = []
    out = val
    # 逐个匹配 px 值。group(1)=符号（负值不动），group(2)=数值。
    def repl(m):
        sign, num = m.group(1), m.group(2)
        if sign == '-':
            return m.group(0)                      # 负值不动
        if num in KEEP_BARE:
            return m.group(0)                      # 1/2/3px 保留
        if num not in MAP:
            changes.append(('UNMAPPED', f'{num}px'))
            return m.group(0)
        token, delta = MAP[num]
        if delta:
            changes.append((delta, f'{num}px->{token}'))
        return f'var({token})'

    out = re.sub(r'(-?)(\d+(?:\.\d+)?)px', repl, val)
    return out, changes, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if not args.apply and not args.dry_run:
        ap.error('必须指定 --apply 或 --dry-run')

    files = sorted(SRC.rglob('*.css'))
    n_decl = 0
    n_changed = 0
    skipped = []
    unmapped = []
    risky = []
    per_file = {}

    for f in files:
        text = f.read_text(encoding='utf-8')
        if not DECL.search(text):
            continue
        rel = f.relative_to(ROOT).as_posix()
        cnt = 0

        def decl_repl(m):
            nonlocal n_decl, n_changed, cnt
            prop, val = m.group('prop'), m.group('val')
            if not re.search(r'\d+(?:\.\d+)?px', val):
                return m.group(0)                  # 没有 px，不算间距声明
            n_decl += 1
            cnt += 1
            new_val, changes, why = convert_value(val)
            if why:
                skipped.append((rel, prop.strip(), val.strip(), why))
                return m.group(0)
            for d, _ in changes:
                if d == 'UNMAPPED':
                    unmapped.append((rel, prop.strip(), val.strip()))
                else:
                    n_changed += 1
                    line_no = text[:m.start()].count('\n') + 1
                    risky.append((rel, line_no, prop.strip(), val.strip(), d))
            return prop + new_val

        new_text = DECL.sub(decl_repl, text)
        if cnt:
            per_file[rel] = cnt
        if args.apply and new_text != text:
            f.write_text(new_text, encoding='utf-8')

    print(f'{"已写入" if args.apply else "仅预览"}：间距声明 {n_decl} 条')
    print(f'其中像素实际变化：{n_changed} 处')
    print(f'跳过（含 calc/var）：{len(skipped)} 条')
    for rel, prop, val, why in skipped:
        print(f'  {rel}  {prop} {val}   [{why}]')
    if unmapped:
        print(f'\n⚠️  未映射（保留裸值）{len(unmapped)} 条：')
        for rel, prop, val in unmapped:
            print(f'  {rel}  {prop} {val}')
    print('\n按文件分布：')
    for rel, n in sorted(per_file.items(), key=lambda kv: -kv[1]):
        print(f'  {n:>4}  {rel}')
    if risky:
        print(f'\n像素会变的 {len(risky)} 处（前 40 条）：')
        for rel, ln, prop, val, d in risky[:40]:
            print(f'  {rel}:{ln}  {prop} {val}   [{d}]')
        if len(risky) > 40:
            print(f'  … 另有 {len(risky)-40} 条')


if __name__ == '__main__':
    main()
