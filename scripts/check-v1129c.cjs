/**
 * v1.1.29 第三批断言：性能采样 / 控件树 / 设备批量条。
 *
 * 三层：
 *   · 纯解析（/proc/stat、cpuinfo、gfxinfo、meminfo、net/dev、uiautomator XML）——
 *     这些是「数字不对但界面不报错」的高危区，必须钉死；
 *   · 真机（--live）—— 真采一次性能、真抓一次控件树；
 *   · 产物（dist）—— 三个新标签与关键文案在不在。
 *
 * 跑法：node scripts/check-v1129c.cjs [--live]
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const ts = require(path.join(ROOT, 'node_modules', 'typescript'));

function loadTs(rel) {
  const file = path.join(ROOT, rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(out, file);
  return m.exports;
}

const rows = [];
const ok = (cond, name, detail) =>
  rows.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
const skip = (name, why) => rows.push(`SKIP  ${name}   ${why}`);

/* ================================================================== */
/* 1) 性能采样解析                                                     */
/* ================================================================== */
function testPerf() {
  const perf = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'perf.js'));

  /* 实测 /proc/stat 首行 */
  const st = perf.parseProcStat('cpu  27770420 1182546 27787034 146377033 117872 0 431954 0 0 0');
  ok(st && st.total === 203666859 && st.idle === 146494905, 'R1 /proc/stat 解析（total/idle）',
    st && `${st.total}/${st.idle}`);
  ok(perf.parseProcStat('cpu0 1 2 3') === null, 'R2 残缺行返回 null');

  /* 只从 cpuinfo 里取目标包，别把 system_server 的数字算进来 */
  const cpuinfo = `CPU usage from 115567ms to 102481ms ago:
  4.8% 1694/system_server: 2.9% user + 1.9% kernel
  1.2% 21286/com.tencent.mm: 0.8% user
  0.3% 999/com.tencent.mm:push: 0.3% user`;
  ok(perf.parseAppCpu(cpuinfo, 'com.tencent.mm') === 1.2, 'R3 应用 CPU 取到正确行',
    String(perf.parseAppCpu(cpuinfo, 'com.tencent.mm')));
  ok(perf.parseAppCpu(cpuinfo, 'com.nope') === null, 'R4 未找到包返回 null');

  ok(perf.parsePssKb('           TOTAL PSS:    83515            TOTAL RSS:   169088') === 83515, 'R5 TOTAL PSS 解析');
  ok(perf.parseMemAvailableKb('MemAvailable:    1234567 kB') === 1234567, 'R6 MemAvailable 解析');
  ok(perf.parsePssKb('nothing here') === null, 'R7 无 PSS 返回 null');

  ok(perf.parseGfx('Total frames rendered: 3486\nJanky frames: 308 (8.84%)').frames === 3486, 'R8 gfxinfo 帧数');
  ok(perf.parseGfx('Total frames rendered: 3486\nJanky frames: 308 (8.84%)').jank === 308, 'R9 gfxinfo 掉帧数');

  const net = perf.parseNetDev(`Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  100000  100 0 0 0 0 0 0  100000  100 0 0 0 0 0 0
 wlan0:  2000  20 0 0 0 0 0 0  3000  30 0 0 0 0 0 0`);
  ok(net && net.rx === 2000 && net.tx === 3000, 'R10 网络统计跳过 lo', net && `${net.rx}/${net.tx}`);

  const b = perf.parseBattery('  level: 100\n  temperature: 305');
  ok(b.tempC === 30.5 && b.level === 100, 'R11 电池温度换算（0.1℃ → ℃）', `${b.tempC}/${b.level}`);

  /* 分段解析：真实脚本的输出形态 */
  const seg = perf.splitSegments('@@STAT\ncpu  1 2 3 4\n@@CPUINFO\n  1.0% 1/x\n@@BATT\n  level: 50');
  ok(seg.STAT.includes('cpu') && seg.CPUINFO.includes('%') && seg.BATT.includes('level'),
    'R12 分段解析切对了 3 段', Object.keys(seg).join(','));
}

