#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 3.4 校验（第二步）—— 判定异选择器冲突是否会命中同一元素。

第一步 verify-split-cascade.py 已确认：**同选择器冲突 = 0**。
剩下 6723 个是「异选择器 + 同特异度 + 同属性」，只有当**同一元素同时被两条规则命中**
时顺序才有意义。本脚本从 JSX 提取真实类名共现来判定。

判据（过近似，宁可多报不可漏报）：
  某冲突对 (selA, selB) 有风险  ⇔  存在一个 JSX 元素，其 className 同时包含
                                    selA 主体 compound 的全部 class 和 selB 主体 compound 的全部 class
  或  任一侧主体 compound 不含 class（通配/标签选择器）→ 直接判「需人工」

用法：
    python scripts/verify-split-conflict.py
"""
import re
import sys
import json
from pathlib import Path
from itertools import combinations

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'
PAGES_CSS = SRC / 'pages' / 'pages.css'

sys.path.insert(0, str(ROOT / 'scripts'))
import importlib.util
_spec = importlib.util.spec_from_file_location('vc', ROOT / 'scripts' / 'verify-split-cascade.py')
_vc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_vc)

owner = _vc.owner
parse_sections = _vc.parse_sections
extract_rules = _vc.specificity
ORDER = _vc.ORDER
rules_of = _vc.extract_rules


# ---------------- 从 JSX 提取 className ----------------
CLASSNAME_RE = re.compile(r'className\s*=\s*(?:"([^"]*)"|\{\s*([^}]*?)\s*\})', re.S)
STRING_IN_BRACE = re.compile(r'[`"\']([^`"\']*)[`"\']')
TPL_EXPR = re.compile(r'\$\{[^}]*\}')


def collect_elements():
    """返回 [{'file','line','classes':set, 'dynamic':bool}]"""
    elems = []
    for f in SRC.rglob('*.tsx'):
        txt = f.read_text(encoding='utf-8', errors='replace')
        for m in CLASSNAME_RE.finditer(txt):
            if m.group(1) is not None:
                raw = m.group(1)
                dynamic = False
            else:
                body = m.group(2)
                dynamic = ('$' in body) or ('?' in body) or ('{' in body)
                # 取所有字符串字面量片段
                parts = STRING_IN_BRACE.findall(body)
                raw = ' '.join(parts)
            # 去掉模板里的 ${...}
            raw = TPL_EXPR.sub(' ', raw)
            classes = set()
            for c in raw.split():
                c = c.strip()
                if c and not c.startswith('$') and '/' not in c:
                    classes.add(c)
            if classes:
                line = txt.count('\n', 0, m.start()) + 1
                elems.append({'file': f.name, 'line': line,
                              'classes': classes, 'dynamic': dynamic})
    return elems


def subject_classes(sel):
    """
    取选择器的「主体 compound」里的全部 class 名。
    返回 (set_of_classes, has_non_class_subject)
    """
    s = sel.strip()
    # 去掉伪元素 / 伪类（含参数）
    s = re.sub(r'::[a-zA-Z-]+', '', s)
    s = re.sub(r':[a-zA-Z-]+(\([^()]*\))?', '', s)
    # 拆组合器，取最后一段
    parts = re.split(r'[\s>+~]+', s)
    subj = parts[-1] if parts else ''
    classes = set(re.findall(r'\.([-\w]+)', subj))
    has_tag = bool(re.search(r'(?<![\w.#-])[a-zA-Z][-\w]*', subj))
    has_attr = '[' in subj
    has_universal = '*' in subj
    return classes, (has_tag or has_attr or has_universal), subj


def main():
    raw = PAGES_CSS.read_text(encoding='utf-8')
    lines = raw.split('\n')
    secs = parse_sections(lines)

    sec_info = []
    for k, (start, title, end) in enumerate(secs):
        sec_info.append({'idx': k, 'title': title, 'owner': owner(title),
                         'start': start, 'end': end, 'orig_rank': k})
    nr = 0
    for name in ORDER:
        for s in sorted([x for x in sec_info if x['owner'] == name],
                        key=lambda x: x['orig_rank']):
            s['new_rank'] = nr
            nr += 1

    inversions = [(a, b) for a in sec_info for b in sec_info
                  if a['orig_rank'] < b['orig_rank'] and a['new_rank'] > b['new_rank']]
    print(f'被重排跨越的章节对：{len(inversions)}')

    rules_by_sec = {s['idx']: rules_of('\n'.join(lines[s['start']:s['end']]), s['title'])
                    for s in sec_info}

    # 收集所有冲突对（去重到 选择器对 + 属性集）
    pairs = {}
    for a, b in inversions:
        for (oa, ca, sa, spa, pa) in rules_by_sec[a['idx']]:
            for (ob, cb, sb, spb, pb) in rules_by_sec[b['idx']]:
                if ca != cb or spa != spb:
                    continue
                common = pa & pb
                if not common:
                    continue
                key = (sa, sb, tuple(sorted(common)))
                if key not in pairs:
                    pairs[key] = {'selA': sa, 'selB': sb, 'props': sorted(common),
                                  'spec': spa, 'ctx': ca,
                                  'A': a['title'], 'B': b['title'],
                                  'Aowner': a['owner'], 'Bowner': b['owner']}
    print(f'唯一冲突对（同特异度+同属性）：{len(pairs)}')

    elems = collect_elements()
    print(f'从 JSX 提取到带 className 的元素：{len(elems)} 处\n')

    # 建立 class -> 元素索引
    by_class = {}
    for e in elems:
        for c in e['classes']:
            by_class.setdefault(c, []).append(e)

    risky = []
    manual = []
    safe = 0
    for p in pairs.values():
        ca, tagA, subjA = subject_classes(p['selA'])
        cb, tagB, subjB = subject_classes(p['selB'])
        if not ca or not cb or tagA or tagB:
            manual.append({**p, 'subjA': subjA, 'subjB': subjB})
            continue
        # 找同时拥有 ca ∪ cb 全部 class 的元素
        need = ca | cb
        cand = by_class.get(next(iter(ca)), [])
        hit = [e for e in cand if need <= e['classes']]
        if hit:
            risky.append({**p, 'need': sorted(need),
                          'where': [f"{e['file']}:{e['line']}" for e in hit[:4]]})
        else:
            safe += 1

    print('==== 判定结果 ====')
    print(f'  ✅ 确认不可能共现（安全）      : {safe}')
    print(f'  🔴 确认会命中同一元素（有风险）: {len(risky)}')
    print(f'  ⚠️  主体非纯 class（需人工）   : {len(manual)}')

    if risky:
        print('\n---- 🔴 有风险 ----')
        for r in risky:
            print(f"  {r['selA']}  vs  {r['selB']}   spec={r['spec']} props={','.join(r['props'])}")
            print(f"     需要同时具备 class: {' '.join(r['need'])}")
            print(f"     命中: {', '.join(r['where'])}")
            print(f"     原序:「{r['A']}」({r['Aowner']}) →「{r['B']}」({r['Bowner']})；重排后反过来")

    if manual:
        print('\n---- ⚠️ 需人工（主体含标签/属性/通配选择器）----')
        seen = set()
        for m in manual:
            k = (m['subjA'], m['subjB'])
            if k in seen:
                continue
            seen.add(k)
            print(f"  {m['selA']}  vs  {m['selB']}   spec={m['spec']} props={','.join(m['props'])}")

    # 输出 JSON 供后续处理
    out = ROOT / 'scripts' / '.split-conflict.json'
    out.write_text(json.dumps({'risky': risky, 'manual': manual}, ensure_ascii=False, indent=2),
                   encoding='utf-8')
    print(f'\n明细已写入 {out.relative_to(ROOT)}')
    return 1 if risky else 0


if __name__ == '__main__':
    sys.exit(main())
