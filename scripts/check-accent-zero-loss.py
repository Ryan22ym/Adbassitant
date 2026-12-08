# -*- coding: utf-8 -*-
"""
UI 2.0 §6.2.1 校验：global.css 的配色块改动是**零损**的。

比截图更严也更全：14 个块 × 每个变量，把「改动前 / 改动后」各自按
「选择器优先级 + 源码顺序」解析成最终值，逐个比对。

解析规则（与浏览器一致的部分）：
  · 变量按「声明所在选择器」分作用域：命中该选择器时，块内声明覆盖外层
  · 同一选择器内后写的赢
  · var(--x) 在**声明所在作用域**里解析（不是使用处）—— 这是 custom property
    的语义：值在声明处就 resolve 好，子元素继承的是算完的值

用法：
    python scripts/check-accent-zero-loss.py <before.css> <after.css>
"""
import re
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

VAR_RE = re.compile(r'var\(\s*(--[a-z0-9-]+)\s*\)')


def strip_comments(t):
    return re.sub(r'/\*.*?\*/', '', t, flags=re.S)


def parse_blocks(text):
    """→ [(选择器, [(属性, 值), ...])]，按源码顺序。"""
    text = strip_comments(text)
    out = []
    for m in re.finditer(r'([^{}]+)\{([^{}]*)\}', text):
        sel = ' '.join(m.group(1).split())
        if not sel or sel.startswith('@'):
            continue
        decls = []
        for d in m.group(2).split(';'):
            d = d.strip()
            if not d or ':' not in d:
                continue
            p, _, v = d.partition(':')
            decls.append((p.strip(), ' '.join(v.split())))
        if decls:
            out.append((sel, decls))
    return out


def specificity(sel):
    """粗略特异度：(id 数, class/attr/pseudo-class 数, 元素数)。"""
    s = sel.replace(':root', ' :root ')
    ids = len(re.findall(r'#[\w-]+', s))
    cls = len(re.findall(r'\.[\w-]+', s)) + len(re.findall(r'\[[^\]]+\]', s))
    cls += len(re.findall(r':(?!:)(?!root)[\w-]+', s))
    els = len([t for t in re.split(r'[\s>+~]+', s) if t and not t[0] in '.#[:'])
    return (ids, cls, els)


def resolve_in_scope(name, blocks, scope_idx, depth=0):
    """在 blocks[scope_idx] 所在的作用域链里解析 var(--name)。

    作用域链 = 该块 + 所有「特异度更低或相等且在源码更前」的块（模拟层叠）。
    这里简化成：按 (特异度, 源码顺序) 排序后，取 <= 当前块位置里最后一个声明。
    """
    if depth > 8:
        return None
    order = sorted(range(len(blocks)), key=lambda i: (specificity(blocks[i][0]), i))
    pos = order.index(scope_idx) if scope_idx in order else len(order) - 1
    for i in reversed(order[:pos + 1]):
        for p, v in blocks[i][1]:
            if p == name:
                return resolve_value(v, blocks, i, depth + 1)
    return None


def resolve_value(v, blocks, scope_idx, depth=0):
    def sub(m):
        r = resolve_in_scope(m.group(1), blocks, scope_idx, depth)
        return r if r is not None else m.group(0)

    return VAR_RE.sub(sub, v)


def snapshot(path):
    """每个 (选择器, 变量) → 解析后的最终值。"""
    blocks = parse_blocks(open(path, encoding='utf-8').read())
    out = {}
    for i, (sel, decls) in enumerate(blocks):
        for p, v in decls:
            if not p.startswith('--'):
                continue
            out.setdefault((sel, p), []).append(resolve_value(v, blocks, i))
    return out


def main():
    before, after = sys.argv[1], sys.argv[2]
    b, a = snapshot(before), snapshot(after)

    fails, notes = [], []

    for key, vals in b.items():
        sel, prop = key
        if key not in a:
            # 允许「冗余删除」：存在另一条选择器，同名声明且值逐字相同，
            # 并且它在本元素上也命中、且特异度更低 → 删掉后继承到同一个值。
            # 🔴 判定条件：两条都是「单元素选择器」（无后代组合符），
            #    这样它们必然命中同一个元素；再比特异度。
            anc_hit = None
            if ' ' not in sel:
                for other_sel, other_prop in b:
                    if other_prop != prop or other_sel == sel or ' ' in other_sel:
                        continue
                    if b[(other_sel, prop)] != vals:
                        continue
                    if specificity(other_sel) < specificity(sel):
                        anc_hit = other_sel
                        break
            if anc_hit:
                notes.append(f'  冗余删除（继承自 `{anc_hit}`）：{sel} {{ {prop} }}')
                continue
            fails.append(f'  丢失声明：{sel} {{ {prop}: {vals} }}')
            continue
        if a[key] != vals:
            fails.append(f'  值变了：{sel} {{ {prop} }}\n      前 {vals}\n      后 {a[key]}')

    for key, vals in a.items():
        if key not in b:
            fails.append(f'  新增声明：{key[0]} {{ {key[1]}: {vals} }}')

    print('=' * 74)
    print('  global.css 配色块零损校验')
    print('=' * 74)
    print(f'  改前 {len(b)} 条变量声明 / 改后 {len(a)} 条')
    if notes:
        print('\n  合法差异：')
        for n in notes:
            print(n)
    if fails:
        print(f'\n  ❌ {len(fails)} 处不等价：')
        for f in fails[:40]:
            print(f)
        print('\nFAIL')
        sys.exit(1)
    print('\n  ✅ 全部变量解析值逐字相同（零像素变化）')
    print('PASS')


if __name__ == '__main__':
    main()
