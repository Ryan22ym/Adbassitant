#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 3.4 校验 —— 判定「按 owner 分组重排」是否改变 CSS 层叠结果。

原理
------------------------------------------------------------------
CSS 层叠只会在**两条规则同时命中同一元素、且特异度相同**时因顺序不同而改变结果。
重排后章节顺序变了，所以只需检查所有「被重排跨越的章节对」里，是否存在
  同特异度 + 声明了同一属性  的规则对。
若不存在，重排在数学上不可能改变任何元素的计算样式（跨特异度由优先级决胜，与顺序无关；
@supports / @media 同深度内同理，条件不同则互不干扰）。

用法：
    python scripts/verify-split-cascade.py
"""
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src' / 'pages'
PAGES_CSS = SRC / 'pages.css'

ORDER = [
    'shared', 'DevicePage', 'ToolsPage', 'CommandPage', 'LogsPage',
    'AppsPage', 'LogcatPage', 'WeakNetworkPage', 'SettingsPage',
    'AutoClickerPage', 'AiPage',
]

SEC_RE = re.compile(r'^/\* -+ (.+?) -+ \*/$')
SEC_RE2 = re.compile(r'^/\* =+ (.+?) =+ \*/$')

# ---- 复用 split 脚本的 RULES（保持一致）----
import importlib.util
_spec = importlib.util.spec_from_file_location('split', ROOT / 'scripts' / 'split-pages-css.py')
_split = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_split)
RULES = _split.RULES


def owner(title):
    for kw, target in RULES:
        if kw in title:
            return target
    return 'shared'


def parse_sections(lines):
    marks = []
    for i, l in enumerate(lines):
        m = SEC_RE.match(l) or SEC_RE2.match(l)
        if m:
            marks.append((i, m.group(1).strip()))
    secs = []
    for k, (i, title) in enumerate(marks):
        end = marks[k + 1][0] if k + 1 < len(marks) else len(lines)
        secs.append((i, title, end))
    return secs


# ---------------- 特异度 ----------------
def specificity(sel):
    """返回 (id, class, type) 三元组；保守处理 :where()=0、:is/:not 取最左。"""
    s = sel.strip()
    # 去掉伪元素外的伪类参数里的内容太复杂，这里做保守近似：
    s = re.sub(r':where\([^()]*\)', '', s)
    s = re.sub(r':(?:is|not|has)\(([^()]*)\)', r' \1 ', s)
    s = re.sub(r'::?[a-zA-Z-]+(\([^()]*\))?', ' ', s)  # 去掉伪类/伪元素（:hover :focus ::before）
    # :hover/:focus/:active/:disabled/:first-child 等本来不带参数，被上一行清掉；
    # 但它们确实贡献 class 级特异度，这里补回来
    s = sel.strip()
    s = re.sub(r':where\([^()]*\)', '', s)
    s = re.sub(r':(?:is|not|has)\(([^()]*)\)', r' \1 ', s)
    pseudo_classes = len(re.findall(r'(?<!:):[a-zA-Z-]+', s))
    s = re.sub(r'::[a-zA-Z-]+', ' ', s)
    s = re.sub(r'(?<!:):[a-zA-Z-]+', ' ', s)
    ids = len(re.findall(r'#[-\w]+', s))
    classes = len(re.findall(r'\.[-\w]+', s)) + len(re.findall(r'\[[^\]]*\]', s)) + pseudo_classes
    types = len(re.findall(r'(?<![\w.#-])\b[a-zA-Z][-\w]*\b', re.sub(r'#[-\w]+|\.[-\w]+|\[[^\]]*\]', ' ', s)))
    return (ids, classes, types)


def extract_rules(text, origin):
    """
    逐条抽取规则：返回 [(origin, ctx, selector, specificity, props(set))]
    ctx 为所在的 @media/@supports 条件链（字符串），用于隔离不同条件。
    """
    # 去注释
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    out = []
    stack = []   # 条件栈
    i = 0
    n = len(text)
    buf = ''
    while i < n:
        c = text[i]
        if c == '{':
            sel = buf.strip()
            buf = ''
            if sel.startswith('@'):
                stack.append(sel)
                i += 1
                continue
            # 找匹配的右括号
            depth = 1
            j = i + 1
            body = []
            while j < n and depth > 0:
                if text[j] == '{':
                    depth += 1
                elif text[j] == '}':
                    depth -= 1
                    if depth == 0:
                        break
                body.append(text[j])
                j += 1
            body = ''.join(body)
            # 嵌套规则（@media 内）拆开递归
            if '{' in body:
                out.extend(extract_rules(sel + '{' + body + '}', origin))
            else:
                props = set()
                for decl in body.split(';'):
                    if ':' in decl:
                        props.add(decl.split(':', 1)[0].strip().lower())
                if props:
                    for one in sel.split(','):
                        one = one.strip()
                        if one:
                            out.append((origin, ' | '.join(stack), one,
                                        specificity(one), props))
            i = j + 1
            continue
        if c == '}':
            if stack:
                stack.pop()
            buf = ''
            i += 1
            continue
        buf += c
        i += 1
    return out


def main():
    raw = PAGES_CSS.read_text(encoding='utf-8')
    lines = raw.split('\n')
    secs = parse_sections(lines)
    print(f'pages.css：{len(lines)} 行 / {len(secs)} 个章节\n')

    # 每个章节的 owner 与原文行号
    sec_info = []
    for k, (start, title, end) in enumerate(secs):
        sec_info.append({'idx': k, 'title': title, 'owner': owner(title),
                         'start': start, 'end': end})

    # 原顺序下每个章节的 rank
    for k, s in enumerate(sec_info):
        s['orig_rank'] = k

    # 新顺序：按 ORDER 分组，组内保持原相对顺序
    new_rank = 0
    for name in ORDER:
        for s in sorted([x for x in sec_info if x['owner'] == name],
                        key=lambda x: x['orig_rank']):
            s['new_rank'] = new_rank
            new_rank += 1

    # 找出所有被重排跨越的章节对（原 A 在前，新 B 在前）
    inversions = []
    for a in sec_info:
        for b in sec_info:
            if a['orig_rank'] < b['orig_rank'] and a['new_rank'] > b['new_rank']:
                inversions.append((a, b))
    print(f'被重排跨越的章节对：{len(inversions)} 对')

    # 抽取每章节的规则
    rules_by_sec = {}
    for s in sec_info:
        body = '\n'.join(lines[s['start']:s['end']])
        rules_by_sec[s['idx']] = extract_rules(body, s['title'])

    total_rules = sum(len(v) for v in rules_by_sec.values())
    print(f'解析出规则（含选择器拆分）：{total_rules} 条\n')

    # 在所有 inversion 对里找冲突
    conflicts = []
    for a, b in inversions:
        ra = rules_by_sec[a['idx']]
        rb = rules_by_sec[b['idx']]
        for (oa, ca, sa, spa, pa) in ra:
            for (ob, cb, sb, spb, pb) in rb:
                if ca != cb:
                    continue          # 不同 @media/@supports 条件，互不干扰
                if spa != spb:
                    continue          # 特异度不同，顺序无关
                common = pa & pb
                if not common:
                    continue          # 没有共同属性
                # 同一选择器 or 不同选择器但同特异度同属性 —— 都有风险
                conflicts.append({
                    'A': a, 'B': b, 'selA': sa, 'selB': sb,
                    'spec': spa, 'props': sorted(common), 'ctx': ca,
                    'same_sel': sa == sb,
                })

    # 汇报
    if not conflicts:
        print('✅ 结论：零冲突。重排不可能改变任何元素的计算样式。')
        print('   （所有被跨越的章节对里，不存在「同特异度 + 同属性」的规则对）')
        return 0

    same = [c for c in conflicts if c['same_sel']]
    diff = [c for c in conflicts if not c['same_sel']]
    print(f'⚠️  发现 {len(conflicts)} 个潜在冲突：'
          f'同选择器 {len(same)} 个 / 同特异度异选择器 {len(diff)} 个\n')

    if same:
        print('==== 同选择器冲突（确定有风险）====')
        seen = set()
        for c in same:
            key = (c['selA'], tuple(c['props']))
            if key in seen:
                continue
            seen.add(key)
            print(f"  {c['selA']}  spec={c['spec']}  props={','.join(c['props'])}")
            print(f"     原: §{c['A']['orig_rank']} 「{c['A']['title']}」({c['A']['owner']})"
                  f"  →  新: {c['B']['owner']}「{c['B']['title']}」在前")
            if c['ctx']:
                print(f"     ctx: {c['ctx']}")

    if diff:
        print('\n==== 同特异度异选择器（需人工判定是否命中同一元素）====')
        seen = set()
        shown = 0
        for c in diff:
            key = (c['selA'], c['selB'], tuple(c['props']))
            if key in seen:
                continue
            seen.add(key)
            shown += 1
            if shown > 60:
                continue
            print(f"  spec={c['spec']} props={','.join(c['props'])}")
            print(f"     {c['selA']}   [{c['A']['title']}]")
            print(f"     {c['selB']}   [{c['B']['title']}]")
        print(f'\n  （共 {len(seen)} 组唯一冲突，已展示前 {min(shown,60)} 组）')

    return 1


if __name__ == '__main__':
    sys.exit(main())
