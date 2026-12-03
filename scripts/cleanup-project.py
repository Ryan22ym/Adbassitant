#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
cleanup-project.py —— 项目文件自动清理器（四类分级）

四个类别（严格四类，"暂时需保留" 与 "需等待时间间隔" 是两回事）：
  L0 KEEP  绝对不能清理   源码/配置/凭据/随包二进制/依赖/线上产物基准/被引用的脚本
  L1 SAFE  可立即安全清理  日志、临时输出、编译缓存、过期构建壳、废弃备份
  L2 HOLD  暂时需保留     需人工确认的资产（截图库、代码备份、孤儿脚本）
  L3 TTL   需等待时间间隔  已知可再生，但要按保留时长兜一段时间（历史产物/旧日志）

用法：
  python scripts/cleanup-project.py                     # 扫描并打印报告（dry-run，默认）
  python scripts/cleanup-project.py --report out.json   # 同时落 JSON 报告
  python scripts/cleanup-project.py --apply --only L1   # 只执行 L1
  python scripts/cleanup-project.py --apply --only L1,L3
  python scripts/cleanup-project.py --config my.json    # 用外部配置覆盖默认值
  python scripts/cleanup-project.py --trash             # 走回收站（需 send2trash，失败降级直删）
  python scripts/cleanup-project.py --root .            # 强制只扫当前项目，不看工作区其余部分

