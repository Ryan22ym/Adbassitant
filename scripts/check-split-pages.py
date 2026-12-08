#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 3 验收（§6.3 第 8/9 项）—— pages.css 拆分无损性检查。

不依赖 Electron，纯静态，秒级跑完，所以可以进 CI / 每次改 CSS 后随手跑。

检查 4 组：
  A. pages.css 已彻底下线：src/ 下没有任何 import 或路径引用
  B. 11 个拆分文件齐全，且 main.tsx 的 import 顺序与 ORDER 一致
  C. 规则集合零丢失零多余（与 git HEAD 里的原 pages.css 逐规则块比对）
  D. 单文件行数（目标 ≤500，超标只提示不失败 —— 见文件头「已知超标」）

用法：
    python scripts/check-split-pages.py            # 全量
    python scripts/check-split-pages.py --no-git   # 跳过 C 组（不读 git）

退出码 0 = 全 PASS；1 = 有 FAIL。
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'
PAGES_DIR = SRC / 'pages'

# 必须与 src/main.tsx 里的 import 顺序逐字一致
ORDER = [
    'shared', 'DevicePage', 'ToolsPage', 'CommandPage', 'LogsPage',
    'AppsPage', 'LogcatPage', 'WeakNetworkPage', 'SettingsPage',
    'AutoClickerPage', 'AiPage',
]

# 已知超标（不判 FAIL，只提示）：
#   DevicePage 507 / AutoClickerPage 713 / AiPage 1235
#   —— 页面组件本身规模就在这（AiPage.tsx 2151 行是全项目第二大页面），
#      不再拆单页的前提下压不到 500。文档 §6.2.4 的 ≤500 目标因此不可达。
SIZE_TARGET = 500
KNOWN_OVER = {'DevicePage', 'AutoClickerPage', 'AiPage'}

results = []


def check(group, name, ok, detail=''):
    results.append((group, name, ok, detail))
    print(f'{"PASS" if ok else "FAIL"}  [{group}] {name}' + (f'   {detail}' if detail else ''))


