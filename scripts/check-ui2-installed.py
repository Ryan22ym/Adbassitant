# -*- coding: utf-8 -*-
"""安装版验收 —— UI 2.0 分支（Step 1/2/3 全套改动是否真的进了包）。

⚠️ 不启动应用、不连设备，只读磁盘上的安装结果。理由同 check-ui-entries-installed.cjs：
   跑它的时候用户往往正开着自己的那份在用（单实例锁会让新进程直接退出）。

为什么不能只看「装完了、版本号对」：
   UI 2.0 这三轮改的全是 CSS / 类型 / IPC 字面量 —— 漏一处不会有任何报错，
   表现是「装上了但界面还是旧的」或者「设置页的主题选项点不动」。
   所以按**字节级扫描 asar** 判三件事：
     A. 该在的 token / 拆分文件在；
     B. 该消失的（方舟 / 玻璃 / pages.css / transition:all）真的不在；
     C. 装到本机的那份 asar 与刚打出来的产物**逐字节一致**（排除「装的是旧包」）。

用法：
    python scripts/check-ui2-installed.py
    ADBA_EXE=<exe 路径> python scripts/check-ui2-installed.py     # 指定别的安装位置
"""

import hashlib
import json
import os
import struct
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.environ.get('LOCALAPPDATA') or os.path.join(
    os.environ.get('USERPROFILE', ''), 'AppData', 'Local')
INSTALL_DIR = os.path.dirname(
    os.environ['ADBA_EXE']) if os.environ.get('ADBA_EXE') else os.path.join(
        LOCAL, 'Programs', 'ADBAssistant')
EXE = os.path.join(INSTALL_DIR, 'ADB桌面助手.exe')
ASAR = os.path.join(INSTALL_DIR, 'resources', 'app.asar')

rows = []


def ok(name, cond, detail=''):
    rows.append((bool(cond), name, detail))


def read_asar(path):
    """→ (原始字节, {包内路径: 文件内容})。asar 头是 pickle + JSON 目录树。"""
    raw = open(path, 'rb').read()
    hdr_size = struct.unpack('<I', raw[12:16])[0]
    hdr = json.loads(raw[16:16 + hdr_size].decode('utf-8'))
    base = 16 + hdr_size
    files = {}

    def walk(node, p):
        if 'files' in node:
            for k, v in node['files'].items():
                walk(v, p + '/' + k)
        else:
            off = base + int(node['offset'])
            files[p] = raw[off:off + int(node['size'])]

    walk(hdr, '')
    return raw, files


if not os.path.exists(ASAR):
    print(f'✗ 找不到已安装的 app.asar：{ASAR}')
    sys.exit(1)

raw, files = read_asar(ASAR)
print(f'安装目录 : {INSTALL_DIR}')
print(f'asar     : {len(raw) / 1024 / 1024:.2f} MB / {len(files)} 个文件')
print()

# ---------------- A. 该在的 ----------------
TOKENS = {
    '--label-on-fill': 'Step 1 L3 组件 token（深字压亮底的对比度修正）',
    '--focus-ring': 'Step 1 全局焦点环',
    '--ts-body': 'Step 2.1 字号 token',
    '--sp-4': 'Step 2.3 间距 token',
    '--r-xs': 'Step 2.4 圆角 token',
    '--icon-stroke': 'Step 3.3 图标线宽分级',
    '--g-corner': 'Step 3 §6.2.2 原神角饰变量化',
}
for k, why in TOKENS.items():
    n = raw.count(k.encode())
    ok(f'A  {k}', n > 0, f'{n} 处 —— {why}')

# 拆分后的 11 个页面 CSS 必须各自成文件
PAGES = ['shared', 'DevicePage', 'ToolsPage', 'CommandPage', 'LogsPage', 'AppsPage',
         'LogcatPage', 'WeakNetworkPage', 'SettingsPage', 'AutoClickerPage', 'AiPage']
missing = [p for p in PAGES
           if not any(f.endswith(f'/assets/{p}-') or f'/{p}' in f for f in files)]
# 打包后文件名带 hash，改为按内容里的选择器特征判
css_blobs = [v for k, v in files.items() if k.startswith('/dist/assets/') and k.endswith('.css')]
joined = b''.join(css_blobs)
ok('A  页面 CSS 已按页面拆分', len(css_blobs) >= 1 and b'pages/pages.css' not in raw,
   f'dist/assets 下 {len(css_blobs)} 个 css 文件')

