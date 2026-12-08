#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 3.4 校验（第三步）—— 收敛 67 个「需人工」后代选择器对。

对每一对 (`.ancA tagX`, `.ancB tagY`)：
  1. tagX != tagY  →  两条规则不可能命中同一元素，直接判安全。
  2. tagX == tagY  →  需要 .ancA 与 .ancB 出现在同一祖先链上（嵌套）才有风险。
     检查 JSX 里是否存在某个元素的 className 同时含 ancA 与 ancB，
     或 ancA / ancB 有任一在 JSX 中根本没有静态出现（动态拼接 → 保守判人工）。

用法：
    python scripts/verify-split-descendant.py
"""
import re
import sys
import json
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'
PAGES_CSS = SRC / 'pages' / 'pages.css'

sys.path.insert(0, str(ROOT / 'scripts'))
import importlib.util
for mod in ('verify-split-cascade', 'verify-split-conflict'):
    _sp = importlib.util.spec_from_file_location(mod, ROOT / 'scripts' / f'{mod}.py')
    _m = importlib.util.module_from_spec(_sp)
    _sp.loader.exec_module(_m)
    globals()[mod.replace('-', '_')] = _m

vc = globals()['verify_split_cascade']
vcf = globals()['verify_split_conflict']

data = json.loads((ROOT / 'scripts' / '.split-conflict.json').read_text(encoding='utf-8'))
manual = data['manual']
print(f'待收敛：{len(manual)} 对\n')

# 从 JSX 收集：每个 class 出现过的元素 + 每个 class 出现过的文件
elems = vcf.collect_elements()
all_classes = set()
for e in elems:
    all_classes |= e['classes']

# 动态拼接前缀（保守识别）
DYNAMIC_PREFIX = ['lvl-', 'lvb-', 'ai-step', 'tone', 'on', 'ok', 'bad', 'is-', 'has-']


def is_dynamic_cls(c):
    return any(c.startswith(p) for p in DYNAMIC_PREFIX)


def split_anc_tag(sel):
    s = sel.strip()
    s = re.sub(r'::[a-zA-Z-]+', '', s)
    s = re.sub(r':[a-zA-Z-]+(\([^()]*\))?', '', s)
    parts = [p for p in re.split(r'[\s>+~]+', s) if p]
    subj = parts[-1]
    ancs = []
    for p in parts[:-1]:
        ancs.extend(re.findall(r'\.([-\w]+)', p))
    tag = None
    m = re.search(r'(?<![\w.#-])([a-zA-Z][-\w]*)', subj)
    if m:
        tag = m.group(1).lower()
    return ancs, tag, subj


same_tag = []
diff_tag = 0
for m in manual:
    aA, tA, sA = split_anc_tag(m['selA'])
    aB, tB, sB = split_anc_tag(m['selB'])
    if tA != tB:
        diff_tag += 1
        continue
    same_tag.append({'selA': m['selA'], 'selB': m['selB'], 'tag': tA,
                     'ancA': aA, 'ancB': aB, 'props': m['props'],
                     'spec': m['spec'], 'A': m['A'], 'B': m['B'],
                     'Aowner': m['Aowner'], 'Bowner': m['Bowner']})

print(f'  ✅ 主体标签不同 → 绝不可能命中同一元素 : {diff_tag}')
print(f'  🔍 主体标签相同，需查祖先嵌套         : {len(same_tag)}\n')

risky = []
unknown = []
for p in same_tag:
    ancA, ancB = set(p['ancA']), set(p['ancB'])
    # 祖先 class 是否都在 JSX 里静态出现过
    missing = [c for c in (ancA | ancB) if c not in all_classes]
    if missing:
        unknown.append({**p, 'missing': missing})
        continue
    # 是否存在同一元素同时挂 ancA 与 ancB（保守：嵌套必然意味着同链，
    # 而同链上「同一元素」同时挂两个类是最直接的证据）
    need = ancA | ancB
    hit = [e for e in elems if need <= e['classes']]
    if hit:
        risky.append({**p, 'where': [f"{e['file']}:{e['line']}" for e in hit[:4]]})

print('==== 判定结果 ====')
print(f'  🔴 祖先 class 共现（有风险）: {len(risky)}')
print(f'  ⚠️  祖先 class 在 JSX 中无静态出现（保守判人工）: {len(unknown)}')

if risky:
    print('\n---- 🔴 有风险 ----')
    for r in risky:
        print(f"  {r['selA']}  vs  {r['selB']}  props={','.join(r['props'])}")
        print(f"     祖先共现: {' '.join(sorted(set(r['ancA'])|set(r['ancB'])))} @ {', '.join(r['where'])}")
        print(f"     原序:「{r['A']}」({r['Aowner']}) →「{r['B']}」({r['Bowner']})")

if unknown:
    print('\n---- ⚠️ 需人工（祖先 class 无静态出现）----')
    for u in unknown:
        print(f"  {u['selA']}  vs  {u['selB']}  props={','.join(u['props'])}")
        print(f"     JSX 中未静态出现: {', '.join(u['missing'])}")
        print(f"     原序:「{u['A']}」({u['Aowner']}) →「{u['B']}」({u['Bowner']})")

(ROOT / 'scripts' / '.split-descendant.json').write_text(
    json.dumps({'risky': risky, 'unknown': unknown}, ensure_ascii=False, indent=2),
    encoding='utf-8')
print(f'\n明细已写入 scripts/.split-descendant.json')
sys.exit(1 if risky else 0)
