/**
 * v1.1.29 第一批改动的断言：无线调试配对 / Logcat 高亮与方案 / 通知镜像。
 *
 * 为什么这一批的值全部落在「纯解析」上：
 *   · mDNS 与 dumpsys 的输出格式跟着 adb 版本和 ROM 走，出错的表现是
 *     「列表永远是空」「通知永远不弹」——界面上看不出来是解析错了还是设备没响应；
 *   · 这类 bug 只能在字符串层面钉死，所以把解析函数放 shared/、
 *     用现场转译的源码跑真实样本（样本取自本机实测输出，见各用例注释）。
 *
 * 跑法：node scripts/check-v1129.cjs   （不需要设备、不需要编译产物）
 *      node scripts/check-v1129.cjs --ui  额外检查 vite 产物里的界面文案
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const ts = require(path.join(ROOT, 'node_modules', 'typescript'));

/** 把 TS 源码现场转成 CJS 并 require（同 check-logcat-store.cjs 的做法） */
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

/* ================================================================== */
/* 1) mDNS 解析                                                        */
/* ================================================================== */
function testMdns() {
  const { parseMdnsServices } = loadTs('shared/mdns-parse.ts');

  /* 本机实测（adb 35.0.2，连着模拟器）：只有已连接服务，没有 pairing */
  const real = `List of discovered mdns services
adb-unidentified\t_adb._tcp\t10.0.2.15:5555
`;
  const a = parseMdnsServices(real);
  ok(a.length === 1 && a[0].address === '10.0.2.15:5555' && a[0].kind === 'connect',
    'M1 真实 adb 输出（仅 connect 服务）', JSON.stringify(a));

  /* Android 11+ 无线调试开启后：pairing + connect 各一条，端口不同 */
  const pair = `List of discovered mdns services
adb-R5CT30ABCDEF-xyz\t_adb-tls-pairing._tcp\t192.168.1.7:37645
adb-R5CT30ABCDEF-xyz\t_adb-tls-connect._tcp\t192.168.1.7:41237
`;
  const b = parseMdnsServices(pair);
  ok(b.length === 2 && b[0].kind === 'pairing' && b[1].kind === 'connect',
    'M2 pairing / connect 两类都识别', b.map((x) => x.kind).join(','));
  ok(b[0].address !== b[1].address, 'M3 配对端口与连接端口不混用', `${b[0].address} vs ${b[1].address}`);

  /* 表头 / 空行 / 提示行 / 缺列 / 非法地址 都要安全跳过 */
  const junk = `List of discovered mdns services

! some warning line
adb-x\t_adb-tls-pairing._tcp
adb-y\t_adb-tls-connect._tcp\tnot-an-address
`;
  ok(parseMdnsServices(junk).length === 0, 'M4 残缺行与非法地址一律跳过');
  ok(parseMdnsServices('').length === 0, 'M5 空输入返回空数组');

  /* 列之间用多空格（Windows 上粘贴出来的输出常常如此） */
  const spaces = `adb-z    _adb-tls-pairing._tcp    10.1.2.3:40001`;
  const c = parseMdnsServices(spaces);
  ok(c.length === 1 && c[0].address === '10.1.2.3:40001', 'M6 多空格分隔也能解析', JSON.stringify(c));
}