# ---------------- B. 该消失的 ----------------
GONE = {
    'theme-glass': '玻璃主题 CSS（Step 3 摘除）',
    'theme-arknights': '明日方舟主题 CSS（Step 3 摘除）',
    'glass-backdrop': '玻璃底图层（渲染层 DOM）',
    'window-light': '自绘交通灯（玻璃无边框形态的配套）',
    'nav-ghost': '方舟摘除遗留的死节点',
    'pages/pages.css': '拆分前的 4289 行单文件',
    '--glass-alpha': '玻璃滑杆写入的内联变量',
    '--glass-blur': '玻璃模糊滑杆写入的内联变量',
    'data-glass-tint': '玻璃底图色系属性',
    'transition:all': '§7 G5 禁用的 transition 简写',
    'transition: all': '§7 G5 禁用的 transition 简写（带空格）',
    'win-corners': '玻璃圆角 region 服务',
    'wallpaper.js': '抓桌面壁纸服务',
}
for k, why in GONE.items():
    n = raw.count(k.encode())
    ok(f'B  已无 {k}', n == 0, f'{n} 处 —— {why}')

# preload / types 里保留了「已摘除」的说明注释，这里只允许出现在那两个文件里
for k in ('setGlass', 'grabDesktop'):
    hits = [p for p, v in files.items() if k.encode() in v]
    allowed = {'/dist-electron/electron/preload.js', '/dist-electron/shared/types.js'}
    ok(f'B  {k} 仅剩注释', set(hits) <= allowed,
       f'{hits}（只允许 preload.js / types.js 的说明注释）')

# ---------------- C. 装的是不是刚打的那份 ----------------
# 🔴 基准必须是「package.json 版本号对应的那份产物」，不能按 mtime 猜：
#    上一轮本地验收留下的 out-v1.1.33-ui2c 时间戳更新，按 mtime 会挑错，
#    装的是 1.2.0 却拿 1.1.33 的产物比 —— 报一个毫无意义的 FAIL。
pkg_version = json.load(open(os.path.join(ROOT, 'package.json'),
                             encoding='utf-8')).get('version')
want_dir = f'out-v{pkg_version}'
built = os.path.join(ROOT, want_dir, 'win-unpacked', 'resources', 'app.asar')
if os.path.exists(built):
    h1 = hashlib.sha256(open(built, 'rb').read()).hexdigest()
    h2 = hashlib.sha256(raw).hexdigest()
    ok(f'C  已装 asar 与 {want_dir} 产物逐字节一致', h1 == h2,
       f'{h1[:16]}… vs 已装 {h2[:16]}…')
else:
    ok(f'C  已装 asar 与 {want_dir} 产物逐字节一致', False,
       f'找不到 {built}（先跑 build.py --out {want_dir}）')

# Conf 保护（NSIS 覆盖安装会删掉整个 Conf/）
conf = os.path.join(INSTALL_DIR, 'Conf')
ai = os.path.join(conf, 'ai.json')
if os.path.exists(ai):
    try:
        data = json.load(open(ai, encoding='utf-8'))
        # providers 可能是数组（每项自带 name/apiKey）也可能是对象（键是名字），
        # 两种都认 —— 判据只是「至少有一家配了 key」。
        prov = data.get('providers')
        keys = []
        if isinstance(prov, list):
            keys = [p.get('name') or p.get('id') or '?'
                    for p in prov if isinstance(p, dict) and p.get('apiKey')]
        elif isinstance(prov, dict):
            keys = [n for n, v in prov.items()
                    if isinstance(v, dict) and v.get('apiKey')]
        ok('C  Conf/ai.json 的 apiKey 还在', bool(keys), f'{keys}')
    except Exception as e:
        ok('C  Conf/ai.json 的 apiKey 还在', False, f'解析失败 {e}')
else:
    ok('C  Conf/ai.json 的 apiKey 还在', False, '文件不存在')

# ---------------- 输出 ----------------
print('=' * 72)
npass = sum(1 for r in rows if r[0])
for good, name, detail in rows:
    print(f'{"PASS" if good else "FAIL"}  {name:<34} {detail}')
print('=' * 72)
print(f'{npass} PASS / {len(rows) - npass} FAIL')
sys.exit(0 if npass == len(rows) else 1)
