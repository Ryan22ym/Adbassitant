/**
 * v1.1.29 第二批断言：设备文件管理器 + 应用深度管理。
 *
 * 两层：
 *   · 纯解析（ls -la）—— 不连设备、毫秒级，钉死「列不出目录」这类静默失效；
 *   · 真机（--live）—— 真列一次 /sdcard/Download、真读一次应用详情的权限，
 *     只在有设备时跑，没有就跳过（不判失败）。
 *
 * 跑法：node scripts/check-v1129b.cjs [--live]
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const ts = require(path.join(ROOT, 'node_modules', 'typescript'));

function loadTs(rel) {
  const file = path.join(ROOT, rel);
  const src = fs.readFileSync(file, 'utf8');
  const out = ts.transpileModule(src, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(out, file);
  return m.exports;
}

const rows = [];
function ok(cond, name, detail) {
  rows.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
}
function skip(name, why) {
  rows.push(`SKIP  ${name}   ${why}`);
}

/* ================================================================== */
/* 1) ls -la 解析                                                      */
/* ================================================================== */
function testLs() {
  const { parseLsListing } = loadTs('shared/ls-parse.ts');

  /* 本机实测（OPPO CPH2579 / Android 13 / toybox；注意没有 . 和 .. 行） */
  const real = `total 73170
drwxrwx--- 4 root everybody     3452 2026-10-27 11:25 .csj
drwxrwx--- 3 root everybody     3452 2024-01-01 13:05 update
-rw-rw---- 1 root everybody 74838331 2026-09-20 17:10 v_0.1.5_1_20260920.apk
`;
  const a = parseLsListing(real);
  ok(a.length === 3, 'L1 真实输出解析出 3 项（total 行被丢掉）', `实际 ${a.length}`);
  ok(a[0].isDir && a[0].name === '.csj' && a[0].size === 3452, 'L2 目录识别 + 隐藏目录保留', JSON.stringify(a[0]));
  ok(a[2].size === 74838331 && !a[2].isDir, 'L3 文件大小/类型正确', String(a[2].size));
  ok(a[1].mtime === '2024-01-01 13:05', 'L4 时间原样保留', a[1].mtime);

  /* 文件名带空格 / 中文 / 括号 —— 名字必须是「剩余整段」 */
  const weird = `-rw-rw---- 1 root everybody 1024 2026-01-02 03:04 我的 照片 (1).jpg
drwxrwx--- 2 root everybody 3452 2026-01-02 03:04 新建 文件夹
`;
  const b = parseLsListing(weird);
  ok(b.length === 2 && b[0].name === '我的 照片 (1).jpg', 'L5 含空格的名称不被切断', JSON.stringify(b[0]?.name));
  ok(b[1].isDir && b[1].name === '新建 文件夹', 'L6 含空格的中文目录名');

  /* . / .. 必须滤掉（有的 ROM 会打印） */
  const dots = `drwxrwx--- 4 root root 3452 2026-01-01 00:00 .
drwxrwx--- 4 root root 3452 2026-01-01 00:00 ..
-rw-rw---- 1 root root 10 2026-01-01 00:00 a.txt
`;
  ok(parseLsListing(dots).length === 1, 'L7 . 与 .. 被过滤');

  /* 符号链接：实测 /sdcard 只有一行 */
  const link = `lrw-r--r-- 1 root root 21 2024-01-11 09:20 /sdcard -> /storage/self/primary`;
  const c = parseLsListing(link);
  ok(c.length === 1 && c[0].isLink && c[0].linkTarget === '/storage/self/primary', 'L8 符号链接解析出目标', JSON.stringify(c[0]));
  ok(c[0].name === 'sdcard', 'L9 链接名去掉前面的路径', c[0].name);

  /* 错误与垃圾行 */
  const junk = `ls: /nope: No such file or directory
random garbage line
`;
  ok(parseLsListing(junk).length === 0, 'L10 错误行不算条目');
  ok(parseLsListing('').length === 0, 'L11 空输入返回空数组');
}

