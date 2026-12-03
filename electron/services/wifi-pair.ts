import { runAdb, log } from './adb';
import { mirroredSerials } from './auto-connect';
import { parseMdnsServices } from '../../shared/mdns-parse';
import type { MdnsService, WifiPairResult } from '../../shared/types';

export { parseMdnsServices };

/**
 * 无线调试配对（v1.1.29）
 *
 * 老办法（`adb tcpip 5555` + `adb connect ip:5555`）在 Android 11+ 已经不再是正路：
 * 厂商 ROM 从 Android 11 起默认禁用 `tcpip`，用户开的是开发者选项里的「无线调试」，
 * 它走 mDNS 广播 + 一次性配对码，端口随机。所以这里直接照官方协议来：
 *
 *   1. `adb mdns services` 拿广播列表（pairing / connect 两类）
 *   2. `adb pair <ip:port> <code>` 用配对码完成 TLS 握手
 *   3. **重新发现** connect 服务 → 它的端口和配对端口不一样，不能复用
 *   4. `adb connect <ip:port>`
 *
 * 注意 `adb mdns services` 只是「读当前已知列表」，不发查询。第一次调用往往是空的，
 * 等 adb server 内部的 mDNS 浏览器收一轮才有数据 —— 所以这里先叫一次唤醒、等一会儿、
 * 再叫一次读。见 discover()。
 */

/** 读一次 mDNS 列表（不唤醒、不等待），失败返回空数组而不是抛错 */
async function readMdns(): Promise<MdnsService[]> {
  try {
    const res = await runAdb(['mdns', 'services'], { silent: true, source: '无线调试', timeout: 8000 });
    const text = `${res.stdout}\n${res.stderr}`;
    if (/unknown command|unrecognized/i.test(text)) {
      throw new Error('当前 adb 不支持 mdns 命令，请升级 platform-tools');
    }
    return parseMdnsServices(text);
  } catch {
    return [];
  }
}

/**
 * 发现无线调试服务。
 *
 * `wake=true` 时先叫一次 `mdns services` 让 adb server 启动 mDNS 浏览器，等 700ms 再读，
 * 否则第一次点「搜索」永远是空列表 —— 这是新手最容易被劝退的地方。
 */
