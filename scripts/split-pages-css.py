#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UI 2.0 · Step 3.4 —— pages.css 按页面拆分。

用法：
    python scripts/split-pages-css.py --dry-run
    python scripts/split-pages-css.py --apply

策略：**按章节边界拆**，不按选择器归属猜。
------------------------------------------------------------------
为什么不按「选择器 → 页面」自动归类：
  · 60 个 class 被多个页面共用（col / chip / grid-3 / mono / icon-btn /
    apps-loading / kv-* / row / text-dim …），自动归类必然要挑一个「主人」，
    挑错就是 R7（文档 §8 风险：拆分遗漏选择器）。
  · 40 个 class 在 tsx 里搜不到字面量，但其中一批是**动态拼接**的
    （`lvl-${level}` / `lvb-${level}` / `ai-step ${tone}` / `on` / `ok` / `bad`），
    按字面量归类会把它们全判成死代码删掉。
  · pages.css 已有 48 个 `/* ---- xxx ---- */` 章节注释，边界是**人工确认过**的。

所以本脚本只做机械搬运：把每个章节整段搬到它所属页面的文件里，
顺序与原文件完全一致（保证层叠结果不变），跨页共用的章节进 shared.css。

🔴 拆分后 main.tsx 仍统一 import（按下面的顺序），**不改成各 tsx 分别 import** ——
   逐页 import 会让加载顺序取决于组件树，与原「单文件顺序」不等价，
   而本项目多处靠「同级选择器靠加载顺序分胜负」（见 main.tsx 注释）。
"""
import argparse
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src' / 'pages'
PAGES_CSS = SRC / 'pages.css'

# 章节标题关键字 -> 目标文件（按出现顺序匹配，先匹配到的赢）
# 顺序敏感：更具体的写在前面
RULES = [
    # ---- shared：跨页共用 ----
    ('标签页', 'shared'),
    ('通用小标签', 'shared'),
    ('环境自检', 'shared'),
    ('设备列表', 'DevicePage'),
    ('快捷键', 'DevicePage'),
    ('无线调试配对', 'DevicePage'),
    ('权限 chip', 'DevicePage'),
    ('设备文件管理器', 'DevicePage'),
    ('性能监控', 'DevicePage'),
    ('多设备批量操作', 'DevicePage'),
    ('UI 检查器', 'DevicePage'),
    # ---- 工具页（截图/录屏/分辨率/文件列表 都是 ToolsPage 的子标签）----
    ('截图', 'ToolsPage'),
    ('录屏', 'ToolsPage'),
    ('分辨率', 'ToolsPage'),
    ('文件列表', 'ToolsPage'),
    # ---- 各独立页面 ----
    ('命令终端', 'CommandPage'),
    ('日志页', 'LogsPage'),
    ('应用管理：常用固定', 'AppsPage'),
    ('应用管理', 'AppsPage'),
    ('实时 Logcat', 'LogcatPage'),
    ('Logcat 高亮', 'LogcatPage'),
    ('弱网', 'WeakNetworkPage'),
    ('关于页', 'SettingsPage'),
    ('设置页', 'SettingsPage'),
    ('模型接入', 'SettingsPage'),
    ('回放控制条', 'AutoClickerPage'),
    ('步骤列表', 'AutoClickerPage'),
    ('脚本库', 'AutoClickerPage'),
    ('录制面板', 'AutoClickerPage'),
    ('关键帧预览', 'AutoClickerPage'),
    ('屏幕预览图', 'AutoClickerPage'),
    # ---- AI 页（章节最多）----
    ('AI', 'AiPage'),
    ('对话区', 'AiPage'),
    ('输入区', 'AiPage'),
    ('崩溃监听', 'AiPage'),
    ('报告列表项', 'AiPage'),
    ('报告详情', 'AiPage'),
    ('极简 Markdown', 'AiPage'),
    ('气泡操作条', 'AiPage'),
    ('导出对话框', 'AiPage'),
    ('产出文件卡片', 'AiPage'),
    ('产出内容', 'AiPage'),
]

SEC_RE = re.compile(r'^/\* -+ (.+?) -+ \*/$')
SEC_RE2 = re.compile(r'^/\* =+ (.+?) =+ \*/$')

# 目标文件的 import 顺序（必须与原 pages.css 中章节出现的先后一致）
ORDER = [
    'shared', 'DevicePage', 'ToolsPage', 'CommandPage', 'LogsPage',
    'AppsPage', 'LogcatPage', 'WeakNetworkPage', 'SettingsPage',
    'AutoClickerPage', 'AiPage',
]

HEADER = """/* ==================================================================
   {name}.css —— 由 pages.css 拆分而来（UI 2.0 · Step 3.4）
   ------------------------------------------------------------------
   🔴 本文件由 scripts/split-pages-css.py 从 pages.css 机械搬运生成，
      章节顺序与原文件完全一致，层叠结果不变。
      手工改动请直接改这里；如需重新生成，先确认 pages.css 已不再被引用。
   ================================================================== */

"""


def parse_sections(lines):
    """返回 [(start_idx, title, end_idx)]，end_idx 不含。"""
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


def owner(title):
    for kw, target in RULES:
        if kw in title:
            return target
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if not args.apply and not args.dry_run:
        ap.error('必须指定 --apply 或 --dry-run')

    raw = PAGES_CSS.read_text(encoding='utf-8')
    lines = raw.split('\n')
    secs = parse_sections(lines)
    print(f'pages.css 共 {len(lines)} 行，{len(secs)} 个章节')

    # 文件头（第 0 个章节之前的内容）归 shared
    head_end = secs[0][0] if secs else len(lines)
    buckets = {name: [] for name in ORDER}
    if head_end > 0:
        buckets['shared'].append('\n'.join(lines[:head_end]).rstrip() + '\n')

    unassigned = []
    for start, title, end in secs:
        tgt = owner(title)
        body = '\n'.join(lines[start:end]).rstrip() + '\n'
        if tgt is None:
            unassigned.append((start + 1, title))
            tgt = 'shared'          # 兜底进 shared，绝不丢
        buckets[tgt].append(body)

    if unassigned:
        print(f'\n⚠️  {len(unassigned)} 个章节未匹配到页面，已兜底进 shared.css：')
        for ln, t in unassigned:
            print(f'   行 {ln}: {t}')

    print('\n拆分结果：')
    total = 0
    for name in ORDER:
        text = HEADER.format(name=name) + '\n'.join(buckets[name])
        n = text.count('\n')
        total += n
        print(f'  {name + ".css":<24} {n:>5} 行')
        if args.apply:
            (SRC / f'{name}.css').write_text(text.rstrip() + '\n', encoding='utf-8')
    print(f'  {"合计":<24} {total:>5} 行')

    # 最大单文件
    sizes = {}
    for name in ORDER:
        text = HEADER.format(name=name) + '\n'.join(buckets[name])
        sizes[name] = text.count('\n')
    big = max(sizes.items(), key=lambda kv: kv[1])
    print(f'\n最大单文件：{big[0]}.css = {big[1]} 行（目标 ≤500）')
    if big[1] > 500:
        print('  ⚠️  超过 500 行，见下方「超标」提示')

    over = [(n, s) for n, s in sizes.items() if s > 500]
    if over:
        print('\n超标文件：')
        for n, s in over:
            print(f'  {n}.css {s} 行')


if __name__ == '__main__':
    main()