/* ================================================================== */
/* 2) 路径规则（编译产物，纯函数）                                      */
/* ================================================================== */
function testPaths() {
  const m = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'device-fs.js'));
  ok(m.normalizeDevicePath('/sdcard') === '/storage/emulated/0', 'P1 /sdcard 解析成真实路径');
  ok(m.normalizeDevicePath('') === '/storage/emulated/0', 'P2 空路径回落到内部存储');
  ok(m.normalizeDevicePath('/storage/emulated/0/Download/') === '/storage/emulated/0/Download', 'P3 去掉尾斜杠');
  ok(m.parentOf('/storage/emulated/0') === '/storage/emulated', 'P4 父目录正确');
  ok(m.parentOf('/') === null, 'P5 根目录没有父级');
}

/* ================================================================== */
/* 3) 真机                                                             */
/* ================================================================== */
async function testLive() {
  const adb = path.join(ROOT, 'bin', process.platform === 'win32' ? 'adb.exe' : 'adb');
  let serial = '';
  try {
    const out = require('child_process').execFileSync(adb, ['devices'], { encoding: 'utf8' });
    serial = (out.split(/\r?\n/).find((l) => /\tdevice$/.test(l)) || '').split('\t')[0];
  } catch {
    /* ignore */
  }
  if (!serial) {
    skip('真机用例', '没有已授权设备');
    return;
  }

  const { listDeviceDir } = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'device-fs.js'));
  try {
    const home = await listDeviceDir(serial, '/sdcard');
    ok(home.path === '/storage/emulated/0', 'R1 /sdcard 被解析成真实路径', home.path);
    ok(home.entries.length > 0, 'R2 内部存储能列出内容', `${home.entries.length} 项`);
    ok(home.entries.filter((e) => e.isDir).length > 0, 'R3 目录项排在前面', home.entries[0]?.name);
  } catch (e) {
    ok(false, 'R1-R3 列目录失败', e.message);
  }

  try {
    const dl = await listDeviceDir(serial, '/storage/emulated/0/Download');
    ok(dl.entries.every((e) => e.name && e.name !== '.' && e.name !== '..'), 'R4 Download 条目干净');
  } catch (e) {
    ok(false, 'R4 列 Download 失败', e.message);
  }

  /* 权限解析：随便挑一个第三方/系统应用，确认 grantedPermissions 有内容 */
  const { getAppDetail } = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'files.js'));
  try {
    const d = await getAppDetail(serial, 'com.android.settings');
    ok(Array.isArray(d.grantedPermissions) && d.grantedPermissions.length > 0,
      'R5 已授予权限被解析出来', `${d.grantedPermissions?.length} 项`);
    ok((d.permissions ?? []).length > 0, 'R6 申请权限仍在', `${d.permissions?.length} 项`);
  } catch (e) {
    ok(false, 'R5-R6 读应用详情失败', e.message);
  }
}

/* ================================================================== */
/* 4) 界面产物                                                         */
/* ================================================================== */
function testUi() {
  const dir = path.join(ROOT, 'dist', 'assets');
  if (!fs.existsSync(dir)) return ok(false, 'U0 未找到 dist/assets');
  const js = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
  ok(js.includes('浏览设备文件，与电脑双向传输'), 'U1 文件管理卡片就位');
  ok(js.includes('新建文件夹') && js.includes('确认删除'), 'U2 新建/删除（二次确认）入口在');
  ok(js.includes('已授予 · 点击切换'), 'U3 权限切换提示在');
  ok(!js.includes('文件传输\',') && js.includes('文件管理'), 'U4 标签已从「文件传输」改名');
}

/* ---------------- main ---------------- */
(async () => {
  console.log('=== v1.1.29 第二批断言 ===');
  testLs();
  testPaths();
  if (process.argv.includes('--live')) await testLive();
  testUi();
  for (const r of rows) console.log(r);
  const fail = rows.filter((r) => r.startsWith('FAIL')).length;
  console.log(`汇总：PASS ${rows.filter((r) => r.startsWith('PASS')).length} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