扫描根默认从脚本位置向上探测含 .workbuddy 的目录（工作区根），再从中识别含
package.json 的项目根；规则匹配用剥掉项目根前缀后的路径，所以 src/、out-v* 
这类规则在工作区视图和单项目视图下表现一致。
"""
import argparse
import fnmatch
import json
import os
import re
import shutil
import stat
import sys
import time
from datetime import datetime

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# ----------------------------------------------------------------------------
# 分类标识
# ----------------------------------------------------------------------------
KEEP, SAFE, HOLD, TTL = "KEEP", "SAFE", "HOLD", "TTL"
CAT_ORDER = [KEEP, SAFE, HOLD, TTL]
CAT_LABEL = {
    KEEP: "L0 绝对不能清理",
    SAFE: "L1 可立即安全清理",
    HOLD: "L2 暂时需保留",
    TTL: "L3 需等待指定时间间隔",
}

# ----------------------------------------------------------------------------
# 默认配置（全部可通过 --config 覆盖）
# ----------------------------------------------------------------------------
DEFAULT_CONFIG = {
    # 保留时长（天）。L3 的判定 = 现在 - mtime > ttl_days[策略]
    "ttl_days": {
        "historical_build": 7,    # out-* 历史构建产物
        "log": 3,                 # *.log / *.out / *.txt 日志
        "temp_image": 7,          # 一次性截图
        "orphan_script": 14,      # 未被引用的临时脚本
        "old_conf_backup": 30,    # 非最新的 Conf 备份
        "ui_shot_tmp": 30,        # ui-shots 下的 AAB / 临时截图目录
    },
    # 构建产物保留几个版本（含 -local 后缀），从高到低取
    "keep_build_versions": 2,
    "strategy": {
        "use_trash": False,       # 默认直删；true 时优先回收站
        "delete_empty_dirs": True,
        "max_single_dir_gb": 5.0, # 单个目录超过此值只报告不删（防手滑）
        "max_total_gb": 30.0,     # 单次执行总上限
        # 这些目录整棵跳过：要么是依赖，要么体积大且绝对不该删
        "scan_skip_dirs": ["node_modules", ".git", "venv-img", "bin", "eb-mirror",
                           ".gradle", "dist", "dist-electron"],
    },
    "extra_keep": [],             # 额外强制保留（相对项目根的 glob）
    "extra_clean": [],            # 额外强制清理（相对项目根的 glob）
}

# ----------------------------------------------------------------------------
# L0 硬保护 —— 路径段命中即绝对不能清理
# ----------------------------------------------------------------------------
PROTECTED_DIRS = {
    "src", "electron", "shared", "scripts", "docs", "Conf", "android",
    "node_modules", "bin", "eb-mirror", "verv-img", "venv-img",
    "dist", "dist-electron", "build", "assets", ".git", ".workbuddy",
}
# 意图：整个目录是资产。注意 "build" 作为一级目录是图标资源，但
# android/*/build 是 gradle 缓存 → 由下钻规则优先处理（见规则 R2）。

PROTECTED_FILES = {
    "package.json", "package-lock.json", "tsconfig.json", "tsconfig.electron.json",
    "vite.config.ts", "electron-builder.json", "index.html",
    ".gitignore", ".npmrc", "README.md", "启动-内存探针.cmd",
}

# ----------------------------------------------------------------------------
# 正则规则表（按顺序匹配，先命中先分类）
# ----------------------------------------------------------------------------
RULES = [
    # (类别, 正则, 规则名, 理由, ttl 策略名或 None)
    (SAFE, r"(?i).*\.(log|out|tmp|bak|orig|rej|swp|swo)$", "R-LOG-EXT", "日志/临时/备份后缀", "log"),
    (SAFE, r"(?i).*\.(ds_store|thumbs\.db)$", "R-OS-CRUFT", "系统垃圾文件", None),
    (SAFE, r".*/~\$.*", "R-OFFICE-LOCK", "Office 锁文件", None),
    (SAFE, r"(?i).*/dist-release\.broken-\d+$", "R-BROKEN-BUILD", "破损构建残留", None),
    (SAFE, r"(?i)^(dist-pkg|release|build-output)$", "R-STALE-BUILD-DIR", "过期构建输出目录", None),
    (SAFE, r"(?i)^\.jre-cache$", "R-JRE-CACHE", "JRE 下载缓存", None),
    (SAFE, r"(?i)^\.cache$", "R-DOT-CACHE", "工具链缓存", None),
    (SAFE, r"(?i)^android/[^/]+/build$", "R-GRADLE-BUILD", "Gradle 编译缓存", None),
    (SAFE, r"(?i)^docs/test-.*\.txt$", "R-TEST-RECORD", "历史 e2e 测试记录", None),
    (SAFE, r"(?i)^[^/]+\.(png|jpg|jpeg)$", "R-ROOT-TEMP-IMG", "根目录一次性截图", "temp_image"),

    (HOLD, r"(?i)^_backup-[^/]+$", "R-CODE-BACKUP", "代码备份，需人工确认后才可删", None),
    (HOLD, r"(?i)^ui-shots$", "R-UI-SHOTS", "UI 验收截图库，回归对比依赖", None),
    (HOLD, r"(?i)^_conf-backup-[^/]+$", "R-CONF-BACKUP", "仅保留最新一份 Conf 备份", "old_conf_backup"),

    (KEEP, r"(?i)^out-v[\d.]+(-local\d*)?$", "R-BUILD-BASELINE", "线上/差分基准构建产物", None),
    (TTL, r"(?i)^out-[^/]+$", "R-HISTORICAL-BUILD", "历史构建产物，可再生", "historical_build"),
]


# ----------------------------------------------------------------------------
# 工具函数
# ----------------------------------------------------------------------------
def human(n):
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return "%.1f %s" % (n, unit)
        n /= 1024.0


def walk_size(p, cap_bytes=None):
    """返回 (总字节, 文件数, 最新 mtime)。cap_bytes 命中后提前退出。"""
    total = 0
    count = 0
    newest = 0.0
    for dp, dns, fns in os.walk(p):
        for f in fns:
            try:
                st = os.stat(os.path.join(dp, f))
            except OSError:
                continue
            total += st.st_size
            count += 1
            if st.st_mtime > newest:
                newest = st.st_mtime
            if cap_bytes and total > cap_bytes:
                return total, count, newest
    if newest == 0.0:
        try:
            newest = os.stat(p).st_mtime
        except OSError:
            pass
    return total, count, newest


def version_key(name):
    """从 out-v1.1.29-local 里抽出版本元组，用于排序。"""
    m = re.search(r"v?(\d+)\.(\d+)\.(\d+)", name)
    if not m:
        return (0, 0, 0)
    return tuple(int(x) for x in m.groups())


def build_refs(root, scripts_dir):
    """扫描 scripts/ 下的文本，找出被其他文件引用的脚本 stem。
    这是实战教训：_ws-shim.cjs 等虽带临时前缀，却被 check-*.cjs require。"""
    if not os.path.isdir(scripts_dir):
        return {}
    blob = {}
    for dp, dns, fns in os.walk(scripts_dir):
        for f in fns:
            p = os.path.join(dp, f)
            try:
                if os.path.getsize(p) > 2 * 1024 * 1024:
                    continue
                blob[f] = open(p, "r", encoding="utf-8", errors="ignore").read()
            except OSError:
                continue
    # 根目录构建脚本也算引用来源
    for extra in ("package.json", "build.py", "install-local.py",
                  "make-update.py", "make-manifest.py", "publish-release.py"):
        p = os.path.join(root, extra)
        if os.path.isfile(p):
            try:
                blob["<" + extra + ">"] = open(p, "r", encoding="utf-8", errors="ignore").read()
            except OSError:
                pass

    refs = {}
    for name in blob:
        if os.path.join(scripts_dir, name) == scripts_dir:
            continue
        stem = os.path.splitext(name)[0]
        if not stem.startswith("_"):
            continue
        hits = [k for k, v in blob.items() if k != name and stem in v]
        if hits:
            refs[name] = hits
    return refs


def send_to_trash(path):
    try:
        import send2trash  # type: ignore
        send2trash.send2trash(path)
        return True, ""
    except Exception as e:
        return False, str(e)


def force_rm(path):
    def _onerr(func, p, exc):
        try:
            os.chmod(p, stat.S_IWRITE)
            func(p)
        except Exception:
            pass

    try:
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, onerror=_onerr)
        else:
            os.chmod(path, stat.S_IWRITE)
            os.remove(path)
        return True, ""
    except Exception as e:
        return False, str(e)


def detect_workspace_root(start):
    """从 start 向上找到第一个含 .workbuddy 的目录，即工作区根。
    找不到则返回 None，由调用方回退。"""
    cur = os.path.abspath(start)
    while True:
        if os.path.isdir(os.path.join(cur, ".workbuddy")):
            return cur
        parent = os.path.dirname(cur)
        if parent == cur:
            return None
        cur = parent


def find_project_roots(ws):
    """认定项目根：ws 自身含 package.json 就是单项目视图，
    否则把工作区下含 package.json 的一级目录都算项目根。
    返回 {工作区内相对前缀: 绝对路径}，前缀为空串表示 ws 本身。"""
    if os.path.isfile(os.path.join(ws, "package.json")):
        return {"": ws}
    roots = {}
    try:
        for e in os.scandir(ws):
            if e.is_dir() and not e.name.startswith(".") and not e.name.startswith("_"):
                if os.path.isfile(os.path.join(e.path, "package.json")):
                    roots[e.name] = e.path
    except OSError:
        pass
    return roots


# ----------------------------------------------------------------------------
# 分类核心
# ----------------------------------------------------------------------------
class Classifier:
    def __init__(self, ws, cfg, proj_roots=None):
        self.ws = ws
        self.proj_roots = proj_roots or {}
        self.cfg = cfg
        self.ttl = cfg["ttl_days"]
        self.now = time.time()
        self.self_path = os.path.abspath(__file__)
        self.script_refs = {}
        for ppath in self.proj_roots.values():
            self.script_refs.update(build_refs(ppath, os.path.join(ppath, "scripts")))
        self.conf_backups = self._list_conf_backups()
        self.build_baselines = self._pick_baselines()
        # 祖先继承表：父目录判成 KEEP/HOLD 时，子项不再单独处置（key 为规则路径）
        self.inherit = {}

    def to_rule_path(self, rel):
        """把相对根的路径转成规则匹配路径：剥掉项目根前缀。
        adb-assistant-v0.9/src/App.tsx -> src/App.tsx；项目根本身 -> ''"""
        for pname in self.proj_roots:
            if pname == "":
                return rel
            if rel == pname:
                return ""
            if rel.startswith(pname + "/"):
                return rel[len(pname) + 1:]
        return rel

    # --- 预计算：全局最新的那个 conf 备份 ---
    def _list_conf_backups(self):
        found = []
        for base in [self.ws] + list(self.proj_roots.values()):
            try:
                for e in os.scandir(base):
                    if e.is_dir() and e.name.startswith("_conf-backup"):
                        found.append((e.name, e.path))
            except OSError:
                continue
        if not found:
            return set()
        found.sort()
        return {found[-1][1]}

    # --- 预计算：每个项目根下保留最新的 N 个构建产物 ---
    def _pick_baselines(self):
        n = max(1, int(self.cfg.get("keep_build_versions", 2)))
        keep = set()
        for base in self.proj_roots.values():
            cands = []
            try:
                for e in os.scandir(base):
                    if e.is_dir() and re.match(r"(?i)^out-v[\d.]+(-local\d*)?$", e.name):
                        cands.append((version_key(e.name), e.path))
            except OSError:
                continue
            cands.sort(reverse=True)
            keep.update(p for _, p in cands[:n])
        return keep

    def classify(self, rel, is_dir, st):
        """返回 (类别, 规则名, 理由, 距到期天数 or None)。
        rel 是相对工作区的路径；内部先折算成规则路径再做匹配。"""
        abs_path = os.path.join(self.ws, rel.replace("/", os.sep))
        rel = self.to_rule_path(rel)

        # 项目根容器本身：永远保留
        if rel == "":
            return KEEP, "R-PROJECT-ROOT", "项目根容器", None

        # 自我保护：脚本自己永不清理
        if os.path.abspath(abs_path) == self.self_path:
            return KEEP, "R-SELF", "清理器自身", None

        # 附加人工规则优先

        for pat in self.cfg.get("extra_keep", []):
            if fnmatch.fnmatch(rel, pat):
                return KEEP, "R-EXTRA-KEEP", "配置指定强制保留", None
        for pat in self.cfg.get("extra_clean", []):
            if fnmatch.fnmatch(rel, pat):
                return SAFE, "R-EXTRA-CLEAN", "配置指定强制清理", None

        top = rel.split("/")[0]
        age_days = (self.now - st) / 86400.0 if st else 0.0

        # --- 规则 0：ui-shots 下的 AAB / 临时子目录单独放开 ---
        if "/" in rel and top == "ui-shots":
            sub = rel.split("/", 1)[1]
            if is_dir and re.match(r"(?i)^(_|tmp|.*build|.*spec-test)", sub):
                return self._expire(TTL, "R-UI-SHOT-TMP", "截图过程中的 AAB/临时产物",
                                    age_days, "ui_shot_tmp")

        # --- 规则 0.5：继承父目录类别（父 HOLD/KEEP，子项不单独处置） ---
        # scripts/ 例外：其中的临时脚本要逐个做引用检测，不能整体继承
        if top != "scripts":
            for anc in self._ancestors(rel):
                hit = self.inherit.get(anc)
                if hit:
                    if hit == KEEP:
                        return KEEP, "R-INHERIT-KEEP", "随父目录 %s 保留" % anc, None
                    return HOLD, "R-INHERIT-HOLD", "随父目录 %s 一并处置" % anc, None

        # --- 规则 1：一级目录下的源码/资产目录 ---
        if is_dir and top in ("node_modules", "bin", "eb-mirror", "venv-img", ".git", ".workbuddy"):
            return KEEP, "R-DEPENDENCY", "依赖/随包组件/版本库，删除即损坏", None

        # --- 规则 2：android/*/build 是缓存，其他 build 是资源 ---
        if rel.lower().startswith("android/") and rel.lower().endswith("/build"):
            return SAFE, "R-GRADLE-BUILD", "Gradle 编译缓存，可重建", None

        # --- 规则 3：源码与配置目录 ---
        if top in ("src", "electron", "shared", "scripts", "docs", "Conf", "android",
                   "dist", "dist-electron", "build", "assets"):
            # scripts 下的临时脚本单独判（见规则 5）
            if top == "scripts" and not is_dir:
                return self._classify_script(rel, age_days)
            return KEEP, "R-SOURCE", "源码/配置/构建产物目录", None

        # --- 规则 4：根目录配置文件 ---
        if not is_dir and "/" not in rel and rel in PROTECTED_FILES:
            return KEEP, "R-ROOT-CONFIG", "根配置/文档", None

        # --- 规则 5：构建产物基准 ---
        if is_dir and abs_path in self.build_baselines:
            return KEEP, "R-BUILD-BASELINE", "保留的最新构建版本（发版差分基准）", None

        # --- 规则 6：Conf 备份 ---
        if is_dir and top.startswith("_conf-backup"):
            if abs_path in self.conf_backups:
                return HOLD, "R-CONF-BACKUP", "当前最新的 Conf 备份", None
            return self._expire(SAFE, "R-CONF-BACKUP-OLD", "非最新 Conf 备份",
                                age_days, "old_conf_backup")

        # --- 规则 7：代码备份目录 ---
        if is_dir and top.startswith("_backup-"):
            return HOLD, "R-CODE-BACKUP", "代码备份，需人工确认", None

        # --- 规则 8：截图库 ---
        if is_dir and top == "ui-shots":
            return HOLD, "R-UI-SHOTS", "UI 验收截图库", None
        if rel.lower().startswith("ui-shots/"):
            return KEEP, "R-UI-SHOT-FILE", "截图文件，随目录统一处置", None

        # --- 规则 9：扫过通用正则表 ---
        rel_slash = rel.replace(os.sep, "/")
        for cat, pattern, name, reason, ttl_key in RULES:
            if re.match(pattern, rel_slash):
                if cat == KEEP and name == "R-BUILD-BASELINE":
                    continue  # 基准已在规则 5 处理
                if ttl_key:
                    return self._expire(cat, name, reason, age_days, ttl_key)
                return cat, name, reason, None

        # --- 规则 10：根目录 _ 前缀的临时文件/目录 ---
        if "/" not in rel and rel.startswith("_"):
            if is_dir:
                return SAFE, "R-ROOT-TEMP-DIR", "根目录临时工作目录", None
            return SAFE, "R-ROOT-TEMP", "根目录临时输出", None

        # --- 规则 11：空目录 ---
        if is_dir:
            try:
                if not os.listdir(abs_path):
                    return SAFE, "R-EMPTY-DIR", "空目录", None
            except OSError:
                pass

        # --- 兜底：认不出来的不删 ---
        return KEEP, "R-DEFAULT", "未命中任何规则，保守保留", None

    @staticmethod
    def _ancestors(rel):
        parts = rel.split("/")
        return ["/".join(parts[:i]) for i in range(1, len(parts))]

    def _classify_script(self, rel, age_days):
        name = os.path.basename(rel)
        if name in self.script_refs:
            return KEEP, "R-SCRIPT-REFERENCED", \
                   "被引用：%s" % ",".join(self.script_refs[name][:3]), None
        if name.startswith("_"):
            return self._expire(HOLD, "R-SCRIPT-ORPHAN", "未发现引用的临时脚本",
                                age_days, "orphan_script")
        return KEEP, "R-SCRIPT", "项目脚本", None

    def _expire(self, cat, rule, reason, age_days, ttl_key):
        """L3 语义：未到期 → 降级为 HOLD（暂时保留），到期 → 保持 L3。"""
        need = float(self.ttl.get(ttl_key, 0))
        left = need - age_days
        if left > 0:
            return HOLD, rule + "-WAIT", "%s（还需 %.1f 天）" % (reason, left), left
        return cat if cat in (SAFE, TTL) else TTL, rule, reason, left


# ----------------------------------------------------------------------------
# 扫描
# ----------------------------------------------------------------------------
def scan(ws, cfg):
    proj_roots = find_project_roots(ws)
    clf = Classifier(ws, cfg, proj_roots)
    skip = set(cfg["strategy"]["scan_skip_dirs"])
    items = []
    MAX_DEPTH = 3

    def add(rel, is_dir, st, size, count):
        key = clf.to_rule_path(rel)
        cat, rule, reason, left = clf.classify(rel, is_dir, st)
        items.append({
            "path": rel,
            "key": key,
            "kind": "dir" if is_dir else "file",
            "size": size,
            "files": count,
            "mtime": datetime.fromtimestamp(st).strftime("%Y-%m-%d %H:%M") if st else "-",
            "category": cat,
            "rule": rule,
            "reason": reason,
            "days_to_expire": round(left, 1) if left is not None else None,
        })
        return cat, key

    def add_files(abs_dir, rel_dir, limit=3000):
        """列一个目录下的直接文件（只对 scripts/ 这类需要逐个判定的目录用）。"""
        n = 0
        try:
            entries = list(os.scandir(abs_dir))
        except OSError:
            return
        for e in entries:
            if not e.is_file():
                continue
            try:
                st = e.stat()
            except OSError:
                continue
            add(rel_dir + "/" + e.name, False, st.st_mtime, st.st_size, 1)
            n += 1
            if n >= limit:
                return

    def descend(abs_dir, rel_dir, depth):
        """递归下钻：只挖目录，且只在能继续细分的分支上继续。
        SAFE/TTL 目录整棵一起删，不再深入；KEEP 容器（如 out-v1.1.29）也不列内部明细。"""
        if depth > MAX_DEPTH:
            return
        try:
            entries = [e for e in os.scandir(abs_dir)
                       if e.is_dir() and not e.is_symlink()]
        except OSError:
            return
        for e in entries:
            rel = rel_dir + "/" + e.name
            try:
                size, cnt, newest = walk_size(e.path)
            except OSError:
                continue
            cat, key = add(rel, True, newest, size, cnt)
            if e.name in skip:
                continue                              # 依赖类：登记体积但不深入
            if cat in (SAFE, TTL):
                continue
            if key:
                clf.inherit[key] = cat
            head = key.split("/")[0] if key else ""
            if key == "":
                descend(e.path, rel, depth + 1)      # 项目根容器，继续挖
            elif cat == HOLD:
                descend(e.path, rel, depth + 1)      # 保留目录里可能有可降级的子目录
            elif cat == KEEP and head == "scripts":
                add_files(e.path, rel)               # 脚本要逐个做引用检测

    for name in sorted(os.listdir(ws)):
        p = os.path.join(ws, name)
        try:
            st = os.stat(p)
        except OSError:
            continue
        if os.path.isdir(p) and not os.path.islink(p):
            size, cnt, newest = walk_size(p)
            cat, key = add(name, True, newest, size, cnt)
            if key and cat in (KEEP, HOLD):
                clf.inherit[key] = cat
            if cat in (SAFE, TTL) or name in skip or cnt > 50000:
                continue
            descend(p, name, 1)
        else:
            add(name, False, st.st_mtime, st.st_size, 1)

    return items


# ----------------------------------------------------------------------------
# 报告
# ----------------------------------------------------------------------------
def is_inherited(it):
    """随父目录处置的明细项 / 项目根容器：不单独计入汇总，避免父子尺寸重复累加。"""
    return it["rule"].startswith("R-INHERIT") or it["rule"] == "R-PROJECT-ROOT"


def summarize(items):
    """汇总时排除继承项，并从父目录尺寸中扣除已单列的子项，避免重复累加。"""
    eff = [it for it in items if not is_inherited(it)]
    for it in eff:
        p = it["path"]
        size, files = it["size"], it["files"]
        for other in eff:
            if other is not it and other["path"].startswith(p + "/"):
                size -= other["size"]
                files -= other["files"]
        it["eff_size"] = max(0, size)
        it["eff_files"] = max(0, files)

    agg = {}
    for it in eff:
        a = agg.setdefault(it["category"], {"n": 0, "size": 0, "files": 0})
        a["n"] += 1
        a["size"] += it["eff_size"]
        a["files"] += it["eff_files"]
    return agg


def print_report(items):
    agg = summarize(items)
    print("\n" + "=" * 78)
    print("项目文件分级报告   根目录: %s" % os.getcwd())
    print("=" * 78)
    for cat in [SAFE, TTL, HOLD, KEEP]:
        a = agg.get(cat, {"n": 0, "size": 0, "files": 0})
        print("  %-22s %4d 项  %10s  (%d 个文件)" % (
            CAT_LABEL[cat], a["n"], human(a["size"]), a["files"]))
    total = sum(a["size"] for a in agg.values())
    print("  " + "-" * 60)
    print("  %-22s %4d 项  %10s" % ("合计", sum(a["n"] for a in agg.values()), human(total)))
    print()

    for cat in [SAFE, TTL, HOLD]:
        rows = [i for i in items if i["category"] == cat and not is_inherited(i)]
        if not rows:
            continue
        rows.sort(key=lambda x: -x["size"])
        print("-" * 78)
        print("%s   %d 项  %s" % (CAT_LABEL[cat], len(rows),
                                  human(sum(r.get("eff_size", r["size"]) for r in rows))))
        print("-" * 78)
        for r in rows[:30]:
            flag = "  [%s]" % r["rule"]
            extra = ""
            if r["days_to_expire"] is not None and r["days_to_expire"] > 0:
                extra = "  等 %.1f 天" % r["days_to_expire"]
            print("  %-46s %9s  %s%s" % (r["path"][:46], human(r.get("eff_size", r["size"])),
                                         flag, extra))
        if len(rows) > 30:
            print("  ... 另有 %d 项，详见 JSON 报告" % (len(rows) - 30))
        print()

    kept = [i for i in items if i["category"] == KEEP and not is_inherited(i)]
    print("-" * 78)
    print("%s   %d 项（仅列前 15）" % (CAT_LABEL[KEEP], len(kept)))
    print("-" * 78)
    for r in sorted(kept, key=lambda x: -x["size"])[:15]:
        print("  %-46s %9s  [%s] %s" % (r["path"][:46], human(r.get("eff_size", r["size"])),
                                        r["rule"], r["reason"][:24]))
    print()


# ----------------------------------------------------------------------------
# 执行
# ----------------------------------------------------------------------------
def execute(items, cfg, only, use_trash):
    targets = [i for i in items
               if i["category"] in only and i["category"] in (SAFE, TTL)]
    # TTL 类只删真正到期的
    targets = [i for i in targets
               if i["category"] == SAFE or (i["days_to_expire"] is None or i["days_to_expire"] <= 0)]

    cap_dir = cfg["strategy"]["max_single_dir_gb"] * 1024 ** 3
    cap_all = cfg["strategy"]["max_total_gb"] * 1024 ** 3
    targets.sort(key=lambda x: -x["size"])

    done, failed, skipped = [], [], []
    total = 0

    print("\n执行清理（%s）…" % ("回收站" if use_trash else "直删"))
    for it in targets:
        p = os.path.join(os.getcwd(), it["path"].replace("/", os.sep))
        if it["size"] > cap_dir:
            skipped.append((it, "超过单目录上限 %s" % human(cap_dir)))
            continue
        if total + it["size"] > cap_all:
            skipped.append((it, "超过单次总量上限 %s" % human(cap_all)))
            continue
        if not os.path.exists(p):
            skipped.append((it, "已不存在"))
            continue

        ok, err = (False, "")
        if use_trash:
            ok, err = send_to_trash(p)
        if not ok:
            ok, err = force_rm(p)

        if ok:
            done.append(it)
            total += it["size"]
        else:
            failed.append((it, err))

    print("\n" + "=" * 78)
    print("清理结果：成功 %d 项 / %s    失败 %d    跳过 %d" % (
        len(done), human(total), len(failed), len(skipped)))
    print("=" * 78)
    if failed:
        print("\n失败明细（通常是被其他进程占用）：")
        for it, err in failed[:20]:
            print("  %-44s %s" % (it["path"][:44], err[:60]))
        print("\n  → 提示：asar / 正在被 App 加载的文件会锁住，"
              "重启占用进程后重跑即可回收剩余部分。")
    if skipped:
        print("\n跳过明细：")
        for it, why in skipped[:12]:
            print("  %-44s %s" % (it["path"][:44], why))
    return done, failed, skipped


# ----------------------------------------------------------------------------
# main
# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="项目文件自动清理器（四类分级）")
    ap.add_argument("--root", default=None,
                    help="扫描根目录；默认从脚本位置向上探测含 .workbuddy 的工作区根")
    ap.add_argument("--config", default=None, help="外部 JSON 配置")
    ap.add_argument("--report", default=None, help="输出 JSON 报告路径")
    ap.add_argument("--apply", action="store_true", help="真正执行删除（默认 dry-run）")
    ap.add_argument("--only", default="L1,L3", help="执行哪些类别，如 L1 / L1,L3")
    ap.add_argument("--trash", action="store_true", help="优先走回收站")
    args = ap.parse_args()

    here = os.path.dirname(os.path.abspath(__file__))
    if args.root:
        root = os.path.abspath(args.root)
    else:
        root = detect_workspace_root(os.path.dirname(here)) or os.path.dirname(here)
    # 报告路径必须在 chdir 之前固化成绝对路径，否则会跟着工作目录跑
    report_path = os.path.abspath(args.report) if args.report else None
    cfg_path = os.path.abspath(args.config) if args.config else None
    os.chdir(root)

    cfg = json.loads(json.dumps(DEFAULT_CONFIG))  # deep copy
    if cfg_path and os.path.isfile(cfg_path):
        with open(cfg_path, "r", encoding="utf-8") as f:
            user = json.load(f)
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    if args.trash:
        cfg["strategy"]["use_trash"] = True

    t0 = time.time()
    items = scan(root, cfg)
    print_report(items)

    if args.report:
        payload = {
            "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "root": root,
            "config": cfg,
            "summary": {CAT_LABEL[k]: v for k, v in summarize(items).items()},
            "items": items,
        }
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        print("JSON 报告已写入: %s" % report_path)

    print("扫描耗时 %.1fs，共 %d 项" % (time.time() - t0, len(items)))

    if not args.apply:
        print("\n当前为 dry-run。确认无误后加 --apply 执行，例如：")
        print("  python scripts/cleanup-project.py --apply --only L1")
        return 0

    only = set()
    for token in args.only.split(","):
        token = token.strip().upper()
        if token == "L1":
            only.add(SAFE)
        elif token == "L3":
            only.add(TTL)
    if not only:
        print("--only 需包含 L1 和/或 L3")
        return 2

    execute(items, cfg, only, cfg["strategy"]["use_trash"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
