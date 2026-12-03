import type { MdnsService } from './types';

/**
 * `adb mdns services` 输出解析（v1.1.29）。
 *
 * 单独成文件、且**不依赖 electron / child_process**：逻辑是纯字符串处理，
 * 放进 shared 才能被 scripts/check-*.cjs 现场转译后直接断言。
 *
 * 输出样例（列之间是制表符，个别 adb 版本用多个空格）：
 * ```
 * List of discovered mdns services
 * adb-R5CT30XXXXXX-abcdef  _adb-tls-pairing._tcp  192.168.1.7:37645
 * adb-R5CT30XXXXXX-abcdef  _adb-tls-connect._tcp  192.168.1.7:41237
 * adb-unidentified         _adb._tcp              10.0.2.15:5555
 * ```
 */
export function parseMdnsServices(text: string): MdnsService[] {
  const out: MdnsService[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // 表头 / 告警行
    if (/^list of discovered/i.test(line)) continue;
    if (/^[*!]|^adb mdns/i.test(line)) continue;

    const cols = line
      .split(/\t|\s{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cols.length < 3) continue;

    const [name, type, address] = cols;
    if (!/_tcp/.test(type)) continue;
    // IPv4:port，或 IPv6 的 [::1]:port 形式
    if (!/^\d+\.\d+\.\d+\.\d+:\d+$/.test(address) && !/^\[?[0-9a-f:]+\]?:\d+$/i.test(address)) {
      continue;
    }
    out.push({
      name,
      type,
      address,
      kind: type.includes('pairing') ? 'pairing' : 'connect',
    });
  }
  return out;
}
