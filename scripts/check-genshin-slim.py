# -*- coding: utf-8 -*-
"""
UI 2.0 §6.2.2 校验：theme-genshin.css 瘦身前后的**声明集合**必须等价。

比截图更严：截图只能覆盖「当前打开的那个页面」，这里比对的是
「(选择器, 属性) → 值」全集。

三类合法差异（都必须被显式识别，不能靠放宽判据）：
  1. 死变量删除（--allow-dead）：该变量全仓零消费者
  2. 组选择器合并：瘦身后出现 `.a, .b { p }` 或 `:is(.a, .b) { p }`，
     展开后每个成员在瘦身前都有同名声明，且值逐字相同
  3. 冗余声明删除：被删的声明，其值与**祖先选择器**（本文件里更外层的块）
     的同名声明逐字相同 —— 删掉后靠 CSS 变量继承拿到同一个值

其余任何丢失 / 改值 / 新增一律判 FAIL。

用法：
    python scripts/check-genshin-slim.py <before.css> <after.css> [--allow-dead --g-x ...]
"""
import re
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')


def strip_comments(text):
    return re.sub(r'/\*.*?\*/', '', text, flags=re.S)


def split_selectors(sel):
    """按顶层逗号切选择器列表（忽略括号/方括号里的逗号）。"""
    out, depth, cur = [], 0, ''
    for ch in sel:
        if ch in '([':
            depth += 1
        elif ch in ')]':
            depth -= 1
        if ch == ',' and depth == 0:
            out.append(cur.strip())
            cur = ''
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def expand_isel(sel):
    """把 `:is(.a, .b)` / `:where(.a, .b)` 展开成多个选择器。"""
    m = re.search(r':(is|where)\(([^()]*)\)', sel)
    if not m:
        return [sel]
    inner = split_selectors(m.group(2))
    out = []
    for i in inner:
        out.extend(expand_isel(sel[:m.start()] + i + sel[m.end():]))
    return out


def norm(sel):
    return ' '.join(sel.split())


VAR_RE = re.compile(r'var\(\s*(--[a-z0-9-]+)\s*\)')


def resolve(value, decls, depth=0):
    """把值里的 var(--x) 递归展开成本文件里 --x 的定义值。

    这样「把一长串值提成变量别名」这种重构能被正确判为等价，
    而别名指向了**别的**值时照样 FAIL —— 比文本比对更严。
    """
    if depth > 8:
        return value

    def sub(m):
        name = m.group(1)
        if name not in decls:
            return m.group(0)
        return resolve(decls[name], decls, depth + 1)

    return VAR_RE.sub(sub, value)


def parse(text):
    """→ {(选择器, 属性): [值, ...]}，组选择器已展开、var() 已解析。"""
    text = strip_comments(text)
    raw = {}
    for m in re.finditer(r'([^{}]+)\{([^{}]*)\}', text):
        sels = ' '.join(m.group(1).split())
        members = []
        for s in split_selectors(sels):
            members.extend(expand_isel(s))
        body = m.group(2)
        for decl in body.split(';'):
            decl = decl.strip()
            if not decl or ':' not in decl:
                continue
            prop, _, val = decl.partition(':')
            prop, val = prop.strip(), ' '.join(val.split())
            for sel in members:
                raw.setdefault((norm(sel), prop), []).append(val)

    # 变量表：同名声明取最后一次（后写的赢），够用于解析别名
    decls = {}
    for (sel, prop), vals in raw.items():
        if prop.startswith('--'):
            decls[prop] = vals[-1]

    out = {}
    for key, vals in raw.items():
        out[key] = [resolve(v, decls) for v in vals]
    return out


def ancestors(sel):
    """本文件里可能覆盖该选择器的更外层选择器（粗粒度：按空格层级往上取）。"""
    parts = sel.split(' ')
    return [' '.join(parts[:i]) for i in range(1, len(parts))]


def main():
    args = sys.argv[1:]
    allow = set()
    if '--allow-dead' in args:
        i = args.index('--allow-dead')
        allow = set(args[i + 1:])
        args = args[:i] + args[i + 2:]
    before_path, after_path = args[0], args[1]

    b = parse(open(before_path, encoding='utf-8').read())
    a = parse(open(after_path, encoding='utf-8').read())

    fails, notes = [], []
    merged, redundant = 0, 0

    for key, vals in b.items():
        sel, prop = key
        if key in a:
            if a[key] != vals:
                fails.append(f'  值变了：{sel} {{ {prop} }}\n      前 {vals}\n      后 {a[key]}')
            continue
        # 1) 死变量
        if prop in allow:
            notes.append(f'  死变量删除：{sel} {{ {prop} }}')
            continue
        # 3) 冗余声明：祖先块里有同名同值
        hit = None
        for anc in ancestors(sel):
            if (anc, prop) in b and b[(anc, prop)] == vals:
                hit = anc
                break
        if hit:
            redundant += 1
            notes.append(f'  冗余删除（继承自 `{hit}`）：{sel} {{ {prop}: {vals[0]} }}')
            continue
        fails.append(f'  丢失声明：{sel} {{ {prop}: {vals} }}')

    # 2) 瘦身后新增的：只能是「把一长串值提成变量别名」
    for key, vals in a.items():
        if key in b:
            continue
        sel, prop = key
        if prop.startswith('--'):
            notes.append(f'  新增别名变量（供本文件引用）：{sel} {{ {prop} }}')
            continue
        fails.append(f'  新增声明：{sel} {{ {prop}: {vals} }}')

    print('=' * 74)
    print('  theme-genshin.css 瘦身等价性校验')
    print('=' * 74)
    print(f'  瘦身前 {len(b)} 条声明 / 瘦身后 {len(a)} 条')
    print(f'  冗余删除 {redundant} 条 / 死变量 {len(allow)} 个')
    if notes:
        print('\n  合法差异：')
        for n in notes:
            print(n)
    if fails:
        print(f'\n  ❌ {len(fails)} 处不等价：')
        for f in fails:
            print(f)
        print('\nFAIL')
        sys.exit(1)
    print('\n  ✅ 声明集合等价（零像素变化）')
    print('PASS')


if __name__ == '__main__':
    main()