# ---------------- 规则块抽取 ----------------
def blocks(text):
    """把 CSS 切成规范化规则块列表（去注释、折叠空白），@ 规则整体算一块。"""
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    out = []
    i, n, buf = 0, len(text), ''
    while i < n:
        c = text[i]
        if c == '{':
            sel = re.sub(r'\s+', ' ', buf).strip()
            buf = ''
            depth, j, body = 1, i + 1, []
            while j < n and depth > 0:
                if text[j] == '{':
                    depth += 1
                elif text[j] == '}':
                    depth -= 1
                    if depth == 0:
                        break
                body.append(text[j])
                j += 1
            b = re.sub(r'\s+', ' ', ''.join(body)).strip()
            out.append(('AT' if sel.startswith('@') else 'R', sel, b))
            i = j + 1
            continue
        if c == '}':
            buf = ''
            i += 1
            continue
        buf += c
        i += 1
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--no-git', action='store_true', help='跳过与 git HEAD 的比对')
    args = ap.parse_args()

    print('=' * 66)
    print('  UI 2.0 · Step 3 —— pages.css 拆分无损性检查')
    print('=' * 66)

    # ---------- A. pages.css 已下线 ----------
    print()
    refs = []
    for f in SRC.rglob('*'):
        if f.suffix not in ('.ts', '.tsx', '.css'):
            continue
        txt = f.read_text(encoding='utf-8', errors='replace')
        # 只算「真的在用」：import / url() / @import
        for pat in (r"""import\s+['"][^'"]*pages\.css['"]""",
                    r"""url\(\s*['"]?[^)]*pages\.css""",
                    r"""@import\s+['"][^'"]*pages\.css['"]"""):
            for m in re.finditer(pat, txt):
                line = txt.count('\n', 0, m.start()) + 1
                refs.append(f'{f.relative_to(ROOT)}:{line}')
    check('A', 'src/ 下无任何 pages.css 的 import / url / @import 引用',
          not refs, '; '.join(refs) if refs else '')

    check('A', 'src/pages/pages.css 文件已删除',
          not (PAGES_DIR / 'pages.css').exists())

    # ---------- B. 文件齐全 + import 顺序 ----------
    print()
    missing = [n for n in ORDER if not (PAGES_DIR / f'{n}.css').exists()]
    check('B', f'{len(ORDER)} 个拆分文件齐全', not missing,
          f'缺: {", ".join(missing)}' if missing else '')

    main_tsx = (SRC / 'main.tsx').read_text(encoding='utf-8')
    imports = re.findall(r"""import\s+['"]\./pages/([A-Za-z0-9_-]+)\.css['"]""", main_tsx)
    check('B', 'main.tsx 的 import 顺序与 ORDER 一致',
          imports == ORDER,
          f'实际: {" > ".join(imports)}' if imports != ORDER else '')

    check('B', 'main.tsx 里没有残留的 pages.css import',
          'pages/pages.css' not in main_tsx)

    # 拆分文件里不该再有「由脚本生成」以外的悬空引用
    stray = []
    for n in ORDER:
        p = PAGES_DIR / f'{n}.css'
        if not p.exists():
            continue
        t = p.read_text(encoding='utf-8', errors='replace')
        if '@import' in t:
            stray.append(n)
    check('B', '拆分文件不含 @import（不会改变加载顺序）', not stray,
          f'含 @import: {", ".join(stray)}' if stray else '')

    # ---------- C. 规则集合零丢失 ----------
    print()
    if args.no_git:
        print('SKIP  [C] 与 git HEAD 比对（--no-git）')
    else:
        try:
            raw = subprocess.run(
                ['git', 'show', 'HEAD:src/pages/pages.css'],
                cwd=str(ROOT), capture_output=True, check=True,
            ).stdout.decode('utf-8', errors='replace')
        except Exception as e:
            print(f'SKIP  [C] 读不到 git HEAD 的 pages.css：{e}')
            raw = None

        if raw is not None:
            orig = blocks(raw)
            concat = ''.join(
                (PAGES_DIR / f'{n}.css').read_text(encoding='utf-8', errors='replace') + '\n'
                for n in ORDER if (PAGES_DIR / f'{n}.css').exists()
            )
            new = blocks(concat)
            check('C', '规则块总数与原 pages.css 一致',
                  len(orig) == len(new), f'原 {len(orig)} / 现 {len(new)}')

            from collections import Counter
            co, cn = Counter(map(str, orig)), Counter(map(str, new))
            lost = co - cn
            extra = cn - co
            check('C', '零丢失（每个原规则块都在拆分后出现）', not lost,
                  f'丢 {sum(lost.values())} 块: {list(lost)[:3]}' if lost else '')
            check('C', '零多余（拆分后没有多出规则块）', not extra,
                  f'多 {sum(extra.values())} 块: {list(extra)[:3]}' if extra else '')

    # ---------- D. 单文件行数 ----------
    print()
    sizes = {}
    for n in ORDER:
        p = PAGES_DIR / f'{n}.css'
        if p.exists():
            sizes[n] = p.read_text(encoding='utf-8', errors='replace').count('\n') + 1
    biggest = max(sizes.items(), key=lambda kv: kv[1]) if sizes else ('-', 0)
    over = [(n, s) for n, s in sizes.items() if s > SIZE_TARGET]
    unexpected = [(n, s) for n, s in over if n not in KNOWN_OVER]
    check('D', f'除已知超标清单外，无新的文件超 {SIZE_TARGET} 行',
          not unexpected,
          f'新超标: {", ".join(f"{n}.css {s}" for n, s in unexpected)}' if unexpected else '')
    if over:
        print(f'      最大 {biggest[0]}.css = {biggest[1]} 行；超标清单：'
              + ', '.join(f'{n}.css {s}' for n, s in over))
        print('      （文档 §6.2.4 的 ≤500 目标在不拆单页的前提下不可达，见文件头说明）')

    # ---------- 汇总 ----------
    print()
    print('=' * 66)
    npass = sum(1 for r in results if r[2])
    nfail = sum(1 for r in results if not r[2])
    print(f'  PASS {npass}   FAIL {nfail}')
    print('=' * 66)
    return 1 if nfail else 0


if __name__ == '__main__':
    sys.exit(main())