export async function discoverWifiDevices(wake = true): Promise<MdnsService[]> {
  if (wake) {
    await readMdns();
    await new Promise((r) => setTimeout(r, 700));
  }
  const list = await readMdns();
  // 同地址去重（pairing / connect 各一条，地址不同，保留全部）
  const seen = new Set<string>();
  return list.filter((s) => {
    const key = `${s.type}|${s.address}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 配对并连接。
 *
 * 失败分支要给用户能看懂的话，而不是把 adb 的英文原文直接甩出去 —— 常见两类：
 *  - 配对码错 / 已过期：`failed to authenticate`
 *  - 手机没弹「允许调试」：`connection refused` / 超时
 */
export async function pairWifiDevice(address: string, code: string): Promise<WifiPairResult> {
  const addr = address.trim();
  const pin = code.trim();
  if (!/^[\d.]+:\d+$/.test(addr)) throw new Error('配对地址格式应为 IP:端口');
  if (!/^\d{6}$/.test(pin)) throw new Error('配对码是手机上显示的 6 位数字');

  log('command', '无线调试', `adb pair ${addr} *${'*'.repeat(pin.length)}`);

  const res = await runAdb(['pair', addr, pin], {
    silent: true,
    source: '无线调试',
    timeout: 60000,
  });
  const text = `${res.stdout}\n${res.stderr}`.trim();

  if (!/successfully paired/i.test(text)) {
    let msg = '配对失败';
    if (/failed to authenticate|could not read|wrong password/i.test(text)) {
      msg = '配对码不正确或已过期，请在手机上重新获取配对码';
    } else if (/refused|unreachable|timed out|No route/i.test(text)) {
      msg = '连不上该地址，确认手机与电脑在同一 WiFi（不要连访客网络）';
    } else if (text) {
      msg = text.split(/\r?\n/).filter(Boolean).slice(-1)[0];
    }
    log('error', '无线调试', msg);
    return { paired: false, connected: false, message: msg };
  }

  log('success', '无线调试', `配对成功：${addr}`);

  // 配对端口 ≠ 连接端口，必须重新发现（等一轮 mDNS 更稳）
  await new Promise((r) => setTimeout(r, 500));
  let services = await discoverWifiDevices(false);
  const ip = addr.split(':')[0];
  let target = services.find((s) => s.kind === 'connect' && s.address.startsWith(`${ip}:`))?.address;

  if (!target) {
    await new Promise((r) => setTimeout(r, 1200));
    services = await discoverWifiDevices(false);
    target = services.find((s) => s.kind === 'connect' && s.address.startsWith(`${ip}:`))?.address;
  }
  if (target) {
    const conn = await runAdb(['connect', target], { silent: true, source: '无线调试', timeout: 20000 });
    const connected = /connected to/i.test(`${conn.stdout}${conn.stderr}`);
    const message = connected ? `已配对并连接：${target}` : `配对成功，但连接失败：${target}`;
    log(connected ? 'success' : 'warn', '无线调试', message);
    return { paired: true, connectAddress: target, connected, message };
  }

  // mDNS 没广播到 connect 服务（跨网段、防火墙、模拟器都可能）：
  // Android 11+ 的连接端口是随机分配的，猜不出来 —— 唯一可能的是老系统先跑过
  // `adb tcpip 5555`，所以只把它当「探测」而不是「答案」，连不上就别再把 5555 甩给用户。
  const legacy = `${ip}:5555`;
  const probe = await runAdb(['connect', legacy], { silent: true, source: '无线调试', timeout: 5000 });
  if (/connected to/i.test(`${probe.stdout}${probe.stderr}`)) {
    log('success', '无线调试', `已配对并连接：${legacy}`);
    return { paired: true, connectAddress: legacy, connected: true, message: `已配对并连接：${legacy}` };
  }
  // 探测失败可能留下 offline 僵尸条目，清掉，别污染设备列表
  await runAdb(['disconnect', legacy], { silent: true, source: '无线调试', timeout: 5000 });

  const message =
    '配对成功。连接端口与配对端口不是同一个，请回到手机「无线调试」主页抄下「IP 地址和端口」，在「手动输入地址」里补全后再连接';
  log('warn', '无线调试', message);
  // 只给到 IP：前端预填后用户补端口，不把 5555 这个错答案塞进输入框
  return { paired: true, connectAddress: `${ip}:`, connected: false, message };
}

/**
 * 启动时把上次投屏过的无线设备接回来（v1.1.33）。
 *
 * 为什么需要：`adb connect` 的会话只存在 **adb server 的进程内存**里，不落盘。
 * server 一旦重启（我们自己 kill / 更新流程 / 被外部工具杀掉），所有无线设备
 * 全部消失，用户得重新配对或手输地址。私有端口模式更容易碰到这件事 ——
 * 新起一个 server 时它只认识 USB 和模拟器。
 *
 * 数据来源直接用「曾投屏成功过」的白名单（settings.mirroredSerials），
 * 无线设备的 serial 本身就是 `IP:端口`，过滤一下就是地址表，不必新增配置项。
 *
 * best-effort：并行、3 秒超时、失败只记 info 一条 —— 手机重开过无线调试时端口
 * 会变，连不上是正常情况，不值得打扰用户。
 */
export async function reconnectKnownWireless(): Promise<void> {
  const addrs = mirroredSerials()
    .filter((s) => /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s))
    .slice(0, 4);
  if (!addrs.length) return;

  await Promise.all(
    addrs.map(async (addr) => {
      const r = await runAdb(['connect', addr], { silent: true, timeout: 3000 });
      const text = `${r.stdout}\n${r.stderr}`.trim();
      const ok = /connected to/i.test(text);
      log(ok ? 'success' : 'info', '无线调试', `自动重连 ${addr}：${text.split('\n')[0]?.slice(0, 60) || '无响应'}`);
    }),
  );
}