/* ================================================================== */
/* 2) 通知解析                                                         */
/* ================================================================== */
function testNotify() {
  const { parseNotifications, NOTIFY_SKIP_PKGS } = loadTs('shared/notify-parse.ts');

  /* 本机实测样本（OPPO CPH2579 / Android 13 / ColorOS），含：
     · 一条 importance=3 的普通通知（带标题正文）
     · 一条 ranker_group 汇总卡（无正文，必须丢弃）
     · 两条 systemui 通知（importance=1，解析保留、由上层按 pkg 与级别过滤）*/
  const real = `    NotificationRecord(0x080c22f3: pkg=com.oplus.themestore user=UserHandle{0} id=1006113 tag=null importance=3 key=0|com.oplus.themestore|1006113|null|10212: Notification(channel=Heytap PUSH shortcut=null contentView=com.heytap.mcs/0x7f0c00fc vibrate=null sound=null tick defaults=0x0 flags=0x18 color=0x00000000 actions=1 vis=PUBLIC))
                android.title=String (ChatGPT)
                android.text=String (Asisten AI Anda untuk penulisan, pencarian, pembuatan gambar, dan lainnya)
    NotificationRecord(0x07a1afe5: pkg=com.xiaoyang.weaknetvpn user=UserHandle{0} id=2147483647 tag=ranker_group importance=2 key=0|com.xiaoyang.weaknetvpn|2147483647|ranker_group|10328|ranker_group: Notification(channel=weaknet_control shortcut=null contentView=null vibrate=null sound=null defaults=0x0 flags=0x702 color=0x00000000 groupKey=ranker_group vis=PRIVATE))
    NotificationRecord(0x0c52b0c8: pkg=com.xiaoyang.weaknetvpn user=UserHandle{0} id=32272 tag=null importance=2 key=0|com.xiaoyang.weaknetvpn|32272|null|10328: Notification(channel=weaknet_control shortcut=null contentView=null vibrate=null sound=null defaults=0x0 flags=0x62 color=0x00000000 vis=PRIVATE))
                android.title=String (弱网测试 · 待命)
                android.text=String (等待电脑端指令，未改变网络)
    NotificationRecord(0x03c26561: pkg=com.android.systemui user=UserHandle{0} id=10005 tag=null importance=1 key=0|com.android.systemui|10005|null|10177: Notification(channel=GEN shortcut=null contentView=null vibrate=null sound=null defaults=0x0 flags=0x22 color=0x00000000 groupKey=UsbSelectionNotification vis=PRIVATE))
                android.title=String (正在通过 USB 充电)
                android.text=String (点击查看更多选项)
`;
  const list = parseNotifications(real);
  ok(list.length === 3, 'N1 真实样本解析出 3 条（汇总卡被丢弃）', `实际 ${list.length}`);
  ok(list[0].pkg === 'com.oplus.themestore' && list[0].title === 'ChatGPT',
    'N2 标题正确', list[0] && list[0].title);
  ok(list[0].text.startsWith('Asisten AI'), 'N3 正文正确（含空格与逗号）');
  ok(list[0].importance === 3 && list[1].importance === 2, 'N4 importance 解析正确');
  ok(!list.some((n) => n.key.includes('ranker_group')), 'N5 群组汇总卡不当作通知');
  ok(NOTIFY_SKIP_PKGS.has('com.android.systemui'), 'N6 systemui 在跳过名单里');

  /* AOSP 12+ 的几种值类型 */
  const variants = `  NotificationRecord(0x01: pkg=com.a user=0 id=1 tag=null importance=4 key=0|com.a|1|null|10: Notification())
      android.title=SpannableString (带样式的标题)
      android.text=CharSequence (纯文本)
  NotificationRecord(0x02: pkg=com.b user=0 id=2 tag=null importance=2 key=0|com.b|2|null|11: Notification())
      android.title=String (外层 (内层) 括号)
`;
  const v = parseNotifications(variants);
  ok(v.length === 2 && v[0].title === '带样式的标题' && v[0].text === '纯文本',
    'N7 SpannableString / CharSequence 都能取值', v[0] && `${v[0].title}|${v[0].text}`);
  ok(v[1].title === '外层 (内层) 括号', 'N8 值里带括号不被截断', v[1] && v[1].title);

  /* 没有 key 的 ROM：退化成包名，至少还能做去重 */
  const noKey = `  NotificationRecord(0x03: pkg=com.c user=0 id=3 tag=null importance=2: Notification())
      android.title=String (T)
`;
  const nk = parseNotifications(noKey);
  ok(nk.length === 1 && nk[0].key === 'com.c', 'N9 缺 key 时退化为包名', nk[0] && nk[0].key);

  /* 只有 Record 没有内容：不产出（否则会弹一堆空通知） */
  const empty = `  NotificationRecord(0x04: pkg=com.d user=0 id=4 tag=null importance=3 key=0|com.d|4|null|12: Notification())
  NotificationRecord(0x05: pkg=com.e user=0 id=5 tag=null importance=3 key=0|com.e|5|null|13: Notification())
      android.title=null
`;
  ok(parseNotifications(empty).length === 0, 'N10 无标题正文的通知不产出');
  ok(parseNotifications('').length === 0, 'N11 空输入返回空数组');
}

/* ================================================================== */
/* 3) Logcat 过滤方案                                                   */
/* ================================================================== */
function testPresets() {
  const { normalizePreset, loadPresets } = loadTs('src/lib/logcat-presets.ts');

  const p = normalizePreset({ name: '  崩溃排查  ', minLevel: 'e', keyword: 'FATAL', buffers: ['main', 1, 'crash'] });
  ok(p && p.name === '崩溃排查' && p.minLevel === 'E', 'P1 名字去空格、级别大写', p && `${p.name}/${p.minLevel}`);
  ok(p && p.buffers.length === 2 && p.tags === '', 'P2 非法缓冲区被过滤、缺字段给默认空串');
  ok(normalizePreset({ name: '', minLevel: 'V' }) === null, 'P3 无名方案无效');
  ok(normalizePreset({ name: 'x'.repeat(40) }).name.length === 24, 'P4 名字截断到 24 字');
  ok(normalizePreset({ name: 'a', minLevel: 'X' }).minLevel === 'V', 'P5 非法级别回落 V');
  ok(normalizePreset(null) === null && normalizePreset('str') === null, 'P6 垃圾输入不抛错');

  /* node 里没有 localStorage：读取必须静默返回空数组，不能炸页面 */
  let threw = false;
  let got = null;
  try {
    got = loadPresets();
  } catch {
    threw = true;
  }
  ok(!threw && Array.isArray(got) && got.length === 0, 'P7 无 localStorage 时安全返回空表');
}

/* ================================================================== */
/* 4) 界面产物（--ui 时）                                              */
/* ================================================================== */
function testUi() {
  const dir = path.join(ROOT, 'dist', 'assets');
  if (!fs.existsSync(dir)) {
    ok(false, 'U0 未找到 dist/assets —— 先跑 vite build');
    return;
  }
  const js = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
  ok(js.includes('无线调试配对'), 'U1 设备页出现「无线调试配对」入口');
  ok(js.includes('配对并连接'), 'U2 配对按钮存在');
  ok(js.includes('高亮关键字'), 'U3 Logcat 高亮输入存在');
  ok(js.includes('保存当前条件'), 'U4 过滤方案保存入口存在');
  ok(js.includes('手机通知镜像到 Windows'), 'U5 设置页通知镜像开关存在');
  ok(!js.includes('logcat-presets-v1') === false, 'U6 方案存储键已打进产物');
}

/* ---------------- main ---------------- */
const ui = process.argv.includes('--ui');
console.log('=== v1.1.29 第一批断言 ===');
testMdns();
testNotify();
testPresets();
if (ui) testUi();
for (const r of rows) console.log(r);
const fail = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(`汇总：PASS ${rows.length - fail} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