/* ================================================================== */
/* 2) 控件树解析                                                       */
/* ================================================================== */
function testDump() {
  const { parseUiDump, parseBounds, selectorFor } = loadTs('shared/ui-dump.ts');

  const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.launcher" content-desc="" clickable="false" enabled="true" bounds="[0,0][720,1548]"><node index="0" text="工具" resource-id="com.android.launcher:id/icon" class="android.widget.TextView" package="com.android.launcher" content-desc="文件夹" clickable="true" enabled="true" bounds="[24,104][360,510]" /></node></hierarchy>`;
  const d = parseUiDump(xml);
  ok(d.width === 720 && d.height === 1548, 'D1 屏幕尺寸取自根节点', `${d.width}x${d.height}`);
  ok(d.nodes.length === 2, 'D2 节点数量正确', String(d.nodes.length));
  ok(d.nodes[1].depth === 1, 'D3 子节点层级为 1', String(d.nodes[1].depth));
  ok(d.nodes[1].text === '工具' && d.nodes[1].clickable, 'D4 文本与可点击属性');
  ok(d.nodes[1].bounds.x === 24 && d.nodes[1].bounds.w === 336, 'D5 bounds 换算成 x/y/w/h',
    JSON.stringify(d.nodes[1].bounds));

  ok(parseBounds('[0,0][100,50]').h === 50, 'D6 parseBounds 高度');
  ok(parseBounds('garbage').w === 0, 'D7 非法 bounds 返回 0 而不是 NaN');

  const icon = { resourceId: 'com.x:id/btn', text: '', desc: '', cls: 'android.widget.Button', pkg: 'com.x', clickable: true, enabled: true, bounds: { x: 10, y: 20, w: 100, h: 40 }, id: 0, depth: 0 };
  ok(selectorFor(icon).code === 'd(resourceId="com.x:id/btn")' && selectorFor(icon).stable,
    'D8 有 id 时优先生成 resourceId 定位');

  const textOnly = { ...icon, resourceId: '', text: '确定' };
  ok(selectorFor(textOnly).code === 'd(text="确定")', 'D9 无 id 时退化到 text');

  const bare = { ...icon, resourceId: '', text: '', desc: '' };
  const s = selectorFor(bare);
  ok(s.code === 'd.click(60, 40)' && !s.stable, 'D10 都没有时给坐标并标记不稳定', s.code);

  /* 自闭合标签不会让层级一路加深 */
  const selfClosed = `<hierarchy rotation="0"><node class="a" bounds="[0,0][10,10]" /><node class="b" bounds="[0,0][10,10]" /></hierarchy>`;
  const sc = parseUiDump(selfClosed);
  ok(sc.nodes.every((n) => n.depth === 0), 'D11 自闭合节点不累积层级', sc.nodes.map((n) => n.depth).join(','));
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
  if (!serial) return skip('真机用例', '没有已授权设备');

  const { samplePerf } = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'perf.js'));
  try {
    await samplePerf(serial); // 第一拍建基准
    await new Promise((r) => setTimeout(r, 1200));
    const s = await samplePerf(serial);
    ok(typeof s.cpu === 'number' && s.cpu >= 0 && s.cpu <= 100, 'L1 整机 CPU 在 0~100', String(s.cpu?.toFixed(1)));
    ok(typeof s.memMB === 'number' && s.memMB > 0, 'L2 可用内存有值', String(s.memMB?.toFixed(0)));
    ok(typeof s.tempC === 'number' && s.tempC > -20 && s.tempC < 90, 'L3 电池温度合理', String(s.tempC));
  } catch (e) {
    ok(false, 'L1-L3 性能采样失败', e.message);
  }

  const { dumpUiTree } = require(path.join(ROOT, 'dist-electron', 'electron', 'services', 'ui-dump.js'));
  try {
    const d = await dumpUiTree(serial);
    ok(d.nodes.length > 3 && d.width > 0, 'L4 控件树抓取成功', `${d.nodes.length} 个 / ${d.width}x${d.height}`);
  } catch (e) {
    ok(false, 'L4 控件树抓取失败', e.message);
  }
}

/* ================================================================== */
/* 4) 产物                                                             */
/* ================================================================== */
function testUi() {
  const dir = path.join(ROOT, 'dist', 'assets');
  if (!fs.existsSync(dir)) return ok(false, 'U0 未找到 dist/assets');
  const js = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  ok(js.includes('性能监控') && js.includes('按固定节奏采样'), 'U1 性能监控标签在');
  ok(js.includes('UI 检查器') && js.includes('复制定位代码'), 'U2 UI 检查器在');
  ok(js.includes('批量截图') || js.includes('安装 APK'), 'U3 批量操作条在');
  ok(js.includes('已选') && js.includes('dev-check'), 'U4 设备勾选样式在');
}

(async () => {
  console.log('=== v1.1.29 第三批断言 ===');
  testPerf();
  testDump();
  if (process.argv.includes('--live')) await testLive();
  testUi();
  for (const r of rows) console.log(r);
  const fail = rows.filter((r) => r.startsWith('FAIL')).length;
  console.log(`汇总：PASS ${rows.filter((r) => r.startsWith('PASS')).length} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
